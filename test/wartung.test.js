// Wartungsprogramm (0.8.0): Rechnung (Stunden, Tage, fällig/bald, Schätzung), Dienst (Puffer, Einträge, Programm,
// Stunden vor HEX-FARM), Seite /wartung (keine Codes, Gruppen, Karten, escapt), Routen, Abzeichen und Kapsel
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { EventEmitter } = require('events');
const { testDb, stillesLog } = require('./helfer/testDb');
const { einstellungSetzen } = require('../src/db');
const programm = require('../src/wartung/programm');
const wartungDienst = require('../src/wartung');
const { seiteWartung, seiteBuch } = require('../src/web/seiten/wartung');
const { wartungAnzahl } = require('../src/web/abzeichen');
const { kapselnHtml } = require('../src/web/kachel');
const kachelDaten = require('../src/web/kachelDaten');
const { SseHub } = require('../src/web/sse');
const { starten } = require('./helfer/server');

const H = 3600000;
const TAG = 24 * H;
const JETZT = Date.UTC(2026, 10, 5, 11); // 05.11.2026 12:00 in Berlin
const BOESE = '"><img src=x onerror=alert(1)>';
const CODE = '0501_0400_0003_0002';

const aufgabe = (id, name, h, t, extra = {}) => ({
  id, name, modelle: '', intervall_h: h, intervall_t: t, verschleiss: 0, anleitung: null, aktiv: 1, sortierung: id, ...extra,
});
// je Tag von „ab" bis „bis" (Tage vor JETZT) ein Druck von stundenJeTag Stunden, ab 06:00 UTC
function taeglich(ab, bis, stundenJeTag) {
  const liste = [];
  for (let t = ab; t > bis; t -= 1) liste.push({ von: JETZT - t * TAG + 6 * H, bis: JETZT - t * TAG + (6 + stundenJeTag) * H });
  return liste;
}
const rechne = (eingabe) => programm.berechnen({ start: JETZT - 30 * TAG, jetzt: JETZT, ...eingabe });
const p2s = { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', stunden_vorher: 0 };

class FakeManager extends EventEmitter {
  constructor(liste) { super(); this.l = liste; }
  liste() { return this.l; }
  eintrag(id) { return this.l.find((e) => e.drucker.id === id) || null; }
  statusSeit() { return null; }
}
const eintrag = (d, fehler = [], online = true) => ({ drucker: d, zustand: { online, status: online ? 'druckt' : 'offline', fehler } });
const abschnitte = (html) => [...html.matchAll(/<section class="abschnitt(?: [^"]*)?" id="([^"]+)"/g)].map((m) => m[1]);
const teil = (html, id) => html.slice(html.indexOf(`id="${id}"`), html.indexOf('</section>', html.indexOf(`id="${id}"`)));
const karte = (html, id) => html.slice(html.indexOf(`<article class="w-karte" id="w-${id}">`), html.indexOf('</article>', html.indexOf(`id="w-${id}"`)));

// ---- Rechnung ----

test('Stunden: offene Intervalle zählen bis jetzt, nichts aus der Zukunft, nur der Teil ab dem Beginn', () => {
  const iv = [
    { von: JETZT - 30 * H, bis: JETZT - 20 * H }, // 10 h
    { von: JETZT - 2 * H, bis: null }, // läuft: 2 h bis jetzt
    { von: JETZT - H, bis: JETZT + H }, // endet „nach jetzt": 1 h
    { von: JETZT + H, bis: null }, // beginnt nach jetzt: nichts
  ];
  assert.strictEqual(programm.stundenZwischen(iv, -Infinity, JETZT), 13);
  assert.strictEqual(programm.stundenZwischen(iv, JETZT - 25 * H, JETZT), 8, 'ab der Mitte des ersten Drucks');
  assert.strictEqual(programm.stundenZwischen([], 0, JETZT), 0);
});

test('Ab wann gezählt wird: Programmstart, letzte Wartung, Verschleißteil ab neu samt Stunden vor HEX-FARM', () => {
  const iv = taeglich(40, 0, 10); // 40 Tage je 10 h, Live seit 40 Tagen
  const aufgaben = [aufgabe(1, 'Riemen prüfen', 150, 30), aufgabe(2, 'Riemen tauschen', 3000, null, { verschleiss: 1 })];
  const [s] = rechne({
    drucker: [{ ...p2s, stunden_vorher: 500 }], aufgaben, intervalle: new Map([['p2s-1', iv]]),
    liveSeit: new Map([['p2s-1', iv[0].von]]), letzte: new Map([['p2s-1|1', { id: 9, zeit: JETZT - 5 * TAG }]]),
  });
  assert.strictEqual(s.liveH, 400);
  assert.strictEqual(s.gesamtH, 900, 'mit den Stunden vor HEX-FARM');
  assert.strictEqual(s.proTagH, 10, 'Schnitt der letzten 14 Tage');
  const [riemen, tausch] = s.aufgaben;
  assert.deepStrictEqual([riemen.art, riemen.seitH, Math.round(riemen.seitT)], ['erledigt', 50, 5]);
  assert.deepStrictEqual([tausch.art, tausch.seitH], ['neu', 900]);
  // ohne Eintrag: ab Programmstart (30 Tage) – 300 h, die Tage frühestens ab den ersten Live-Daten
  const [ohne] = rechne({ drucker: [p2s], aufgaben, intervalle: new Map([['p2s-1', iv]]), liveSeit: new Map([['p2s-1', iv[0].von]]) });
  assert.deepStrictEqual([ohne.aufgaben[0].art, ohne.aufgaben[0].seitH, Math.round(ohne.aufgaben[0].seitT)], ['start', 300, 30]);
  const jung = JETZT - 3 * TAG; // erst nach dem Programmstart dazugekommen
  const [neu] = rechne({ drucker: [p2s], aufgaben, intervalle: new Map([['p2s-1', taeglich(3, 0, 10)]]), liveSeit: new Map([['p2s-1', jung]]) });
  assert.deepStrictEqual([neu.aufgaben[0].art, Math.round(neu.aufgaben[0].seitT)], ['live', 3], 'Tage ab den ersten Live-Daten, nicht ab Programmstart');
  assert.strictEqual(neu.proTagH, 10, 'Schnitt nur über die Tage mit Live-Daten');
});

test('Zustand: ok → bald (90 % oder in ≤ 3 Tagen) → fällig; Termin nach Schnitt bzw. Kalender, der frühere zählt', () => {
  const lauf = (stundenSeit, tage, intervall = [150, 30]) => {
    const iv = [{ von: JETZT - tage * TAG, bis: JETZT - tage * TAG + stundenSeit * H }];
    const [s] = programm.berechnen({
      drucker: [p2s], aufgaben: [aufgabe(1, 'Riemen prüfen', ...intervall)], intervalle: new Map([['p2s-1', iv]]),
      liveSeit: new Map([['p2s-1', JETZT - 100 * TAG]]), start: JETZT - tage * TAG, jetzt: JETZT,
    });
    return s.aufgaben[0];
  };
  assert.strictEqual(lauf(50, 10).zustand, 'ok');
  assert.strictEqual(lauf(136, 10).zustand, 'bald', '≥ 90 % der Stunden');
  assert.strictEqual(lauf(150, 10).zustand, 'faellig');
  const tage = lauf(10, 31);
  assert.deepStrictEqual([tage.zustand, tage.nach], ['faellig', 'tage'], 'nach 30 Tagen fällig, auch mit wenig Stunden');
  const kalender = lauf(1, 28);
  assert.strictEqual(kalender.zustand, 'bald', 'in 2 Tagen nach dem Kalender');
  assert.strictEqual(kalender.faelligUm, JETZT + 2 * TAG);
  // Schätzung nach dem Schnitt der letzten 14 Tage: 140 h → 10 h/Tag, 60 h fehlen → in 6 Tagen
  const schnitt = lauf(140, 14, [200, null]);
  assert.deepStrictEqual([schnitt.zustand, schnitt.faelligUm, schnitt.restH], ['ok', JETZT + 6 * TAG, 60]);
});

test('Tage zählen nur, wenn der Drucker gedruckt hat; ohne Live-Daten zählt der Kalender, Stunden-Aufgaben „ohne"', () => {
  const aufgaben = [aufgabe(1, 'Achsen ölen', 300, 60), aufgabe(2, 'Düse prüfen', 150, null)];
  // seit dem Programmstart vor 90 Tagen nichts gedruckt (abgeschaltet)
  const [ruht] = programm.berechnen({
    drucker: [p2s], aufgaben, intervalle: new Map([['p2s-1', [{ von: JETZT - 200 * TAG, bis: JETZT - 199 * TAG }]]]),
    liveSeit: new Map([['p2s-1', JETZT - 200 * TAG]]), start: JETZT - 90 * TAG, jetzt: JETZT,
  });
  assert.deepStrictEqual(ruht.aufgaben.map((a) => [a.zustand, a.anteil, a.faelligUm, a.ruht]), [['ok', 0, null, true], ['ok', 0, null, false]]);
  assert.strictEqual(ruht.faellig, 0);
  // eine Aufgabe nur nach Tagen ruht ganz: keine Tage, die nach „überfällig" aussehen (Seite: „–")
  const [nurTage] = programm.berechnen({
    drucker: [p2s], aufgaben: [aufgabe(3, 'Alle 10 Tage', null, 10)], intervalle: new Map([['p2s-1', []]]),
    liveSeit: new Map([['p2s-1', JETZT - 200 * TAG]]), start: JETZT - 90 * TAG, jetzt: JETZT,
  });
  assert.deepStrictEqual(['zustand', 'nach', 'ruht', 'restT'].map((k) => nurTage.aufgaben[0][k]), ['ok', 'tage', true, null]);
  // ohne Live-Daten, aber schon lange bekannt (Zeilen „manuell"/„offline"): nur der Kalender
  const lange = new Map([['p2s-1', { live: null, erster: JETZT - 200 * TAG }]]);
  const [ohne] = programm.berechnen({ drucker: [p2s], aufgaben, beginn: lange, start: JETZT - 90 * TAG, jetzt: JETZT });
  assert.ok(ohne.ohneLive);
  assert.deepStrictEqual(ohne.aufgaben.map((a) => [a.zustand, a.art]), [['faellig', 'start'], ['ohne', 'start']]);
  assert.strictEqual(ohne.proTagH, null);
  // erst nach dem Programmstart dazugekommen (erste Zeile vor einer Minute) oder noch ganz ohne Zeile: nicht gleich fällig
  for (const erster of [JETZT - 60000, null]) {
    const [neu] = programm.berechnen({
      drucker: [p2s], aufgaben, beginn: new Map([['p2s-1', { live: null, erster }]]), start: JETZT - 90 * TAG, jetzt: JETZT,
    });
    assert.deepStrictEqual(neu.aufgaben.map((a) => [a.zustand, a.art]), [['ok', 'live'], ['ohne', 'live']], String(erster));
    assert.strictEqual(neu.aufgaben[0].faelligUm, (erster ?? JETZT) + 60 * TAG);
  }
});

test('Zähler und Datum gehören zusammen; Stunden vor HEX-FARM öffnen den Kalender nicht', () => {
  // 124 h von 150 (83 %) und 25 von 30 Tagen (83 %) bei 9 h am Tag: nach Stunden in 3 Tagen, nach dem Kalender in 5
  const iv = [{ von: JETZT - 14 * TAG, bis: JETZT - 14 * TAG + 124 * H }];
  const [s] = programm.berechnen({
    drucker: [p2s], aufgaben: [aufgabe(1, 'Riemen prüfen', 150, 30)], intervalle: new Map([['p2s-1', iv]]),
    liveSeit: new Map([['p2s-1', JETZT - 100 * TAG]]), start: JETZT - 25 * TAG, jetzt: JETZT,
  });
  const a = s.aufgaben[0];
  assert.strictEqual(a.nach, 'stunden', 'der Termin nach Stunden kommt zuerst – also zählt die Seite Stunden');
  assert.ok(a.faelligUm < JETZT + 4 * TAG && a.faelligUm > JETZT + 2 * TAG);
  // fällig: das Intervall, das weiter ist
  const [f] = programm.berechnen({
    drucker: [p2s], aufgaben: [aufgabe(1, 'Riemen prüfen', 150, 30)], intervalle: new Map([['p2s-1', iv]]),
    liveSeit: new Map([['p2s-1', JETZT - 100 * TAG]]), start: JETZT - 40 * TAG, jetzt: JETZT,
  });
  assert.deepStrictEqual([f.aufgaben[0].zustand, f.aufgaben[0].nach], ['faellig', 'tage']);
  // Verschleißteil mit Tagen: 500 h vor HEX-FARM, live seit 400 Tagen, nie gedruckt → ruht, nicht fällig
  const [v] = programm.berechnen({
    drucker: [{ ...p2s, stunden_vorher: 500 }], aufgaben: [aufgabe(7, 'Riemen tauschen', 3000, 365, { verschleiss: 1 })],
    intervalle: new Map([['p2s-1', []]]), liveSeit: new Map([['p2s-1', JETZT - 400 * TAG]]), start: JETZT - 90 * TAG, jetzt: JETZT,
  });
  assert.deepStrictEqual(['zustand', 'ruht', 'seitH'].map((k) => v.aufgaben[0][k]), ['ok', true, 500]);
});

test('Modelle und aktiv: Aufgaben nur für passende Modelle (groß/klein egal), ausgeschaltete fallen weg; Schätzung höchstens 10 Jahre', () => {
  const aufgaben = [aufgabe(1, 'Nur A1', 100, null, { modelle: 'a1, ENDER5MAX' }), aufgabe(2, 'Aus', 100, null, { aktiv: 0 }), aufgabe(3, 'Alle', 100000, null)];
  const iv = [{ von: JETZT - 13 * TAG, bis: JETZT - 13 * TAG + 60000 }]; // eine Minute in 14 Tagen
  const [p, a] = rechne({
    drucker: [p2s, { id: 'a1-1', name: 'A1', modell: 'A1' }], aufgaben, intervalle: new Map([['p2s-1', iv]]),
    liveSeit: new Map([['p2s-1', JETZT - 13 * TAG], ['a1-1', JETZT - 13 * TAG]]),
  });
  assert.deepStrictEqual(p.aufgaben.map((s) => s.aufgabe.name), ['Alle']);
  assert.deepStrictEqual(a.aufgaben.map((s) => s.aufgabe.name), ['Nur A1', 'Alle']);
  assert.strictEqual(p.aufgaben[0].faelligUm, null, 'Millionen Tage voraus schätzt HEX-FARM nicht');
  assert.strictEqual(p.naechste, null);
});

// ---- Dienst ----

function dienstMit({ jetzt = JETZT, start = JETZT - 30 * TAG } = {}) {
  const db = testDb();
  einstellungSetzen(db, 'wartung_start', start);
  const uhr = { jetzt };
  const warnungen = [];
  const w = wartungDienst.erstellen({ db, uhr: () => uhr.jetzt, log: { ...stillesLog, warn: (t) => warnungen.push(t) } });
  const iv = db.prepare('INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES (?, ?, ?, ?)');
  return { db, w, uhr, iv, warnungen };
}

test('Migration: acht Startaufgaben auf 150/300/600 h, Verschleißteile, Programmstart, stunden_vorher 0', () => {
  const db = testDb();
  const a = db.prepare('SELECT name, intervall_h, intervall_t, verschleiss FROM wartung_aufgabe ORDER BY sortierung').all();
  assert.strictEqual(a.length, 9, "acht mit Intervall, dazu „Sonstiges“ (nur Verlauf)");
  assert.deepStrictEqual(a.map((x) => x.intervall_h), [150, 150, 300, 600, 600, 600, 1200, 3000, null]);
  assert.ok(a.every((x) => [150, 300, 600].some((n) => x.intervall_h % n === 0)), 'Intervalle fallen zusammen');
  assert.deepStrictEqual(a.filter((x) => x.verschleiss).map((x) => x.name), ['Düse tauschen', 'Riemen tauschen']);
  const start = Number(db.prepare("SELECT wert FROM einstellung WHERE schluessel = 'wartung_start'").get().wert);
  assert.ok(Math.abs(start - Date.now()) < 60000, 'Programmstart = Zeitpunkt der Migration');
  assert.deepStrictEqual(db.prepare('SELECT DISTINCT stunden_vorher FROM drucker').all(), [{ stunden_vorher: 0 }]);
});

test('Dienst: 60 s gepuffert, nach jedem Eintrag neu; erledigt prüft Drucker, Aufgabe und Datum', () => {
  const { db, w, uhr, iv } = dienstMit();
  iv.run('p2s-1', 'druckt', JETZT - 20 * TAG, JETZT - 10 * TAG); // 240 h
  const s1 = w.stand();
  assert.strictEqual(w.stand(), s1, 'gepuffert');
  uhr.jetzt += 59000;
  assert.strictEqual(w.stand(), s1);
  uhr.jetzt += 2000;
  assert.notStrictEqual(w.stand(), s1, 'nach 60 s neu');
  const zurueck = w.stand(JETZT); // die Uhr springt zurück → neu, danach wieder gepuffert
  assert.strictEqual(zurueck.zeit, JETZT);
  assert.strictEqual(w.stand(JETZT + 1000), zurueck);
  const riemen = db.prepare("SELECT id FROM wartung_aufgabe WHERE name = 'Riemen prüfen'").get().id;
  assert.deepStrictEqual(w.faelligJe('p2s-1').map((s) => s.aufgabe.name), ['Riemen prüfen', 'Düse prüfen']);
  const r = w.erledigt({ druckerId: 'p2s-1', aufgabeId: riemen });
  assert.deepStrictEqual([r.drucker, r.aufgabe, r.zeit], ['P2S-1', 'Riemen prüfen', uhr.jetzt]);
  assert.deepStrictEqual(w.faelligJe('p2s-1').map((s) => s.aufgabe.name), ['Düse prüfen'], 'sofort neu gerechnet');
  assert.throws(() => w.erledigt({ druckerId: 'gibt-es-nicht', aufgabeId: riemen }), /Unbekannter Drucker/);
  assert.throws(() => w.erledigt({ druckerId: 'p2s-1', aufgabeId: '999' }), /Unbekannte Aufgabe/);
  assert.throws(() => w.erledigt({ druckerId: 'p2s-1', aufgabeId: 'x' }), /Unbekannte Aufgabe/);
  assert.throws(() => w.erledigt({ druckerId: 'p2s-1', aufgabeId: riemen, zeit: uhr.jetzt + 10 * 60000 }), /Zukunft/);
  assert.throws(() => w.erledigt({ druckerId: 'p2s-1', aufgabeId: riemen, zeit: Date.UTC(2010, 0, 1) }), /Datum stimmt nicht/);
  // nachgetragen: zählt ab dem Tag der Wartung
  w.erledigt({ druckerId: 'p2s-1', aufgabeId: riemen, zeit: JETZT - 15 * TAG });
  const zeile = w.stand().je.get('p2s-1').aufgaben.find((s) => s.aufgabe.id === riemen);
  assert.strictEqual(zeile.letzte.zeit, uhr.jetzt, 'der jüngste Eintrag zählt, nicht der zuletzt eingetragene');
});

test('Dienst: alle fälligen auf einmal, zurücknehmen, Verlauf; Programm bearbeiten; Stunden vor HEX-FARM', () => {
  const { db, w, iv } = dienstMit();
  iv.run('p2s-1', 'druckt', JETZT - 25 * TAG, JETZT - 5 * TAG); // 480 h → 150er und 300er fällig
  const r = w.alleFaelligen('p2s-1');
  assert.deepStrictEqual(r, { drucker: 'P2S-1', namen: ['Riemen prüfen', 'Düse prüfen', 'Achsen X/Y reinigen und ölen'] });
  assert.deepStrictEqual(w.faelligJe('p2s-1'), []);
  assert.deepStrictEqual(w.alleFaelligen('p2s-1').namen, [], 'zweimal: nichts mehr');
  const verlauf = w.verlauf('p2s-1', 5);
  assert.strictEqual(verlauf.length, 3);
  const z = w.zuruecknehmen(verlauf[0].id);
  assert.deepStrictEqual([z.drucker, z.drucker_id], ['P2S-1', 'p2s-1']);
  assert.strictEqual(w.faelligJe('p2s-1').length, 1, 'wieder fällig');
  assert.strictEqual(w.zuruecknehmen(verlauf[0].id), null, 'schon weg');
  assert.strictEqual(w.zuruecknehmen('1; DROP TABLE x'), null);

  // Programm: Fehler mit Satz, neue Aufgabe hinten, Modelle groß und ohne Doppel
  assert.throws(() => w.aufgabeSpeichern({ name: '', intervall_h: '5' }), /Name der Aufgabe/);
  // beide Intervalle leer: nur Verlauf (Reparaturen) – kein Fehler mehr
  const hotend = w.aufgabeSpeichern({ name: 'Hotend getauscht', aktiv: '1' });
  assert.deepStrictEqual([hotend.intervall_h, hotend.intervall_t, hotend.aktiv, hotend.sortierung], [null, null, 1, 1010]);
  assert.throws(() => w.aufgabeSpeichern({ name: 'X', intervall_h: '1,5' }), /Druckstunden: ganze Zahl/);
  assert.throws(() => w.aufgabeSpeichern({ name: 'X', intervall_t: '0' }), /Tage: ganze Zahl/);
  assert.throws(() => w.aufgabeSpeichern({ name: 'X', intervall_h: '5', modelle: 'P2S; DROP' }), /Modelle/);
  assert.throws(() => w.aufgabeSpeichern({ id: '999', name: 'X', intervall_h: '5' }), /Unbekannte Aufgabe/);
  const neu = w.aufgabeSpeichern({ name: '  Bauplatte   tauschen ', modelle: 'p2s, A1,p2s', intervall_h: '2000', verschleiss: '1', aktiv: '1' });
  assert.deepStrictEqual([neu.name, neu.modelle, neu.intervall_h, neu.intervall_t, neu.verschleiss, neu.aktiv, neu.sortierung],
    ['Bauplatte tauschen', 'P2S,A1', 2000, null, 1, 1, 1020]);
  const aus = w.aufgabeSpeichern({ id: String(neu.id), name: 'Bauplatte tauschen', intervall_h: '1800' }); // ohne Häkchen: aus
  assert.deepStrictEqual([aus.intervall_h, aus.aktiv, aus.verschleiss], [1800, 0, 0]);
  assert.ok(!w.stand().je.get('p2s-1').aufgaben.some((s) => s.aufgabe.id === neu.id), 'ausgeschaltet zählt nicht');

  // Druckstunden laut Display: HEX-FARM zieht seine 480 gezählten Stunden ab – nichts doppelt; zählt bei Verschleißteilen
  assert.deepStrictEqual(w.stundenLautDisplay('p2s-1', '1.234,5'),
    { drucker: 'P2S-1', stunden: 1234.5, vorher: 754.5, gezaehlt: 480, weniger: false });
  const s = w.stand().je.get('p2s-1');
  assert.deepStrictEqual([s.gesamtH, s.vorherH, s.liveH], [1234.5, 754.5, 480], 'gesamt = was das Display zeigt');
  assert.strictEqual(s.aufgaben.find((a) => a.aufgabe.name === 'Riemen tauschen').seitH, 1234.5);
  // das Display zeigt weniger, als HEX-FARM gezählt hat → nichts davor, Hinweis
  assert.deepStrictEqual(w.stundenLautDisplay('p2s-1', '300'), { drucker: 'P2S-1', stunden: 300, vorher: 0, gezaehlt: 480, weniger: true });
  assert.strictEqual(w.stundenLautDisplay('p2s-1', '').vorher, 0, 'leer = nichts davor');
  assert.throws(() => w.stundenLautDisplay('p2s-1', '-5'), /Druckstunden laut Display/);
  assert.throws(() => w.stundenLautDisplay('p2s-1', 'viel'), /Druckstunden laut Display/);
  assert.throws(() => w.stundenLautDisplay('nein', '5'), /Unbekannter Drucker/);
  assert.strictEqual(db.prepare("SELECT stunden_vorher FROM drucker WHERE id = 'p2s-1'").get().stunden_vorher, 0);
});

test('Runde durch die Farm: eine Aufgabe an allen Druckern, an denen sie fällig ist – Seite bündelt, ein Knopf für alle', () => {
  const { w, iv, db } = dienstMit({ start: JETZT - 25 * TAG }); // der Ender (nur Kalender) ist noch nicht fällig
  iv.run('p2s-1', 'druckt', JETZT - 25 * TAG, JETZT - 5 * TAG); // 480 h
  iv.run('a1-1', 'druckt', JETZT - 20 * TAG, JETZT - 20 * TAG + 200 * H); // 200 h: nur die 150er
  const riemen = db.prepare("SELECT id FROM wartung_aufgabe WHERE name = 'Riemen prüfen'").get().id;
  const achsen = db.prepare("SELECT id FROM wartung_aufgabe WHERE name = 'Achsen X/Y reinigen und ölen'").get().id;
  const drucker = Object.fromEntries(db.prepare('SELECT * FROM drucker').all().map((d) => [d.id, d]));
  const manager = new FakeManager([eintrag(drucker['p2s-1']), eintrag(drucker['a1-1']), eintrag(drucker['e5m-1'])]);
  const f = teil(seiteWartung({ db, manager, dienste: { wartung: w } }, { jetzt: JETZT }), 'faellig');
  assert.ok(f.includes(`<input type="hidden" name="ueberall" value="1"><input type="hidden" name="aufgabe" value="${riemen}">`
    + '<button class="klein haupt" type="submit" aria-label="Riemen prüfen an allen 2 Druckern erledigt">'));
  assert.match(f, /<b class="w-gruppe-name">Riemen prüfen<\/b><span class="klein">2 Drucker · alle 150 h oder 30 Tage<\/span>/);
  assert.match(f, /<b class="w-gruppe-name">Achsen X\/Y reinigen und ölen<\/b><span class="klein">1 Drucker ·/);
  assert.deepStrictEqual(w.aufgabeUeberall(String(riemen)), { aufgabe: 'Riemen prüfen', drucker: ['A1 PrintFlow', 'P2S-1'] }, 'in der Reihenfolge der Drucker');
  assert.deepStrictEqual(w.aufgabeUeberall(riemen), { aufgabe: 'Riemen prüfen', drucker: [] }, 'zweimal: nirgends mehr');
  assert.deepStrictEqual(w.faelligJe('p2s-1').map((s) => s.aufgabe.id), [2, achsen], 'die anderen bleiben fällig');
  assert.throws(() => w.aufgabeUeberall('999'), /Unbekannte Aufgabe/);
});

test('Dienst: Fehler beim Rechnen → leerer Stand, höchstens eine Warnung je Minute; fehlender Programmstart wird gesetzt', () => {
  const { db, w, uhr, warnungen } = dienstMit();
  db.prepare("DELETE FROM einstellung WHERE schluessel = 'wartung_start'").run();
  w.stand();
  assert.strictEqual(Number(db.prepare("SELECT wert FROM einstellung WHERE schluessel = 'wartung_start'").get().wert), JETZT);
  w.leeren();
  db.exec('DROP TABLE wartung_erledigt');
  const s = w.stand();
  assert.ok(s.fehler && s.liste.length === 0);
  assert.deepStrictEqual(w.faelligJe('p2s-1'), []);
  uhr.jetzt += 61000;
  w.stand();
  uhr.jetzt += 1000;
  w.leeren();
  w.stand();
  assert.strictEqual(warnungen.length, 2, 'je Minute eine');
  // auch wenn öfter gerechnet wird (Seite lädt alle 10 s neu): weiter eine je Minute, nicht nur die erste
  for (let i = 0; i < 18; i += 1) {
    uhr.jetzt += 10000;
    w.leeren();
    w.stand();
  }
  assert.strictEqual(warnungen.length, 5, '3 Minuten → 3 weitere');
});

test('Datenbank-Rechnung: dieselben Stunden wie die Vergleichsrechnung – auch angeschnittene, laufende und künftige Drucke', () => {
  const { db, w, iv } = dienstMit();
  // fester Zufall: je Drucker 399 Intervalle ab vor 60 Tagen, Druck und Pause im Wechsel; der letzte Druck läuft
  // noch (offen bis jetzt, über das Schnitt-Fenster und eine Wartung hinweg)
  let x = 7;
  const zufall = () => { x = (x * 48271) % 2147483647; return x / 2147483647; };
  const vergleich = new Map();
  for (const id of ['p2s-1', 'a1-1']) {
    let t = JETZT - 60 * TAG;
    const liste = [];
    for (let i = 0; i < 399; i += 1) {
      const dauer = Math.round((0.2 + zufall() * 5) * H);
      const status = i % 2 ? 'bereit' : 'druckt';
      const offen = i === 398;
      iv.run(id, status, t, offen ? null : t + dauer);
      if (status === 'druckt') liste.push({ von: t, bis: offen ? null : t + dauer });
      t += dauer;
    }
    iv.run(id, 'druckt', JETZT + H, null); // aus der Zukunft (Uhr) – zählt nicht
    vergleich.set(id, liste);
  }
  // Wartungen mitten in einem Druck: der angeschnittene Teil zählt
  const p2sDruck = vergleich.get('p2s-1')[37];
  w.erledigt({ druckerId: 'p2s-1', aufgabeId: 1, zeit: Math.round((p2sDruck.von + p2sDruck.bis) / 2) });
  w.erledigt({ druckerId: 'a1-1', aufgabeId: 3, zeit: JETZT - 3 * TAG });
  const s = w.stand();
  const erwartet = programm.ausIntervallen(vergleich, JETZT);
  for (const id of ['p2s-1', 'a1-1']) {
    const d = s.je.get(id);
    assert.ok(Math.abs(d.liveH - erwartet.gesamt(id)) < 1e-9, `${id} gesamt`);
    for (const a of d.aufgaben) {
      assert.ok(Math.abs(a.seitH - (a.art === 'neu' ? erwartet.gesamt(id) : erwartet.seit(id, a.ab))) < 1e-9, `${id} ${a.aufgabe.name}`);
    }
    assert.ok(Math.abs(d.proTagH - erwartet.seit(id, JETZT - 14 * TAG) / 14) < 1e-9, `${id} Schnitt`);
  }
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM status_intervall').get().n, 800);
});

test('Datenbank-Rechnung geht über den Teilindex der Druckzeiten – nie über den ganzen Statusverlauf', () => {
  const db = testDb();
  const plan = (sql, werte) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(werte).map((z) => z.detail).join(' | ');
  const werte = { jetzt: JETZT, id: 'p2s-1', ab: JETZT - TAG };
  assert.match(plan(wartungDienst.SQL.gesamt, { jetzt: JETZT }), /USING COVERING INDEX status_intervall_druckt/);
  assert.match(plan(wartungDienst.SQL.abVon, werte), /SEARCH status_intervall USING COVERING INDEX status_intervall_druckt \(drucker_id=\? AND von>\? AND von<\?\)/);
  assert.match(plan(wartungDienst.SQL.davor, { id: 'p2s-1', ab: JETZT }), /SEARCH status_intervall USING COVERING INDEX status_intervall_druckt \(drucker_id=\? AND von<\?\)/);
  assert.match(plan(wartungDienst.SQL.erster, 'p2s-1'), /status_intervall_drucker/);
});

test('Zahlen wie getippt: Tausenderpunkt, Komma, Punkt mit ein, zwei Stellen; Unsinn wird abgelehnt', () => {
  const { zahlLesen } = wartungDienst;
  const faelle = [['2500', 2500], ['2.500', 2500], ['1.234,5', 1234.5], ['1000,5', 1000.5], ['12.5', 12.5], ['12.25', 12.25],
    [' 3 000 ', 3000], ['', null], ['  ', null]];
  for (const [text, zahl] of faelle) assert.strictEqual(zahlLesen(text), zahl, JSON.stringify(text));
  for (const text of ['1.2345', '2,5,5', '-5', 'viel', '1.23.4', '1,234.5']) assert.ok(Number.isNaN(zahlLesen(text)), text);
  const { w } = dienstMit();
  assert.strictEqual(w.stundenLautDisplay('p2s-1', '2.500').vorher, 2500);
  assert.strictEqual(w.stundenLautDisplay('p2s-1', '1.234,56').vorher, 1234.6);
  assert.throws(() => w.stundenLautDisplay('p2s-1', '200.000'), /Zahl von 0 bis 100000/);
});

test('Migration auf einer Datenbank mit Druckern: stunden_vorher 0 für alle, Teilindex und Programmstart da', () => {
  const Database = require('better-sqlite3');
  const fs = require('fs');
  const ordner = path.join(__dirname, '..', 'src', 'db', 'migrations');
  const d = new Database(':memory:');
  for (const f of fs.readdirSync(ordner).filter((n) => /^00\d_.+\.sql$/.test(n)).sort()) {
    d.exec(fs.readFileSync(path.join(ordner, f), 'utf8'));
  }
  d.pragma('user_version = 9');
  d.prepare("INSERT INTO drucker (id, name, modell, adapter) VALUES ('alt-1', 'Alt', 'P2S', 'bambu')").run();
  require('../src/db').migrieren(d);
  assert.ok(d.pragma('user_version', { simple: true }) >= 10, 'bis zur neuesten Migration');
  assert.deepStrictEqual(d.prepare('SELECT id, stunden_vorher FROM drucker').all(), [{ id: 'alt-1', stunden_vorher: 0 }]);
  assert.ok(d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'status_intervall_druckt'").get());
  assert.ok(d.prepare("SELECT wert FROM einstellung WHERE schluessel = 'wartung_start'").get());
  assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM wartung_aufgabe').get().n, 9);
});

// ---- Seite ----

// Programmstart vor 20 Tagen: der Ender (ohne Live-Daten, nur Kalender) ist noch nicht fällig
function seitenUmgebung() {
  const u = dienstMit({ start: JETZT - 20 * TAG });
  u.db.prepare("UPDATE drucker SET name = ? WHERE id = 'a1-1'").run(`A1 ${BOESE}`);
  u.iv.run('p2s-1', 'druckt', JETZT - 25 * TAG, JETZT - 5 * TAG); // 480 h: drei fällig
  u.iv.run('a1-1', 'druckt', JETZT - 10 * TAG, JETZT - 10 * TAG + 140 * H); // 140 h: 150er bald (≥ 90 %)
  const drucker = Object.fromEntries(u.db.prepare('SELECT * FROM drucker').all().map((d) => [d.id, d]));
  const meldungen = [{ code: CODE, art: 'wartung', text: 'Führungsstangen schmieren', stufe: 'info' },
    { code: '0500_0200_0002_0001', art: 'hinweis', text: 'WLAN schwach', stufe: 'info' },
    { code: '0500_0600_0002_0070', art: 'intern', text: '', stufe: 'info' }];
  const manager = new FakeManager([eintrag(drucker['p2s-1'], meldungen), eintrag(drucker['a1-1']), eintrag(drucker['e5m-1'])]);
  return { ...u, manager, ctx: { db: u.db, manager, dienste: { wartung: u.w } } };
}

test('Seite: Streifen, „Jetzt fällig" je Aufgabe samt Meldung des Druckers – ohne Codes, „Bald fällig", Karten, Programm', () => {
  const { ctx } = seitenUmgebung();
  const html = seiteWartung(ctx, { jetzt: JETZT });
  assert.deepStrictEqual(abschnitte(html), ['faellig', 'bald', 'stand', 'programm']);
  for (const code of [CODE, '0500_0200_0002_0001', '0500_0600_0002_0070', '0501', '_0400_']) assert.ok(!html.includes(code), `kein Code ${code}`);
  assert.ok(!html.includes('WLAN schwach'), 'Systemhinweise stehen auf der Drucker-Seite');
  assert.ok(html.includes('<div class="sk-unter">Wartungsprogramm nach Druckstunden – was fällig ist und was bald kommt</div>'));
  // Streifen: 3 Aufgaben + 1 Meldung fällig, 2 bald (A1: Riemen und Düse prüfen), nur der Ender in Ordnung (A1 hat „bald“ – wie auf seiner Karte)
  assert.match(html, /<a class="zf-teil zf-warn" href="#faellig">[\s\S]*?<b>4<\/b> <span class="zf-text">fällig<\/span><\/a>/);
  assert.match(html, /<a class="zf-teil" href="#bald">[\s\S]*?<b>2<\/b> <span class="zf-text">bald fällig<\/span>/);
  assert.match(html, /<b>1<\/b> <span class="zf-text">Drucker in Ordnung<\/span>/);
  assert.match(html, /<b>620 h<\/b> <span class="zf-text">gedruckt \(alle Drucker\)<\/span>/);
  // Jetzt fällig: je Aufgabe eine Gruppe (Programm-Reihenfolge) mit Anleitung und je Drucker einem Knopf,
  // danach die Meldung des Druckers (Link zur Karte, kein Knopf – bestätigt wird am Drucker)
  const f = teil(html, 'faellig');
  assert.match(f, /<h2>Jetzt fällig <span class="anzahl ton-warn">4<\/span><\/h2>/);
  assert.deepStrictEqual([...f.matchAll(/<b class="w-gruppe-name">([^<]+)<\/b>/g)].map((m) => m[1]),
    ['Riemen prüfen', 'Düse prüfen', 'Achsen X/Y reinigen und ölen', 'Führungsstangen schmieren']);
  assert.ok(f.includes('<b class="w-gruppe-name">Riemen prüfen</b><span class="klein">1 Drucker · alle 150 h oder 30 Tage</span></div>'
    + '<p class="klein w-anleitung">Spannung prüfen, beide Riemen gleich straff.'));
  assert.ok(f.includes('<input type="hidden" name="drucker" value="p2s-1"><input type="hidden" name="aufgabe" value="1">'
    + '<button class="klein w-chip" type="submit" title="360 h seit Programmstart 16.10.2026 · alle 150 h oder 30 Tage" aria-label="Riemen prüfen an P2S-1 erledigt">'
    + '<span>P2S-1</span><span class="w-chip-wert">360 h</span>'));
  assert.ok(!f.includes('name="ueberall"'), '„Alle n erledigt" erst ab zwei Druckern');
  assert.ok(f.includes('<div class="w-gruppe w-meldet"><div class="w-gruppe-kopf"><b class="w-gruppe-name">Führungsstangen schmieren</b>'
    + '<span class="klein">meldet der Drucker selbst – nach der Wartung am Drucker bestätigen</span></div>'
    + '<div class="w-chips"><a class="w-chip" href="#w-p2s-1">P2S-1</a></div>'));
  assert.ok(!f.includes('A1'), 'A1 hat nichts Fälliges');
  // Bald fällig: je Aufgabe, je Drucker der Termin; escapt
  const b = teil(html, 'bald');
  const a1 = `A1 ${BOESE.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}`;
  assert.deepStrictEqual([...b.matchAll(/<b class="w-gruppe-name">([^<]+)<\/b>/g)].map((m) => m[1]), ['Riemen prüfen', 'Düse prüfen']);
  assert.ok(b.includes(`title="noch 10 h · 140 h seit den ersten Daten am 26.10.2026 · alle 150 h oder 30 Tage" aria-label="Riemen prüfen an ${a1} erledigt">`
    + `<span>${a1}</span><span class="w-chip-wert">morgen</span>`));
  assert.ok(!html.includes('<img src=x'));
  // Karten: Zahlen, Balken, Kapsel; Ender ohne Live-Daten
  const k = karte(html, 'p2s-1');
  assert.match(k, /<span class="pill ton-warn"[^>]*>[\s\S]*?<span>4 fällig<\/span><\/span>/);
  assert.match(k, /<div><b>480 h<\/b><span>gedruckt<\/span><\/div><div><b>15 h<\/b><span>am Tag \(Schnitt 14 Tage\)<\/span><\/div>/);
  assert.match(k, /<li class="w-a z-faellig"[^>]*><span class="w-a-name">Riemen prüfen<\/span><span class="w-a-wert">360 \/ 150 h<\/span><span class="w-a-balken"[^>]*><i style="width:100%"><\/i><\/span><span class="w-a-rest">fällig<\/span><\/li>/);
  assert.match(k, /<span class="w-a-name">Riemen tauschen<\/span><span class="w-a-wert">480 \/ 3.000 h<\/span><span class="w-a-balken" role="img" aria-label="16 % des Intervalls"><i style="width:16%"><\/i><\/span>/);
  assert.ok(k.includes('<p class="w-meldet-text">Der Drucker meldet selbst: Führungsstangen schmieren</p>'));
  assert.ok(k.includes('<input type="hidden" name="aufgabe" value="alle"><button class="klein haupt" type="submit" aria-label="Alle fälligen Wartungen an P2S-1 erledigt">'));
  assert.match(k, />3 fällige erledigt<\/button>/);
  assert.match(k, /<p class="w-naechste">Als Nächstes: <b>Z-Achse reinigen und fetten<\/b> · ca\. \d\d\.\d\d\.<\/p>/);
  assert.ok(!karte(html, 'a1-1').includes('fällige erledigt'), 'nur mit Fälligem');
  assert.ok(k.includes('<input type="date" name="datum" value="2026-11-05" max="2026-11-05" required>'));
  const ender = karte(html, 'e5m-1');
  assert.match(ender, /<div><b>–<\/b><span>gedruckt<\/span><\/div><div><b>–<\/b><span>am Tag/);
  assert.match(ender, /<li class="w-a z-ohne"[^>]*><span class="w-a-name">Düse prüfen<\/span><span class="w-a-wert">–<\/span>[\s\S]*?<span class="w-a-rest">ohne Live-Daten<\/span>/);
  assert.match(ender, /<span class="pill ton-ok"[^>]*>[\s\S]*?<span>in Ordnung<\/span>/);
  // Programm: alle acht, je eine zum Bearbeiten, „Neue Aufgabe"
  const p = teil(html, 'programm');
  assert.match(p, /<h2>Wartungsprogramm <span class="anzahl">9<\/span><\/h2>/);
  assert.strictEqual((p.match(/<details class="w-prog">/g) || []).length, 9);
  assert.ok(p.includes('<span class="klein">alle 150 h oder 30 Tage · alle Modelle</span>'));
  assert.ok(p.includes('<span class="klein">alle 3.000 h · alle Modelle · Verschleißteil</span>'));
  assert.ok(p.includes('Neue Aufgabe</summary><form method="post" action="/wartung/aufgabe" class="w-prog-form"><label class="ganz">'));
  // Abzeichen: dieselbe Zahl wie „Jetzt fällig"
  assert.match(html, /data-abzeichen="wartung"[^>]*><span class="vh">Wartung fällig: <\/span><b>4<\/b>/);
});

test('Seite: ohne Dienst nur die Meldungen der Drucker (ohne Codes); nichts fällig → leerer Zustand; Verlauf mit „Zurücknehmen"', () => {
  const { ctx, w, db } = seitenUmgebung();
  const ohne = seiteWartung({ manager: ctx.manager }, { jetzt: JETZT });
  assert.ok(ohne.includes('<div class="info">Das Wartungsprogramm ist nicht aktiv – hier steht nur, was die Drucker selbst melden.</div>'));
  assert.deepStrictEqual(abschnitte(ohne), ['faellig']);
  assert.ok(teil(ohne, 'faellig').includes('<b class="w-gruppe-name">Führungsstangen schmieren</b>') && !ohne.includes(CODE));
  assert.ok(seiteWartung({}, { jetzt: JETZT }).includes('Nichts fällig – alle Drucker sind gewartet.'));
  // alles erledigt → leer, kein „Bald"-Abschnitt mehr für P2S-1; Verlauf in der Karte
  w.alleFaelligen('p2s-1');
  const liste = ctx.manager.liste().map((e) => ({ ...e, zustand: { ...e.zustand, fehler: [] } }));
  const html = seiteWartung({ ...ctx, manager: new FakeManager(liste) }, { jetzt: JETZT });
  assert.ok(teil(html, 'faellig').includes('Nichts fällig – alle Drucker sind gewartet.'));
  const k = karte(html, 'p2s-1');
  assert.strictEqual((k.match(/<form method="post" action="\/wartung\/zuruecknehmen">/g) || []).length, 3);
  assert.match(k, /<li><span>05\.11\.2026 · Achsen X\/Y reinigen und ölen<\/span>/);
  // Druckstunden laut Display: vorher leer, danach mit dem heutigen Stand vorbelegt (zum Vergleich mit dem Display)
  assert.ok(k.includes('<form method="post" action="/wartung/stunden-display" class="w-form"><input type="hidden" name="drucker" value="p2s-1">'
    + '<label>Druckstunden laut Display<input name="stunden" value="" inputmode="decimal" placeholder="z. B. 1234"></label>'));
  w.stundenLautDisplay('p2s-1', '1.480,5');
  const mit = karte(seiteWartung(ctx, { jetzt: JETZT }), 'p2s-1');
  assert.match(mit, /<b>1\.481 h<\/b><span>gedruckt \(1\.000,5 h vor HEX-FARM\)<\/span>/);
  assert.ok(mit.includes('<input name="stunden" value="1481" inputmode="decimal" placeholder="z. B. 1234">'));
  // ein neuer Drucker seit der letzten Rechnung → einmal neu gerechnet
  db.prepare("INSERT INTO drucker (id, name, modell, adapter) VALUES ('neu-1', 'Neu', 'P2S', 'manuell')").run();
  const neu = seiteWartung({ ...ctx, manager: new FakeManager([...ctx.manager.liste(), eintrag({ id: 'neu-1', name: 'Neu', modell: 'P2S' })]) }, { jetzt: JETZT });
  assert.ok(karte(neu, 'neu-1').includes('<span class="w-a-name">Riemen prüfen</span>'));
});

// ---- Routen ----

async function mitApp(fn) {
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: stillesLog,
  });
  try {
    await new Promise((ok) => (app.server.listening ? ok() : app.server.once('listening', ok)));
    await fn(app, `http://127.0.0.1:${app.server.address().port}`);
  } finally {
    await app.stoppen();
  }
}
const post = (basis, pfad, felder) => fetch(`${basis}${pfad}`, {
  method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams(felder),
});
async function antwort(r) {
  assert.strictEqual(r.status, 302);
  const u = new URL(r.headers.get('location'), 'http://x');
  assert.strictEqual(u.pathname, '/wartung');
  return { m: u.searchParams.get('m'), f: u.searchParams.get('f') };
}

