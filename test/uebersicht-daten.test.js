// Übersicht: Kachel-Daten (Teil, Rolle, knapp), manager.statusSeit, spuleAmPlatz,
// Seite (Chips, Filter, Bereiche, App-Hülle) und „Platte ist leer" als JSON
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { testDb, stillesLog } = require('./helfer/testDb');
const { katalogSeeden, managerOhneAdapter, zustand } = require('./helfer/jobsHelfer');
const { Manager } = require('../src/drucker/manager');
const spulen = require('../src/filament/spulen');
const kachelDaten = require('../src/web/kachelDaten');
const { kachelInfo } = require('../src/web/kachel');
const { seiteUebersicht } = require('../src/web/seiten/uebersicht');
const druckerSeite = require('../src/web/seiten/drucker');

const JETZT = Date.UTC(2026, 8, 29, 8, 0);

function umgebung() {
  const db = testDb();
  const katalog = katalogSeeden(db);
  const manager = managerOhneAdapter(db);
  const daten = kachelDaten.erstellen({ db, manager });
  return { db, katalog, manager, daten };
}

test('spuleAmPlatz: aktive Rolle mit Rest, sonst null', () => {
  const db = testDb();
  assert.strictEqual(spulen.spuleAmPlatz(db, 'p2s-1'), null);
  const id = spulen.anlegen(db, { material: 'PETG', netto_g: 5000, drucker_id: 'p2s-1', slot: 'ext' }, JETZT);
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, -1200, 'korrektur')").run(id, JETZT);
  const s = spulen.spuleAmPlatz(db, 'p2s-1');
  assert.strictEqual(s.id, id);
  assert.strictEqual(s.rest_g, 3800);
  assert.strictEqual(spulen.spuleAmPlatz(db, 'p2s-1', 'A1'), null);
  spulen.leerMarkieren(db, id, JETZT);
  assert.strictEqual(spulen.spuleAmPlatz(db, 'p2s-1'), null, 'leere Rolle zählt nicht');
});

test('anreichern: Teilname und Stückzahl aus dem Katalog, Bild erst mit bild_stand', () => {
  const { db, manager, daten, katalog } = umgebung();
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { datei: 'Schiene_1x_PETG.gcode.3mf', prozent: 40, restMin: 300 }));
  const e = daten.anreichern(manager.eintrag('p2s-1'), JETZT);
  assert.strictEqual(e.gruppe, 'druckt');
  assert.deepStrictEqual(e.teil, { name: 'Schiene', stueck: 1, bildUrl: null, druckdatei_id: katalog.dateien.schiene });
  assert.strictEqual(e.restBedarf_g, 90, '150 g × (1 − 40 %)');
  assert.strictEqual(e.rolle, null);
  assert.strictEqual(e.knapp, false);

  // zwei Teile auf einer Platte
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { datei: 'Klemme_40_2er.gcode.3mf', prozent: 0 }));
  const zwei = daten.anreichern(manager.eintrag('p2s-1'), JETZT);
  assert.strictEqual(zwei.teil.name, 'Klemme-Boden + Klemme-Deckel');
  assert.strictEqual(zwei.teil.stueck, 4);

  // PrintFlow-Datei mit 4 Platten à 20 Stück (nur A1)
  manager.zustandEmpfangen('a1-1', zustand('a1-1', 'druckt', { datei: 'Klammer_16er_4x.gcode.flow.3mf', prozent: 50 }));
  const pf = daten.anreichern(manager.eintrag('a1-1'), JETZT);
  assert.strictEqual(pf.teil.stueck, 80);
  assert.strictEqual(pf.restBedarf_g, 80, '40 g × 4 Platten × 50 %');

  // Bild: Spalte bild_stand (Migration 004) – hier notfalls selbst anlegen
  const spalten = db.prepare('PRAGMA table_info(druckdatei)').all().map((c) => c.name);
  if (!spalten.includes('bild_stand')) db.exec('ALTER TABLE druckdatei ADD COLUMN bild_stand TEXT');
  db.prepare('UPDATE druckdatei SET bild_stand = ? WHERE id = ?').run('17a"x', katalog.dateien.klemme);
  const gepuffert = daten.anreichern(manager.eintrag('p2s-1'), JETZT + 1000);
  assert.strictEqual(gepuffert.teil.bildUrl, null, 'Teil-Puffer hält 60 s');
  const neu = daten.anreichern(manager.eintrag('p2s-1'), JETZT + kachelDaten.TEIL_MS + 1);
  assert.strictEqual(neu.teil.bildUrl, `/bilder/druckdatei/${katalog.dateien.klemme}.png?v=17a%22x`);
});

