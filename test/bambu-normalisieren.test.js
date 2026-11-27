const test = require('node:test');
const assert = require('node:assert');
const { normalisieren, statusAusGcode, farbe } = require('../src/drucker/normalisieren');
const { tiefMerge } = require('../src/drucker/tiefMerge');
const hms = require('../src/drucker/hms');
const { szenarioLesen } = require('./helfer/fakeBambu');
const { leererZustand, ampelFuer } = require('../src/drucker/normalform');

// Gesamtstand nach den ersten n Zeilen eines Szenarios
function standNach(datei, n = Infinity) {
  let stand = {};
  szenarioLesen(datei).slice(0, n).forEach(({ msg }) => { stand = tiefMerge(stand, msg); });
  return stand;
}
const slot = (z, name) => z.slots.find((s) => s.slot === name);

test('gcode_state → Status', () => {
  const erwartet = {
    IDLE: 'bereit', PREPARE: 'vorbereiten', SLICING: 'vorbereiten', INIT: 'vorbereiten', RUNNING: 'druckt',
    PAUSE: 'pause', FINISH: 'fertig', FAILED: 'fehler', OFFLINE: 'unbekannt', '': 'unbekannt',
  };
  for (const [g, s] of Object.entries(erwartet)) assert.strictEqual(statusAusGcode(g), s, g);
  assert.strictEqual(statusAusGcode(undefined), 'unbekannt');
  assert.strictEqual(statusAusGcode(42), 'unbekannt');
});

test('Normalform hat dieselben Felder wie leererZustand', () => {
  const z = normalisieren(standNach('voll-und-delta.jsonl', 1), { id: 'p2s-1' });
  for (const k of Object.keys(leererZustand('x'))) assert.ok(k in z, k);
  assert.strictEqual(z.id, 'p2s-1');
});

test('Vollstand IDLE: Temperaturen, Slots, Bitmasken, ext-Spule', () => {
  const z = normalisieren(standNach('voll-und-delta.jsonl', 1), { id: 'p2s-1', online: true, sync: true, zeit: 123 });
  assert.strictEqual(z.status, 'bereit');
  assert.strictEqual(z.rohStatus, 'IDLE');
  assert.strictEqual(z.online, true);
  assert.strictEqual(z.sync, true);
  assert.strictEqual(z.zeit, 123);
  assert.deepStrictEqual(z.temp, { duese: 26.5, dueseZiel: 0, bett: 24, bettZiel: 0, kammer: 5 });
  assert.deepStrictEqual(z.slots.map((s) => s.slot), ['A1', 'A2', 'A3', 'A4', 'ext']);
  assert.deepStrictEqual(slot(z, 'A1'), {
    slot: 'A1', material: 'PETG', farbe: '#1C1C1C', restProzent: 85, rfid: '5A3E0F9C2B7D4E61A8C0F1D2E3B4A596', aktiv: false,
  });
  assert.strictEqual(slot(z, 'A3').restProzent, null, 'remain -1 → null');
  assert.strictEqual(slot(z, 'A3').rfid, null, 'Null-UUID → keine RFID');
  assert.strictEqual(slot(z, 'ext').material, 'PETG');
  assert.strictEqual(slot(z, 'ext').rfid, null);
  assert.ok(z.slots.every((s) => !s.aktiv), 'tray_now 255 → nichts aktiv');
  assert.deepStrictEqual(z.fehler, []);
  assert.strictEqual(z.datei, null);
  assert.deepStrictEqual(z.jobKennung, { startZeit: null, taskId: null, moonrakerJobId: null });
});

