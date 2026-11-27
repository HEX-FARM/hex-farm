// Push-Texte (Anlass: eine Meldung „P2S-1: Druck fehlgeschlagen / 0.2mm layer, 2 walls,
// 15% infill (Code 0501_0400_0003_0002) – Pl…"): Titel „Drucker: Wort", Zeile 1 Grund oder Aufgabe,
// Zeile 2 „Teil · % · Zeit". Nie Slicer-Standardname, Wartungscode oder roher Code vorn.
// Teil 1: alle Beispieltexte; Teil 2: echte Abläufe Drucker → Manager → Jobs → Push (Gegenprobe nach 75 s).
process.env.TZ = 'Europe/Berlin';
process.env.HMS_TEXTE = require('path').join(__dirname, 'fixtures', 'hms', 'texte.json'); // eigene Texte statt Bambus Tabelle
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { normalisieren } = require('../src/drucker/normalisieren');
const hms = require('../src/drucker/hms');
const melder = require('../src/push/melder');
const texte = require('../src/push/texte');
const webpush = require('../src/push/webpush');
const pushDienst = require('../src/push');
const { einstellungSetzen } = require('../src/db');
const { umgebung, MINUTE, T0 } = require('./helfer/jobsHelfer');
const { stillesLog } = require('./helfer/testDb');

const P = (n) => ({ id: `p2s-${n}`, name: `P2S-${n}`, modell: 'P2S', seriennummer: `SN-${n}`, printflow: 0, bekannt_hinweis: null });
const A1 = { id: 'a1-1', name: 'A1 PrintFlow', modell: 'A1', printflow: 1, bekannt_hinweis: null };
const A2L = { id: 'a2l-1', name: 'A2L', modell: 'A2L', printflow: 0, bekannt_hinweis: null };
const E5 = { id: 'e5m-1', name: 'Ender-5 Max', modell: 'ENDER5MAX', printflow: 0, bekannt_hinweis: null };
const roh = (code) => { const [a, b, c, d] = code.split('_').map((x) => parseInt(x, 16)); return { attr: (a * 0x10000 + b) >>> 0, code: (c * 0x10000 + d) >>> 0 }; };
const WARTUNG = ['0501_0400_0003_0002', '0500_0600_0002_0070'].map(roh); // schmieren + interner Code (beobachtet)
const STANDARD = '0.2mm layer, 2 walls, 15% infill';
const T = (h, m) => Date.UTC(2026, 9, 23, h - 2, m); // Berlin = UTC+2 (Sommerzeit bis 25.10.)
const z = (d, print) => normalisieren({ print }, { id: d.id, online: true, sync: true, zeit: 1, modell: d.modell });
const zeilen = (ev) => [ev.titel, ...ev.text.split('\n')];

// Zustandsmeldung wie im Dienst: der Melder kennt den laufenden Druck, dann kommt der neue Stand
function zm(d, n, k = {}) {
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, d, { ...n, status: 'druckt', fehler: [], hinweis: undefined }, T(9, 0));
  const e = melder.zustandPruefen(m, d, n, T(9, 1), () => k);
  return e.length ? e[0] : null;
}
const job = (d, j, k) => melder.jobEreignis({ drucker_id: d.id, ...j }, { grund: 'erkennung' }, d, k);

