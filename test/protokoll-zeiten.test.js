// Protokoll „Zeiten von Hand": Korrigieren setzt Start/Ende abgeschlossener Drucke (Quelle 'manuell').
// Lager, Filament und Druckauftrag ziehen aufs neue Ende mit – gezählte Teile und gewogene Rollen
// behalten Menge und Zeit, auch bei späteren Korrekturen. Dazu die Prüfungen (Zukunft, Tippfehler, Ende
// vor Start, Überschneidung, frischer Nachtrag), die Umstellungsnächte im Formular und Formulare
// (Korrigieren, Bestätigen) von einer älteren Seite. Mit dem echten Code auf der Test-DB.
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const { umgebung, zustand, MINUTE } = require('./helfer/jobsHelfer');
const { stillesLog } = require('./helfer/testDb');
const { miniApp, weiter } = require('./helfer/miniApp');
const filament = require('../src/filament');
const spulen = require('../src/filament/spulen');
const lager = require('../src/plan/lager');
const { routen, seiteProtokoll, lokalZuMs, msZuLokal, hinweise } = require('../src/web/seiten/protokoll');

const TZ = 'Europe/Berlin';
const TAG = 24 * 60 * MINUTE;
const DATEI = 'Tasse.gcode.3mf';
const KENNUNG = (s) => ({ startZeit: s, taskId: null, moonrakerJobId: null });