test('anreichern: drei Teile auf einer Platte → „A + 2 weitere"; Datenbankfehler → Warnung statt Absturz', () => {
  const { db, manager } = umgebung();
  const t = (name) => Number(db.prepare('INSERT INTO teil (name) VALUES (?)').run(name).lastInsertRowid);
  const dd = Number(db.prepare("INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte) VALUES ('Set', 'set 3er', 1, 60, 90)").run().lastInsertRowid);
  for (const [id, stueck] of [[t('Clip'), 4], [t('Halter'), 2], [t('Deckel'), 1]]) db.prepare('INSERT INTO druckdatei_teil VALUES (?, ?, ?)').run(dd, id, stueck);
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { datei: 'Set_3er.gcode.3mf', prozent: 10 }));
  const warnungen = [];
  const daten = kachelDaten.erstellen({ db, manager, log: { warn: (t) => warnungen.push(t) } });
  const e = daten.anreichern(manager.eintrag('p2s-1'), JETZT);
  assert.deepStrictEqual([e.teil.name, e.teil.stueck], ['Clip + 2 weitere', 7]);

  db.exec('DROP TABLE druckdatei_teil'); // beschädigte Datenbank
  const kaputt = daten.anreichern(manager.eintrag('p2s-1'), JETZT + kachelDaten.TEIL_MS + 1);
  assert.strictEqual(kaputt.teil, null, 'Kachel bleibt, nur ohne Teil');
  assert.ok(warnungen.some((w) => w.startsWith('[übersicht] ') && w.includes('druckdatei_teil')), warnungen.join(' | '));
});

test('anreichern: kein Teil ohne Job, unbekannte Datei → null', () => {
  const { manager, daten } = umgebung();
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'bereit', { datei: 'Schiene_1x_PETG.gcode.3mf' }));
  assert.strictEqual(daten.anreichern(manager.eintrag('p2s-1'), JETZT).teil, null, 'bereit: alter Dateiname zählt nicht');
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { datei: 'Gibt_es_nicht.3mf' }));
  const e = daten.anreichern(manager.eintrag('p2s-1'), JETZT);
  assert.strictEqual(e.teil, null);
  assert.strictEqual(e.restBedarf_g, null);
});

test('anreichern: Rolle am Platz und Warnung, wenn der Rest nicht reicht (Puffer 10 s)', () => {
  const { db, manager, daten } = umgebung();
  const id = spulen.anlegen(db, { material: 'PETG', netto_g: 5000, drucker_id: 'p2s-1', slot: 'ext' }, JETZT);
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { datei: 'Schiene_1x_PETG.gcode.3mf', prozent: 0 }));
  let e = daten.anreichern(manager.eintrag('p2s-1'), JETZT);
  assert.deepStrictEqual(e.rolle, { id, rest_g: 5000, netto_g: 5000, material: 'PETG', marke: null, farbe: null, farbe_hex: null },
    'mit allem für die Rollen-Zeile der Karte');
  assert.strictEqual(e.restBedarf_g, 150);
  assert.strictEqual(e.knapp, false);
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, -4900, 'korrektur')").run(id, JETZT);
  e = daten.anreichern(manager.eintrag('p2s-1'), JETZT + 5000);
  assert.strictEqual(e.rolle.rest_g, 5000, 'noch aus dem Puffer');
  e = daten.anreichern(manager.eintrag('p2s-1'), JETZT + kachelDaten.ROLLE_MS + 5000);
  assert.strictEqual(e.rolle.rest_g, 100);
  assert.strictEqual(e.knapp, true, '100 g < 150 g');
  daten.leeren();
  assert.strictEqual(daten.anreichern(manager.eintrag('p2s-1'), JETZT).rolle.rest_g, 100, 'leeren() verwirft den Puffer');
  // Rest laut Buchung ≤ 0 (Schätzung driftet, der Drucker druckt weiter) → Hinweis statt „reicht nicht"
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, -180, 'korrektur')").run(id, JETZT);
  daten.leeren();
  e = daten.anreichern(manager.eintrag('p2s-1'), JETZT);
  assert.strictEqual(e.rolle.rest_g, 0, 'nie negativ angezeigt');
  assert.strictEqual(e.rolleLeer, true);
  assert.strictEqual(e.knapp, false, 'leer gebucht ist kein „reicht nicht"');
  // offline: kein Hinweis (nur Rauschen)
  manager.zustandEmpfangen('p2s-1', { ...zustand('p2s-1', 'offline'), online: false });
  daten.leeren();
  assert.strictEqual(daten.anreichern(manager.eintrag('p2s-1'), JETZT).rolleLeer, false);
});