test('Beispiele: Druckende', () => {
  const D = 'Schiene_Korb30x20.3mf';
  assert.deepStrictEqual(zeilen(job(P(2), { ergebnis: 'fertig', datei: D }, { teil: 'Dose 30x20', stueck: 1, laufzeitMin: 398, referenzMin: 395 })),
    ['P2S-2: Platte abnehmen', 'Dose 30x20 fertig nach 6 h 38.', 'Danach „Platte ist leer“ tippen.']);
  assert.deepStrictEqual(zeilen(job(P(5), { ergebnis: 'fertig', datei: 'Nieten 8.3mf' }, { teil: 'Nieten 12er-Satz', stueck: 1, laufzeitMin: 154, referenzMin: 150 })),
    ['P2S-5: Platte abnehmen', 'Nieten 12er fertig nach 2 h 34.', 'Danach „Platte ist leer“ tippen.']);
  assert.deepStrictEqual(zeilen(job(A2L, { ergebnis: 'fertig', datei: `A2L-${D}` }, { teil: 'Dose 30x20', stueck: 2, laufzeitMin: 690, referenzMin: 720 })),
    ['A2L: Platte abnehmen', '2× Dose 30x20 fertig nach 11 h 30.', 'Danach „Platte ist leer“ tippen.']);
  assert.deepStrictEqual(zeilen(job(E5, { ergebnis: 'fertig', datei: 'MAX-Schiene.3mf' }, { teil: 'Platte 40x40', laufzeitMin: 1190, referenzMin: 1200 })),
    ['Ender-5: Platte abnehmen', 'Platte 40x40 fertig nach 19 h 50.', 'Danach „Platte ist leer“ tippen.']);
  // Slicer-Standardname: Katalogname mit „?" (geraten), ohne Katalog nur „Druck"
  assert.deepStrictEqual(zeilen(job(P(4), { ergebnis: 'fertig', datei: STANDARD }, { teil: 'Dose 30x20', laufzeitMin: 391, referenzMin: 395 })),
    ['P2S-4: Platte abnehmen', 'Dose 30x20? fertig nach 6 h 31.', 'Danach „Platte ist leer“ tippen.']);
  assert.deepStrictEqual(zeilen(job(P(4), { ergebnis: 'fertig', datei: STANDARD }, { laufzeitMin: 391 })),
    ['P2S-4: Platte abnehmen', 'Druck fertig nach 6 h 31.', 'Danach „Platte ist leer“ tippen.']);
  assert.deepStrictEqual(zeilen(job(P(4), { ergebnis: 'fertig', datei: 'plate_1.gcode' }, {})),
    ['P2S-4: Platte abnehmen', 'Druck fertig.', 'Danach „Platte ist leer“ tippen.'], 'ohne beobachteten Start keine Laufzeit');
  assert.deepStrictEqual(zeilen(job(P(2), { ergebnis: 'fertig', datei: 'Schiene_V5-GRIFF.3mf' }, { teil: 'Schiene', laufzeitMin: 4, referenzMin: 725 })),
    ['P2S-2: Ende prüfen', 'Fertig gemeldet nach 4 min.', 'Schiene dauert ca. 12 h 05.']);
  assert.deepStrictEqual(zeilen(job(A1, { ergebnis: 'fertig', datei: 'Nieten 8.flow' }, { teil: 'Nieten 12er-Satz', stueck: 6, laufzeitMin: 940 })),
    ['A1: Serie fertig', '6× Nieten 12er in 15 h 40.', 'Teile entnehmen, neue Serie starten.']);
  // Warteschlange: der nächste Auftrag für diesen Drucker steht in Zeile 2 (gekürzt wie das Teil), der Hinweis bleibt
  assert.deepStrictEqual(zeilen(job(P(2), { ergebnis: 'fertig', datei: D }, { teil: 'Dose 30x20', stueck: 1, laufzeitMin: 398, danach: { teil: 'Teil A', rest: 3 } })),
    ['P2S-2: Platte abnehmen', 'Dose 30x20 fertig nach 6 h 38.', '„Platte ist leer“ tippen, als Nächstes: Teil A (noch 3 Platten).']);
  assert.deepStrictEqual(zeilen(job(A1, { ergebnis: 'fertig', datei: 'Nieten 8.flow' }, { teil: 'Nieten 12er-Satz', stueck: 6, laufzeitMin: 940, danach: { teil: 'Teil B-Satz', rest: 1 } })),
    ['A1: Serie fertig', '6× Nieten 12er in 15 h 40.', 'Teile entnehmen, als Nächstes: Teil B.']);
  assert.strictEqual(texte.danachText({ teil: 'Ein sehr langer Teilname für die Meldung', rest: 2 }), 'Ein sehr langer Teilname fü… (noch 2 Platten)');
  assert.strictEqual(texte.danachText(null), null);
});

