const test = require('node:test');
const assert = require('node:assert');
const { tiefMerge } = require('../src/drucker/tiefMerge');
const { szenarioLesen } = require('./helfer/fakeBambu');

const tiefGefroren = (o) => {
  if (o && typeof o === 'object') {
    Object.values(o).forEach(tiefGefroren);
    Object.freeze(o);
  }
  return o;
};

test('Objekte werden rekursiv zusammengeführt, Werte überschrieben', () => {
  const alt = { print: { a: 1, b: { c: 2, d: 3 }, e: 'x' } };
  const erg = tiefMerge(alt, { print: { b: { c: 20 }, e: null, f: 5 } });
  assert.deepStrictEqual(erg, { print: { a: 1, b: { c: 20, d: 3 }, e: null, f: 5 } });
});

test('Merge ist rein: Eingaben bleiben unverändert', () => {
  const alt = tiefGefroren({ print: { ams: { ams: [{ id: '0', tray: [{ id: '0', remain: 50 }] }] }, hms: [{ attr: 1, code: 2 }] } });
  const delta = tiefGefroren({ print: { ams: { ams: [{ id: '0', tray: [{ id: '0', remain: 40 }] }] }, hms: [] } });
  const erg = tiefMerge(alt, delta); // würde bei Veränderung eines gefrorenen Objekts werfen
  assert.strictEqual(erg.print.ams.ams[0].tray[0].remain, 40);
  assert.strictEqual(alt.print.ams.ams[0].tray[0].remain, 50);
  // Ergebnis teilt keine Objekte mit dem Delta
  assert.notStrictEqual(erg.print.ams.ams[0], delta.print.ams.ams[0]);
});

test('AMS-Einheiten und Trays werden über id zusammengeführt', () => {
  const alt = {
    print: {
      ams: {
        tray_now: '0',
        ams: [
          { id: '0', humidity: '4', tray: [{ id: '0', remain: 80, tray_type: 'PETG' }, { id: '1', remain: 60, tray_type: 'PETG' }] },
          { id: '1', humidity: '5', tray: [{ id: '0', remain: 90, tray_type: 'PLA' }] },
        ],
      },
    },
  };
  const erg = tiefMerge(alt, { print: { ams: { ams: [{ id: '0', tray: [{ id: '1', remain: 55 }, { id: '2', tray_type: 'ABS' }] }] } } });
  assert.strictEqual(erg.print.ams.tray_now, '0');
  assert.strictEqual(erg.print.ams.ams.length, 2, 'Einheit 1 bleibt erhalten');
  assert.strictEqual(erg.print.ams.ams[0].humidity, '4');
  assert.deepStrictEqual(erg.print.ams.ams[0].tray, [
    { id: '0', remain: 80, tray_type: 'PETG' },
    { id: '1', remain: 55, tray_type: 'PETG' },
    { id: '2', tray_type: 'ABS' },
  ]);
  assert.deepStrictEqual(erg.print.ams.ams[1], alt.print.ams.ams[1]);
});

test('Neue AMS-Einheit wird angehängt; Einträge ohne id ersetzen die Liste', () => {
  const alt = { print: { ams: { ams: [{ id: '0', tray: [] }] } } };
  const mitNeuer = tiefMerge(alt, { print: { ams: { ams: [{ id: '1', tray: [{ id: '0' }] }] } } });
  assert.deepStrictEqual(mitNeuer.print.ams.ams.map((a) => a.id), ['0', '1']);
  const ohneId = tiefMerge(alt, { print: { ams: { ams: [{ humidity: '3' }] } } });
  assert.deepStrictEqual(ohneId.print.ams.ams, [{ humidity: '3' }]);
});

test('hms wird immer komplett ersetzt, auch durch leere Liste', () => {
  const alt = { print: { hms: [{ attr: 1, code: 1 }, { attr: 2, code: 2 }] } };
  assert.deepStrictEqual(tiefMerge(alt, { print: { hms: [{ attr: 3, code: 3 }] } }).print.hms, [{ attr: 3, code: 3 }]);
  assert.deepStrictEqual(tiefMerge(alt, { print: { hms: [] } }).print.hms, []);
  assert.strictEqual(tiefMerge(alt, { print: { x: 1 } }).print.hms.length, 2, 'ohne hms im Delta bleibt die Liste');
});

test('lights_report wird über node zusammengeführt', () => {
  const alt = { print: { lights_report: [{ node: 'chamber_light', mode: 'on' }, { node: 'work_light', mode: 'flashing' }] } };
  const erg = tiefMerge(alt, { print: { lights_report: [{ node: 'chamber_light', mode: 'off' }] } });
  assert.deepStrictEqual(erg.print.lights_report, [{ node: 'chamber_light', mode: 'off' }, { node: 'work_light', mode: 'flashing' }]);
});

