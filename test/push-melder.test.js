// Push-Melder (reine Regeln) und Dienst-Regeln: Übergänge, Offline > 2 min,
// Job-Ende, Filament, Ruhezeit, Doppel-Sperre, Obergrenze, Kategorien,
// Verdrahtung mit Manager/Jobs als EventEmitter (Job-Ende erst nach der Gegenprobe).
// Die Texte selbst prüft push-texte.test.js.
process.env.TZ = 'Europe/Berlin'; // Uhrzeiten in den Texten (vor dem Laden von config)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const melder = require('../src/push/melder');
const webpush = require('../src/push/webpush');
const pushDienst = require('../src/push');
const { leererZustand } = require('../src/drucker/normalform');
const { einstellungSetzen } = require('../src/db');
const { testDb, stillesLog } = require('./helfer/testDb');

const D = { id: 'p2s-1', name: 'P2S-1', printflow: 0, bekannt_hinweis: null };
const zustand = (x = {}) => ({ ...leererZustand('p2s-1'), online: true, sync: true, status: 'druckt', ...x });
const T = Date.UTC(2026, 8, 29, 10, 0); // 12:00 in Berlin

test('Melder: erster Stand nach dem Start wird nur gemerkt (kein Schwall nach Neustart)', () => {
  const m = melder.neuerMerker();
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'fehler' }), T), []);
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'fehler' }), T + 1000), [], 'bleibt rot → nichts');
});

test('Melder: neu rot → Störung (dringend), neu Pause, „Rolle leer", unvollständige Stände zählen nicht', () => {
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, D, zustand(), T);
  // schwere Meldung, der Drucker druckt weiter → keine Störung; hält er deswegen an → Störung
  const duese = { code: '0C00_0300_0002_001C', text: 'Düse verstopft', stufe: 'ernst' };
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ fehler: [duese] }), T + 1), [], 'druckt weiter');
  let e = melder.zustandPruefen(m, D, zustand({ status: 'pause', fehler: [duese] }), T + 2);
  assert.strictEqual(e.length, 1);
  assert.strictEqual(e[0].kategorie, 'stoerung');
  assert.strictEqual(e[0].dringend, true);
  assert.match(e[0].text, /Düse verstopft/);
  assert.match(e[0].text, /pausiert/);
  assert.strictEqual(e[0].schluessel, 'p2s-1:stoerung');
  assert.strictEqual(e[0].url, '/drucker/p2s-1');
  // Info-HMS ist keine Störung
  const m2 = melder.neuerMerker();
  melder.zustandPruefen(m2, D, zustand(), T);
  assert.deepStrictEqual(melder.zustandPruefen(m2, D, zustand({ fehler: [{ code: 'x', stufe: 'info' }] }), T + 1), []);
  // bekannter Hinweis (grau/gelb statt rot) → keine Störungsmeldung
  const m3 = melder.neuerMerker();
  const bekannt = { ...D, bekannt_hinweis: 'Kamera defekt' };
  melder.zustandPruefen(m3, bekannt, zustand(), T);
  assert.deepStrictEqual(melder.zustandPruefen(m3, bekannt, zustand({ fehler: [{ code: 'x', stufe: 'ernst' }] }), T + 1), []);

  // Pause mit Rolle leer: während des Drucks dringend, eigener Schlüssel (nicht von einer Pause gesperrt)
  const m4 = melder.neuerMerker();
  melder.zustandPruefen(m4, D, zustand(), T);
  e = melder.zustandPruefen(m4, D, zustand({ status: 'pause', hinweis: 'Pause: Rolle leer' }), T + 1);
  assert.strictEqual(e[0].kategorie, 'pause');
  assert.strictEqual(e[0].titel, 'P2S-1: Rolle leer');
  assert.strictEqual(e[0].dringend, true);
  assert.strictEqual(e[0].schluessel, 'p2s-1:rolle_leer');
  assert.strictEqual(e[0].tag, 'drucker-p2s-1', 'ein Tag je Drucker: die neueste Meldung ersetzt die ältere');
  assert.deepStrictEqual(melder.zustandPruefen(m4, D, zustand({ status: 'pause' }), T + 2), [], 'bleibt Pause');
  // unvollständiger Stand (sync=false) nach Reconnect wird übersprungen
  const m5 = melder.neuerMerker();
  melder.zustandPruefen(m5, D, zustand(), T);
  assert.deepStrictEqual(melder.zustandPruefen(m5, D, zustand({ status: 'unbekannt', sync: false }), T + 1), []);
  e = melder.zustandPruefen(m5, D, zustand({ status: 'pause' }), T + 2);
  assert.strictEqual(e.length, 1, 'Vergleich mit letztem vollständigen Stand');
  // Pause wegen Fehler → EINE Meldung (Störung)
  const m6 = melder.neuerMerker();
  melder.zustandPruefen(m6, D, zustand(), T);
  e = melder.zustandPruefen(m6, D, zustand({ status: 'pause', fehler: [{ code: 'y', text: 'Spaghetti', stufe: 'fatal' }] }), T + 1);
  assert.strictEqual(e.length, 1);
  assert.strictEqual(e[0].kategorie, 'stoerung');
  assert.match(e[0].text, /pausiert/);
});