test('Beispiele: Fehlschlag, Fehlstart, abgebrochen', () => {
  // der Screenshot-Fall: FAILED mit Wartungserinnerung – die ist nie der Grund
  const scr = z(P(1), { gcode_state: 'FAILED', mc_percent: 0, subtask_name: STANDARD, task_id: '9100', hms: WARTUNG });
  assert.strictEqual(hms.grundWaehlen(scr.fehler), null);
  assert.deepStrictEqual(zeilen(job(P(1), { ergebnis: 'fehlgeschlagen', datei: STANDARD, prozent_max: 0, fehlercode: '0501_0400_0003_0002' }, { teil: 'Dose 30x20', laufzeitMin: 2, grund: null })),
    ['P2S-1: Fehlstart', 'Kein Grund gemeldet.', 'Dose 30x20? · nach 2 min']);
  const fk = z(P(1), { gcode_state: 'FAILED', mc_percent: 0, subtask_name: STANDARD, task_id: '9100', hms: WARTUNG, print_error: 0x0500806e });
  assert.deepStrictEqual(zeilen(job(P(1), { ergebnis: 'fehlgeschlagen', datei: STANDARD, prozent_max: 0 }, { teil: 'Dose 30x20', laufzeitMin: 3, grund: hms.grundWaehlen(fk.fehler) })),
    ['P2S-1: Fehlstart', 'Gegenstand auf dem Heizbett.', 'Dose 30x20? · nach 3 min']);
  assert.deepStrictEqual(zeilen(job(P(3), { ergebnis: 'fehlgeschlagen', datei: 'Schiene_V5.3mf', prozent_max: 47 }, { teil: 'Schiene', laufzeitMin: 341, grund: hms.eintragAusCode('0300_8003', 'P2S') })),
    ['P2S-3: fehlgeschlagen', 'Spaghetti erkannt (KI).', 'Schiene · 47 % · nach 5 h 41']);
  assert.deepStrictEqual(zeilen(job(P(6), { ergebnis: 'fehlgeschlagen', datei: 'Dose.3mf', prozent_max: 31 }, { teil: 'Dose 30x20', laufzeitMin: 126 })),
    ['P2S-6: fehlgeschlagen', 'Kein Grund gemeldet.', 'Dose 30x20 · 31 % · nach 2 h 06']);
  assert.deepStrictEqual(zeilen(job(P(6), { ergebnis: 'fehlgeschlagen', datei: 'Dose.3mf', prozent_max: 31 }, { teil: 'Dose 30x20', laufzeitMin: 126, grund: hms.eintragAusCode('0300_FFFF_0002_FFFF', 'P2S') })),
    ['P2S-6: fehlgeschlagen', 'Fehler ohne Beschreibung.', 'Dose 30x20 · 31 % · nach 2 h 06 · Code 0300_FFFF_0002_FFFF'], 'Code nur ohne Text, und hinten');
  assert.deepStrictEqual(zeilen(job(E5, { ergebnis: 'fehlgeschlagen', datei: 'MAX-Schiene.gcode', prozent_max: 18 }, { teil: 'Platte 40x40', laufzeitMin: 245, grund: hms.eintragAusCode('CREALITY_2001') })),
    ['Ender-5: fehlgeschlagen', 'Creality meldet Fehler 2001.', 'Platte 40x40 · 18 % · nach 4 h 05']);
  // 2 % oder länger als 15 min ist kein Fehlstart
  assert.strictEqual(job(P(1), { ergebnis: 'fehlgeschlagen', datei: 'x.3mf', prozent_max: 2 }, { laufzeitMin: 3 }).titel, 'P2S-1: fehlgeschlagen');
  assert.strictEqual(job(P(1), { ergebnis: 'fehlgeschlagen', datei: 'x.3mf', prozent_max: 0 }, { laufzeitMin: 16 }).titel, 'P2S-1: fehlgeschlagen');
  const ab = job(P(2), { ergebnis: 'abgebrochen', datei: 'Nieten 8.3mf', prozent_max: 12 }, { teil: 'Nieten 12er-Satz', laufzeitMin: 18 });
  assert.deepStrictEqual(zeilen(ab), ['P2S-2: abgebrochen', 'Platte abnehmen.', 'Nieten 12er · 12 % · nach 18 min']);
  assert.deepStrictEqual([ab.kategorie, ab.dringend], ['abgebrochen', false]);
});