test('Normaler Druck: vorbereiten → druckt → fertig mit Job-Kennung', () => {
  const vorbereiten = normalisieren(standNach('druck-normal.jsonl', 3), { id: 'p' });
  assert.strictEqual(vorbereiten.status, 'vorbereiten');
  assert.strictEqual(vorbereiten.datei, 'Schiene_1x_PETG');
  assert.strictEqual(vorbereiten.jobKennung.startZeit, null, 'gcode_start_time "0" → null');
  assert.strictEqual(vorbereiten.jobKennung.taskId, null, "task_id '0' → null");
  assert.strictEqual(slot(vorbereiten, 'A1').aktiv, true);
  assert.strictEqual(vorbereiten.temp.dueseZiel, 250);

  const druckt = normalisieren(standNach('druck-normal.jsonl', 6), { id: 'p' });
  assert.strictEqual(druckt.status, 'druckt');
  assert.strictEqual(druckt.prozent, 50);
  assert.strictEqual(druckt.restMin, 63);
  assert.strictEqual(druckt.schicht, 100);
  assert.strictEqual(druckt.schichtenGesamt, 200);
  assert.strictEqual(druckt.jobKennung.startZeit, 1727600000);
  assert.strictEqual(slot(druckt, 'A1').restProzent, 80);

  const fertig = normalisieren(standNach('druck-normal.jsonl'), { id: 'p' });
  assert.strictEqual(fertig.status, 'fertig');
  assert.strictEqual(fertig.prozent, 100);
  assert.strictEqual(fertig.restMin, 0);
  assert.strictEqual(fertig.jobKennung.startZeit, 1727600000, 'Kennung bleibt nach Druckende');
  assert.strictEqual(slot(fertig, 'A1').restProzent, 75);
  assert.ok(fertig.slots.every((s) => !s.aktiv));
});

test('Abbruch: HMS in der Pause, danach FAILED mit print_error 0300_400C', () => {
  const pause = normalisieren(standNach('abbruch.jsonl', 3), { id: 'p' });
  assert.strictEqual(pause.status, 'pause');
  assert.deepStrictEqual(pause.fehler, [{ code: '0C00_0300_0003_0008', text: hms.hmsText('0C00_0300_0003_0008'), stufe: 'normal', art: 'fehler' }]);
  assert.strictEqual(slot(pause, 'A2').aktiv, true);

  const abgebrochen = normalisieren(standNach('abbruch.jsonl'), { id: 'p' });
  assert.strictEqual(abgebrochen.status, 'fehler');
  assert.strictEqual(abgebrochen.rohStatus, 'FAILED');
  assert.deepStrictEqual(abgebrochen.fehler, [{ code: '0300_400C', text: 'Druck abgebrochen', stufe: 'info', art: 'fehler' }]);
  assert.strictEqual(abgebrochen.datei, 'Klemme_60');
  assert.strictEqual(abgebrochen.jobKennung.startZeit, 1727605000);
});