test('Melder: Störung während der Funkstille wird nach dem Reconnect gemeldet', () => {
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, D, zustand({ status: 'bereit' }), T);
  melder.zustandPruefen(m, D, { ...zustand(), online: false, status: 'offline' }, T + 1000);
  const e = melder.zustandPruefen(m, D, zustand({ status: 'fehler', fehler: [{ code: '0300_8009', stufe: null, text: 'Heizbett: Temperatur läuft weg' }] }), T + 5000);
  assert.strictEqual(e.length, 1);
  assert.strictEqual(e[0].kategorie, 'stoerung');
  // lief dagegen ein Druck, meldet das Job-Ende den Grund – keine zweite Meldung als Störung
  const m2 = melder.neuerMerker();
  melder.zustandPruefen(m2, D, zustand(), T);
  melder.zustandPruefen(m2, D, { ...zustand(), online: false, status: 'offline' }, T + 1000);
  assert.deepStrictEqual(melder.zustandPruefen(m2, D, zustand({ status: 'fehler', fehler: [{ code: '0300_8009', stufe: null }] }), T + 5000), []);
});

test('Melder: Meldung im Druck → keine Störung; hält er deswegen an → EINE Störung; Pause aus der Druckdatei bleibt Pause; neuer roter Grund → neue Störung', () => {
  const extruder = { code: '0300_0900_0002_0004', text: 'Extruder: Widerstand zu hoch.', stufe: 'ernst' };
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, D, zustand({ prozent: 40 }), T);
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ prozent: 40, fehler: [extruder] }), T + 1000), [], 'druckt weiter: keine Störung');
  // 40 s später pausiert der Drucker deswegen (print_error kommt dazu): eine Störung, keine „Pause" dazu
  let e = melder.zustandPruefen(m, D, zustand({ status: 'pause', prozent: 40, fehler: [extruder, { code: '0300_801C', stufe: null }] }), T + 41000);
  assert.deepStrictEqual(e.map((x) => [x.kategorie, x.schluessel, x.text]), [['stoerung', 'p2s-1:stoerung', 'Extruder evtl. verstopft.\nDruck · 40 % · pausiert']]);
  // weiter gedruckt, dann eine Pause aus der Druckdatei: die alte Meldung steht noch an, die Pause erklärt
  // aber der Pausen-Code → „Pause" (nicht dringend), keine Störung
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ prozent: 41, fehler: [extruder] }), T + 60000), []);
  e = melder.zustandPruefen(m, D, zustand({ status: 'pause', prozent: 41, fehler: [extruder, { code: '0300_8001', stufe: null }] }), T + 70000);
  assert.deepStrictEqual(e.map((x) => [x.kategorie, x.titel, x.text.split('\n')[0], x.dringend]), [['pause', 'P2S-1: Pause', 'Pause aus der Druckdatei.', false]]);
  // am Drucker selbst pausiert, Meldung steht noch an: nichts
  melder.zustandPruefen(m, D, zustand({ prozent: 42, fehler: [extruder] }), T + 80000);
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'pause', prozent: 42, fehler: [extruder, { code: '0300_8013', stufe: null }] }), T + 90000), []);
  // Stunden später ein ANDERER roter Grund, während der alte noch ansteht → neue Störung
  melder.zustandPruefen(m, D, zustand({ prozent: 60, fehler: [extruder] }), T + 3600000);
  e = melder.zustandPruefen(m, D, zustand({ status: 'pause', prozent: 61, fehler: [extruder, { code: '0300_8003', stufe: null, text: 'Spaghetti' }] }), T + 7200000);
  assert.deepStrictEqual(e.map((x) => [x.kategorie, x.text.split('\n')[0]]), [['stoerung', 'Spaghetti erkannt (KI).']]);
  // ohne roten Grund: normale Pause
  const m2 = melder.neuerMerker();
  melder.zustandPruefen(m2, D, zustand(), T);
  assert.deepStrictEqual(melder.zustandPruefen(m2, D, zustand({ status: 'pause' }), T + 1000).map((x) => x.titel), ['P2S-1: Pause']);
});

test('Melder: FAILED aus dem Druck – roter Grund bis 2 min danach gehört zum Job-Ende, später ist er eine neue Störung', () => {
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, D, zustand(), T);
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'fehler' }), T + 1000), [], 'eigener Abbruch: nichts');
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'fehler', fehler: [{ code: '0500_806E', stufe: null }] }), T + 4000), [],
    'Grund 3 s nach FAILED: meldet das Job-Ende');
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'fehler', fehler: [{ code: '0500_806E', stufe: null }] }), T + 5 * 3600000), [],
    'derselbe Grund bleibt gemeldet');
  // FAILED steht über Nacht, Stunden später ein neuer roter Code → wird gemeldet (früher für immer still)
  const m2 = melder.neuerMerker();
  melder.zustandPruefen(m2, D, zustand(), T);
  melder.zustandPruefen(m2, D, zustand({ status: 'fehler' }), T + 1000);
  melder.zustandPruefen(m2, D, zustand({ status: 'fehler' }), T + 60000);
  assert.deepStrictEqual(melder.zustandPruefen(m2, D, zustand({ status: 'fehler', fehler: [{ code: '0300_0100_0001_0001', stufe: 'fatal' }] }), T + 5 * 3600000)
    .map((x) => x.kategorie), ['stoerung']);
  assert.strictEqual(melder.NACHLAUF_MS, 2 * 60000);
});