test('Beispiele: Störung, Rolle leer, Filament klemmt, Pause, Offline, Test', () => {
  const pause = (d, extra) => z(d, { gcode_state: 'PAUSE', mc_percent: 0, mc_remaining_time: 395, subtask_name: STANDARD, task_id: '1', ...extra });
  assert.deepStrictEqual(zeilen(zm(P(1), pause(P(1), { hms: WARTUNG, print_error: 0x0500806e }), { teil: 'Dose 30x20' })),
    ['P2S-1: Störung', 'Gegenstand auf dem Heizbett.', 'Dose 30x20? · 0 % · pausiert']);
  assert.deepStrictEqual(zeilen(zm(P(4), z(P(4), { gcode_state: 'PAUSE', mc_percent: 64, subtask_name: 'Schiene_V5', task_id: '2', print_error: 0x03008003 }), { teil: 'Schiene' })),
    ['P2S-4: Störung', 'Spaghetti erkannt (KI).', 'Schiene · 64 % · pausiert']);
  // Meldung, der Drucker druckt weiter: keine Störung (auch fatal) – erst wenn er anhält oder abbricht
  assert.strictEqual(zm(P(6), z(P(6), { gcode_state: 'RUNNING', mc_percent: 22, subtask_name: 'Dose', task_id: '3', hms: [roh('0300_0100_0001_0001')] }), { teil: 'Dose 30x20' }), null);
  assert.deepStrictEqual(zeilen(zm(P(6), z(P(6), { gcode_state: 'PAUSE', mc_percent: 22, subtask_name: 'Dose', task_id: '3', hms: [roh('0300_0100_0001_0001')] }), { teil: 'Dose 30x20' })),
    ['P2S-6: Störung', 'Heizbett-Temperatur gestört.', 'Dose 30x20 · 22 % · pausiert']);
  assert.deepStrictEqual(zeilen(zm(P(6), z(P(6), { gcode_state: 'PAUSE', mc_percent: 22, subtask_name: 'Dose', task_id: '3', print_error: 0x03008010 }), { teil: 'Dose 30x20' })),
    ['P2S-6: Störung', 'Hotend-Lüfter gestört.', 'Dose 30x20 · 22 % · pausiert']);
  const leer = zm(P(4), z(P(4), { gcode_state: 'PAUSE', mc_percent: 64, subtask_name: 'Schiene_V5', task_id: '2', print_error: 0x07ff8011, stg_cur: 6 }),
    { teil: 'Schiene', rolle: { material: 'PETG', farbe: 'Schwarz' } });
  assert.deepStrictEqual(zeilen(leer), ['P2S-4: Rolle leer', 'PETG Schwarz einlegen, fortsetzen.', 'Schiene · 64 %']);
  assert.deepStrictEqual([leer.kategorie, leer.dringend], ['pause', true]);
  assert.deepStrictEqual(zeilen(zm(A1, z(A1, { gcode_state: 'PAUSE', mc_percent: 40, subtask_name: 'Nieten 8', task_id: '4', print_error: 0x07ff8010 }), { teil: 'Nieten 12er-Satz' })),
    ['A1: Filament klemmt', 'Zuführung prüfen, fortsetzen.', 'Nieten 12er · 40 %']);
  const geplant = zm(A2L, z(A2L, { gcode_state: 'PAUSE', mc_percent: 40, mc_remaining_time: 470, subtask_name: 'A2L-Schiene', task_id: '5', print_error: 0x03008001 }), { teil: 'Dose 30x20', stueck: 2 });
  assert.deepStrictEqual(zeilen(geplant), ['A2L: Pause', 'Pause aus der Druckdatei.', '2× Dose 30x20 · 40 % · noch 7 h 50']);
  assert.strictEqual(geplant.dringend, false);
  assert.deepStrictEqual(zeilen(zm(P(5), z(P(5), { gcode_state: 'PAUSE', mc_percent: 55, mc_remaining_time: 65, subtask_name: 'Nieten 8', task_id: '6' }), { teil: 'Nieten 12er-Satz' })),
    ['P2S-5: Pause', 'Am Drucker fortsetzen.', 'Nieten 12er · 55 % · noch 1 h 05']);
  assert.strictEqual(zm(P(5), z(P(5), { gcode_state: 'PAUSE', mc_percent: 55, subtask_name: 'Nieten 8', task_id: '6', print_error: 0x03008013 }), {}), null, 'am Drucker pausiert: nichts');
  // im Leerlauf Filament gezogen / Rolle gewechselt: kein Alarm (früher dringende „Störung")
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, P(1), z(P(1), { gcode_state: 'IDLE' }), T(9, 0));
  assert.deepStrictEqual(melder.zustandPruefen(m, P(1), z(P(1), { gcode_state: 'IDLE', hms: [roh('07FF_2000_0002_0002')] }), T(9, 1)), []);
  assert.deepStrictEqual(zeilen(texte.offlineText({ name: 'P2S-5' }, T(14, 2), { teil: 'Dose 30x20', prozent: 64 })),
    ['P2S-5: Offline', 'Seit 14:02 keine Verbindung.', 'Lief: Dose 30x20 · 64 %']);
  assert.deepStrictEqual(zeilen(texte.testText()), ['HEX-FARM: Testmeldung', 'Push kommt auf diesem Gerät an.', 'Zeile 2: Teil · 47 % · nach 2 h 06']);
});