test('anreichern: „reicht nicht" bleibt bis zum Druckende stehen und nennt, wann die Rolle leer ist', () => {
  const db = testDb();
  db.prepare(`INSERT INTO druckdatei (name, muster, platten, gramm_platte, minuten_platte, material)
    VALUES ('Klemme', 'klemme 60', 1, 600, 600, 'PETG')`).run();
  const id = spulen.anlegen(db, { material: 'PETG', netto_g: 5000, drucker_id: 'p2s-1', slot: 'ext' }, JETZT);
  // 500 g laut Buchung beim Druckstart (gebucht wird erst am Druckende), der Druck braucht 600 g
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, -4500, 'druck')").run(id, JETZT);
  const UM14 = Date.parse('2026-10-20T12:00:00Z'); // 14:00 MESZ
  const anreichern = (z) => kachelDaten.erstellen({ db }).anreichern({
    drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S' },
    zustand: { online: true, zeit: UM14, datei: 'Klemme_60.gcode.3mf', slots: [{ slot: 'ext', aktiv: true }], ...z },
  }, UM14);
  const zeile = (e) => (kachelInfo(e, UM14).match(/<div class="rolle knapp">.*?<\/div>/) || [''])[0].replace(/<[^>]+>/g, '');
  // früher ab 17 % verschwunden – jetzt bis zum Ende, mit dem geschätzten Rest auf der Rolle
  for (const [prozent, restMin, drauf, braucht, leer] of [[0, 600, 500, 600, '22:20'], [40, 360, 260, 360, '18:20'], [80, 120, 20, 120, '14:20']]) {
    const e = anreichern({ status: 'druckt', prozent, restMin });
    assert.strictEqual(e.knapp, true, `${prozent} %`);
    assert.strictEqual(e.rolleJetzt_g, drauf);
    assert.strictEqual(zeile(e), `⚠ Rolle reicht nicht für diesen Druck – leer ca. heute ${leer} (noch ca. ${drauf} g drauf, braucht noch ca. ${braucht} g)`);
  }
  // Pause: Warnung bleibt, aber ohne Uhrzeit (es läuft keine Zeit); ohne Restzeit ebenso
  const pause = anreichern({ status: 'pause', prozent: 40, restMin: 360 });
  assert.deepStrictEqual([pause.knapp, pause.leerUm], [true, null]);
  assert.strictEqual(zeile(pause), '⚠ Rolle reicht nicht für diesen Druck (noch ca. 260 g drauf, braucht noch ca. 360 g)');
  assert.strictEqual(anreichern({ status: 'druckt', prozent: 40 }).leerUm, null);
  // letzte Nachricht 30 min alt: Restzeit gilt ab der Nachricht (wie „fertig" der Kachel), nicht ab jetzt
  const spaet = anreichern({ status: 'druckt', prozent: 40, restMin: 360, zeit: UM14 - 30 * 60000 });
  assert.strictEqual(zeile(spaet), '⚠ Rolle reicht nicht für diesen Druck – leer ca. heute 17:50 (noch ca. 260 g drauf, braucht noch ca. 360 g)');
  // 100 %, aber noch 'druckt' (End-G-Code): braucht nichts mehr → kein „reicht nicht"; bei 99 % noch
  const fertig = anreichern({ status: 'druckt', prozent: 100, restMin: 0 });
  assert.deepStrictEqual([fertig.knapp, fertig.rolleJetzt_g, fertig.leerUm], [false, null, null]);
  const fertigHtml = kachelInfo(fertig, UM14);
  assert.ok(fertigHtml.includes('<span class="rz-rest"><b>500 g</b> · 10 %</span>') && !fertigHtml.includes('class="rolle knapp"'));
  assert.strictEqual(anreichern({ status: 'druckt', prozent: 99, restMin: 6 }).knapp, true);
  // reicht: 700 g für 600 g → kein Hinweis, auch nicht bei 0 %
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, 200, 'korrektur')").run(id, JETZT);
  const ok = anreichern({ status: 'druckt', prozent: 0, restMin: 600 });
  assert.deepStrictEqual([ok.knapp, ok.rolleJetzt_g, ok.leerUm], [false, null, null]);
});

