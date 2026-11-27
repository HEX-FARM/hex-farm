const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const nurLesen = require('../src/drucker/nurLesen');

// Minimaler Client, der Aufrufe mitschreibt
function falscherClient() {
  const gesendet = [];
  return { gesendet, publish(topic, text, opts) { gesendet.push({ topic, inhalt: JSON.parse(text), opts }); } };
}

test('Erlaubt sind genau pushing.pushall und info.get_version', () => {
  assert.deepStrictEqual([...nurLesen.ERLAUBTE_BEFEHLE].sort(), ['info.get_version', 'pushing.pushall']);
  const c = falscherClient();
  const gemeldet = [];
  const e1 = nurLesen.sendeNurLesen(c, 'SN123', 'pushing.pushall', (e) => gemeldet.push(e));
  const e2 = nurLesen.sendeNurLesen(c, 'SN123', 'info.get_version', (e) => gemeldet.push(e));
  assert.strictEqual(c.gesendet.length, 2);
  assert.strictEqual(c.gesendet[0].topic, 'device/SN123/request');
  assert.strictEqual(c.gesendet[0].inhalt.pushing.command, 'pushall');
  assert.strictEqual(c.gesendet[1].inhalt.info.command, 'get_version');
  assert.deepStrictEqual(gemeldet, [e1, e2], 'jede Nachricht wird gemeldet');
  assert.strictEqual(e1.ziel, 'device/SN123/request');
  assert.deepStrictEqual(e1.inhalt, c.gesendet[0].inhalt);
  assert.strictEqual(typeof e1.zeit, 'number');
});

test('Alles andere wirft – und es wird nichts gesendet oder gemeldet', () => {
  const verboten = [
    'print.stop', 'print.pause', 'print.resume', 'print.gcode_line', 'print.project_file', 'print.print_speed',
    'print.ams_change_filament', 'print.ams_filament_setting', 'print.calibration', 'print.unload_filament',
    'system.ledctrl', 'system.get_access_code', 'camera.ipcam_record_set', 'upgrade.start', 'xcam.xcam_control_set',
    'pushall', 'pushing', 'pushing.start', 'info.get_version ', 'PUSHING.PUSHALL', '', null, undefined, 42,
    { pushing: { command: 'pushall' } }, ['pushing.pushall'],
  ];
  const c = falscherClient();
  let gemeldet = 0;
  for (const befehl of verboten) {
    assert.throws(() => nurLesen.sendeNurLesen(c, 'SN123', befehl, () => { gemeldet += 1; }), /nicht erlaubt/, String(befehl));
    assert.throws(() => nurLesen.anfrageBauen(befehl), /nicht erlaubt/);
  }
  assert.strictEqual(c.gesendet.length, 0);
  assert.strictEqual(gemeldet, 0);
});

test('Seriennummer mit MQTT-Platzhaltern oder Pfadtrennern wird abgelehnt', () => {
  const c = falscherClient();
  for (const sn of ['#', '+', 'a/b', 'SN/../x', '', null, 'SN 1', 'x'.repeat(65)]) {
    assert.throws(() => nurLesen.sendeNurLesen(c, sn, 'pushing.pushall'), /Seriennummer/, String(sn));
  }
  assert.strictEqual(c.gesendet.length, 0);
});

test('STATISCH: „.publish(" kommt in src/ nur in src/drucker/nurLesen.js vor', () => {
  const src = path.join(__dirname, '..', 'src');
  const erlaubt = path.join(src, 'drucker', 'nurLesen.js');
  const treffer = [];
  let dateien = 0;
  (function durchsuchen(ordner) {
    for (const eintrag of fs.readdirSync(ordner, { withFileTypes: true })) {
      const p = path.join(ordner, eintrag.name);
      if (eintrag.isDirectory()) { durchsuchen(p); continue; }
      if (!eintrag.isFile()) continue;
      dateien += 1;
      const text = fs.readFileSync(p, 'utf8');
      // auch „.publish (" und ['publish'] abfangen
      if (/\.\s*publish\s*\(|\[\s*['"`]publish['"`]\s*\]/.test(text) && p !== erlaubt) treffer.push(path.relative(src, p));
    }
  }(src));
  assert.ok(dateien > 5, 'src/ wurde durchsucht');
  assert.deepStrictEqual(treffer, [], `publish außerhalb von nurLesen.js: ${treffer.join(', ')}`);
  assert.match(fs.readFileSync(erlaubt, 'utf8'), /\.publish\(/, 'nurLesen.js sendet selbst');
});

test('Moonraker: erlaubte GET-Pfade werden zu URLs', () => {
  const basis = 'http://192.0.2.10:7125';
  for (const pfad of [
    '/printer/objects/query?print_stats&virtual_sdcard',
    '/printer/info',
    '/server/info',
    '/server/history/list?limit=1&order=desc',
    '/server/history/job?uid=00001A',
  ]) {
    const url = nurLesen.moonrakerUrl(basis, pfad);
    assert.strictEqual(url.origin, 'http://192.0.2.10:7125');
  }
});

test('Moonraker: andere Methoden und Pfade werfen', async () => {
  const basis = 'http://192.0.2.10:7125';
  // (undefined = Vorgabe GET)
  for (const m of ['POST', 'DELETE', 'PUT', 'get', 'HEAD', '', null]) {
    assert.throws(() => nurLesen.moonrakerUrl(basis, '/printer/info', m), /nicht erlaubt/, String(m));
  }
  for (const pfad of [
    '/printer/gcode/script?script=G28', '/printer/print/start', '/printer/print/cancel', '/printer/print/pause',
    '/printer/emergency_stop', '/printer/restart', '/machine/reboot', '/machine/shutdown', '/server/files/upload',
    '/printer/info/../gcode/script', '/printer/info/%2e%2e/gcode/script', '/printer/objects/subscribe',
    '/printer/infoX', '/printer/info/x', '//evil.example/printer/info', 'http://evil.example/printer/info',
    'printer/info', '\\\\evil/printer/info', '', null,
  ]) {
    assert.throws(() => nurLesen.moonrakerUrl(basis, pfad), /nicht erlaubt/, String(pfad));
  }
  assert.throws(() => nurLesen.moonrakerUrl('file:///etc', '/printer/info'), /nur http/);
  await assert.rejects(nurLesen.moonrakerAnfrage(basis, '/printer/info', { methode: 'POST' }), /nicht erlaubt/);
  await assert.rejects(nurLesen.moonrakerGet(basis, '/printer/gcode/script?script=G28'), /nicht erlaubt/);
});
