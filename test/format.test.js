// Anzeige-Formate der Übersicht: kurze Dauer, Tages-Wörter, „seit …", Rollenrest.
// Feste Zeitzone Europe/Berlin (config.ZEITZONE kommt aus TZ).
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const config = require('../src/config');
const f = require('../src/web/format');

const MIN = 60000;
// 29.09.2026 (Dienstag) 10:00 MESZ
const JETZT = Date.UTC(2026, 8, 29, 8, 0);
const lokal = (tag, std, min = 0) => Date.UTC(2026, 8, tag, std - 2, min); // MESZ = UTC+2

test('Zeitzone für die Tests ist Europe/Berlin', () => {
  assert.strictEqual(config.ZEITZONE, 'Europe/Berlin');
});

test('dauerKurz: „2 h 13", „45 min", „1 d 1 h"', () => {
  assert.strictEqual(f.dauerKurz(0), '0 min');
  assert.strictEqual(f.dauerKurz(45), '45 min');
  assert.strictEqual(f.dauerKurz(59.6), '1 h');
  assert.strictEqual(f.dauerKurz(60), '1 h');
  assert.strictEqual(f.dauerKurz(133), '2 h 13');
  assert.strictEqual(f.dauerKurz(125), '2 h 05');
  assert.strictEqual(f.dauerKurz(1440), '1 d');
  assert.strictEqual(f.dauerKurz(1500), '1 d 1 h');
  assert.strictEqual(f.dauerKurz(-5), '0 min');
  assert.strictEqual(f.dauerKurz(null), '–');
  assert.strictEqual(f.dauerKurz(NaN), '–');
});

test('endeText: heute / morgen / gestern / Wochentag / Datum', () => {
  assert.strictEqual(f.endeText(lokal(29, 17, 45), JETZT), 'heute 17:45');
  assert.strictEqual(f.endeText(lokal(30, 3, 10), JETZT), 'morgen 03:10');
  assert.strictEqual(f.endeText(lokal(28, 22, 15), JETZT), 'gestern 22:15');
  assert.strictEqual(f.endeText(Date.UTC(2026, 9, 1, 12, 0), JETZT), 'Do 14:00');
  assert.strictEqual(f.endeText(Date.UTC(2026, 9, 5, 12, 0), JETZT), 'Mo 14:00');
  assert.strictEqual(f.endeText(Date.UTC(2026, 9, 7, 12, 0), JETZT), '07.10. 14:00');
  assert.strictEqual(f.endeText(null, JETZT), '–');
});

test('endeText: Mitternacht und Umstellung auf Winterzeit', () => {
  const spaet = lokal(29, 23, 50);
  assert.strictEqual(f.endeText(spaet + 20 * MIN, spaet), 'morgen 00:10');
  assert.strictEqual(f.endeText(spaet + 5 * MIN, spaet), 'heute 23:55');
  // 24.10.2026 22:00 MESZ + 5 h → 25.10. 02:00 MEZ (Uhr wurde um 03:00 auf 02:00 gestellt)
  const vorher = Date.UTC(2026, 9, 24, 20, 0);
  assert.strictEqual(f.endeText(vorher + 5 * 60 * MIN, vorher), 'morgen 02:00');
});

test('seitText: „seit 3 min", „seit 1 h 20", abgerundet', () => {
  assert.strictEqual(f.seitText(JETZT - 80 * MIN, JETZT), 'seit 1 h 20');
  assert.strictEqual(f.seitText(JETZT - 3 * MIN - 50000, JETZT), 'seit 3 min');
  assert.strictEqual(f.seitText(JETZT - 30000, JETZT), 'seit < 1 min');
  assert.strictEqual(f.seitText(JETZT - 2 * 24 * 60 * MIN, JETZT), 'seit 2 d');
  assert.strictEqual(f.seitText(null, JETZT), '');
});

test('gewichtKurz: „1,8 kg", „850 g", nie negativ', () => {
  assert.strictEqual(f.gewichtKurz(1834), '1,8 kg');
  assert.strictEqual(f.gewichtKurz(5000), '5,0 kg');
  assert.strictEqual(f.gewichtKurz(850), '850 g');
  assert.strictEqual(f.gewichtKurz(-5), '0 g');
  assert.strictEqual(f.gewichtKurz(null), '–');
});