test('anreichern ohne Datenbank (Attrappe) liefert nur Gruppe und seit', () => {
  const daten = kachelDaten.fuer({ liste: () => [], statusSeit: () => 123 });
  const e = daten.anreichern({ drucker: { id: 'x' }, zustand: { online: true, status: 'fertig', datei: 'a.3mf' }, ampel: 'gelb' }, JETZT);
  assert.strictEqual(e.gruppe, 'abnehmen');
  assert.strictEqual(e.seit, 123);
  assert.strictEqual(e.teil, null);
  assert.strictEqual(e.rolle, null);
});

test('manager.statusSeit: gesetzt beim Statuswechsel, gleich bleibend bei gleichem Status', () => {
  const { manager } = umgebung();
  assert.strictEqual(manager.statusSeit('p2s-1'), null, 'vor der ersten Meldung unbekannt');
  const vorher = Date.now();
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { prozent: 1 }));
  const s1 = manager.statusSeit('p2s-1');
  assert.ok(s1 >= vorher && s1 <= Date.now());
  manager.seit.set('p2s-1', { status: 'druckt', seit: s1 - 60000 }); // „vor einer Minute"
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { prozent: 2 }));
  assert.strictEqual(manager.statusSeit('p2s-1'), s1 - 60000, 'gleicher Status → seit bleibt');
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'fertig', { prozent: 100 }));
  assert.ok(manager.statusSeit('p2s-1') >= s1, 'neuer Status → neue Zeit');
  assert.strictEqual(manager.statusSeit('gibt-es-nicht'), null);
});

test('manager.statusSeit: übernimmt das offene Statusintervall beim Start (überlebt Neustart)', async () => {
  const db = testDb({ drucker: [{ id: 'e5m-1', name: 'Ender', modell: 'ENDER5MAX', adapter: 'manuell', seriennummer: null, kamera: 'keine', printflow: 0 }] });
  const T0 = Date.now() - 3 * 3600000;
  db.prepare("INSERT INTO status_intervall (drucker_id, status, von) VALUES ('e5m-1', 'manuell', ?)").run(T0);
  const m = new Manager({ db, config: { SIM_ALLE: false, codeFuer: () => '' }, log: stillesLog });
  m.start();
  assert.strictEqual(m.statusSeit('e5m-1'), null, 'bis zur ersten Meldung: Status unbekannt (offline)');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(m.eintrag('e5m-1').zustand.status, 'manuell');
  assert.strictEqual(m.statusSeit('e5m-1'), T0, 'Zeit aus dem offenen Intervall');
  m.stop();
});