test('Routen: erledigt (heute = jetzt, früher = 12 Uhr, Zukunft abgelehnt), alle, zurücknehmen, Stunden vorher, Aufgabe; Karten frisch', async () => {
  await mitApp(async (app, basis) => {
    const { db } = app.ctx;
    const id = db.prepare('SELECT id FROM drucker ORDER BY sortierung, id LIMIT 1').get().id;
    const name = db.prepare('SELECT name FROM drucker WHERE id = ?').get(id).name;
    const riemen = String(db.prepare("SELECT id FROM wartung_aufgabe WHERE name = 'Riemen prüfen'").get().id);
    let frisch = 0;
    const aktualisieren = app.ctx.sse.aktualisieren.bind(app.ctx.sse);
    app.ctx.sse.aktualisieren = () => { frisch += 1; return aktualisieren(); };
    const heute = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
    const vor = Date.now();
    assert.deepStrictEqual(await antwort(await post(basis, '/wartung/erledigt', { drucker: id, aufgabe: riemen, datum: heute })),
      { m: `Eingetragen: Riemen prüfen an ${name}.`, f: null });
    const z1 = db.prepare('SELECT * FROM wartung_erledigt ORDER BY id DESC').get();
    assert.ok(z1.zeit >= vor && z1.zeit <= Date.now(), 'heute = jetzt');
    assert.deepStrictEqual(await antwort(await post(basis, '/wartung/erledigt', { drucker: id, aufgabe: riemen, datum: '2026-10-01' })),
      { m: `Eingetragen: Riemen prüfen an ${name} am 01.10.2026.`, f: null });
    assert.strictEqual(db.prepare('SELECT zeit FROM wartung_erledigt ORDER BY id DESC').get().zeit, Date.UTC(2026, 9, 1, 10), '12 Uhr Berlin (Sommerzeit)');
    assert.strictEqual((await antwort(await post(basis, '/wartung/erledigt', { drucker: id, aufgabe: riemen, datum: '2999-01-01' }))).f,
      'Das Datum liegt in der Zukunft.');
    assert.strictEqual((await antwort(await post(basis, '/wartung/erledigt', { drucker: id, aufgabe: riemen, datum: '2026-02-30' }))).f,
      'Das Datum stimmt nicht.');
    assert.strictEqual((await antwort(await post(basis, '/wartung/erledigt', { drucker: 'nein', aufgabe: riemen }))).f, 'Unbekannter Drucker.');
    assert.strictEqual((await antwort(await post(basis, '/wartung/erledigt', { drucker: id, aufgabe: 'alle' }))).m, `${name}: nichts mehr fällig.`);
    const letzte = String(db.prepare('SELECT id FROM wartung_erledigt ORDER BY id DESC').get().id);
    assert.strictEqual((await antwort(await post(basis, '/wartung/zuruecknehmen', { id: letzte }))).m, `Zurückgenommen: Riemen prüfen an ${name}.`);
    assert.strictEqual((await antwort(await post(basis, '/wartung/zuruecknehmen', { id: letzte }))).f, 'Diesen Eintrag gibt es nicht mehr.');
    // die Simulation hat erst Sekunden gedruckt: fast alles war vor HEX-FARM
    const display = (await antwort(await post(basis, '/wartung/stunden-display', { drucker: id, stunden: '1.250,5' }))).m;
    assert.ok(display.startsWith(`${name}: 1.250,5 h laut Display übernommen – davon 1.25`) && display.endsWith(' h vor HEX-FARM.'), display);
    assert.strictEqual((await antwort(await post(basis, '/wartung/stunden-display', { drucker: id, stunden: '' }))).m,
      `${name}: keine Druckstunden vor HEX-FARM – es zählt, was HEX-FARM selbst sieht.`);
    assert.strictEqual((await antwort(await post(basis, '/wartung/stunden-display', { drucker: id, stunden: 'x' }))).f,
      'Druckstunden laut Display: Zahl von 0 bis 100000.');
    assert.strictEqual((await antwort(await post(basis, '/wartung/aufgabe', { name: 'Bauplatte tauschen', intervall_h: '2000', aktiv: '1' }))).m,
      'Gespeichert: Bauplatte tauschen.');
    assert.strictEqual((await antwort(await post(basis, '/wartung/aufgabe', { name: 'X', intervall_h: 'viel' }))).f, 'Druckstunden: ganze Zahl von 1 bis 100000 – oder leer.');
    assert.strictEqual(frisch, 6, 'nach jeder Änderung: Karten und Abzeichen neu (nicht nach Fehlern)');
    // Runde durch die Farm: zwei Drucker mit 200 h seit dem Programmstart
    const [d1, d2] = db.prepare('SELECT id, name FROM drucker ORDER BY sortierung, id LIMIT 2').all();
    einstellungSetzen(db, 'wartung_start', Date.now() - 30 * TAG);
    db.prepare('DELETE FROM wartung_erledigt').run();
    for (const d of [d1, d2]) {
      db.prepare("INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES (?, 'druckt', ?, ?)")
        .run(d.id, Date.now() - 20 * TAG, Date.now() - 20 * TAG + 200 * H);
    }
    app.ctx.dienste.wartung.leeren();
    assert.strictEqual((await antwort(await post(basis, '/wartung/erledigt', { ueberall: '1', aufgabe: riemen }))).m,
      `Riemen prüfen erledigt: ${d1.name}, ${d2.name}.`);
    assert.strictEqual((await antwort(await post(basis, '/wartung/erledigt', { ueberall: '1', aufgabe: riemen }))).m,
      'Riemen prüfen: nirgends mehr fällig.');
    assert.strictEqual((await antwort(await post(basis, '/wartung/erledigt', { ueberall: '1', aufgabe: 'x' }))).f, 'Unbekannte Aufgabe.');
    assert.strictEqual(frisch, 7);
    // fremde Meldung in der Adresse (ohne Signatur von HEX-FARM): erscheint gar nicht
    const fremd = await (await fetch(`${basis}/wartung?m=${encodeURIComponent(BOESE)}`)).text();
    assert.ok(!fremd.includes('<div class="meldung">') && !fremd.includes('img src=x'), 'unsignierte Meldung bleibt stumm');
    // eigene (signierte) Meldung escapt, die neue Aufgabe im Programm, im Formular den Tag des Ladens
    const seite = await (await fetch(`${basis}${app.ctx.meldungsZiel(`/wartung?m=${encodeURIComponent(BOESE)}`)}`)).text();
    assert.ok(seite.includes('<div class="meldung">&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</div>'));
    assert.ok(seite.includes('<span class="w-prog-name">Bauplatte tauschen</span>'));
    assert.ok(seite.includes(`<input type="hidden" name="heute" value="${heute}"><label>Erledigt am<input type="date" name="datum" value="${heute}"`));
    // nach Mitternacht abgeschickt: der vorbelegte Tag (gestern geladen) heißt „jetzt", nicht 12 Uhr gestern
    const gestern = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() - TAG));
    const vorher = Date.now();
    assert.strictEqual((await antwort(await post(basis, '/wartung/erledigt', { drucker: id, aufgabe: riemen, datum: gestern, heute: gestern }))).m,
      `Eingetragen: Riemen prüfen an ${name}.`);
    assert.ok(db.prepare('SELECT zeit FROM wartung_erledigt ORDER BY id DESC').get().zeit >= vorher);
    // gestern bewusst gewählt (heute geladen): 12 Uhr gestern
    assert.match((await antwort(await post(basis, '/wartung/erledigt', { drucker: id, aufgabe: riemen, datum: gestern, heute }))).m, / am \d\d\.\d\d\.\d{4}\.$/);
    // Drucker in den Einstellungen geändert → das Programm rechnet gleich neu (auch wenn das Formular zurückkommt)
    let geleert = 0;
    const leeren = app.ctx.dienste.wartung.leeren;
    app.ctx.dienste.wartung.leeren = () => { geleert += 1; return leeren(); };
    const r = await post(basis, '/einstellungen/drucker', { id, name: 'x' });
    assert.strictEqual(r.status, 302);
    await new Promise((ok) => setImmediate(ok));
    assert.strictEqual(geleert, 1);
  });
});