test('Melder: Rollenwechsel im Leerlauf (Lade-Dialoge, A1-Spulenhalter) → kein Alarm; im Druck „Rolle leer" und danach kein zweiter Alarm beim Laden', () => {
  const A1 = { id: 'a1-1', name: 'A1 PrintFlow', modell: 'A1', printflow: 1, bekannt_hinweis: null };
  const az = (x = {}) => ({ ...leererZustand('a1-1'), online: true, sync: true, status: 'bereit', ...x });
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, A1, az(), T);
  for (const fehler of [
    [{ code: '12FF_2000_0002_0002', stufe: 'ernst' }], // Spulenhalter leer (A1)
    [{ code: '07FF_8007', stufe: null }], // Lade-Dialog „Düse beobachten"
    [{ code: '12FF_8006', stufe: null }], [{ code: '07FF_C006', stufe: null }], [{ code: '12FF_2000_0002_0004', stufe: 'ernst' }],
    [{ code: '07FF_7000_0002_0003', stufe: 'ernst', art: 'fehler' }, { code: '07FF_8007', stufe: null }], // „Kommt Filament aus der Düse?"
  ]) assert.deepStrictEqual(melder.zustandPruefen(m, A1, az({ fehler }), T + 1000), [], fehler[0].code);
  // im Druck: Rolle leer (dringend), dann der Lade-Dialog → keine zusätzliche Störung
  const m2 = melder.neuerMerker();
  melder.zustandPruefen(m2, A1, az({ status: 'druckt', prozent: 24 }), T);
  let e = melder.zustandPruefen(m2, A1, az({ status: 'pause', prozent: 24, fehler: [{ code: '12FF_2000_0002_0002', stufe: 'ernst' }] }), T + 1000);
  assert.deepStrictEqual(e.map((x) => [x.titel, x.dringend]), [['A1: Rolle leer', true]]);
  e = melder.zustandPruefen(m2, A1, az({ status: 'pause', prozent: 24, fehler: [{ code: '07FF_8007', stufe: null }] }), T + 120000);
  assert.deepStrictEqual(e, []);
  assert.deepStrictEqual(melder.zustandPruefen(m2, A1, az({ status: 'druckt', prozent: 25 }), T + 150000), [], 'läuft weiter: nichts');
  // klemmt danach die Spule, ist das ein neues Problem
  e = melder.zustandPruefen(m2, A1, az({ status: 'pause', prozent: 30, fehler: [{ code: '12FF_8010', stufe: null }] }), T + 900000);
  assert.deepStrictEqual(e.map((x) => [x.titel, x.schluessel]), [['A1: Filament klemmt', 'a1-1:klemmt']]);
});

test('Melder: Entladen und Nachladen der externen Rolle (HMS-Dialoge, 07FF_8007) → keine Störung, im Leerlauf und nach „Rolle leer"; ein echter Fehler daneben schon', () => {
  const DIALOG = [{ code: '07FF_7000_0002_0003', stufe: 'ernst', art: 'fehler' }, { code: '07FF_8007', stufe: null, art: 'fehler' }];
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, D, zustand({ status: 'bereit' }), T);
  // Rollenwechsel im Leerlauf: „Filament herausziehen", dann „Kommt Filament aus der Düse?"
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'bereit', fehler: [{ code: '07FF_2000_0002_0004', stufe: 'ernst', art: 'fehler' }] }), T + 1000), [], 'Entladen');
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'bereit', fehler: DIALOG }), T + 60000), [], 'Nachladen');
  // im Druck: „Rolle leer" (dringend), das Nachladen danach ohne zweiten Alarm
  const m2 = melder.neuerMerker();
  melder.zustandPruefen(m2, D, zustand({ prozent: 40 }), T);
  let e = melder.zustandPruefen(m2, D, zustand({ status: 'pause', prozent: 40, hinweis: 'Pause: Rolle leer', fehler: [{ code: '07FF_8011', stufe: 'ernst', art: 'fehler' }] }), T + 1000);
  assert.deepStrictEqual(e.map((x) => [x.titel, x.dringend]), [['P2S-1: Rolle leer', true]]);
  assert.deepStrictEqual(melder.zustandPruefen(m2, D, zustand({ status: 'pause', prozent: 40, fehler: DIALOG }), T + 60000), [], 'Dialog, Hinweis „Rolle leer" schon weg');
  assert.deepStrictEqual(melder.zustandPruefen(m2, D, zustand({ prozent: 41, fehler: [DIALOG[0]] }), T + 120000), [], 'HMS steht nach dem Fortsetzen noch');
  e = melder.zustandPruefen(m2, D, zustand({ status: 'pause', prozent: 42, fehler: [...DIALOG, { code: '0300_8016', stufe: null, art: 'fehler' }] }), T + 900000);
  assert.deepStrictEqual(e.map((x) => [x.kategorie, x.text.split('\n')[0]]), [['stoerung', 'Düse verstopft.']]);
});