// AMS-Logik bleibt (für spätere Drucker mit AMS) – mit kleinen Inline-Daten geprüft
test('AMS: zwei Einheiten, aktiver Slot, getauschte Spule, externe Spule, Bitmasken', () => {
  const tray = (id, extra = {}) => ({
    id: String(id), tray_type: 'PETG', tray_color: '1C1C1CFF', remain: 50, tray_uuid: '0'.repeat(32), ...extra,
  });
  let stand = tiefMerge({}, {
    print: {
      command: 'push_status', msg: 0, gcode_state: 'IDLE',
      ams: {
        ams_exist_bits: '3', tray_exist_bits: 'ff', tray_now: '0',
        ams: [
          { id: '0', tray: [0, 1, 2, 3].map((i) => tray(i)) },
          { id: '1', tray: [tray(0), tray(1, { remain: 30 }), tray(2), tray(3, { tray_type: 'PETG-CF', tray_color: '000000FF' })] },
        ],
      },
      vt_tray: { id: '254', tray_type: 'PETG', tray_color: '00FF00FF', remain: 0 },
    },
  });
  const n = () => normalisieren(stand, { id: 'p' });
  assert.deepStrictEqual(n().slots.map((x) => x.slot), ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'ext']);
  assert.strictEqual(slot(n(), 'A1').aktiv, true);

  stand = tiefMerge(stand, { print: { command: 'push_status', ams: { tray_now: '5', ams: [{ id: '1', tray: [{ id: '1', remain: 29 }] }] } } });
  assert.strictEqual(slot(n(), 'A1').aktiv, false);
  assert.strictEqual(slot(n(), 'B2').aktiv, true);
  assert.strictEqual(slot(n(), 'B2').restProzent, 29);
  assert.strictEqual(slot(n(), 'B4').material, 'PETG-CF');
  assert.strictEqual(slot(n(), 'B4').farbe, '#000000');

  stand = tiefMerge(stand, { print: { command: 'push_status', ams: { ams: [{ id: '0', tray: [{ id: '1', tray_type: 'PLA', tray_color: 'FF0000FF', remain: 100, tray_uuid: 'AB12CD34EF5600000000000000000A2B' }] }] } } });
  assert.deepStrictEqual(slot(n(), 'A2'), {
    slot: 'A2', material: 'PLA', farbe: '#FF0000', restProzent: 100, rfid: 'AB12CD34EF5600000000000000000A2B', aktiv: false,
  });

  stand = tiefMerge(stand, { print: { command: 'push_status', ams: { tray_now: '254' } } });
  assert.strictEqual(slot(n(), 'ext').aktiv, true);
  assert.strictEqual(slot(n(), 'ext').farbe, '#00FF00');
  assert.strictEqual(slot(n(), 'ext').restProzent, null, 'remain der externen Rolle ist bedeutungslos');
  assert.strictEqual(n().slots.filter((x) => x.aktiv).length, 1);

  stand = tiefMerge(stand, { print: { command: 'push_status', ams: { tray_exist_bits: 'fb' } } });
  assert.deepStrictEqual(n().slots.map((x) => x.slot), ['A1', 'A2', 'A4', 'B1', 'B2', 'B3', 'B4', 'ext'], 'A3 leer');
  stand = tiefMerge(stand, { print: { command: 'push_status', ams: { ams_exist_bits: '0', tray_exist_bits: '0' } } });
  assert.deepStrictEqual(n().slots.map((x) => x.slot), ['ext'], 'AMS abgesteckt');
});

// ---- ohne AMS (so läuft die Farm): P2S, A2L, A1 ----

