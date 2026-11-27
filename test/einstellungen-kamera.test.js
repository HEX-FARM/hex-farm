// Einstellungen → Kameras: Tabelle statt rohem JSON, Fehlertexte escapt
const test = require('node:test');
const assert = require('node:assert');
const { kameraHtml } = require('../src/web/seiten/einstellungen');

const JETZT = Date.UTC(2026, 9, 13, 10, 0);
const DRUCKER = [
  { id: 'p2s-1', name: 'P2S-1', kamera: 'rtsps', aktiv: 1 },
  { id: 'a1-1', name: 'A1 PrintFlow', kamera: 'bambu6000', aktiv: 1 },
  { id: 'e5m-1', name: 'Ender-5 Max', kamera: 'keine', aktiv: 1 },
  { id: 'alt', name: 'Alt', kamera: 'rtsps', aktiv: 0 },
];
const relay = (extra) => ({
  id: 'p2s-1', laeuft: true, modus: 'live', abonnenten: 0, gesperrt: false, sperreRestS: 0, neustartGeplant: false,
  bildZeit: JETZT - 12000, bilderSeitStart: 40, starts: 2, fehler: null, fehlerZeit: null, ...extra,
});

test('Kamera-Status: eine Zeile je aktivem Drucker mit Kamera, Zustand in Worten', () => {
  const html = kameraHtml(DRUCKER, { max: 8, aktiv: 1, relays: [relay({ abonnenten: 2 })] }, JETZT);
  assert.ok(!html.includes('{') && !html.includes('"laeuft"'), 'kein rohes JSON');
  assert.ok(html.includes('1 von höchstens 8 Kamera-Verbindungen aktiv'));
  assert.ok(html.includes('läuft · Live-Bilder · 2 Live-Ansichten') && html.includes('vor 12 s'));
  assert.ok(html.includes('A1 PrintFlow') && html.includes('noch nicht angefragt'));
  assert.ok(!html.includes('Ender-5 Max'), 'ohne Kamera keine Zeile');
  assert.ok(!html.includes('>Alt<'), 'inaktive Drucker fehlen');
});

test('Kamera-Status: gesperrt, Neuverbindung, Fehler escapt', () => {
  const gesperrt = kameraHtml(DRUCKER, { max: 8, aktiv: 0, relays: [relay({ laeuft: false, gesperrt: true, sperreRestS: 42 })] }, JETZT);
  assert.ok(gesperrt.includes('freigegeben (noch 42 s)'));
  const fehler = kameraHtml(DRUCKER, {
    max: 8, aktiv: 0, relays: [relay({ laeuft: false, neustartGeplant: true, fehler: '<script>x</script>', fehlerZeit: JETZT - 300000 })],
  }, JETZT);
  assert.ok(fehler.includes('verbindet neu') && fehler.includes('&lt;script&gt;x&lt;/script&gt; (vor 5 min)'));
  assert.ok(fehler.includes('<tr class="fehler">'));
  assert.ok(kameraHtml(DRUCKER, null, JETZT).includes('Kameradienst nicht aktiv'));
});

test('Kamera-Status: zwei Töpfe in der Kopfzeile, Abweisung an der Grenze unter „Fehler“', () => {
  const html = kameraHtml(DRUCKER, {
    max: 1, aktiv: 1, max6000: 4, aktiv6000: 0,
    relays: [relay({ laeuft: false, abweisung: 'Kamera belegt – höchstens 1 gleichzeitig, eine andere wird gerade angesehen', abweisungZeit: JETZT - 8000 })],
  }, JETZT);
  assert.ok(html.includes('Kameras über ffmpeg (z. B. P2S): 1 von höchstens 1 aktiv'));
  assert.ok(html.includes('Port-6000-Kameras (z. B. A1, A2L): 0 von höchstens 4 aktiv'));
  assert.ok(html.includes('Kamera belegt – höchstens 1 gleichzeitig, eine andere wird gerade angesehen (vor 8 s)'));
});