// ---- Abzeichen, Karte, SSE ----

test('Abzeichen und Kapsel: fällige Aufgaben + Erinnerungen je Drucker; Kapsel springt zum Drucker, auch offline', () => {
  const { ctx, w } = seitenUmgebung();
  const liste = ctx.manager.liste();
  assert.strictEqual(wartungAnzahl(liste, w), 4, '3 Aufgaben + 1 Erinnerung');
  assert.strictEqual(wartungAnzahl(liste), 1, 'ohne Dienst nur die Erinnerungen');
  const doppelt = [eintrag(liste[0].drucker, [{ code: CODE, art: 'wartung' }, { code: CODE, art: 'wartung' }]), eintrag(liste[1].drucker, [{ code: CODE, art: 'wartung' }])];
  assert.strictEqual(wartungAnzahl(doppelt), 2, 'je Drucker und Code eine');
  assert.strictEqual(wartungAnzahl([eintrag(liste[0].drucker, [{ code: CODE, art: 'wartung' }], false)]), 0, 'offline: alter Stand');
  // Karte: kachelDaten reichert mit den fälligen Aufgaben an
  const daten = kachelDaten.erstellen({ ...ctx, uhr: () => JETZT });
  const p = daten.anreichern(liste[0], JETZT);
  assert.deepStrictEqual(p.wartung, { faellig: ['Riemen prüfen', 'Düse prüfen', 'Achsen X/Y reinigen und ölen'] });
  assert.strictEqual(daten.anreichern(liste[1], JETZT).wartung, null);
  const kapsel = kapselnHtml({ ...p, zustand: { ...p.zustand, fehler: [] } }, JETZT, { kamera: false });
  assert.ok(kapsel.includes('<a class="pill ton-warn" href="/wartung#w-p2s-1" title="Riemen prüfen, Düse prüfen, Achsen X/Y reinigen und ölen">'));
  const offline = kapselnHtml({ ...p, zustand: { online: false, status: 'offline', fehler: [] } }, JETZT, { kamera: false });
  assert.ok(offline.includes('href="/wartung#w-p2s-1"'), 'HEX-FARM zählt selbst – auch offline');
  // SSE „gesamt" bringt dieselbe Zahl fürs Abzeichen
  const hub = new SseHub(ctx.manager, { anreichern: daten.anreichern, wartung: w, taktMs: 0, herzMs: 0 });
  assert.strictEqual(hub.gesamtDaten(hub.liste(JETZT), JETZT).hinweise.wartung, 4);
  hub.stop();
});