test('Regeln: Titel passt zugeklappt (≤ 27 Zeichen) für alle Drucker × Wörter; Grund kurz', () => {
  const namen = ['P2S-1', 'P2S-6', 'A1 PrintFlow', 'A2L', 'Ender-5 Max', 'Ender-5 Max 2', 'Ender-5 Max 2.'];
  const woerter = ['Platte abnehmen', 'Serie fertig', 'Ende prüfen', 'Fehlstart', 'fehlgeschlagen', 'abgebrochen', 'Störung', 'Rolle leer', 'Filament klemmt', 'Pause', 'Offline'];
  assert.deepStrictEqual(namen.map(texte.kurzname), ['P2S-1', 'P2S-6', 'A1', 'A2L', 'Ender-5', 'Ender-5 2', 'Ender-5 2'], 'zwei Ender bleiben unterscheidbar');
  for (const name of namen) for (const w of woerter) assert.ok(texte.titel({ name }, w).length <= 27, texte.titel({ name }, w));
  assert.strictEqual(texte.grundKurz(hms.eintragAusCode('0300_8010', 'P2S'), 'P2S'), 'Hotend-Lüfter gestört.');
  assert.strictEqual(texte.grundKurz(hms.eintragAusCode('0300_8018', 'P2S'), 'P2S'), 'Kammertemperatur gestört.', 'sonst erster Satz aus der Tabelle');
  assert.strictEqual(texte.grundKurz(hms.eintragAusCode('0300_8014', 'P2S'), 'P2S'), 'Auf der Düse klebt Filament oder es hat…', 'lang → gekürzt');
  assert.strictEqual(texte.grundKurz(hms.eintragAusCode('0C00_0300_0003_0008')), 'Spaghetti erkannt (KI).', 'HMS-Familie ohne Schwere');
  assert.strictEqual(texte.grundKurz(hms.eintragAusCode('0300_FFFF_0002_FFFF')), 'Fehler ohne Beschreibung.');
  for (const d of [STANDARD, 'plate_1.gcode', 'Plate 2', 'Untitled.3mf']) assert.ok(texte.istStandardName(d), d);
  for (const d of ['Schiene_V5-GRIFF.3mf', 'Nieten 8', 'A2L-Schiene_Korb30x20.3mf']) assert.ok(!texte.istStandardName(d), d);
});

test('Kurzname: Satzzeichen am Ende stören die Nummer nicht („Ender-5 Max 2." → „Ender-5 2")', () => {
  assert.deepStrictEqual(['Ender-5 Max 2.', 'Ender-5 Max 2!', ' Ender-5 Max 2. ', 'Ender-5\tMax  2', 'P2S-2.', 'Ender-5 Max.', 'Ender-5 Max (2)', '...'].map(texte.kurzname),
    ['Ender-5 2', 'Ender-5 2', 'Ender-5 2', 'Ender-5 2', 'P2S-2', 'Ender-5', 'Ender-5', '...']);
  assert.strictEqual(texte.titel({ name: 'Ender-5 Max 2.' }, 'Filament klemmt'), 'Ender-5 2: Filament klemmt', '≤ 27 Zeichen');
});

// ---- echte Abläufe: Drucker → Manager → Jobs → Push ----

function geraet() {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/mac', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
}