test('Übersicht-Seite: Braucht-dich-Bereich, Ampel-Chips, Filter aus Positivliste, App-Hülle', () => {
  const { manager } = umgebung();
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'fertig', { datei: 'Schiene_1x_PETG.gcode.3mf', prozent: 100 }));
  manager.zustandEmpfangen('a1-1', zustand('a1-1', 'druckt', { restMin: 30, prozent: 50 }));
  const html = seiteUebersicht(manager, { filter: 'dich', jetzt: JETZT });
  const dich = html.slice(html.indexOf('id="farm-dich"'), html.indexOf('id="b-rest"'));
  assert.ok(dich.includes('id="k-p2s-1"') && dich.includes('Platte ist leer'), 'abnehmen steht oben');
  assert.ok(!dich.includes('id="k-a1-1"'));
  assert.ok(html.includes('<div id="uebersicht" data-filter="dich">'));
  assert.match(html, /<a class="chip c-dich aktiv" href="\/\?filter=dich" data-filter="dich" aria-current="true">/);
  assert.deepStrictEqual([...html.matchAll(/<a class="chip[^"]*" href="[^"]*" data-filter="([^"]*)"/g)].map((m) => m[1]), ['', 'stoerung', 'dich', 'druckt'],
    'Ampel: Alle · Störung · Braucht dich · Druckt');
  assert.ok(html.includes('<b data-zaehler="ampel_dich">1</b>') && html.includes('<b data-zaehler="ampel_druckt">1</b>'));
  assert.ok(html.includes('<b data-zaehler="ampel_stoerung">1</b>'), 'Ender ohne Verbindung: offline zählt zur Störung');
  // frei braucht dich auch (der nächste Auftrag)
  manager.zustandEmpfangen('a1-1', zustand('a1-1', 'bereit'));
  const frei = seiteUebersicht(manager, { jetzt: JETZT });
  assert.ok(frei.slice(frei.indexOf('id="farm-dich"'), frei.indexOf('id="b-rest"')).includes('id="k-a1-1"'));
  assert.ok(frei.includes('<b data-zaehler="ampel_dich">2</b>'));
  manager.zustandEmpfangen('a1-1', zustand('a1-1', 'druckt', { restMin: 30, prozent: 50 }));
  assert.ok(html.includes('Nächster fertig: <b>A1 PrintFlow</b>'));
  assert.ok(html.includes('#uebersicht[data-filter="dich"] .dk:not([data-gruppe="abnehmen"]):not([data-gruppe="pause"]):not([data-gruppe="frei"])'), 'Filter per CSS');
  assert.ok(html.includes('#uebersicht[data-filter="stoerung"] .dk:not([data-gruppe="stoerung"]):not([data-gruppe="offline"])'));
  // alter Filter (Lesezeichen) führt auf seine Ampel
  assert.ok(seiteUebersicht(manager, { filter: 'abnehmen', jetzt: JETZT }).includes('<div id="uebersicht" data-filter="dich">'));
  // Filter außerhalb der Positivliste wird ignoriert
  const boese = seiteUebersicht(manager, { filter: '"><script>alert(1)</script>', jetzt: JETZT });
  assert.ok(boese.includes('<div id="uebersicht">'));
  assert.ok(!boese.includes('<script>alert(1)'));
  // App-Hülle im <head>
  for (const s of ['<link rel="manifest" href="/static/manifest.webmanifest">', 'viewport-fit=cover', '<meta name="theme-color"',
    'apple-mobile-web-app-capable', '<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">', 'href="/static/icon.svg"']) {
    assert.ok(html.includes(s), s);
  }
  // Navigation: Eintrag mit Inline-SVG (aria-hidden) und Beschriftung; auf / ist DRUCKER der aktuelle Bereich
  assert.match(html, /<a href="\/filament" class="nav unten"><svg class="sym"[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg><span class="nav-text">Filament<\/span>/, 'Eintrag mit Inline-SVG');
  assert.ok(html.includes('<a href="/" class="nav unten" aria-current="page"><svg'));
  assert.strictEqual((html.match(/<a [^>]*aria-current="page"/g) || []).length, 1, 'nur DRUCKER aktuell (MEHR nur auf den Seiten dahinter)');
  assert.ok(!/<script>(?!<\/script>)[^<]/.test(html.replace(/<script type="application\/json"[^>]*>[\s\S]*?<\/script>/g, '')), 'kein Inline-JS');
});

test('„Nichts zu tun", wenn niemand wartet', () => {
  const { manager } = umgebung();
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { restMin: 30 }));
  manager.zustandEmpfangen('a1-1', zustand('a1-1', 'druckt', { restMin: 50 }));
  manager.zustandEmpfangen('e5m-1', { ...zustand('e5m-1', 'manuell'), online: false });
  const html = seiteUebersicht(manager, { jetzt: JETZT });
  assert.ok(html.includes('<p class="alles-gut" id="alles-gut">'));
  assert.ok(html.includes('<div class="bereich" id="b-dich" data-bereich="dich" hidden>'));
});

