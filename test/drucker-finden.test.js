// tools/drucker-finden.js: Bambu-Ankündigungen (SSDP) lesen – hört nur zu, sendet nichts
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { ankuendigungLesen, finden } = require('../tools/drucker-finden');

const ANKUENDIGUNG = [
  'NOTIFY * HTTP/1.1',
  'HOST: 239.255.255.250:1990',
  'Server: UPnP/1.0',
  'Location: 192.0.2.57',
  'NT: urn:bambulab-com:device:3dprinter:1',
  'USN: BSP00A000000057',
  'Cache-Control: max-age=1800',
  'DevModel.bambu.com: C12',
  'DevName.bambu.com: P2S-1',
  'DevSignal.bambu.com: -48',
  'DevConnect.bambu.com: cloud',
  'DevBind.bambu.com: occupied',
  'DevVersion.bambu.com: 01.08.00.00',
  '', '',
].join('\r\n');

test('Ankündigung lesen: IP, Seriennummer, Modell, Name – fremde Nachrichten fallen weg', () => {
  assert.deepStrictEqual(ankuendigungLesen(ANKUENDIGUNG, '198.51.100.9'), {
    ip: '192.0.2.57', seriennummer: 'BSP00A000000057', modellCode: 'C12', modell: 'P1S', name: 'P2S-1',
    verbindung: 'cloud', signal: '-48', firmware: '01.08.00.00',
  });
  const unbekannt = ankuendigungLesen(ANKUENDIGUNG.replace('C12', 'X9').replace('Location: 192.0.2.57', 'Location: kaputt'), '198.51.100.9');
  assert.deepStrictEqual([unbekannt.modell, unbekannt.ip], ['unbekannt (X9)', '198.51.100.9'], 'ohne gültige Location zählt der Absender');
  assert.strictEqual(ankuendigungLesen(ANKUENDIGUNG.replace('C12', 'N7')).modell, 'P2S', 'an P2S beobachtet');
  assert.strictEqual(ankuendigungLesen(ANKUENDIGUNG.replace('C12', 'N9')).modell, 'A2L', 'an einer A2L beobachtet');
  assert.strictEqual(ankuendigungLesen('M-SEARCH * HTTP/1.1\r\nST: ssdp:all\r\n\r\n'), null, 'keine Ankündigung');
  assert.strictEqual(ankuendigungLesen('NOTIFY * HTTP/1.1\r\nNT: urn:schemas-upnp-org:device:MediaRenderer:1\r\nUSN: tv\r\n\r\n'), null, 'kein Bambu-Gerät');
});

test('Zuhören: jede Seriennummer einmal, nach IP sortiert', async () => {
  const frei = await new Promise((ok) => { const s = dgram.createSocket('udp4'); s.bind(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const laeuft = finden({ sekunden: 0.6, ports: [frei] });
  await new Promise((r) => setTimeout(r, 150));
  const sender = dgram.createSocket('udp4');
  const senden = (text) => new Promise((ok) => sender.send(Buffer.from(text), frei, '127.0.0.1', ok));
  await senden(ANKUENDIGUNG);
  await senden(ANKUENDIGUNG); // dieselbe Ankündigung wiederholt
  await senden(ANKUENDIGUNG.replace('BSP00A000000057', 'BSP00B000000012').replace('192.0.2.57', '192.0.2.12'));
  sender.close();
  const { drucker } = await laeuft;
  assert.deepStrictEqual(drucker.map((d) => `${d.ip} ${d.seriennummer}`), ['192.0.2.12 BSP00B000000012', '192.0.2.57 BSP00A000000057']);
});

test('STATISCH: drucker-finden sendet nichts (kein .send( im Werkzeug)', () => {
  const quelle = fs.readFileSync(path.join(__dirname, '..', 'tools', 'drucker-finden.js'), 'utf8');
  assert.ok(!/\.send\(/.test(quelle));
});

test('Sicherheitsprüfung 18.11.: Steuerzeichen aus der Ankündigung nie ins Terminal, kein Prototyp-Nachschlag; require() startet nicht', () => {
  const r = ankuendigungLesen('NOTIFY * HTTP/1.1\r\nNT: urn:bambulab-com:device:3dprinter:1\r\nLocation: 192.0.2.5\r\n'
    + `DevName.bambu.com: \u001b]0;falsch\u0007\u001b[2JName${'x'.repeat(200)}\r\nDevModel.bambu.com: constructor\r\n`, '192.0.2.5');
  assert.ok(!/[\u0000-\u001f\u007f]/.test(JSON.stringify(Object.values(r)).replace(/\\u/g, '')), JSON.stringify(r));
  assert.ok(r.name.length <= 80 && !r.name.includes('\u001b'));
  assert.strictEqual(r.modell, 'unbekannt (constructor)');
  // Modul geladen statt aufgerufen: hört nicht von selbst 30 s zu (dieser Test liefe sonst 30 s)
  const quelle = require('fs').readFileSync(require('path').join(__dirname, '..', 'tools', 'drucker-finden.js'), 'utf8');
  assert.ok(quelle.includes("if (require.main === module || module.id === '[stdin]') main();"));
});