test('Melder: FAILED ohne ernsten Code (meist eigener Abbruch) → keine zusätzliche Störung; Abbruch nicht dringend', () => {
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, D, zustand(), T);
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'fehler' }), T + 5000), []);
  assert.deepStrictEqual(melder.zustandPruefen(m, D, zustand({ status: 'fehler', fehler: [{ code: '0300_400C', stufe: 'info' }] }), T + 6000), []);
  const ab = melder.jobEreignis({ drucker_id: D.id, ergebnis: 'abgebrochen', datei: 'x.3mf' }, { grund: 'erkennung' }, D);
  const fehl = melder.jobEreignis({ drucker_id: D.id, ergebnis: 'fehlgeschlagen', datei: 'x.3mf' }, { grund: 'erkennung' }, D);
  assert.strictEqual(ab.dringend, false);
  assert.strictEqual(fehl.dringend, true);
});

test('Melder: offline > 2 min während eines Drucks → einmal; ohne Druck oder kurz → nichts', () => {
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, D, zustand(), T);
  melder.zustandPruefen(m, D, { ...zustand(), online: false, status: 'offline' }, T + 1000);
  assert.deepStrictEqual(melder.offlinePruefen(m, T + 1000 + 119000), []);
  let e = melder.offlinePruefen(m, T + 1000 + 120000, () => ({ teil: 'Dose 30x20' }));
  assert.strictEqual(e.length, 1);
  assert.strictEqual(e[0].kategorie, 'offline');
  assert.strictEqual(e[0].fenster, 60 * 60000);
  assert.strictEqual(e[0].titel, 'P2S-1: Offline');
  assert.strictEqual(e[0].text, 'Seit 12:00 keine Verbindung.\nLief: Dose 30x20 · 0 %');
  assert.deepStrictEqual(melder.offlinePruefen(m, T + 1000 + 600000), [], 'nur einmal');
  // wieder online vor 2 min → nichts
  const m2 = melder.neuerMerker();
  melder.zustandPruefen(m2, D, zustand(), T);
  melder.zustandPruefen(m2, D, { ...zustand(), online: false }, T + 1000);
  melder.zustandPruefen(m2, D, zustand(), T + 60000);
  assert.deepStrictEqual(melder.offlinePruefen(m2, T + 600000), []);
  // bereit (kein Druck) → offline egal
  const m3 = melder.neuerMerker();
  melder.zustandPruefen(m3, D, zustand({ status: 'bereit' }), T);
  melder.zustandPruefen(m3, D, { ...zustand(), online: false }, T + 1000);
  assert.deepStrictEqual(melder.offlinePruefen(m3, T + 600000), []);
  // nie online gesehen (App-Start mit offline-Drucker) → nichts
  const m4 = melder.neuerMerker();
  melder.zustandPruefen(m4, D, leererZustand('p2s-1'), T);
  assert.deepStrictEqual(melder.offlinePruefen(m4, T + 600000), []);
});

test('Melder: Job-Ende nur bei Erkennung; fertig → Platte abnehmen / PrintFlow Serie fertig; Fehlschlag dringend, Abbruch eigener Anlass', () => {
  const job = { id: 7, drucker_id: 'p2s-1', datei: 'Schiene_1x.gcode.3mf', ergebnis: 'fertig', ende: T };
  assert.strictEqual(melder.jobEreignis(job, { grund: 'korrektur' }, D), null);
  assert.strictEqual(melder.jobEreignis(job, { grund: 'manuell' }, D), null);
  assert.strictEqual(melder.jobEreignis(job, { grund: 'nachtragen' }, D), null);
  let e = melder.jobEreignis(job, { grund: 'erkennung' }, D);
  assert.strictEqual(e.kategorie, 'fertig');
  assert.strictEqual(e.titel, 'P2S-1: Platte abnehmen');
  assert.match(e.text, /Schiene_1x/);
  assert.ok(!/\.3mf/.test(e.text));
  assert.strictEqual(e.zeit, T, 'Ereigniszeit = Job-Ende (Service Worker: Verzug)');
  e = melder.jobEreignis(job, { grund: 'erkennung' }, { id: 'a1-1', name: 'A1 PrintFlow', printflow: 1 });
  assert.strictEqual(e.titel, 'A1: Serie fertig');
  e = melder.jobEreignis({ ...job, ergebnis: 'fehlgeschlagen', prozent_max: 40 }, { grund: 'erkennung' }, D, { laufzeitMin: 120 });
  assert.strictEqual(e.kategorie, 'abbruch');
  assert.strictEqual(e.dringend, true);
  assert.strictEqual(e.titel, 'P2S-1: fehlgeschlagen');
  assert.strictEqual(e.schluessel, 'p2s-1:job:7', 'Doppel-Sperre je Job');
  e = melder.jobEreignis({ ...job, ergebnis: 'fehlgeschlagen', prozent_max: 0 }, { grund: 'erkennung' }, D, { laufzeitMin: 2 });
  assert.strictEqual(e.titel, 'P2S-1: Fehlstart');
  e = melder.jobEreignis({ ...job, ergebnis: 'abgebrochen' }, { grund: 'erkennung' }, null);
  assert.strictEqual(e.titel, 'p2s-1: abgebrochen');
  assert.strictEqual(e.kategorie, 'abgebrochen');
  assert.strictEqual(e.dringend, false);
  assert.strictEqual(melder.jobEreignis({ ...job, ergebnis: 'unbekannt' }, { grund: 'erkennung' }, D), null);
});