function farm({ an = [] } = {}) {
  const u = umgebung();
  // Katalog: Dose (auch unter dem P2S-Standardnamen) und Schiene (aus dem Helfer, 480 min)
  const dose = Number(u.db.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material)
    VALUES ('Dose 30x20', ?, 1, 395, 250, 'PETG')`).run(`dose 30x20\n${STANDARD}`).lastInsertRowid);
  const teil = Number(u.db.prepare("INSERT INTO teil (name, material) VALUES ('Dose 30x20', 'PETG')").run().lastInsertRowid);
  u.db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, 1)').run(dose, teil);
  if (an.length) einstellungSetzen(u.db, 'push_kategorien_an', an.join(','));
  const anfragen = [];
  const push = pushDienst.erstellen({
    db: u.db, manager: u.manager, log: stillesLog, dienste: { jobs: u.dienst },
    config: { VAPID_PRIVAT: webpush.vapidErzeugen().privat, PUSH_KONTAKT: 'mailto:t@example.org', ZEITZONE: 'Europe/Berlin' },
  }, { anfrage: async (url, o) => { anfragen.push({ url, ...o }); return { status: 201, headers: {} }; }, uhr: () => u.uhr, warte: async () => {}, taktMs: 0 });
  push.aboSpeichern(geraet());
  const ruhe = () => new Promise((r) => { setImmediate(() => setImmediate(r)); });
  const f = {
    u, push, anfragen,
    // voller Stand des P2S-1 (wie nach pushall); ms vergehen vorher
    async p2s(minuten, print) {
      u.warte(minuten);
      u.senden('p2s-1', normalisieren({ print }, { id: 'p2s-1', online: true, sync: true, zeit: u.uhr, modell: 'P2S' }));
      await ruhe();
    },
    async takt(minuten = 0) {
      u.warte(minuten);
      push.takt();
      await ruhe();
    },
    meldungen: () => push.meldungen(50).reverse().map((m) => ({ titel: m.titel, text: m.text, kategorie: m.kategorie, status: m.status, dringend: m.dringend })),
    stop() { push.stop(); u.stop(); },
  };
  return f;
}

test('Ablauf Screenshot-Fall: FAILED nach 2 min mit Wartungserinnerung → ein Push „Fehlstart", ohne Code und Slicer-Namen', async () => {
  const f = farm();
  await f.p2s(0, { gcode_state: 'IDLE' });
  await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 0, mc_remaining_time: 395, subtask_name: STANDARD, task_id: '9100', hms: WARTUNG });
  await f.p2s(2, { gcode_state: 'FAILED', mc_percent: 0, subtask_name: STANDARD, task_id: '9100', hms: WARTUNG });
  await f.takt(0.5);
  assert.strictEqual(f.anfragen.length, 0, 'erst nach der Gegenprobe');
  await f.takt(0.75);
  assert.deepStrictEqual(f.meldungen(), [{ titel: 'P2S-1: Fehlstart', text: 'Kein Grund gemeldet.\nDose 30x20? · nach 2 min', kategorie: 'abbruch', status: 'gesendet', dringend: 1 }]);
  assert.strictEqual(f.anfragen.length, 1);
  f.stop();
});

test('Ablauf Fremdkörper beim Start: ein Push mit dem echten Grund, keine zusätzliche „Störung"', async () => {
  const f = farm();
  await f.p2s(0, { gcode_state: 'IDLE' });
  await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 0, subtask_name: STANDARD, task_id: '9200', hms: WARTUNG });
  await f.p2s(3, { gcode_state: 'FAILED', mc_percent: 0, subtask_name: STANDARD, task_id: '9200', hms: WARTUNG, print_error: 0x0500806e });
  await f.p2s(0.2, { gcode_state: 'FAILED', mc_percent: 0, subtask_name: STANDARD, task_id: '9200', hms: WARTUNG, print_error: 0x0500806e });
  await f.takt(1.5);
  assert.deepStrictEqual(f.meldungen().map((m) => [m.titel, m.text]), [['P2S-1: Fehlstart', 'Gegenstand auf dem Heizbett.\nDose 30x20? · nach 3 min']]);
  f.stop();
});

test('Ablauf Startfehler: FAILED beim Vorbereiten, 25 s später RUNNING → kein Push; das echte Ende kommt', async () => {
  const f = farm();
  await f.p2s(0, { gcode_state: 'IDLE' });
  await f.p2s(1, { gcode_state: 'PREPARE', mc_percent: 0, subtask_name: 'Dose_30x20', task_id: '9300' });
  await f.p2s(5 / 60, { gcode_state: 'FAILED', mc_percent: 0, subtask_name: 'Dose_30x20', task_id: '9300' });
  await f.p2s(25 / 60, { gcode_state: 'RUNNING', mc_percent: 1, mc_remaining_time: 390, subtask_name: 'Dose_30x20', task_id: '9300' });
  await f.takt(1.5);
  assert.deepStrictEqual(f.meldungen(), [], 'zurückgenommen');
  await f.p2s(58, { gcode_state: 'RUNNING', mc_percent: 15, mc_remaining_time: 335, subtask_name: 'Dose_30x20', task_id: '9300' });
  await f.p2s(330, { gcode_state: 'FINISH', mc_percent: 100, mc_remaining_time: 0, subtask_name: 'Dose_30x20', task_id: '9300' });
  await f.takt(1.5);
  assert.deepStrictEqual(f.meldungen().map((m) => [m.titel, m.text]), [['P2S-1: Platte abnehmen', 'Dose 30x20 fertig nach 6 h 30.\nDanach „Platte ist leer“ tippen.']]);
  f.stop();
});

test('Ablauf eigener Abbruch: Abbruch-Code 21 s nach FAILED → „abgebrochen", von Haus aus kein Push; eingeschaltet mit Text', async () => {
  for (const an of [[], ['abgebrochen']]) {
    const f = farm({ an });
    await f.p2s(0, { gcode_state: 'IDLE' });
    await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 0, subtask_name: 'Dose_30x20', task_id: '9400' });
    await f.p2s(20, { gcode_state: 'RUNNING', mc_percent: 12, subtask_name: 'Dose_30x20', task_id: '9400' });
    await f.p2s(0.1, { gcode_state: 'FAILED', mc_percent: 12, subtask_name: 'Dose_30x20', task_id: '9400' });
    await f.p2s(21 / 60, { gcode_state: 'FAILED', mc_percent: 12, subtask_name: 'Dose_30x20', task_id: '9400', print_error: 0x0300400c });
    await f.takt(1.5);
    const m = f.meldungen();
    assert.strictEqual(m.length, 1);
    assert.deepStrictEqual([m[0].kategorie, m[0].titel, m[0].text], ['abgebrochen', 'P2S-1: abgebrochen', 'Platte abnehmen.\nDose 30x20 · 12 % · nach 20 min']);
    assert.strictEqual(m[0].status, an.length ? 'gesendet' : 'aus');
    assert.strictEqual(f.anfragen.length, an.length ? 1 : 0, 'kein dringender „fehlgeschlagen"-Push');
    f.stop();
  }
});

test('Ablauf Rolle leer im Druck (sofort, dringend, mit Rolle), Ende prüfen (fertig nach 4 min bei 10 h); zwei Druckenden kurz nacheinander kommen beide', async () => {
  const f = farm();
  f.u.db.prepare("INSERT INTO spule (material, farbe, netto_g, drucker_id, slot, status) VALUES ('PETG', 'Schwarz', 1000, 'p2s-1', 'ext', 'aktiv')").run();
  await f.p2s(0, { gcode_state: 'IDLE' });
  await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 30, subtask_name: 'Dose_30x20', task_id: '9500' });
  await f.p2s(60, { gcode_state: 'PAUSE', mc_percent: 64, subtask_name: 'Dose_30x20', task_id: '9500', print_error: 0x07ff8011, stg_cur: 6 });
  assert.deepStrictEqual(f.meldungen().map((m) => [m.titel, m.text, m.dringend]), [['P2S-1: Rolle leer', 'PETG Schwarz einlegen, fortsetzen.\nDose 30x20 · 64 %', 1]]);
  await f.p2s(5, { gcode_state: 'RUNNING', mc_percent: 65, subtask_name: 'Dose_30x20', task_id: '9500' });
  await f.p2s(120, { gcode_state: 'FINISH', mc_percent: 100, subtask_name: 'Dose_30x20', task_id: '9500' });
  await f.p2s(10, { gcode_state: 'RUNNING', mc_percent: 0, subtask_name: 'Schiene 1x PETG', task_id: '9501' });
  await f.p2s(4, { gcode_state: 'FINISH', mc_percent: 100, subtask_name: 'Schiene 1x PETG', task_id: '9501' });
  await f.takt(1.5);
  assert.deepStrictEqual(f.meldungen().slice(1).map((m) => [m.titel, m.text]), [
    ['P2S-1: Platte abnehmen', 'Dose 30x20 fertig nach 3 h 05.\nDanach „Platte ist leer“ tippen.'],
    ['P2S-1: Ende prüfen', 'Fertig gemeldet nach 4 min.\nSchiene dauert ca. 8 h.'],
  ]);
  f.stop();
});

// Job-Zeile direkt anlegen und abschließen lassen wie die Erkennung (für die Dienst-Regeln)
function jobEnde(f, werte) {
  const { db } = f.u;
  const dose = db.prepare("SELECT id FROM druckdatei WHERE name = 'Dose 30x20'").get().id;
  const j = { fp: `x${f.u.uhr}`, start: f.u.uhr - 30 * MINUTE, sq: 'beobachtet', ende: f.u.uhr, erg: 'fehlgeschlagen', prozent: 40, platten: null, dd: dose, code: null, ...werte };
  const id = Number(db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis, prozent_max, druckdatei_id, platten_ist, fehlercode)
    VALUES ('p2s-1', @fp, 'Dose_30x20', @start, @sq, @ende, 'beobachtet', @erg, @prozent, @dd, @platten, @code)`).run(j).lastInsertRowid);
  f.u.dienst.emit('abgeschlossen', db.prepare('SELECT * FROM job WHERE id = ?').get(id), { grund: 'erkennung' });
  return j;
}