// neutrale Druckdatei zusätzlich zum Test-Katalog: 1 Tasse je Platte, 100 min, 150 g
function tasse(u) {
  const teil = Number(u.db.prepare("INSERT INTO teil (name, material) VALUES ('Tasse', 'PETG')").run().lastInsertRowid);
  const datei = Number(u.db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES ('Tasse', 'tasse', 1, 100, 150, 'PETG', NULL)`).run().lastInsertRowid);
  u.db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, 1)').run(datei, teil);
  return { teil, datei };
}

// kompletter Druck über die Erkennung: druckt → fertig
function druck(u, id, { datei = DATEI, minuten = 100 } = {}) {
  const basis = { datei, jobKennung: KENNUNG(Math.floor(u.uhr / 1000)) };
  u.senden(id, zustand(id, 'druckt', { ...basis, prozent: 10, restMin: minuten }));
  u.warte(minuten);
  u.senden(id, zustand(id, 'fertig', { ...basis, prozent: 100 }));
  u.warte(1);
  return u.jobs(id).pop();
}
const job = (u, id) => u.db.prepare('SELECT * FROM job WHERE id = ?').get(id);
const spulenBuchungen = (u, jobId) => u.db.prepare('SELECT spule_id, zeit, gramm FROM spulenbuchung WHERE job_id = ? ORDER BY id').all(jobId);
// Felder des Korrigieren-Formulars eines Drucks, so vorausgefüllt, wie der Browser sie abschickt
function korrigierenFelder(html, id) {
  const form = new RegExp(`action="/protokoll/${id}/korrigieren"[\\s\\S]*?</form>`).exec(html)[0];
  const felder = Object.fromEntries([...form.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)]
    .map((m) => [m[1], m[2].replace(/&amp;/g, '&')]));
  felder.ergebnis = /<option value="([^"]+)" selected/.exec(form)[1];
  return felder;
}
// … und des Bestätigen-Formulars (nur versteckte Felder)
const bestaetigenFelder = (html, id) => Object.fromEntries([...new RegExp(`action="/protokoll/${id}/bestaetigen"[\\s\\S]*?</form>`)
  .exec(html)[0].matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2].replace(/&amp;/g, '&')]));

test('korrigieren: Zeiten von Hand – Quelle manuell, Lager, Filament und Druckauftrag ziehen aufs neue Ende', () => {
  const u = umgebung();
  const k = tasse(u);
  const rolle = spulen.anlegen(u.db, { material: 'PETG', netto_g: 5000, drucker_id: 'p2s-1', slot: 'ext' }, u.uhr - MINUTE);
  const f = filament.erstellen({ db: u.db, dienste: { jobs: u.dienst }, manager: u.manager, log: stillesLog });
  const auftrag = Number(u.db.prepare(`INSERT INTO druckauftrag (druckdatei_id, platten, status, drucker_id, erstellt, gestartet)
    VALUES (?, 1, 'gestartet', 'p2s-1', ?, ?)`).run(k.datei, u.uhr, u.uhr).lastInsertRowid);
  const j = druck(u, 'p2s-1');
  assert.deepStrictEqual(u.lager(j.id).map((l) => [l.menge, l.zeit]), [[1, j.ende]]);
  assert.deepStrictEqual(spulenBuchungen(u, j.id), [{ spule_id: rolle, zeit: j.ende, gramm: -150 }]);
  const neuStart = j.start - 30 * MINUTE;
  const neuEnde = j.ende - 10 * MINUTE;
  const kj = u.dienst.korrigieren(j.id, { start: neuStart, ende: neuEnde });
  assert.deepStrictEqual([kj.start, kj.start_quelle, kj.ende, kj.ende_quelle, kj.geprueft], [neuStart, 'manuell', neuEnde, 'manuell', 1]);
  assert.deepStrictEqual(u.lager(j.id).map((l) => [l.menge, l.zeit]), [[1, neuEnde]], 'Lager: gleiche Menge, neues Ende');
  assert.deepStrictEqual(spulenBuchungen(u, j.id), [{ spule_id: rolle, zeit: neuEnde, gramm: -150 }], 'Filament: gleiche Rolle und Gramm, neues Ende');
  assert.deepStrictEqual(u.db.prepare('SELECT status, beendet FROM druckauftrag WHERE id = ?').get(auftrag), { status: 'fertig', beendet: neuEnde });
  assert.ok(hinweise(job(u, j.id)).includes('Zeiten von Hand'));
  assert.deepStrictEqual(u.ereignisse.at(-1).info, { grund: 'korrektur' });
  // nur der Start: das Ende behält seine Quelle
  const j2 = druck(u, 'p2s-1');
  const k2 = u.dienst.korrigieren(j2.id, { start: j2.start - MINUTE });
  assert.deepStrictEqual([k2.start_quelle, k2.ende_quelle, k2.ende], ['manuell', 'beobachtet', j2.ende]);
  // von Hand nachgetragene Drucke: kein zusätzlicher Hinweis
  const m = u.dienst.nachtragen({ druckerId: 'e5m-1', druckdateiId: k.datei, start: u.uhr - 900 * MINUTE });
  const km = u.dienst.korrigieren(m.id, { ende: m.ende - MINUTE });
  assert.ok(!hinweise(km).includes('Zeiten von Hand') && hinweise(km).includes('von Hand nachgetragen'));
  f.stop(); u.stop();
});

test('korrigieren: Zeiten prüfen – Ende vor Start, Zukunft, laufender Druck, neue Überschneidung; alte stört nicht', () => {
  const u = umgebung();
  tasse(u);
  const a = druck(u, 'p2s-1');
  u.warte(30);
  const b = druck(u, 'p2s-1');
  u.warte(30);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', { datei: DATEI, jobKennung: KENNUNG(Math.floor(u.uhr / 1000)), prozent: 5, restMin: 90 }));
  const c = u.jobs('p2s-1').pop();
  assert.strictEqual(c.ergebnis, 'laeuft');
  assert.throws(() => u.dienst.korrigieren(b.id, { ende: b.start - MINUTE }), /^Error: Das Ende liegt vor dem Start\.$/);
  assert.throws(() => u.dienst.korrigieren(b.id, { start: b.ende + MINUTE }), /vor dem Start/);
  assert.throws(() => u.dienst.korrigieren(b.id, { ende: u.uhr + 6 * MINUTE }), /^Error: Das Ende liegt in der Zukunft\.$/);
  assert.throws(() => u.dienst.korrigieren(b.id, { ende: c.start + MINUTE }), new RegExp(`laufenden Druck #${c.id} `));
  assert.throws(() => u.dienst.korrigieren(b.id, { start: a.ende - MINUTE }), new RegExp(`überschneiden sich mit Druck #${a.id} `));
  assert.throws(() => u.dienst.korrigieren(b.id, { start: 'gestern' }), /^Error: Start ungültig\.$/);
  assert.throws(() => u.dienst.korrigieren(c.id, { ende: u.uhr }), /Laufende Drucke/);
  assert.deepStrictEqual([job(u, b.id).start, job(u, b.id).ende, job(u, b.id).start_quelle], [b.start, b.ende, b.start_quelle], 'nichts geändert');
  // berühren ist erlaubt
  assert.strictEqual(u.dienst.korrigieren(b.id, { start: a.ende }).start, a.ende);
  // alte Überschneidung (z. B. geschätzte Zeiten) sperrt keine Korrektur am anderen Ende
  u.db.prepare('UPDATE job SET ende = ? WHERE id = ?').run(a.ende + 20 * MINUTE, a.id);
  assert.strictEqual(u.dienst.korrigieren(b.id, { ende: b.ende - 5 * MINUTE }).ende, b.ende - 5 * MINUTE);
  u.stop();
});