// ---- Wartungsbuch (0.8.2) ----

test('Wartungsbuch: Notiz je Eintrag, „Sonstiges" nur im Verlauf (nie fällig), alle Einträge mit Druckstunden-Stand', () => {
  const { ctx, w, db } = seitenUmgebung(); // P2S-1: 480 h gedruckt von vor 25 bis vor 5 Tagen
  const sonstiges = db.prepare("SELECT id FROM wartung_aufgabe WHERE name = 'Sonstiges'").get().id;
  const duese = db.prepare("SELECT id FROM wartung_aufgabe WHERE name = 'Düse tauschen'").get().id;
  // „Sonstiges" steht nicht im Stand (kein Balken, nie fällig), aber zum Eintragen bereit
  const s = w.stand(JETZT).je.get('p2s-1');
  assert.ok(!s.aufgaben.some((a) => a.aufgabe.id === sonstiges));
  assert.deepStrictEqual(s.nurVerlauf.map((a) => a.name), ['Sonstiges']);
  w.stundenLautDisplay('p2s-1', '1.480');
  w.erledigt({ druckerId: 'p2s-1', aufgabeId: sonstiges, zeit: JETZT - 15 * TAG, notiz: '  X-Riemen <neu>  ' });
  w.erledigt({ druckerId: 'p2s-1', aufgabeId: duese, notiz: 'Düse 0,4 gehärtet' });
  w.erledigt({ druckerId: 'p2s-1', aufgabeId: duese, zeit: JETZT - 40 * TAG }); // vor dem ersten gezählten Druck
  assert.strictEqual(w.faelligJe('p2s-1').length, 3, '„Sonstiges" ändert nichts an den fälligen');
  const b = w.buch('p2s-1');
  assert.deepStrictEqual(b.eintraege.map((z) => [z.name, z.notiz, Math.round(z.stunden), z.vorHexfarm]), [
    ['Düse tauschen', 'Düse 0,4 gehärtet', 1480, false],
    ['Sonstiges', 'X-Riemen <neu>', 1240, false], // 1000 h davor + 240 h bis vor 15 Tagen
    ['Düse tauschen', null, 1000, true],
  ]);
  assert.strictEqual(w.buch('gibt-es-nicht'), null);
  // Seite: Tabelle, Notiz escapt, Stand vor HEX-FARM als Obergrenze, Zurücknehmen kommt hierher zurück
  const html = seiteBuch(ctx, 'p2s-1');
  assert.ok(html.includes('<h1 class="sk-titel">') && html.includes('<span>Wartungsbuch P2S-1</span>'));
  assert.ok(html.includes('<b>Sonstiges</b><br><span class="klein">X-Riemen &lt;neu&gt;</span>') && !html.includes('<neu>'));
  assert.ok(html.includes('<td data-label="Druckstunden">≤ 1.000 h (vor HEX-FARM)</td>'));
  assert.ok(html.includes('<td data-label="Druckstunden">1.240 h</td>'));
  assert.strictEqual((html.match(/<input type="hidden" name="zurueck" value="buch">/g) || []).length, 3);
  assert.ok(html.includes('<a class="sk-zurueck" href="/wartung#w-p2s-1">'));
  assert.strictEqual(seiteBuch(ctx, 'gibt-es-nicht'), null);
  assert.match(seiteBuch(ctx, 'e5m-1'), /Noch keine Wartung eingetragen\./);
  // Karte: Auswahl mit „nur Verlauf", Notizfeld, Notiz im Verlauf, Link ins Wartungsbuch; Programm sagt „nur Verlauf"
  const seite = seiteWartung(ctx, { jetzt: JETZT });
  const k = karte(seite, 'p2s-1');
  assert.ok(k.includes(`<optgroup label="nur Verlauf"><option value="${sonstiges}">Sonstiges</option></optgroup>`));
  assert.ok(k.includes('<label>Notiz<input name="notiz" maxlength="200" placeholder="z. B. Düse 0,4 gehärtet"></label>'));
  assert.match(k, /<li><span>\d\d\.\d\d\.\d{4} · Düse tauschen – Düse 0,4 gehärtet<\/span>/);
  assert.ok(k.includes('<a href="/wartung/buch/p2s-1">'));
  assert.ok(teil(seite, 'programm').includes('<span class="w-prog-name">Sonstiges</span><span class="klein">nur Verlauf – wird nie fällig · alle Modelle</span>'));
});