// ---- Route „Platte ist leer" (JSON für den Knopf auf der Kachel) ----
async function mitServer(ctx, fn) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  druckerSeite.routen(app, ctx);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('POST /drucker/:id/platte-leer: JSON mit Accept, sonst Weiterleitung (sicherer Pfad)', async () => {
  const { db, manager } = umgebung();
  const ctx = { db, manager, config: { SIM_ALLE: false }, log: stillesLog };
  const fertig = zustand('p2s-1', 'fertig', { datei: 'x.3mf', jobKennung: { startZeit: 1, taskId: '9', moonrakerJobId: null } });
  manager.zustandEmpfangen('p2s-1', fertig);
  const json = { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' };
  await mitServer(ctx, async (url) => {
    let r = await fetch(`${url}/drucker/p2s-1/platte-leer`, { method: 'POST', headers: json, body: 'weiter=%2F' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { ok: true, meldung: 'P2S-1: Platte als leer markiert.' });
    assert.strictEqual(manager.eintrag('p2s-1').zustand.status, 'bereit');
    // zweites Tippen: schon erledigt, trotzdem ok
    r = await fetch(`${url}/drucker/p2s-1/platte-leer`, { method: 'POST', headers: json, body: '' });
    assert.strictEqual((await r.json()).ok, true);
    // läuft schon der nächste Druck, wird nichts gemerkt
    manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'druckt', { datei: 'y.3mf' }));
    r = await fetch(`${url}/drucker/p2s-1/platte-leer`, { method: 'POST', headers: json, body: '' });
    assert.strictEqual(r.status, 409);
    assert.strictEqual((await r.json()).ok, false);
    r = await fetch(`${url}/drucker/gibt-es-nicht/platte-leer`, { method: 'POST', headers: json, body: '' });
    assert.strictEqual(r.status, 404);
    // ohne JSON: Weiterleitung nur auf relative Pfade
    manager.zustandEmpfangen('p2s-1', fertig);
    r = await fetch(`${url}/drucker/p2s-1/platte-leer`, {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'weiter=%2F%2Fboese.de',
    });
    assert.strictEqual(r.status, 303);
    assert.match(r.headers.get('location'), /^\/\?m=/);
    r = await fetch(`${url}/drucker/p2s-1/platte-leer`, {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'weiter=%2F%3Ffilter%3Dabnehmen',
    });
    assert.match(r.headers.get('location'), /^\/\?filter=abnehmen&m=/);
    r = await fetch(`${url}/drucker/p2s-1/platte-leer`, { method: 'POST', redirect: 'manual' });
    assert.match(r.headers.get('location'), /^\/drucker\/p2s-1\?m=/, 'ohne weiter → Detailseite');
  });
});