test('korrigieren: Tippfehler – mehr als 7 Tage vom bisherigen Wert (z. B. falsches Jahr) abgelehnt, 6 Tage erlaubt', () => {
  const u = umgebung();
  tasse(u);
  const j = druck(u, 'p2s-1');
  const jahr = 365 * TAG;
  const fehler = /^Error: Die Zeit weicht mehr als 7 Tage ab – bitte prüfen\.$/;
  assert.throws(() => u.dienst.korrigieren(j.id, { start: j.start - jahr }), fehler);
  assert.throws(() => u.dienst.korrigieren(j.id, { ende: j.ende - jahr }), fehler, 'vor „Ende vor Start"');
  assert.throws(() => u.dienst.korrigieren(j.id, { start: j.start - 7 * TAG - MINUTE }), fehler);
  assert.throws(() => u.dienst.korrigieren(j.id, { ende: j.ende + jahr }), /in der Zukunft/);
  assert.deepStrictEqual([job(u, j.id).start, job(u, j.id).start_quelle], [j.start, j.start_quelle], 'nichts geändert');
  assert.strictEqual(u.dienst.korrigieren(j.id, { start: j.start - 6 * TAG }).start, j.start - 6 * TAG);
  // ohne bisherigen Start zählt das Ende
  const ende = u.uhr - 60 * MINUTE;
  const n = Number(u.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle, ergebnis)
    VALUES ('e5m-1', 'ohne-start', 'stark', ?, NULL, NULL, ?, 'beobachtet', 'fertig')`).run(DATEI, ende).lastInsertRowid);
  assert.throws(() => u.dienst.korrigieren(n, { start: ende - 8 * TAG }), fehler);
  assert.deepStrictEqual([u.dienst.korrigieren(n, { start: ende - 6 * TAG }).start_quelle, job(u, n).start], ['manuell', ende - 6 * TAG]);
  u.stop();
});

test('korrigieren: nach einer Inventur bucht eine Zeitkorrektur keinen gezählten Bestand um', () => {
  const u = umgebung();
  const { teil, datei } = tasse(u);
  const j = druck(u, 'p2s-1');
  u.warte(10);
  lager.korrektur(u.db, teil, 1, 'gezählt', { grund: 'inventur', jetzt: u.uhr }); // Zählung enthält den Druck
  u.warte(30);
  // Ende auf NACH die Zählung: die Buchung steckt in der Zählung → bleibt (Menge und Zeit)
  u.dienst.korrigieren(j.id, { ende: u.uhr - 5 * MINUTE });
  assert.deepStrictEqual(u.lager(j.id).map((l) => [l.menge, l.zeit]), [[1, j.ende]]);
  assert.strictEqual(lager.bestandTeil(u.db, teil), 1);
  // … auch, wenn danach das Ergebnis korrigiert wird (früher maßgeblich: nur das Job-Ende)
  u.dienst.korrigieren(j.id, { ergebnis: 'fehlgeschlagen' });
  assert.strictEqual(lager.bestandTeil(u.db, teil), 1, 'gezählt ist gezählt');
  // Druck NACH der Zählung, Ende von Hand auf VOR die Zählung → bleibt ebenfalls (wie bisher)
  const zaehlung = u.db.prepare("SELECT MAX(zeit) AS t FROM lagerbuchung WHERE grund = 'inventur'").get().t;
  const k = druck(u, 'a1-1');
  assert.strictEqual(lager.bestandTeil(u.db, teil), 2);
  u.dienst.korrigieren(k.id, { start: zaehlung - 120 * MINUTE, ende: zaehlung - MINUTE });
  assert.deepStrictEqual(u.lager(k.id).map((l) => [l.menge, l.zeit]), [[1, k.ende]]);
  assert.strictEqual(lager.bestandTeil(u.db, teil), 2);
  // von Hand nachgetragen mit Ende vor der Zählung → nicht gebucht; Ende auf danach → jetzt gebucht
  const m = u.dienst.nachtragen({ druckerId: 'e5m-1', druckdateiId: datei, start: zaehlung - 200 * MINUTE });
  assert.strictEqual(u.lager(m.id).length, 0);
  u.dienst.korrigieren(m.id, { ende: zaehlung + MINUTE });
  assert.deepStrictEqual(u.lager(m.id).map((l) => [l.menge, l.zeit]), [[1, zaehlung + MINUTE]]);
  u.stop();
});

test('korrigieren: nachgewogene Rolle behält Zeit und Gramm der Buchung; ungewogene ziehen mit', () => {
  const u = umgebung();
  tasse(u);
  const rolle = spulen.anlegen(u.db, { material: 'PETG', netto_g: 5000, tara_g: 250, drucker_id: 'p2s-1', slot: 'ext' }, u.uhr - MINUTE);
  const f = filament.erstellen({ db: u.db, dienste: { jobs: u.dienst }, manager: u.manager, log: stillesLog });
  const j1 = druck(u, 'p2s-1');
  u.warte(5);
  spulen.wiegen(u.db, rolle, 4850 + 250, u.uhr);
  const gewogen = u.uhr;
  u.warte(30);
  const restVorher = spulen.spule(u.db, rolle).rest_g;
  u.dienst.korrigieren(j1.id, { ende: gewogen + 10 * MINUTE, gramm: 400 });
  assert.deepStrictEqual(spulenBuchungen(u, j1.id), [{ spule_id: rolle, zeit: j1.ende, gramm: -150 }], 'steckt im gewogenen Rest');
  assert.strictEqual(spulen.spule(u.db, rolle).rest_g, restVorher);
  // Buchung NACH der Wägung, Ende von Hand auf davor → ebenfalls eingefroren (Gramm bleiben)
  u.warte(30);
  const j2 = druck(u, 'p2s-1');
  const zeitVorher = spulenBuchungen(u, j2.id)[0].zeit;
  u.db.prepare('UPDATE job SET start = ? WHERE id = ?').run(gewogen - 60 * MINUTE, j2.id); // geschätzter Start
  u.dienst.korrigieren(j2.id, { ende: gewogen - MINUTE, gramm: 300 });
  assert.deepStrictEqual(spulenBuchungen(u, j2.id), [{ spule_id: rolle, zeit: zeitVorher, gramm: -150 }]);
  // … und bleibt es bei einer späteren Korrektur ohne Zeitänderung (wie das Lager)
  const restJ2 = spulen.spule(u.db, rolle).rest_g;
  u.dienst.korrigieren(j2.id, { gramm: 250 });
  assert.deepStrictEqual(spulenBuchungen(u, j2.id), [{ spule_id: rolle, zeit: zeitVorher, gramm: -150 }], 'später nur Gramm');
  assert.strictEqual(spulen.spule(u.db, rolle).rest_g, restJ2);
  // ungewogen: Gramm angepasst, Zeit aufs neue Ende
  u.warte(30);
  const j3 = druck(u, 'p2s-1');
  const k3 = u.dienst.korrigieren(j3.id, { ende: j3.ende - 5 * MINUTE, gramm: 200 });
  assert.deepStrictEqual(spulenBuchungen(u, j3.id), [{ spule_id: rolle, zeit: k3.ende, gramm: -200 }]);
  f.stop(); u.stop();
});

test('Druckdatei ändern nach einer Zeitkorrektur: die eingefrorene Rollenbuchung bleibt, die Gramm des Drucks sind neu', () => {
  const u = umgebung();
  tasse(u);
  const rolle = spulen.anlegen(u.db, { material: 'PETG', netto_g: 5000, tara_g: 250, drucker_id: 'p2s-1', slot: 'ext' }, u.uhr - 600 * MINUTE);
  const f = filament.erstellen({ db: u.db, dienste: { jobs: u.dienst }, manager: u.manager, log: stillesLog });
  spulen.wiegen(u.db, rolle, 5000 + 250, u.uhr);
  const gewogen = u.uhr;
  u.warte(30);
  const j = druck(u, 'p2s-1'); // erst nach der Wägung erfasst und gebucht
  const buchung = [{ spule_id: rolle, zeit: j.ende, gramm: -150 }];
  assert.deepStrictEqual(spulenBuchungen(u, j.id), buchung);
  // lief eigentlich vor der Wägung: nur die Zeiten von Hand → Buchung eingefroren, Gramm bleiben aus dem Katalog
  u.dienst.korrigieren(j.id, { start: gewogen - 120 * MINUTE, ende: gewogen - MINUTE });
  assert.deepStrictEqual([job(u, j.id).gramm_ist, job(u, j.id).gramm_quelle], [150, 'katalog']);
  assert.deepStrictEqual(spulenBuchungen(u, j.id), buchung);
  const rest = spulen.spule(u.db, rolle).rest_g;
  const gross = Number(u.db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material, modelle)
    VALUES ('Tasse gross', 'tasse gross', 1, 100, 250, 'PETG', NULL)`).run().lastInsertRowid);
  u.dienst.zuordnen(j.id, gross, { lernen: false });
  assert.deepStrictEqual([job(u, j.id).druckdatei_id, job(u, j.id).gramm_ist], [gross, 250]);
  assert.deepStrictEqual(spulenBuchungen(u, j.id), buchung, 'steckt im gewogenen Rest');
  assert.strictEqual(spulen.spule(u.db, rolle).rest_g, rest);
  f.stop(); u.stop();
});