test('Wartungsbuch-Routen: Seite, unbekannter Drucker, Notiz beim Eintragen, Zurücknehmen bleibt im Wartungsbuch', async () => {
  await mitApp(async (app, basis) => {
    const { db } = app.ctx;
    const id = db.prepare('SELECT id FROM drucker ORDER BY sortierung, id LIMIT 1').get().id;
    const sonstiges = String(db.prepare("SELECT id FROM wartung_aufgabe WHERE name = 'Sonstiges'").get().id);
    assert.match((await antwort(await post(basis, '/wartung/erledigt', { drucker: id, aufgabe: sonstiges, notiz: 'Lüfter getauscht' }))).m,
      /^Eingetragen: Sonstiges an .+\.$/);
    assert.strictEqual(db.prepare('SELECT notiz FROM wartung_erledigt ORDER BY id DESC').get().notiz, 'Lüfter getauscht');
    const seite = await fetch(`${basis}/wartung/buch/${id}`);
    assert.strictEqual(seite.status, 200);
    assert.ok((await seite.text()).includes('<span class="klein">Lüfter getauscht</span>'));
    const fremd = await fetch(`${basis}/wartung/buch/gibt-es-nicht`, { redirect: 'manual' });
    assert.strictEqual(fremd.status, 302);
    assert.strictEqual(new URL(fremd.headers.get('location'), 'http://x').searchParams.get('f'), 'Unbekannter Drucker.');
    const eintrag = String(db.prepare('SELECT id FROM wartung_erledigt ORDER BY id DESC').get().id);
    const r = await post(basis, '/wartung/zuruecknehmen', { id: eintrag, zurueck: 'buch' });
    assert.strictEqual(r.status, 302);
    const ziel = new URL(r.headers.get('location'), 'http://x');
    assert.deepStrictEqual([ziel.pathname, ziel.searchParams.get('m')], [`/wartung/buch/${id}`, `Zurückgenommen: Sonstiges an ${
      db.prepare('SELECT name FROM drucker WHERE id = ?').get(id).name}.`]);
  });
});