test('Melder: Gegenprobe – zurückgenommen oder derselbe Druck läuft wieder → nicht melden', () => {
  const zeile = { id: 7, drucker_id: 'p2s-1', fingerabdruck: 'SN-P2S-1|task:9300', fingerabdruck_art: 'stark', datei: 'Nieten 8', ergebnis: 'fehlgeschlagen' };
  const lauf = (taskId, status = 'vorbereiten') => zustand({ status, datei: 'Nieten 8', jobKennung: { startZeit: null, taskId, moonrakerJobId: null } });
  const P = { ...D, seriennummer: 'SN-P2S-1' };
  assert.strictEqual(melder.nochMelden(null, P, null), false, 'Zeile weg');
  assert.strictEqual(melder.nochMelden({ ...zeile, ergebnis: 'laeuft' }, P, null), false, 'wieder geöffnet');
  assert.strictEqual(melder.nochMelden(zeile, P, lauf('9300')), false, 'derselbe Druck bereitet wieder vor');
  assert.strictEqual(melder.nochMelden(zeile, P, lauf('9301')), true, 'ein anderer Druck');
  assert.strictEqual(melder.nochMelden(zeile, P, lauf('9300', 'fehler')), true, 'steht auf FAILED');
  assert.strictEqual(melder.nochMelden({ ...zeile, ergebnis: 'abgebrochen' }, P, null), true, 'umgestuft: nach aktuellem Ergebnis');
  assert.strictEqual(melder.nochMelden(zeile, P, { ...lauf('9300', 'druckt'), online: false }), true, 'offline zählt nicht');
});

test('Melder: Filament-Warnungen → Rolle fast leer (je Rolle) und nachbestellen (je Material), 24 h', () => {
  const e = melder.filamentEreignisse([
    { art: 'spule', spule_id: 12, material: 'PETG', text: 'Rolle #12 hat nur noch ca. 180 g' },
    { art: 'material', material: 'PETG', text: 'PETG: reicht noch 20 Tage' },
    { art: 'kaputt' }, null,
  ]);
  assert.deepStrictEqual(e.map((x) => [x.kategorie, x.schluessel, x.fenster]), [
    ['rolle', 'rolle:12', 86400000], ['nachbestellen', 'nachbestellen:PETG', 86400000],
  ]);
  assert.strictEqual(e[0].url, '/filament');
});

test('Ruhezeit: über Mitternacht, in Europe/Berlin (Sommer-/Winterzeit)', () => {
  const berlin = (iso) => Date.parse(iso);
  assert.ok(melder.inRuhezeit(berlin('2026-09-29T21:30:00Z'), '22:00', '07:00'), '23:30 Berlin (UTC+2)');
  assert.ok(melder.inRuhezeit(berlin('2026-09-29T04:59:00Z'), '22:00', '07:00'), '06:59 Berlin');
  assert.ok(!melder.inRuhezeit(berlin('2026-09-29T05:00:00Z'), '22:00', '07:00'), '07:00 Berlin');
  assert.ok(!melder.inRuhezeit(berlin('2026-09-29T19:59:00Z'), '22:00', '07:00'), '21:59 Berlin');
  assert.ok(melder.inRuhezeit(berlin('2026-12-01T21:30:00Z'), '22:00', '07:00'), '22:30 Berlin (UTC+1)');
  assert.ok(melder.inRuhezeit(berlin('2026-09-29T11:00:00Z'), '12:00', '14:00'), 'am Tag');
  assert.ok(!melder.inRuhezeit(T, '12:00', '12:00'), 'leer');
  assert.ok(!melder.inRuhezeit(T, 'kaputt', '07:00'));
  assert.ok(melder.inRuhezeit(berlin('2026-09-29T21:30:00Z'), '22:00', '07:00', 'UTC') === false, 'andere Zeitzone');
  assert.match(melder.thema('p2s-1-fertig'), /^[\w-]{32}$/);
});

test('Nutzlast: „ereignis" ist die Zeit des Geschehens (Job-Ende), sonst die Sendezeit; Zeilen bleiben', () => {
  const ev = melder.ereignis({ kategorie: 'fertig', drucker: D, titel: 'P2S-1: Platte abnehmen', text: 'Dose  fertig.\n  Danach tippen. ', zeit: T - 90000 });
  assert.strictEqual(ev.text, 'Dose fertig.\nDanach tippen.');
  assert.deepStrictEqual(melder.nutzlast(ev, T), {
    titel: 'P2S-1: Platte abnehmen', text: 'Dose fertig.\nDanach tippen.', tag: 'drucker-p2s-1', url: '/drucker/p2s-1', dringend: false, zeit: T, sprache: 'de', ereignis: T - 90000,
  });
  assert.strictEqual(melder.nutzlast(melder.ereignis({ kategorie: 'test', titel: 't' }), T).ereignis, T);
});

// ---- Dienst-Regeln ----