test('POST /drucker/:id/bekannt: Hinweis setzen und entfernen, ohne Neuverbindung, grau statt „Braucht dich"', async () => {
  const { db, manager } = umgebung();
  const ctx = { db, manager, config: { SIM_ALLE: false }, log: stillesLog };
  manager.zustandEmpfangen('p2s-1', { ...zustand('p2s-1', 'offline'), online: false });
  let neu = 0;
  manager.neuLaden = () => { neu += 1; };
  const gezeichnet = [];
  manager.on('zustand', (d) => gezeichnet.push(d.id));
  // offline und unbekannt → Knopf auf der Karte
  let html = seiteUebersicht(manager, { jetzt: JETZT });
  assert.ok(html.includes('<form class="bekannt-form" method="post" action="/drucker/p2s-1/bekannt">'
    + '<input type="hidden" name="hinweis" value="Bewusst ausgeschaltet"><button class="klein zweit" type="submit">Als bekannt markieren</button></form>'));
  const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const hinweis = () => db.prepare("SELECT bekannt_hinweis FROM drucker WHERE id = 'p2s-1'").get().bekannt_hinweis;
  await mitServer(ctx, async (url) => {
    // eigener Text dämpft Störungen dauerhaft → nur in den Einstellungen (mit Touch ID)
    let r = await fetch(`${url}/drucker/p2s-1/bekannt`, { method: 'POST', redirect: 'manual', headers: form, body: 'hinweis=Ticket%20offen' });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(hinweis(), null);
    r = await fetch(`${url}/drucker/p2s-1/bekannt`, { method: 'POST', redirect: 'manual', headers: form, body: 'hinweis=Bewusst%20ausgeschaltet' });
    assert.strictEqual(r.status, 303);
    assert.match(r.headers.get('location'), /^\/\?m=/);
    assert.strictEqual(hinweis(), 'Bewusst ausgeschaltet');
    assert.strictEqual(manager.eintrag('p2s-1').drucker.bekannt_hinweis, 'Bewusst ausgeschaltet', 'sofort im Speicher');
    assert.deepStrictEqual(gezeichnet, ['p2s-1'], 'Karte wird neu gezeichnet (SSE)');
    html = seiteUebersicht(manager, { jetzt: JETZT });
    assert.ok(html.includes('id="k-p2s-1" data-id="p2s-1" data-gruppe="ohne"'), 'nicht mehr in „Braucht dich" (Gruppe „ohne", grau)');
    assert.ok(html.includes('ℹ Bewusst ausgeschaltet') && html.includes('>Hinweis entfernen</button>'));
    // kommt er wieder, endet „Bewusst ausgeschaltet" von selbst – Störungen wären sonst gedämpft
    manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'bereit'));
    assert.strictEqual(hinweis(), null);
    assert.strictEqual(manager.eintrag('p2s-1').drucker.bekannt_hinweis, null);
    // online: auch der feste Text wird abgelehnt; entfernen geht immer; Weiterleitung nur relativ
    r = await fetch(`${url}/drucker/p2s-1/bekannt`, { method: 'POST', redirect: 'manual', headers: form, body: 'hinweis=Bewusst%20ausgeschaltet' });
    assert.strictEqual(r.status, 403);
    manager.bekanntSetzen('p2s-1', 'Eigener Text');
    r = await fetch(`${url}/drucker/p2s-1/bekannt`, { method: 'POST', redirect: 'manual', headers: form, body: 'hinweis=&weiter=%2F%2Fboese.de' });
    assert.match(r.headers.get('location'), /^\/\?m=/);
    assert.strictEqual(hinweis(), null);
    r = await fetch(`${url}/drucker/gibt-es-nicht/bekannt`, { method: 'POST', redirect: 'manual', headers: form, body: 'hinweis=' });
    assert.strictEqual(r.status, 404);
  });
  // eigener Text bleibt beim Wiederkommen stehen, und „Hinweis entfernen" fragt vorher nach
  manager.zustandEmpfangen('p2s-1', { ...zustand('p2s-1', 'offline'), online: false });
  manager.bekanntSetzen('p2s-1', 'Ticket offen');
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'bereit'));
  assert.strictEqual(hinweis(), 'Ticket offen');
  html = seiteUebersicht(manager, { jetzt: JETZT });
  assert.ok(html.includes('data-bestaetigen="Hinweis „Ticket offen“ entfernen?"'));
  assert.strictEqual(neu, 0, 'keine Neuverbindung der Drucker');
});

test('Detailseite: gleiche Kachel (ohne Kamera-Kachelbild) plus Live-Werte', () => {
  const { db, manager } = umgebung();
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'fertig', { datei: 'Schiene_1x_PETG.gcode.3mf', temp: { duese: 30, dueseZiel: 0, bett: 40, bettZiel: 0, kammer: 25 } }));
  const html = druckerSeite.seiteDrucker({ db, manager, config: { SIM_ALLE: false } }, 'p2s-1', { jetzt: JETZT });
  assert.ok(html.includes('class="dk g-abnehmen ampel-gelb detail" id="k-p2s-1"'));
  assert.ok(html.includes('id="kopf-p2s-1"') && html.includes('id="info-p2s-1"'));
  assert.ok(html.includes('data-werte="p2s-1"') && html.includes('Düse'));
  assert.ok(!html.includes('data-kamera='), 'Detailseite nutzt die große Kamera');
  assert.strictEqual(druckerSeite.seiteDrucker({ db, manager, config: {} }, 'nix'), null);
});