test('P2S ohne AMS: vir_slot 255 als einzige Rolle, aktiv über snow, task_id, Name getrimmt, keine Startzeit', () => {
  const leer = normalisieren(standNach('p2s-vir-slot.jsonl', 1), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(leer.status, 'bereit');
  assert.deepStrictEqual(leer.slots, [{ slot: 'ext', material: null, farbe: null, restProzent: null, rfid: null, aktiv: true }]);
  assert.deepStrictEqual(leer.temp, { duese: 26, dueseZiel: 0, bett: 24, bettZiel: 0, kammer: 27 });
  assert.deepStrictEqual(leer.jobKennung, { startZeit: null, taskId: null, moonrakerJobId: null });

  const vorbereiten = normalisieren(standNach('p2s-vir-slot.jsonl', 2), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(vorbereiten.status, 'vorbereiten');
  assert.strictEqual(vorbereiten.datei, '/data/Metadata/plate_1.gcode', 'subtask_name fehlt noch');
  assert.strictEqual(vorbereiten.jobKennung.taskId, '6456');
  assert.strictEqual(vorbereiten.jobKennung.startZeit, null);

  const mitName = normalisieren(standNach('p2s-vir-slot.jsonl', 3), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(mitName.datei, 'Schiene_1x_PETG', 'Leerzeichen am Ende entfernt');

  const druckt = normalisieren(standNach('p2s-vir-slot.jsonl', 5), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(druckt.status, 'druckt');
  assert.strictEqual(druckt.temp.kammer, 38, 'Kammer aus device.ctc');
  assert.strictEqual(druckt.slots[0].aktiv, true);
  assert.strictEqual(druckt.hinweis, undefined);

  const fertig = normalisieren(standNach('p2s-vir-slot.jsonl'), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(fertig.status, 'fertig');
  assert.strictEqual(fertig.jobKennung.taskId, '6456', 'Kennung bleibt nach Druckende');
  assert.strictEqual(fertig.temp.duese, 60.2);
});

test('Ohne AMS: externe Rolle aktiv, sobald ein Druck läuft (auch ohne tray_now/snow)', () => {
  const basis = { command: 'push_status', ams: { ams: [], ams_exist_bits: '0', tray_now: '255' }, vir_slot: [{ id: '255', tray_type: '' }] };
  const bereit = normalisieren({ print: { ...basis, gcode_state: 'IDLE' } }, { id: 'x' });
  assert.deepStrictEqual(bereit.slots.map((x) => [x.slot, x.aktiv]), [['ext', false]], 'ohne AMS immer sichtbar');
  for (const g of ['PREPARE', 'RUNNING', 'PAUSE']) {
    const z = normalisieren({ print: { ...basis, gcode_state: g } }, { id: 'x' });
    assert.strictEqual(z.slots[0].aktiv, true, g);
  }
  // offline: nichts „aktiv" raten
  assert.strictEqual(normalisieren({ print: { ...basis, gcode_state: 'RUNNING' } }, { id: 'x', online: false }).slots[0].aktiv, false);
  // vir_slot 255 vor 254 vor vt_tray
  const beide = normalisieren({
    print: {
      ...basis, gcode_state: 'IDLE',
      vir_slot: [{ id: '254', tray_type: 'PLA' }, { id: '255', tray_type: 'PETG' }], vt_tray: { id: '254', tray_type: 'ABS' },
    },
  }, { id: 'x' });
  assert.strictEqual(beide.slots[0].material, 'PETG');
  const nur254 = normalisieren({ print: { ...basis, vir_slot: [{ id: '254', tray_type: 'PLA' }], vt_tray: { tray_type: 'ABS' } } }, { id: 'x' });
  assert.strictEqual(nur254.slots[0].material, 'PLA');
});

test('A2L ohne AMS: Kammer ausgeblendet (Platzhalter 5), vir_slot ohne Material, snow leer → nicht aktiv', () => {
  const leer = normalisieren(standNach('a2l-normal.jsonl', 1), { id: 'a2l-1', modell: 'A2L' });
  assert.strictEqual(leer.temp.kammer, null);
  assert.strictEqual(normalisieren(standNach('a2l-normal.jsonl', 1), { id: 'a2l-1' }).temp.kammer, null,
    'ohne Modell: 5 °C ohne device.ctc gilt als Platzhalter');
  assert.deepStrictEqual(leer.slots, [{ slot: 'ext', material: null, farbe: null, restProzent: null, rfid: null, aktiv: false }]);
  const druckt = normalisieren(standNach('a2l-normal.jsonl', 4), { id: 'a2l-1', modell: 'A2L' });
  assert.strictEqual(druckt.status, 'druckt');
  assert.strictEqual(druckt.datei, 'Klemme_60');
  assert.strictEqual(druckt.jobKennung.taskId, '88001');
  assert.strictEqual(druckt.slots[0].aktiv, true);
  assert.strictEqual(druckt.temp.kammer, null);
  assert.strictEqual(druckt.temp.duese, 250);
});

test('A1 ohne AMS: vt_tray mit Werksvorgabe PLA, tray_now 254, Kammer ausgeblendet', () => {
  const z = normalisieren(standNach('a1-vt-tray.jsonl', 1), { id: 'a1-1', modell: 'A1' });
  assert.deepStrictEqual(z.slots, [{ slot: 'ext', material: 'PLA', farbe: '#FFFFFF', restProzent: null, rfid: null, aktiv: true }]);
  assert.strictEqual(z.temp.kammer, null);
  // P2S/X1 mit echtem Sensor: 5 °C bleibt stehen
  assert.strictEqual(normalisieren(standNach('a1-vt-tray.jsonl', 1), { id: 'x', modell: 'P2S' }).temp.kammer, 5);
  const fertig = normalisieren(standNach('a1-vt-tray.jsonl'), { id: 'a1-1', modell: 'A1' });
  assert.strictEqual(fertig.status, 'fertig');
  assert.strictEqual(fertig.datei, 'Klammer_16er_4x');
});

test('Rolle leer: stg_cur 6 + 07FF_8011 → Pause mit Hinweis, rot; nach dem Weiterdrucken weg', () => {
  const laeuft = normalisieren(standNach('runout.jsonl', 2), { id: 'a1-1', modell: 'A1' });
  assert.strictEqual(laeuft.hinweis, undefined);
  const pause = normalisieren(standNach('runout.jsonl', 3), { id: 'a1-1', modell: 'A1' });
  assert.strictEqual(pause.status, 'pause');
  assert.strictEqual(pause.hinweis, 'Pause: Rolle leer');
  assert.deepStrictEqual(pause.fehler, [
    { code: '07FF_2000_0002_0001', text: 'Externe Spule: Filament aufgebraucht', stufe: 'ernst', art: 'fehler' },
    { code: '07FF_8011', text: 'Externe Rolle: Filament ausgegangen', stufe: 'ernst', art: 'fehler' },
  ]);
  assert.strictEqual(ampelFuer({}, pause), 'rot');
  const neueRolle = normalisieren(standNach('runout.jsonl', 4), { id: 'a1-1', modell: 'A1' });
  assert.deepStrictEqual(neueRolle.fehler, []);
  assert.strictEqual(neueRolle.hinweis, 'Pause: Rolle leer', 'stg_cur 6 steht noch');
  assert.strictEqual(ampelFuer({}, neueRolle), 'gelb');
  const weiter = normalisieren(standNach('runout.jsonl', 5), { id: 'a1-1', modell: 'A1' });
  assert.strictEqual(weiter.status, 'druckt');
  assert.strictEqual(weiter.hinweis, undefined);
  assert.strictEqual(normalisieren({ print: { gcode_state: 'PAUSE', print_error: 0x07ff8010 } }, { id: 'x' }).hinweis, 'Pause: Filament klemmt');
  assert.strictEqual(normalisieren({ print: { gcode_state: 'IDLE', stg_cur: 6 } }, { id: 'x' }).hinweis, undefined, 'nur während eines Drucks');
});

test('Abbruch mit spätem FAILED: Code nur kurz sichtbar, Stufe info (färbt nicht rot)', () => {
  const code = normalisieren(standNach('abbruch-spaet.jsonl', 3), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(code.status, 'druckt');
  assert.deepStrictEqual(code.fehler, [{ code: '0500_400E', text: 'Druck abgebrochen', stufe: 'info', art: 'fehler' }]);
  assert.strictEqual(ampelFuer({}, code), 'gruen');
  assert.deepStrictEqual(normalisieren(standNach('abbruch-spaet.jsonl', 4), { id: 'p2s-1' }).fehler, []);
  const failed = normalisieren(standNach('abbruch-spaet.jsonl', 5), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(failed.status, 'fehler');
  assert.deepStrictEqual(failed.fehler, [], 'FAILED kommt ohne Code');
  assert.strictEqual(failed.datei, 'Klemme_60');
});

test('Rolle entfernt (P2S): snow 0xFFFF → nicht aktiv, HMS „kein Filament"; verheddert → rot', () => {
  const weg = normalisieren(standNach('rolle-entfernt.jsonl', 2), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(weg.slots[0].aktiv, false);
  assert.deepStrictEqual(weg.fehler, [{ code: '07FF_2000_0002_0002', text: 'Externe Rolle: kein Filament eingelegt', stufe: 'ernst', art: 'fehler' }]);
  const wieder = normalisieren(standNach('rolle-entfernt.jsonl', 3), { id: 'p2s-1', modell: 'P2S' });
  assert.strictEqual(wieder.slots[0].aktiv, true);
  assert.deepStrictEqual(wieder.fehler, []);
  const verheddert = normalisieren(standNach('rolle-entfernt.jsonl'), { id: 'p2s-1', modell: 'P2S' });
  assert.deepStrictEqual(verheddert.fehler, [{ code: '07FF_6000_0002_0001', text: 'Externe Rolle: Filament verheddert oder klemmt', stufe: 'ernst', art: 'fehler' }]);
  // im Leerlauf (Rolle eben gewechselt) nur gelb – rot erst, wenn ein Druck deswegen steht
  assert.strictEqual(verheddert.status, 'bereit');
  assert.strictEqual(ampelFuer({}, verheddert), 'gelb');
  assert.strictEqual(ampelFuer({}, { ...verheddert, status: 'pause' }), 'rot');
  // auch wenn der Drucker den Code milder meldet (Stufe 3) → mindestens „ernst"
  assert.deepStrictEqual(hms.hmsEintrag({ attr: 0x07ff6000, code: 0x00030001 }), { code: '07FF_6000_0003_0001', text: null, stufe: 'ernst', art: 'fehler' });
  assert.strictEqual(hms.hmsEintrag({ attr: 0x07ff6000, code: 0x00010001 }).stufe, 'fatal', 'schwerer bleibt schwerer');
  assert.strictEqual(hms.hmsEintrag({ attr: 0x07ff6000, code: 0x00030002 }).stufe, 'normal', 'andere Codes unverändert');
});

test('Rollenwechsel ohne AMS (A1): Material umgestellt, entladen, neue Rolle geladen', () => {
  const vorgabe = normalisieren(standNach('rolle-wechsel.jsonl', 1), { id: 'a1-1', modell: 'A1' });
  assert.strictEqual(vorgabe.slots[0].material, 'PLA');
  const petg = normalisieren(standNach('rolle-wechsel.jsonl', 2), { id: 'a1-1', modell: 'A1' });
  assert.deepStrictEqual(petg.slots, [{ slot: 'ext', material: 'PETG', farbe: '#000000', restProzent: null, rfid: null, aktiv: true }]);
  const entladen = normalisieren(standNach('rolle-wechsel.jsonl', 3), { id: 'a1-1', modell: 'A1' });
  assert.strictEqual(entladen.slots[0].aktiv, false);
  const neu = normalisieren(standNach('rolle-wechsel.jsonl'), { id: 'a1-1', modell: 'A1' });
  assert.strictEqual(neu.slots[0].aktiv, true);
  assert.strictEqual(neu.slots[0].farbe, '#1C1C1C');
  assert.strictEqual(neu.slots[0].material, 'PETG');
});

test('offline: Status offline, letzte Werte bleiben erhalten', () => {
  const z = normalisieren(standNach('druck-normal.jsonl', 6), { id: 'p', online: false, sync: false, zeit: 5 });
  assert.strictEqual(z.status, 'offline');
  assert.strictEqual(z.rohStatus, 'RUNNING');
  assert.strictEqual(z.online, false);
  assert.strictEqual(z.prozent, 50);
});

test('Unbekannte oder kaputte Formen werfen nie', () => {
  const kaputt = [
    undefined, null, 42, 'text', [], {}, { print: null }, { print: [] }, { print: 'x' },
    { print: { ams: 'x', hms: 'x', vt_tray: 5, gcode_state: 7, mc_percent: 'abc', device: 1 } },
    { print: { ams: { ams: [null, 5, { id: 'x', tray: 'y' }, { id: '0', tray: [null, { id: 'q' }, { id: '1', remain: 'viel' }] }], tray_exist_bits: 'zz', tray_now: {} } } },
    { print: { hms: [null, {}, { attr: 'x', code: -1 }, { attr: 2 ** 40, code: 1 }], print_error: 'abc' } },
    { print: { device: { extruder: { info: 'x' }, ctc: { info: null } } } },
    { print: { gcode_start_time: 'abc', task_id: { a: 1 }, subtask_name: ['x'] } },
  ];
  for (const roh of kaputt) {
    const z = normalisieren(roh, { id: 'x' });
    assert.ok(Array.isArray(z.slots) && Array.isArray(z.fehler), JSON.stringify(roh));
    assert.strictEqual(typeof z.status, 'string');
  }
  const z = normalisieren({ print: { gcode_state: 'RUNNING' } }, { id: 'x' });
  assert.strictEqual(z.prozent, null);
  assert.deepStrictEqual(z.temp, { duese: null, dueseZiel: null, bett: null, bettZiel: null, kammer: null });
});

test('Neueres Layout (H2-artig): gepackte Temperaturen als Rückfall, vir_slot als ext', () => {
  const roh = {
    print: {
      gcode_state: 'RUNNING',
      bed_temper: 65,
      device: { extruder: { info: [{ id: 0, temp: (250 << 16) | 248 }] }, ctc: { info: { temp: 35 } } },
      vir_slot: [{ id: '254', tray_type: 'PETG', tray_color: '112233FF', remain: -1 }],
      ams: { tray_now: '254' },
    },
  };
  const z = normalisieren(roh, { id: 'x' });
  assert.strictEqual(z.temp.duese, 248);
  assert.strictEqual(z.temp.dueseZiel, 250);
  assert.strictEqual(z.temp.kammer, 35);
  assert.strictEqual(z.temp.bett, 65);
  assert.deepStrictEqual(z.slots, [{ slot: 'ext', material: 'PETG', farbe: '#112233', restProzent: null, rfid: null, aktiv: true }]);
});

test('Farbe, HMS-Codes und Texte', () => {
  assert.strictEqual(farbe('F2F2F2FF'), '#F2F2F2');
  assert.strictEqual(farbe('a1b2c3'), '#A1B2C3');
  assert.strictEqual(farbe('00000000'), null);
  assert.strictEqual(farbe('xyz'), null);
  assert.strictEqual(farbe(null), null);

  assert.strictEqual(hms.hmsCode(0x07002100, 0x00020001), '0700_2100_0002_0001');
  assert.strictEqual(hms.hmsCode(0x0C000300, 0x00030008), '0C00_0300_0003_0008');
  assert.strictEqual(hms.hmsCode('117448704', '131073'), '0700_2000_0002_0001');
  assert.strictEqual(hms.hmsCode(-1, 1), null);
  assert.strictEqual(hms.code32(50348044), '0300_400C');
  assert.deepStrictEqual(hms.druckFehlerEintrag(50348044), { code: '0300_400C', text: 'Druck abgebrochen', stufe: 'info', art: 'fehler' });
  assert.deepStrictEqual(hms.druckFehlerEintrag(0x0500400e), { code: '0500_400E', text: 'Druck abgebrochen', stufe: 'info', art: 'fehler' });
  assert.deepStrictEqual(hms.druckFehlerEintrag(0x07ff8010), { code: '07FF_8010', text: 'Externe Rolle: Filament klemmt oder ist verheddert', stufe: 'ernst', art: 'fehler' });
  assert.deepStrictEqual(hms.druckFehlerEintrag(0x07ff8030), { code: '07FF_8030', text: 'Externe Rolle: Filament aufgebraucht', stufe: 'ernst', art: 'fehler' });
  assert.deepStrictEqual(hms.druckFehlerEintrag(0x12345678), { code: '1234_5678', text: null, stufe: null, art: 'fehler' }, 'unbekannt → Stufe null (rot)');
  assert.strictEqual(hms.druckFehlerEintrag(0), null);
  assert.strictEqual(hms.druckFehlerEintrag('0'), null);
  assert.deepStrictEqual(hms.hmsEintrag({ attr: 0x07002100, code: 0x00020001 }), { code: '0700_2100_0002_0001', text: 'AMS A Slot 2: Filament aufgebraucht', stufe: 'ernst', art: 'fehler' });
  assert.strictEqual(hms.hmsStufe(0x00040001), 'info');
  assert.strictEqual(hms.hmsStufe(0x00010001), 'fatal');
  assert.strictEqual(hms.hmsText('0701_2300_0002_0001'), 'AMS B Slot 4: Filament aufgebraucht');
  assert.strictEqual(hms.hmsText('07FF_2000_0002_0001'), 'Externe Spule: Filament aufgebraucht');
  assert.strictEqual(hms.hmsText('1234_5678_9ABC_DEF0'), null);

  // doppelte HMS-Einträge nur einmal
  const z = normalisieren({ print: { hms: [{ attr: 1, code: 2 }, { attr: 1, code: 2 }], print_error: 0 } }, { id: 'x' });
  assert.deepStrictEqual(z.fehler, [{ code: '0000_0001_0000_0002', text: null, stufe: null, art: 'fehler' }]);
});