test('Druck ohne Ende: die Rollenbuchung gilt ab ihrer Buchungszeit als gewogen (wie bisher)', () => {
  const u = umgebung();
  tasse(u);
  const rolle = spulen.anlegen(u.db, { material: 'PETG', netto_g: 5000, tara_g: 250, drucker_id: 'p2s-1', slot: 'ext' }, u.uhr - 600 * MINUTE);
  const id = Number(u.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, ende, ergebnis, gramm_ist, gramm_quelle)
    VALUES ('p2s-1', 'ohne-ende', 'stark', ?, ?, NULL, 'fertig', 150, 'katalog')`).run(DATEI, u.uhr - 120 * MINUTE).lastInsertRowid);
  u.db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund, job_id) VALUES (?, ?, -150, 'druck', ?)").run(rolle, u.uhr - 10 * MINUTE, id);
  spulen.wiegen(u.db, rolle, 4850 + 250, u.uhr); // nach der Buchung gewogen
  u.dienst.korrigieren(id, { gramm: 250 });
  assert.deepStrictEqual(spulenBuchungen(u, id).map((b) => b.gramm), [-150]);
  u.stop();
});

test('Zeitzone: Umstellungsnacht 25.10.2026 und 29.03.2026, ungültige Kalenderwerte', () => {
  const sommer = Date.UTC(2026, 9, 25, 0, 30); // 02:30 MESZ (erste)
  const winter = Date.UTC(2026, 9, 25, 1, 30); // 02:30 MEZ (zweite)
  assert.strictEqual(msZuLokal(sommer, TZ), '2026-10-25T02:30');
  assert.strictEqual(msZuLokal(winter, TZ), '2026-10-25T02:30');
  assert.strictEqual(lokalZuMs('2026-10-25T02:30', TZ), winter, 'ohne Hinweis die spätere (wie bisher)');
  assert.strictEqual(lokalZuMs('2026-10-25T02:30', TZ, { naheBei: Date.UTC(2026, 9, 25, 0, 5) }), sommer);
  assert.strictEqual(lokalZuMs('2026-10-25T02:30', TZ, { naheBei: Date.UTC(2026, 9, 25, 2, 0) }), winter);
  assert.strictEqual(lokalZuMs('2026-10-25T01:59', TZ, { naheBei: winter }), Date.UTC(2026, 9, 24, 23, 59), 'eindeutig bleibt eindeutig');
  assert.strictEqual(lokalZuMs('2026-10-25T03:00', TZ, { naheBei: sommer }), Date.UTC(2026, 9, 25, 2, 0));
  // ohne naheBei, mit dem anderen Feld als Grenze: Start nicht nach dem Ende (bis), Ende nicht vor dem Start (ab)
  const utc = (std, min) => Date.UTC(2026, 9, 25, std, min);
  assert.strictEqual(lokalZuMs('2026-10-25T02:10', TZ, { bis: utc(0, 40) }), utc(0, 10), 'Ende 02:40 MESZ: nur die erste 02:10 passt');
  assert.strictEqual(lokalZuMs('2026-10-25T02:50', TZ, { bis: utc(1, 40) }), utc(0, 50), 'die nähere 02:50 MEZ läge nach dem Ende');
  assert.strictEqual(lokalZuMs('2026-10-25T02:10', TZ, { bis: utc(1, 40) }), utc(1, 10), 'beide davor: die spätere');
  assert.strictEqual(lokalZuMs('2026-10-25T02:40', TZ, { ab: utc(0, 10) }), utc(0, 40), 'beide danach: die frühere');
  assert.strictEqual(lokalZuMs('2026-10-25T02:40', TZ, { ab: utc(1, 10) }), utc(1, 40), 'nur die zweite liegt nicht vor dem Start');
  assert.strictEqual(lokalZuMs('2026-10-25T03:10', TZ, { bis: utc(0, 40) }), utc(2, 10), 'eindeutig bleibt eindeutig');
  assert.strictEqual(lokalZuMs('2026-03-29T02:30', TZ), Date.UTC(2026, 2, 29, 1, 30), 'fehlende Stunde → 03:30 MESZ');
  assert.strictEqual(lokalZuMs('2026-03-29T03:00', TZ), Date.UTC(2026, 2, 29, 1, 0));
  for (const kaputt of ['2026-02-30T10:00', '2026-13-01T10:00', '2026-10-25T24:00', '2026-10-25T10:60', '0099-01-01T10:00', '2026-10-25 10:00']) {
    assert.strictEqual(lokalZuMs(kaputt, TZ), null, kaputt);
  }
  assert.strictEqual(lokalZuMs('2026-10-25T10:30:45', TZ), Date.UTC(2026, 9, 25, 9, 30), 'Sekunden zählen nicht');
});

test('Formular Korrigieren: vorausgefüllt und unverändert bleibt sekundengenau (auch in der doppelten Stunde); geändert mit Meldung', async () => {
  const u = umgebung();
  const k = tasse(u);
  u.uhr = Date.UTC(2026, 9, 25, 6, 0);
  const id = Number(u.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle,
      ergebnis, druckdatei_id, platten_ist, platten_quelle, geprueft)
    VALUES ('p2s-1', 'nacht', 'stark', ?, ?, 'drucker', ?, 'beobachtet', 'fertig', ?, 1, 'datei', 0)`)
    .run(DATEI, Date.UTC(2026, 9, 25, 0, 20, 17), Date.UTC(2026, 9, 25, 1, 40, 5), k.datei).lastInsertRowid);
  const ctx = { db: u.db, dienste: { jobs: u.dienst }, config: { ZEITZONE: TZ }, log: stillesLog };
  const html = seiteProtokoll(ctx, {}, { jetzt: u.uhr });
  assert.ok(html.includes('name="start" type="datetime-local" value="2026-10-25T02:20"'), 'erste 02:20 (MESZ)');
  assert.ok(html.includes('name="ende" type="datetime-local" value="2026-10-25T02:40"'), 'zweite 02:40 (MEZ)');
  const app = await miniApp(routen, ctx);
  try {
    const senden = async (felder) => weiter(await app.post(`/protokoll/${id}/korrigieren`, { zurueck: '/protokoll', ...felder }));
    // so abgeschickt, wie vorausgefüllt → nichts an den Zeiten geändert (auch die Sekunden nicht)
    let r = await senden({ ergebnis: 'fertig', start: '2026-10-25T02:20', ende: '2026-10-25T02:40', notiz: 'geprüft' });
    assert.strictEqual(r.m, 'Korrektur gespeichert, Lager neu gebucht.');
    let j = job(u, id);
    assert.deepStrictEqual([j.start, j.start_quelle, j.ende, j.ende_quelle], [Date.UTC(2026, 9, 25, 0, 20, 17), 'drucker', Date.UTC(2026, 9, 25, 1, 40, 5), 'beobachtet']);
    // Ende geändert: doppelte Stunde → die Lesart nah am bisherigen Ende (MEZ); Sekunden aus dem Browser zählen nicht
    r = await senden({ start: '2026-10-25T02:20', ende: '2026-10-25T02:50:00' });
    assert.strictEqual(r.m, 'Korrektur gespeichert, Zeiten von Hand übernommen, Lager neu gebucht.');
    j = job(u, id);
    assert.deepStrictEqual([j.start, j.ende, j.ende_quelle], [Date.UTC(2026, 9, 25, 0, 20, 17), Date.UTC(2026, 9, 25, 1, 50), 'manuell']);
    assert.deepStrictEqual(u.lager(id).map((l) => l.zeit), [Date.UTC(2026, 9, 25, 1, 50)]);
    // Start geändert: nah am bisherigen Start (MESZ)
    r = await senden({ start: '2026-10-25T02:10', ende: '2026-10-25T02:50' });
    assert.strictEqual(job(u, id).start, Date.UTC(2026, 9, 25, 0, 10));
    r = await senden({ start: '2026-10-25T02:10', ende: 'kaputt' });
    assert.strictEqual(r.f, 'Ende ungültig.');
    r = await senden({ start: '2025-10-25T02:10', ende: '2026-10-25T02:50' });
    assert.strictEqual(r.f, 'Die Zeit weicht mehr als 7 Tage ab – bitte prüfen.', 'falsches Jahr');
    assert.strictEqual(job(u, id).start, Date.UTC(2026, 9, 25, 0, 10));
    r = await senden({ start: '', ende: '' });
    assert.strictEqual(r.m, 'Korrektur gespeichert, Lager neu gebucht.', 'leer = unverändert');
  } finally {
    await app.stop();
    u.stop();
  }
});