test('Drucker-Detail: letzte Drucke mit Link ins gefilterte Protokoll, Dateiname escapt', () => {
  const { db, manager } = umgebung();
  const einf = db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, gramm_ist, geprueft)
    VALUES ('p2s-1', ?, ?, ?, ?, ?, ?, 1)`);
  einf.run('a', '<img src=x onerror=1>.3mf', JETZT - 7200000, JETZT - 3600000, 'fertig', 150);
  einf.run('b', 'Zweiter.3mf', JETZT - 3000000, JETZT - 1000000, 'fehlgeschlagen', 40);
  // Ende nie beobachtet: Dauer „–" statt einer endlos wachsenden Zeit
  db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, geprueft)
    VALUES ('p2s-1', 'c', 'Offen.3mf', ?, NULL, 'unbekannt', 0)`).run(JETZT - 90 * 60000);
  const html = druckerSeite.seiteDrucker({ db, manager, config: {} }, 'p2s-1', { jetzt: JETZT });
  assert.ok(html.includes('Letzte Drucke') && html.includes('href="/protokoll?drucker=p2s-1&amp;tage=30"'));
  assert.ok(!html.includes('<img src=x') && html.includes('&lt;img src=x onerror=1&gt;.3mf'));
  assert.ok(html.indexOf('Zweiter.3mf') < html.indexOf('&lt;img src=x'), 'neuester Druck zuerst');
  assert.ok(html.includes('<tr class="fehler">'), 'Fehlschlag rot');
  const offen = html.slice(html.indexOf('Offen.3mf'));
  assert.match(offen, /<td class="zeit-zelle" data-label="Dauer">–<\/td>/, 'unbekanntes Ende → keine Dauer (Dauer bricht nie um)');
  assert.ok(html.includes('<table class="tabelle karten-handy"><thead><tr><th class="l">Teil / Datei</th>'), 'am Handy Karten, Teil zuerst');
  assert.ok(druckerSeite.seiteDrucker({ db, manager, config: {} }, 'a1-1', { jetzt: JETZT }).includes('Noch keine Drucke erfasst.'));
});

test('Als Nächstes: frei → erster passender Auftrag der Warteschlange, abnehmen → „Danach", sonst der Plan-Vorschlag', () => {
  const db = testDb();
  const { dateien } = katalogSeeden(db);
  const manager = managerOhneAdapter(db);
  let vorschlag = null;
  const plan = { vorschlagFuer: () => vorschlag };
  const daten = kachelDaten.erstellen({ db, manager, dienste: { plan } });
  const neu = (datei, platten, ziel = null) => db.prepare(`INSERT INTO druckauftrag (druckdatei_id, platten, status, erstellt, reihenfolge, drucker_ziel)
    VALUES (?, ?, 'geplant', ?, ?, ?)`).run(datei, platten, JETZT, platten, ziel);
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'bereit'));
  manager.zustandEmpfangen('a1-1', zustand('a1-1', 'druckt', { datei: 'klammer 16er 4x.3mf' }));
  const karte = (id) => kachelInfo(daten.anreichern(manager.eintrag(id), JETZT), JETZT);
  // leer, ohne Plan-Vorschlag: nichts
  assert.ok(!karte('p2s-1').includes('class="naechst'));
  // Backup: Vorschlag aus dem Plan
  vorschlag = { art: 'plan', teil: 'Klemme-Deckel', druckdatei: 'Klemme 40 2er', platten: 2 };
  assert.ok(karte('p2s-1').includes('<div class="naechst vorschlag"><span class="nx-vor">Vorschlag:</span> <a href="/druckplan#frei">Klemme-Deckel</a>'
    + '<span class="nx-mehr"> · 2 Platten</span></div>'));
  // Warteschlange: Klammer nur für A1 (Modell) → der P2S bekommt Schiene; der Plan-Vorschlag tritt zurück
  neu(dateien.klammer, 1);
  neu(dateien.schiene, 3);
  daten.leeren();
  assert.ok(karte('p2s-1').includes('<div class="naechst"><span class="nx-vor">Als Nächstes:</span> '
    + '<a href="/druckplan#warteschlange">Schiene</a><span class="nx-mehr"> · noch 3 Platten</span></div>'));
  assert.ok(!karte('a1-1').includes('class="naechst'), 'beim Drucken nichts');
  // abnehmen → „Danach"
  manager.zustandEmpfangen('p2s-1', zustand('p2s-1', 'fertig', { datei: 'schiene 1x petg.3mf' }));
  daten.leeren();
  assert.ok(karte('p2s-1').includes('<span class="nx-vor">Danach:</span> <a href="/druckplan#warteschlange">Schiene</a>'));
});