test('Ablauf Grund aus den Fehlermeldungen, wenn der Fehlercode fehlt: 10 min vorher bis 30 s danach, nie vor dem Start, nie Wartung', async () => {
  const f = farm();
  const fehler = f.u.db.prepare("INSERT INTO ereignis (drucker_id, zeit, art, code, text) VALUES ('p2s-1', ?, 'fehler', ?, ?)");
  // a) Spaghetti 2 min vor dem Ende; Wartung danach und ein Fehler 40 min vorher zählen nicht
  let j = jobEnde(f);
  fehler.run(j.ende - 40 * MINUTE, '0300_8009', 'vor dem Fenster');
  fehler.run(j.ende - 3 * MINUTE, '0501_0400_0003_0002', 'Gewindestangen schmieren (Wartung fällig).');
  fehler.run(j.ende - 2 * MINUTE, '0300_8003', 'KI-Kamera: Spaghetti im Druck.');
  await f.takt(1.5);
  // b) Start erst 5 min vor dem Ende: ein Fehler 7 min vorher stammt vom Druck davor; der print_error 10 s nach FAILED zählt
  f.u.warte(20);
  j = jobEnde(f, { start: f.u.uhr - 5 * MINUTE, prozent: 0 });
  fehler.run(j.ende - 7 * MINUTE, '0300_8009', 'vom Druck davor');
  fehler.run(j.ende + 10000, '0500_806E', 'Etwas liegt auf dem Heizbett.');
  // c) Fehlercode gespeichert (wie im Protokoll): der gilt, auch wenn Meldungen anderes sagen
  f.u.warte(20);
  j = jobEnde(f, { code: '0300_8016' });
  fehler.run(j.ende - MINUTE, '0300_8003', 'Spaghetti');
  await f.takt(1.5);
  assert.deepStrictEqual(f.meldungen().map((m) => [m.titel, m.text]), [
    ['P2S-1: fehlgeschlagen', 'Spaghetti erkannt (KI).\nDose 30x20 · 40 % · nach 30 min'],
    ['P2S-1: Fehlstart', 'Gegenstand auf dem Heizbett.\nDose 30x20 · nach 5 min'],
    ['P2S-1: fehlgeschlagen', 'Düse verstopft.\nDose 30x20 · 40 % · nach 30 min'],
  ]);
  f.stop();
});