test('andere Arrays werden ersetzt', () => {
  const alt = { print: { stg: [1, 2, 3], filam_bak: [{ id: 1 }] } };
  const erg = tiefMerge(alt, { print: { stg: [4], filam_bak: [] } });
  assert.deepStrictEqual(erg.print.stg, [4]);
  assert.deepStrictEqual(erg.print.filam_bak, []);
});

test('Typwechsel und leere Eingaben werfen nicht', () => {
  assert.deepStrictEqual(tiefMerge(undefined, { a: 1 }), { a: 1 });
  assert.deepStrictEqual(tiefMerge({ a: 1 }, null), { a: 1 });
  assert.deepStrictEqual(tiefMerge({ a: { b: 1 } }, { a: 5 }), { a: 5 });
  assert.deepStrictEqual(tiefMerge({ a: 5 }, { a: { b: 1 } }), { a: { b: 1 } });
  assert.deepStrictEqual(tiefMerge({ print: { ams: { ams: 'kaputt' } } }, { print: { ams: { ams: [{ id: '0' }] } } }).print.ams.ams, [{ id: '0' }]);
});

test('__proto__ aus JSON wird nie übernommen', () => {
  const delta = JSON.parse('{"print":{"__proto__":{"boese":true},"a":1}}');
  const erg = tiefMerge({}, delta);
  assert.strictEqual(erg.print.a, 1);
  assert.strictEqual(erg.print.boese, undefined);
  assert.strictEqual({}.boese, undefined);
});

test('Szenario „voll-und-delta": Deltas bauen den Gesamtstand korrekt', () => {
  let stand = {};
  for (const { msg } of szenarioLesen('voll-und-delta.jsonl').slice(0, 5)) stand = tiefMerge(stand, msg);
  const p = stand.print;
  assert.strictEqual(p.bed_temper, 30.5);
  assert.strictEqual(p.nozzle_temper, 45.2);
  assert.strictEqual(p.ams.ams[0].humidity, '3');
  assert.strictEqual(p.ams.ams[0].tray[1].remain, 55);
  assert.strictEqual(p.ams.ams[0].tray[1].tray_type, 'PETG', 'übrige Tray-Felder bleiben');
  assert.strictEqual(p.ams.ams[0].tray.length, 4);
  assert.deepStrictEqual(p.lights_report.map((l) => l.mode), ['off', 'flashing']);
  assert.strictEqual(p.hms.length, 1);
  assert.strictEqual(p.gcode_state, 'IDLE');
});

test('vir_slot und device.extruder.info werden über id zusammengeführt (P2S/A2L)', () => {
  const alt = {
    print: {
      vir_slot: [{ id: '255', tray_type: 'PETG', tray_color: '000000FF' }],
      device: { extruder: { state: 1, info: [{ id: 0, snow: 0xff00, temp: 16711934, hnow: 0 }] }, ctc: { info: { temp: 40 } } },
    },
  };
  const erg = tiefMerge(alt, {
    print: {
      vir_slot: [{ id: '255', tray_color: '1C1C1CFF' }],
      device: { extruder: { info: [{ id: 0, temp: 250 }] } },
    },
  });
  assert.deepStrictEqual(erg.print.vir_slot, [{ id: '255', tray_type: 'PETG', tray_color: '1C1C1CFF' }]);
  assert.deepStrictEqual(erg.print.device.extruder.info, [{ id: 0, snow: 0xff00, temp: 250, hnow: 0 }], 'snow bleibt erhalten');
  assert.strictEqual(erg.print.device.extruder.state, 1);
  assert.strictEqual(erg.print.device.ctc.info.temp, 40);
  // zweite Düse (H2) wird angehängt
  const zwei = tiefMerge(erg, { print: { device: { extruder: { info: [{ id: 1, snow: 0xffff }] } } } });
  assert.deepStrictEqual(zwei.print.device.extruder.info.map((e) => e.id), [0, 1]);
});

test('S7: Tiefenlimit – tiefer als 32 Ebenen wird ignoriert, kein Stapelüberlauf', () => {
  const { MAX_TIEFE } = require('../src/drucker/tiefMerge');
  assert.strictEqual(MAX_TIEFE, 32);
  const n = 200000;
  const tief = JSON.parse(`{"print":{"command":"push_status","ok":1,"x":${'{"a":'.repeat(n)}1${'}'.repeat(n)},"l":${'['.repeat(n)}${']'.repeat(n)}}}`);
  const erg = tiefMerge({ print: { alt: true } }, tief);
  assert.strictEqual(erg.print.ok, 1);
  assert.strictEqual(erg.print.alt, true);
  let tiefe = 0;
  let w = erg;
  while (w && typeof w === 'object') {
    w = Array.isArray(w) ? w[0] : (w.print || w.x || w.a);
    tiefe += 1;
  }
  assert.ok(tiefe <= 34, `Tiefe ${tiefe}`);
  assert.doesNotThrow(() => JSON.stringify(erg));
  // flache echte Nachrichten bleiben unverändert
  const voll = szenarioLesen('p2s-vir-slot.jsonl')[0].msg;
  assert.deepStrictEqual(tiefMerge({}, voll), voll);
});