function dienst({ uhr, db = testDb(), manager = null, jobs = null, filament = null } = {}) {
  const anfragen = [];
  const anfrage = async (url, o) => { anfragen.push({ url, ...o }); return { status: 201, headers: {} }; };
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const d = pushDienst.erstellen({
    db, manager, log: stillesLog, dienste: { jobs, filament },
    config: { VAPID_PRIVAT: webpush.vapidErzeugen().privat, PUSH_KONTAKT: 'mailto:t@example.org', ZEITZONE: 'Europe/Berlin' },
  }, { anfrage, uhr, warte: async () => {}, taktMs: 0 });
  d.aboSpeichern({ endpoint: 'https://fcm.googleapis.com/fcm/send/mac', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
  return { d, db, anfragen };
}
const ev = (x = {}) => melder.ereignis({ kategorie: 'fertig', drucker: D, titel: 'P2S-1: Platte abnehmen', ...x });

test('Dienst: gleicher Drucker+Anlass höchstens alle 10 min, offline 60 min', async () => {
  let jetzt = T;
  const { d, db, anfragen } = dienst({ uhr: () => jetzt });
  assert.strictEqual((await d.melden(ev())).status, 'gesendet');
  assert.strictEqual((await d.melden(ev())).status, 'doppelt');
  jetzt += 9 * 60000;
  assert.strictEqual((await d.melden(ev())).status, 'doppelt');
  assert.strictEqual((await d.melden(ev({ drucker: { id: 'p2s-2', name: 'P2S-2' } }))).status, 'gesendet', 'anderer Drucker');
  jetzt += 61000;
  assert.strictEqual((await d.melden(ev())).status, 'gesendet');
  const off = melder.ereignis({ kategorie: 'offline', drucker: D, titel: 'offline', fenster: melder.FENSTER.offline });
  assert.strictEqual((await d.melden(off)).status, 'gesendet');
  jetzt += 30 * 60000;
  assert.strictEqual((await d.melden(off)).status, 'doppelt');
  assert.strictEqual(anfragen.length, 4);
  // Protokoll
  const m = d.meldungen(10);
  assert.strictEqual(m[0].status, 'gesendet');
  assert.strictEqual(m[0].empfaenger, 1);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM push_gesendet').get().n >= 3);
  // Inhalt: verschlüsselt, Urgency normal, TTL gesetzt
  assert.strictEqual(anfragen[0].headers.Urgency, 'normal');
  assert.ok(!anfragen[0].body.toString('latin1').includes('Platte'), 'Inhalt ist verschlüsselt');
});

test('Dienst: höchstens 30 Meldungen je Stunde', async () => {
  let jetzt = T;
  const { d, anfragen } = dienst({ uhr: () => jetzt });
  for (let i = 0; i < 35; i += 1) {
    await d.melden(ev({ drucker: { id: `d${i}`, name: `D${i}` } }));
    jetzt += 1000;
  }
  assert.strictEqual(anfragen.length, 30);
  assert.strictEqual(d.meldungen(1)[0].status, 'grenze');
  jetzt += 3600000;
  assert.strictEqual((await d.melden(ev({ drucker: { id: 'neu', name: 'Neu' } }))).status, 'gesendet');
});

test('Dienst: Kategorien abschaltbar, Ruhezeit hält Normales zurück, Dringendes wahlweise durch', async () => {
  let jetzt = Date.parse('2026-09-29T21:30:00Z'); // 23:30 Berlin
  const { d, db, anfragen } = dienst({ uhr: () => jetzt });
  // von Haus aus: alles an außer „abgebrochen" (standardAus)
  assert.deepStrictEqual(Object.entries(d.einstellungen().kategorien).filter(([, an]) => !an).map(([k]) => k), ['abgebrochen']);
  assert.strictEqual((await d.melden(melder.ereignis({ kategorie: 'abgebrochen', drucker: D, titel: 'P2S-1: abgebrochen' }))).status, 'aus');
  d.einstellungenSpeichern({ kat_fertig: 'on', kat_stoerung: 'on', ruhe_an: 'on', ruhe_von: '22:00', ruhe_bis: '07:00', ruhe_dringend: 'on' });
  assert.strictEqual((await d.melden(melder.ereignis({ kategorie: 'pause', drucker: D, titel: 'Pause' }))).status, 'aus');
  assert.strictEqual((await d.melden(ev())).status, 'ruhezeit');
  assert.strictEqual((await d.melden(melder.ereignis({ kategorie: 'stoerung', drucker: D, titel: 'Störung', dringend: true }))).status, 'gesendet');
  einstellungSetzen(db, 'push_ruhe_dringend', '0');
  assert.strictEqual((await d.melden(melder.ereignis({ kategorie: 'stoerung', drucker: { id: 'x', name: 'X' }, titel: 'Störung', dringend: true }))).status, 'ruhezeit');
  jetzt = Date.parse('2026-09-30T05:30:00Z'); // 07:30 Berlin
  assert.strictEqual((await d.melden(ev())).status, 'gesendet', 'nach der Ruhezeit kommt es');
  assert.strictEqual(anfragen.length, 2);
  // Filament-Unterdrückung wird nicht protokolliert (käme alle 10 min)
  const vorher = d.meldungen(200).length;
  assert.strictEqual((await d.melden(melder.filamentEreignisse([{ art: 'material', material: 'PETG', text: 't' }])[0])).status, 'aus');
  assert.strictEqual(d.meldungen(200).length, vorher);
  // Test-Meldung ignoriert Kategorien/Ruhezeit; zwei Zeilen wie jede Druckermeldung
  assert.strictEqual((await d.test()).ok, true);
  assert.deepStrictEqual([d.meldungen(1)[0].titel, d.meldungen(1)[0].text], ['HEX-FARM: Testmeldung', 'Push kommt auf diesem Gerät an.\nZeile 2: Teil · 47 % · nach 2 h 06']);
});

test('Dienst: hört auf Manager-Zustände, Jobs und Filament; Job-Ende erst nach der Gegenprobe; stop() hängt ab', async () => {
  let jetzt = T;
  const manager = new EventEmitter();
  manager.eintrag = (id) => ({ drucker: { ...D, id, name: id.toUpperCase() } });
  const jobs = new EventEmitter();
  const filament = { warnungen: () => [{ art: 'spule', spule_id: 3, text: 'Rolle #3 fast leer' }] };
  const { d, db, anfragen } = dienst({ uhr: () => jetzt, manager, jobs, filament });
  const warten = () => new Promise((r) => { setImmediate(() => setImmediate(r)); });
  const jobZeile = (fp, werte) => {
    const id = Number(db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis, prozent_max)
      VALUES ('p2s-1', @fp, 'x.3mf', @start, 'beobachtet', @ende, 'beobachtet', @ergebnis, @prozent)`)
      .run({ fp, start: jetzt - 60 * 60000, ende: jetzt, ergebnis: 'fertig', prozent: 100, ...werte }).lastInsertRowid);
    return db.prepare('SELECT * FROM job WHERE id = ?').get(id);
  };
  const letzte = () => d.meldungen(1)[0];

  manager.emit('zustand', D, zustand(), leererZustand('p2s-1'));
  manager.emit('zustand', D, zustand({ status: 'pause', hinweis: 'Pause: Rolle leer' }), zustand());
  await warten();
  assert.strictEqual(anfragen.length, 1);
  manager.emit('zustand', D, zustand({ status: 'fertig', datei: 'x.3mf' }), zustand());
  const fertig = jobZeile('a');
  jobs.emit('abgeschlossen', fertig, { grund: 'erkennung' });
  await warten();
  assert.strictEqual(anfragen.length, 2, 'Rolle fast leer sofort, das Druckende wartet auf die Gegenprobe');
  assert.deepStrictEqual(d.ausstehend(), [fertig.id]);
  jetzt += 30000;
  d.takt();
  await warten();
  assert.strictEqual(anfragen.length, 2, 'nach 30 s noch nicht');
  jetzt += 45000;
  d.takt();
  await warten();
  assert.strictEqual(anfragen.length, 3, 'nach 75 s: Platte abnehmen');
  assert.deepStrictEqual([letzte().titel, letzte().text], ['P2S-1: Platte abnehmen', 'x fertig nach 1 h.\nDanach „Platte ist leer“ tippen.']);
  assert.deepStrictEqual(d.ausstehend(), []);
  // Korrektur, Nachtrag, Zuordnung: nie ein Push (eigene Jobs, damit nicht die Doppel-Sperre greift)
  for (const [fp, grund] of [['k', 'korrektur'], ['n', 'nachtragen'], ['z', 'zuordnung'], ['m', 'manuell']]) jobs.emit('abgeschlossen', jobZeile(fp), { grund });
  assert.deepStrictEqual(d.ausstehend(), []);
  jetzt += 80000;
  d.takt();
  await warten();
  assert.strictEqual(anfragen.length, 3, 'nichts gemeldet, Rolle schon gemeldet');

  // Gegenprobe im Dienst: derselbe Druck (gleiche task_id) bereitet wieder vor → kein Push; ein anderer → Push
  jetzt += 11 * 60000;
  const P = { ...D, seriennummer: 'SN-P2S-1' };
  manager.eintrag = (id) => ({ drucker: { ...P, id, name: id.toUpperCase() } });
  for (const [task, erwartet] of [['77', 3], ['79', 4]]) {
    const z = jobZeile(`SN-P2S-1|task:${task === '79' ? '78' : task}`, { ergebnis: 'fehlgeschlagen', prozent: 0 });
    db.prepare("UPDATE job SET fingerabdruck_art = 'stark' WHERE id = ?").run(z.id);
    jobs.emit('abgeschlossen', db.prepare('SELECT * FROM job WHERE id = ?').get(z.id), { grund: 'erkennung' });
    manager.emit('zustand', P, zustand({ status: 'vorbereiten', datei: 'x.3mf', jobKennung: { startZeit: null, taskId: task, moonrakerJobId: null } }), zustand());
    jetzt += 80000;
    d.takt();
    await warten();
    assert.strictEqual(anfragen.length, erwartet, `task ${task}`);
  }
  assert.deepStrictEqual([letzte().titel, letzte().status], ['P2S-1: fehlgeschlagen', 'gesendet']);
  manager.eintrag = (id) => ({ drucker: { ...D, id, name: id.toUpperCase() } });
  manager.emit('zustand', D, zustand({ status: 'fertig', datei: 'x.3mf' }), zustand());

  // Startfehler: in den 75 s wieder geöffnet → kein Push
  jetzt += 11 * 60000;
  const zurueck = jobZeile('b', { ergebnis: 'fehlgeschlagen', prozent: 0 });
  jobs.emit('abgeschlossen', zurueck, { grund: 'erkennung' });
  db.prepare("UPDATE job SET ergebnis = 'laeuft', ende = NULL WHERE id = ?").run(zurueck.id);
  jetzt += 80000;
  d.takt();
  await warten();
  assert.strictEqual(anfragen.length, 4, 'zurückgenommen');
  // später Abbruch-Code: umgestuft → „abgebrochen" ist von Haus aus aus
  db.prepare("UPDATE job SET ergebnis = 'abgebrochen', ende = ? WHERE id = ?").run(jetzt, zurueck.id);
  const umgestuft = db.prepare('SELECT * FROM job WHERE id = ?').get(zurueck.id);
  jobs.emit('abgeschlossen', { ...umgestuft, ergebnis: 'fehlgeschlagen' }, { grund: 'erkennung' });
  jetzt += 80000;
  d.takt();
  await warten();
  assert.strictEqual(anfragen.length, 4);
  assert.deepStrictEqual([letzte().kategorie, letzte().titel, letzte().status], ['abgebrochen', 'P2S-1: abgebrochen', 'aus']);

  // offline während Druck, Takt
  manager.emit('zustand', { ...D, id: 'p2s-2', name: 'P2S-2' }, zustand({ id: 'p2s-2' }), null);
  manager.emit('zustand', { ...D, id: 'p2s-2', name: 'P2S-2' }, { ...zustand({ id: 'p2s-2' }), online: false }, null);
  jetzt += 3 * 60000;
  d.takt();
  await warten();
  assert.strictEqual(anfragen.length, 5);
  // stop(): wartende Job-Enden verfallen, Zuhörer weg
  jobs.emit('abgeschlossen', jobZeile('c'), { grund: 'erkennung' });
  d.stop();
  assert.deepStrictEqual(d.ausstehend(), []);
  manager.emit('zustand', D, zustand({ status: 'fehler' }), zustand());
  await warten();
  assert.strictEqual(anfragen.length, 5, 'nach stop() still');
  assert.strictEqual(manager.listenerCount('zustand'), 0);
  assert.strictEqual(jobs.listenerCount('abgeschlossen'), 0);
});

test('Dienst: „Platte abnehmen" nennt den nächsten Auftrag – verteilt wie auf den Karten (freie Drucker zuerst)', async () => {
  let jetzt = T;
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name, material) VALUES (1, 'Teil A', 'PETG')").run();
  db.prepare("INSERT INTO druckdatei (id, name, muster, material) VALUES (1, 'Datei A', 'datei a', 'PETG')").run();
  db.prepare('INSERT INTO druckdatei_teil VALUES (1, 1, 1)').run();
  const auftrag = Number(db.prepare("INSERT INTO druckauftrag (druckdatei_id, platten, status, erstellt, reihenfolge) VALUES (1, 1, 'geplant', ?, 1)")
    .run(T - 60000).lastInsertRowid);
  const zeile = (id) => db.prepare('SELECT * FROM drucker WHERE id = ?').get(id);
  const stand = { 'p2s-1': zustand({ status: 'fertig', datei: 'x.3mf' }), 'a1-1': zustand({ status: 'bereit' }) };
  const manager = new EventEmitter();
  manager.eintrag = (id) => ({ drucker: zeile(id), zustand: stand[id] });
  manager.liste = () => ['p2s-1', 'a1-1'].map((id) => ({ drucker: zeile(id), zustand: stand[id] }));
  const jobs = new EventEmitter();
  const { d } = dienst({ uhr: () => jetzt, db, manager, jobs });
  const warten = () => new Promise((r) => { setImmediate(() => setImmediate(r)); });
  const fertig = () => {
    const id = Number(db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis, prozent_max)
      VALUES ('p2s-1', ?, 'x.3mf', ?, 'beobachtet', ?, 'beobachtet', 'fertig', 100)`).run(`fp-${jetzt}`, jetzt - 3600000, jetzt).lastInsertRowid);
    return db.prepare('SELECT * FROM job WHERE id = ?').get(id);
  };
  const meldung = async () => {
    manager.emit('zustand', zeile('p2s-1'), stand['p2s-1'], zustand());
    jobs.emit('abgeschlossen', fertig(), { grund: 'erkennung' });
    jetzt += 76000;
    d.takt();
    await warten();
    return d.meldungen(1)[0].text.split('\n')[1];
  };
  // ein Lauf in der Warteschlange: den bekommt der freie A1 → für P2S-1 nichts
  assert.strictEqual(await meldung(), 'Danach „Platte ist leer“ tippen.');
  // zwei Läufe: der zweite bleibt für P2S-1
  db.prepare('UPDATE druckauftrag SET platten = 2 WHERE id = ?').run(auftrag);
  jetzt += 11 * 60000; // Doppel-Sperre je Drucker und Anlass
  assert.strictEqual(await meldung(), '„Platte ist leer“ tippen, als Nächstes: Teil A (noch 2 Platten).');
  d.stop();
});