test('Ablauf Inhalt: Laufzeit nur bei beobachtetem Start, Stückzahl aus den gedruckten Platten', async () => {
  const f = farm();
  jobEnde(f, { erg: 'fertig', prozent: 100, sq: 'geschaetzt' });
  f.u.warte(20);
  jobEnde(f, { erg: 'fertig', prozent: 100, sq: 'drucker', platten: 2 });
  await f.takt(1.5);
  assert.deepStrictEqual(f.meldungen().map((m) => m.text.split('\n')[0]), ['Dose 30x20 fertig.', '2× Dose 30x20 fertig nach 30 min.']);
  f.stop();
});

test('Ablauf Meldung im Druck mit Code ohne Text: druckt weiter → keine Störung; hält er an, steht der Code in Zeile 2 (sonst nicht nachschlagbar)', async () => {
  const f = farm();
  await f.p2s(0, { gcode_state: 'IDLE' });
  await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 22, subtask_name: 'Dose_30x20', task_id: '9700' });
  await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 22, subtask_name: 'Dose_30x20', task_id: '9700', hms: [roh('0300_FFFF_0002_FFFF')] });
  assert.deepStrictEqual(f.meldungen(), [], 'druckt weiter');
  await f.p2s(1, { gcode_state: 'PAUSE', mc_percent: 22, subtask_name: 'Dose_30x20', task_id: '9700', hms: [roh('0300_FFFF_0002_FFFF')] });
  assert.deepStrictEqual(f.meldungen().map((m) => [m.titel, m.text]), [['P2S-1: Störung', 'Fehler ohne Beschreibung.\nDose 30x20 · 22 % · pausiert · Code 0300_FFFF_0002_FFFF']]);
  f.stop();
});

test('Ablauf offline während eines Drucks: „Offline" mit Uhrzeit, Teil und Stand', async () => {
  const f = farm();
  await f.p2s(0, { gcode_state: 'IDLE' });
  await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 30, subtask_name: 'Dose_30x20', task_id: '9600' });
  const seit = f.u.uhr;
  f.u.senden('p2s-1', normalisieren({ print: {} }, { id: 'p2s-1', online: false, sync: false, zeit: seit, modell: 'P2S' }));
  await f.takt(3);
  const uhr = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date(seit));
  assert.deepStrictEqual(f.meldungen().map((m) => [m.titel, m.text]), [['P2S-1: Offline', `Seit ${uhr} keine Verbindung.\nLief: Dose 30x20 · 30 %`]]);
  assert.strictEqual(T0 <= seit, true);
  f.stop();
});

test('Ablauf Nachladen im Druck: „Rolle leer" einmal, Lade-Dialog („Kommt Filament aus der Düse?") ohne „Störung", FAILED danach ohne den Dialog als Grund', async () => {
  const f = farm();
  const druck = { subtask_name: 'Tasse', task_id: '9800' };
  const DIALOG = [roh('07FF_7000_0002_0003')];
  await f.p2s(0, { gcode_state: 'IDLE' });
  await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 30, ...druck });
  await f.p2s(60, { gcode_state: 'PAUSE', mc_percent: 40, ...druck, print_error: 0x07ff8011, stg_cur: 6 });
  await f.p2s(2, { gcode_state: 'PAUSE', mc_percent: 40, ...druck, print_error: 0x07ff8007, stg_cur: 0, hms: DIALOG });
  await f.p2s(1, { gcode_state: 'RUNNING', mc_percent: 41, ...druck, print_error: 0, hms: DIALOG });
  await f.p2s(11, { gcode_state: 'FAILED', mc_percent: 45, ...druck, print_error: 0, hms: DIALOG });
  await f.takt(1.5);
  assert.deepStrictEqual(f.meldungen().map((m) => [m.titel, m.text.split('\n')[0], m.dringend]),
    [['P2S-1: Rolle leer', 'Neue Rolle einlegen, fortsetzen.', 1], ['P2S-1: fehlgeschlagen', 'Kein Grund gemeldet.', 1]]);
  assert.strictEqual(f.u.jobs('p2s-1')[0].fehlercode, null, 'der Dialog ist kein Fehlercode');
  f.stop();
});