test('Formular Korrigieren ohne bisherigen Start, Ende in der ersten 02:40: getippter Start 02:10 → die Lesart vor dem Ende', async () => {
  const u = umgebung();
  const k = tasse(u);
  u.uhr = Date.UTC(2026, 9, 25, 6, 0);
  const ende = Date.UTC(2026, 9, 25, 0, 40); // 02:40 MESZ
  const id = Number(u.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle,
      ergebnis, druckdatei_id, platten_ist, platten_quelle, geprueft)
    VALUES ('p2s-1', 'ohne-start', 'stark', ?, NULL, 'nachgetragen', ?, 'nachgetragen', 'fertig', ?, 1, 'datei', 0)`).run(DATEI, ende, k.datei).lastInsertRowid);
  const ctx = { db: u.db, dienste: { jobs: u.dienst }, config: { ZEITZONE: TZ }, log: stillesLog };
  const felder = korrigierenFelder(seiteProtokoll(ctx, {}, { jetzt: u.uhr }), id);
  assert.deepStrictEqual([felder.start, felder.ende], ['', '2026-10-25T02:40']);
  const app = await miniApp(routen, ctx);
  try {
    // 02:10 gibt es zweimal (00:10Z und 01:10Z, beide 30 min vom Ende) – nur die erste liegt nicht nach dem Ende
    const r = await weiter(await app.post(`/protokoll/${id}/korrigieren`, { ...felder, start: '2026-10-25T02:10' }));
    assert.deepStrictEqual([r.m, r.f], ['Korrektur gespeichert, Zeiten von Hand übernommen, Lager neu gebucht.', null]);
    const j = job(u, id);
    assert.deepStrictEqual([j.start, j.start_quelle, j.ende, j.ende_quelle], [Date.UTC(2026, 9, 25, 0, 10), 'manuell', ende, 'nachgetragen']);
  } finally {
    await app.stop();
    u.stop();
  }
});

test('Formular Korrigieren von einer älteren Seite: Druck inzwischen wieder geöffnet und beendet → abgelehnt, nichts geändert', async () => {
  const u = umgebung();
  tasse(u);
  const basis = (prozent, restMin) => ({ datei: DATEI, jobKennung: { startZeit: null, taskId: 'T1', moonrakerJobId: null }, prozent, restMin });
  u.senden('p2s-1', zustand('p2s-1', 'druckt', basis(10, 90)));
  u.warte(30);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', basis(40, 60)));
  u.warte(1);
  u.senden('p2s-1', zustand('p2s-1', 'bereit', basis(40, 60))); // nach einem Stromausfall in IDLE, ohne FINISH
  u.warte(3);
  u.takt();
  const [j] = u.jobs('p2s-1');
  assert.deepStrictEqual([j.ergebnis, j.geprueft], ['unbekannt', 0]);
  // Seite geladen (bitte prüfen) und offen gelassen
  const ctx = { db: u.db, dienste: { jobs: u.dienst }, config: { ZEITZONE: TZ }, log: stillesLog };
  const altesFormular = korrigierenFelder(seiteProtokoll(ctx, {}, { jetzt: u.uhr }), j.id);
  assert.deepStrictEqual([altesFormular.stand, altesFormular.ergebnis], [`unbekannt|${j.start}|${j.ende}`, 'unbekannt']);
  // der Druck läuft weiter (gleiche task_id → wieder geöffnet) und endet beobachtet
  u.warte(20);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', basis(41, 59)));
  assert.strictEqual(job(u, j.id).ergebnis, 'laeuft');
  u.warte(60);
  u.senden('p2s-1', zustand('p2s-1', 'fertig', basis(100, 0)));
  u.warte(1);
  const fertig = job(u, j.id);
  assert.deepStrictEqual([fertig.ergebnis, fertig.ende_quelle], ['fertig', 'beobachtet']);
  const lagerVorher = u.lager(j.id).map((l) => [l.menge, l.zeit]);
  assert.deepStrictEqual(lagerVorher, [[1, fertig.ende]]);
  const app = await miniApp(routen, ctx);
  try {
    const senden = async (felder) => weiter(await app.post(`/protokoll/${j.id}/korrigieren`, felder));
    // das alte Formular, nur eine Notiz getippt: sonst würde der fertige Druck wieder „unbekannt", Ende alt, Lager weg
    let r = await senden({ ...altesFormular, notiz: 'Platte sauber' });
    assert.strictEqual(r.f, 'Der Druck hat sich inzwischen geändert – bitte die Seite neu laden.');
    assert.deepStrictEqual(job(u, j.id), fertig, 'nichts geändert');
    assert.deepStrictEqual(u.lager(j.id).map((l) => [l.menge, l.zeit]), lagerVorher);
    // nach dem Neuladen geht es (vorausgefüllt = unverändert)
    r = await senden({ ...korrigierenFelder(seiteProtokoll(ctx, {}, { jetzt: u.uhr }), j.id), notiz: 'Platte sauber' });
    assert.strictEqual(r.m, 'Korrektur gespeichert, Lager neu gebucht.');
    const neu = job(u, j.id);
    assert.deepStrictEqual([neu.ergebnis, neu.ende, neu.ende_quelle, neu.notiz], ['fertig', fertig.ende, 'beobachtet', 'Platte sauber']);
    assert.deepStrictEqual(u.lager(j.id).map((l) => [l.menge, l.zeit]), lagerVorher);
  } finally {
    await app.stop();
    u.stop();
  }
});

test('Formular Bestätigen von einer älteren Seite: Druck inzwischen wieder geöffnet und erneut „unbekannt" → abgelehnt, bleibt „bitte prüfen"', async () => {
  const u = umgebung();
  tasse(u);
  const basis = (prozent, restMin) => ({ datei: DATEI, jobKennung: { startZeit: null, taskId: 'T1', moonrakerJobId: null }, prozent, restMin });
  u.senden('p2s-1', zustand('p2s-1', 'druckt', basis(10, 90)));
  u.warte(30);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', basis(40, 60)));
  u.warte(1);
  u.senden('p2s-1', zustand('p2s-1', 'bereit', basis(40, 60))); // ohne FINISH in IDLE
  u.warte(3);
  u.takt();
  const [j] = u.jobs('p2s-1');
  assert.deepStrictEqual([j.ergebnis, j.geprueft], ['unbekannt', 0]);
  // Seite geladen (bitte prüfen) und offen gelassen
  const ctx = { db: u.db, dienste: { jobs: u.dienst }, config: { ZEITZONE: TZ }, log: stillesLog };
  const altesFormular = bestaetigenFelder(seiteProtokoll(ctx, {}, { jetzt: u.uhr }), j.id);
  assert.deepStrictEqual(altesFormular, { zurueck: '/protokoll', stand: `unbekannt|${j.start}|${j.ende}` });
  // der Druck läuft weiter (gleiche task_id → wieder geöffnet) und steht wieder ohne FINISH → erneut „unbekannt", späteres Ende
  u.warte(20);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', basis(41, 59)));
  assert.strictEqual(job(u, j.id).ergebnis, 'laeuft');
  u.warte(30);
  u.senden('p2s-1', zustand('p2s-1', 'druckt', basis(70, 30)));
  u.warte(1);
  u.senden('p2s-1', zustand('p2s-1', 'bereit', basis(70, 30)));
  u.warte(3);
  u.takt();
  const wieder = job(u, j.id);
  assert.deepStrictEqual([wieder.ergebnis, wieder.geprueft, wieder.ende > j.ende], ['unbekannt', 0, true]);
  const app = await miniApp(routen, ctx);
  try {
    const senden = async (felder) => weiter(await app.post(`/protokoll/${j.id}/bestaetigen`, felder));
    // das alte Formular bestätigte einen Stand, den niemand gesehen hat
    let r = await senden(altesFormular);
    assert.strictEqual(r.f, 'Der Druck hat sich inzwischen geändert – bitte die Seite neu laden.');
    assert.deepStrictEqual(job(u, j.id), wieder, 'nichts geändert, bleibt „bitte prüfen"');
    // nach dem Neuladen geht es
    r = await senden(bestaetigenFelder(seiteProtokoll(ctx, {}, { jetzt: u.uhr }), j.id));
    assert.deepStrictEqual([r.m, job(u, j.id).geprueft], ['Bestätigt.', 1]);
  } finally {
    await app.stop();
    u.stop();
  }
});

test('Nachtrag (App war aus) in der ersten Stunde: Ende gesperrt, Start erlaubt – bleibt „bitte prüfen"; danach frei', () => {
  const u = umgebung();
  const ende = u.uhr - 10 * MINUTE;
  const id = Number(u.db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle, ende, ende_quelle, ergebnis, geprueft)
    VALUES ('p2s-1', 'n1', 'stark', 'x.3mf', NULL, 'nachgetragen', ?, 'nachgetragen', 'fertig', 0)`).run(ende).lastInsertRowid);
  assert.throws(() => u.dienst.korrigieren(id, { ende: ende - 5 * MINUTE }), /noch keine Stunde alt/);
  const k = u.dienst.korrigieren(id, { start: ende - 120 * MINUTE });
  assert.deepStrictEqual([k.start_quelle, k.ende_quelle, k.ende], ['manuell', 'nachgetragen', ende], 'Ende bleibt „nachgetragen" → Wiederöffnen weiter möglich');
  // das Ende ist noch ungeprüft → die Korrektur bestätigt den Druck nicht (auch nicht nur mit Notiz)
  assert.deepStrictEqual([k.geprueft, job(u, id).geprueft], [0, 0], 'bleibt „bitte prüfen"');
  assert.deepStrictEqual([u.dienst.korrigieren(id, { notiz: 'Start laut Drucker' }).geprueft, job(u, id).geprueft], [0, 0]);
  assert.ok(u.dienst.kontext({ id: 'p2s-1' }, u.uhr).nachgetragenerJob('n1'));
  u.warte(51);
  const k2 = u.dienst.korrigieren(id, { ende: ende - 5 * MINUTE });
  assert.deepStrictEqual([k2.ende_quelle, k2.geprueft, job(u, id).geprueft], ['manuell', 1, 1]);
  u.stop();
});
