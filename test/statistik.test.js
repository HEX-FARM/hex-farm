process.env.TZ = 'Europe/Berlin'; // Tagesgrenzen und Zeitumstellung (vor dem Laden von config)
const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const { berechnen, tageImZeitraum, tagesBeginn, kalenderwoche } = require('../src/statistik/kennzahlen');
const { balkenH, saeulen, achse } = require('../src/statistik/diagramme');
const { tagSchluessel } = require('../src/web/format');

const H = 3600000;

test('Tagesgrenzen in lokaler Zeit (inkl. Zeitumstellung)', () => {
  // Sonntag 25.10.2026: Umstellung auf Winterzeit in Europe/Berlin → der Tag hat 25 h;
  // Sonntag 29.03.2026: Umstellung auf Sommerzeit → 23 h
  const a = tagesBeginn('2026-10-25');
  const b = tagesBeginn('2026-10-26');
  assert.strictEqual(a, Date.UTC(2026, 9, 24, 22), 'Mitternacht MESZ');
  assert.strictEqual(b, Date.UTC(2026, 9, 25, 23), 'Mitternacht MEZ');
  assert.strictEqual(tagSchluessel(a), '2026-10-25');
  assert.strictEqual(tagSchluessel(a - 1), '2026-10-24');
  assert.strictEqual((b - a) / H, 25);
  assert.strictEqual((tagesBeginn('2026-03-30') - tagesBeginn('2026-03-29')) / H, 23);
  assert.strictEqual((a - tagesBeginn('2026-10-24')) / H, 24, 'Tag davor normal');
  const um = tageImZeitraum(3, Date.UTC(2026, 9, 26, 10));
  assert.deepStrictEqual(um.map((t) => [t.tag, (t.ende - t.start) / H]), [['2026-10-24', 24], ['2026-10-25', 25], ['2026-10-26', 11]]);
  const tage = tageImZeitraum(7, Date.UTC(2026, 8, 29, 10));
  assert.strictEqual(tage.length, 7);
  assert.strictEqual(tage[6].tag, '2026-09-29');
  for (let i = 1; i < tage.length; i += 1) assert.strictEqual(tage[i - 1].ende, tage[i].start);
  assert.match(kalenderwoche(Date.UTC(2026, 8, 29, 10)), /^2026-KW40$/);
});

test('Auslastung, Erfolgsquote, Teile, Filament', () => {
  const d = testDb();
  const jetzt = Date.UTC(2026, 8, 29, 12);
  // p2s-1 druckt gestern 10 h (über Mitternacht verteilt: 20 h vorher bis 10 h vorher)
  d.prepare("INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES ('p2s-1', 'druckt', ?, ?)").run(jetzt - 20 * H, jetzt - 10 * H);
  d.prepare("INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES ('p2s-1', 'bereit', ?, ?)").run(jetzt - 10 * H, jetzt - 9 * H);
  d.prepare("INSERT INTO status_intervall (drucker_id, status, von) VALUES ('a1-1', 'druckt', ?)").run(jetzt - 2 * H); // läuft noch
  d.prepare("INSERT INTO teil (id, name) VALUES (1, 'Schiene 1x')").run();
  d.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte) VALUES (1, 'Schiene', 'schiene', 1, 500, 300)").run();
  d.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (1, 1, 1)').run();
  const job = d.prepare(`INSERT INTO job (drucker_id, fingerabdruck, start, start_quelle, ende, ergebnis, druckdatei_id, platten_ist, gramm_ist, geprueft)
    VALUES (?, ?, ?, 'drucker', ?, ?, ?, ?, ?, ?)`);
  job.run('p2s-1', 'a', jetzt - 20 * H, jetzt - 10 * H, 'fertig', 1, 1, 300, 1);
  job.run('p2s-1', 'b', jetzt - 30 * H, jetzt - 29 * H, 'fehlgeschlagen', 1, 0, 30, 1);
  job.run('a1-1', 'c', jetzt - 40 * H, jetzt - 39 * H, 'abgebrochen', null, 0, 0, 0);
  const s = berechnen(d, { tage: 7, jetzt, betriebsstunden: 20 });
  const p2s = s.auslastung.find((x) => x.id === 'p2s-1');
  assert.ok(Math.abs(p2s.stunden - 10) < 1e-9);
  const a1 = s.auslastung.find((x) => x.id === 'a1-1');
  assert.ok(Math.abs(a1.stunden - 2) < 1e-9, 'offenes Intervall zählt bis jetzt');
  assert.ok(Math.abs(s.druckstunden - 12) < 1e-9);
  assert.strictEqual(s.stundenJeTag.reduce((a, t) => a + t.stunden, 0).toFixed(6), (12).toFixed(6));
  assert.strictEqual(s.ergebnisse.fertig, 1);
  assert.strictEqual(s.ergebnisse.fehlgeschlagen, 1);
  assert.strictEqual(s.ergebnisse.abgebrochen, 1);
  assert.strictEqual(s.erfolgsquote, 0.5);
  assert.strictEqual(s.teileGesamt, 1);
  assert.strictEqual(s.grammGesamt, 330);
  assert.strictEqual(s.pruefen, 1);
  assert.strictEqual(s.abweichung.length, 1);
  assert.ok(Math.abs(s.abweichung[0].ist - 600) < 1e-9);
  assert.ok(Math.abs(s.abweichung[0].prozent - 0.2) < 1e-9);
});

test('Diagramme escapen Beschriftungen und runden Achsen', () => {
  const html = balkenH([{ label: '<script>', wert: 0.5 }], { max: 1, ziel: 0.83, zielText: 'Soll' });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(saeulen([{ label: '<b>a', wert: 3 }, { label: 'b', wert: 0 }]).includes('<div class="vz vz-saeulen"'));
  assert.ok(!saeulen([{ label: '<b>a', wert: 3 }]).includes('<b>a'));
  assert.deepStrictEqual(achse(9).ticks, [0, 2.5, 5, 7.5, 10]);
  assert.deepStrictEqual(achse(0).ticks, [0, 1]);
});

test('Balken: echter HTML-Text (keine skalierende SVG-Schrift), voller Name im Tooltip, Soll-Linie', () => {
  const html = balkenH([
    { label: 'Abstandhalter 20er-Satz', wert: 31, text: '31 Stk' },
    { label: 'Klemme 60 mm', wert: 12000, text: '12.000 Stk' },
  ], { ziel: 6000, zielText: 'Soll' });
  assert.ok(!html.includes('<svg') && !html.includes('viewBox'));
  assert.ok(html.includes('title="Abstandhalter 20er-Satz: 31 Stk"'), 'langer Name bleibt im Tooltip vollständig');
  assert.ok(html.includes('class="vz vz-hb mit-ziel"') && /--ziel:0\.5000/.test(html));
  assert.ok(html.includes('width:calc(max(0px, 100% - var(--reserve)) * 1.0000)'), 'größter Wert füllt die Spur bis zur Reserve');
  assert.ok(html.includes('--reserve:7.0em'), 'Reserve nach dem längsten Wert (10 Zeichen)');
});

test('Säulen: letzte Beschriftung überlappt nicht mit der vorletzten', () => {
  const daten = Array.from({ length: 30 }, (_, i) => ({ label: `T${i + 1}`, wert: i }));
  const html = saeulen(daten);
  const labels = [...html.matchAll(/class="vz-sl-label">([^<]+)</g)].map((m) => m[1]);
  // jede 4. (T1, T5 … T25) – T29 entfällt, weil zu nah an der letzten (T30)
  assert.deepStrictEqual(labels, ['T1', 'T5', 'T9', 'T13', 'T17', 'T21', 'T25', 'T30']);
  assert.ok(html.includes('title="T30: 29"'), 'jede Säule mit Tooltip');
});

test('Ø-Auslastung: Drucker ohne Live-Anbindung zählen nur mit, wenn sie Druckzeit haben', () => {
  const d = testDb();
  const jetzt = Date.UTC(2026, 8, 29, 12);
  d.prepare("INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES ('p2s-1', 'druckt', ?, ?)").run(jetzt - 20 * H, jetzt - 10 * H);
  // e5m-1 (manuell) ohne Druckzeit → ohne Live-Daten, nicht im Durchschnitt
  let s = berechnen(d, { tage: 1, jetzt, betriebsstunden: 24, ohneLive: ['e5m-1'] });
  assert.strictEqual(s.auslastung.find((x) => x.id === 'e5m-1').live, false);
  assert.strictEqual(s.druckerMitLive, 2);
  const zwei = berechnen(d, { tage: 1, jetzt, betriebsstunden: 24 });
  assert.ok(s.auslastungGesamt > zwei.auslastungGesamt, 'ohne den Ender ist der Schnitt höher');
  // früher angebunden, hat Druckzeit im Zeitraum → zählt normal mit (Diagramm = Tabelle = Kennzahl)
  d.prepare("INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES ('e5m-1', 'druckt', ?, ?)").run(jetzt - 3 * H, jetzt - 2 * H);
  s = berechnen(d, { tage: 1, jetzt, betriebsstunden: 24, ohneLive: ['e5m-1'] });
  assert.strictEqual(s.auslastung.find((x) => x.id === 'e5m-1').live, true);
  assert.strictEqual(s.druckerMitLive, 3);
});

test('Balken: Reserve nur nach Zeilen mit Balken; Säulen behalten eine Mindestbreite', () => {
  const html = balkenH([
    { label: 'Ender', wert: 0, text: 'ohne Live-Daten' },
    { label: 'P2S-1', wert: 0.8, text: '80 %' },
  ], { max: 1 });
  assert.ok(html.includes('--reserve:3.3em'), '„ohne Live-Daten" (leerer Balken) vergrößert die Reserve nicht');
  assert.ok(html.includes('calc(max(0px, 100% - var(--reserve)) * 0.8000)'), 'nie negative Breite');
  const saeulenHtml = saeulen(Array.from({ length: 90 }, (_, i) => ({ label: `T${i}`, wert: 1 })));
  assert.ok(saeulenHtml.startsWith('<div class="vz-rollen">'), 'scrollbar, wenn die Breite nicht reicht');
  assert.ok(saeulenHtml.includes('min-width:540px'), '90 Säulen × 6 px');
});

test('Erst seit 10 Tagen live: Anteile ab den ersten Live-Daten, nicht über volle 30 Tage', () => {
  const d = testDb();
  const jetzt = Date.UTC(2026, 9, 26, 10); // 26.10.2026
  const beginn = jetzt - 10 * 24 * H;
  const iv = d.prepare('INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES (?, ?, ?, ?)');
  // P2S-1: davor nur offline (zählt nicht), seit 10 Tagen live und druckt je Tag 15,6 h = 65 %
  iv.run('p2s-1', 'offline', beginn - 5 * 24 * H, beginn);
  for (let t = 0; t < 10; t += 1) {
    iv.run('p2s-1', 'druckt', beginn + t * 24 * H, beginn + t * 24 * H + 15.6 * H);
    iv.run('p2s-1', 'bereit', beginn + t * 24 * H + 15.6 * H, beginn + (t + 1) * 24 * H);
  }
  // A1: bisher nur offline → ohne Live-Daten, zählt nicht in den Durchschnitt
  iv.run('a1-1', 'offline', beginn, null);
  const s = berechnen(d, { tage: 30, jetzt, betriebsstunden: 24, ohneLive: ['e5m-1'] });
  const p2s = s.auslastung.find((x) => x.id === 'p2s-1');
  assert.strictEqual(p2s.seit, beginn);
  assert.ok(Math.abs(p2s.stunden - 156) < 1e-9);
  assert.ok(Math.abs(p2s.anteil24 - 0.65) < 1e-9, `früher ≈ 22 % (durch volle 30 Tage), jetzt ${p2s.anteil24}`);
  assert.strictEqual(s.auslastung.find((x) => x.id === 'a1-1').live, false);
  assert.strictEqual(s.druckerMitLive, 1);
  assert.ok(Math.abs(s.auslastungGesamt - 0.65) < 1e-9);
  assert.strictEqual(s.datenSeit, beginn);
  assert.ok(Math.abs(s.stundenJeTag.reduce((a, t) => a + t.stunden, 0) - 156) < 1e-9, 'Druckstunden je Tag unverändert');
  // mit Daten schon vor dem Zeitraum: wie bisher ab Beginn des Zeitraums
  const sieben = berechnen(d, { tage: 7, jetzt, betriebsstunden: 24, ohneLive: ['e5m-1'] });
  assert.strictEqual(sieben.datenSeit, sieben.zeitraum.von);
  assert.strictEqual(sieben.auslastung.find((x) => x.id === 'p2s-1').seit, sieben.zeitraum.von);
});

test('Zwei Drucker mit verschiedenem Live-Beginn: Ø gewichtet nach Live-Zeit, „Daten seit" = frühester Beginn, manuell zählt nicht', () => {
  const d = testDb();
  const jetzt = Date.UTC(2026, 9, 26, 10);
  const iv = d.prepare('INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES (?, ?, ?, ?)');
  // P2S-1: seit 10 Tagen live, 120 h gedruckt; A1: erst 4 Tage manuell (keine Live-Daten), seit 2 Tagen live, 24 h gedruckt
  iv.run('p2s-1', 'druckt', jetzt - 240 * H, jetzt - 120 * H);
  iv.run('p2s-1', 'bereit', jetzt - 120 * H, jetzt);
  iv.run('a1-1', 'manuell', jetzt - 96 * H, jetzt - 48 * H);
  iv.run('a1-1', 'druckt', jetzt - 48 * H, jetzt - 24 * H);
  iv.run('a1-1', 'bereit', jetzt - 24 * H, jetzt);
  const s = berechnen(d, { tage: 30, jetzt, betriebsstunden: 24, ohneLive: ['e5m-1'] });
  const a1 = s.auslastung.find((x) => x.id === 'a1-1');
  assert.strictEqual(a1.seit, jetzt - 48 * H, 'manuell davor zählt nicht als Live-Daten');
  assert.ok(Math.abs(a1.anteil24 - 0.5) < 1e-9);
  assert.ok(Math.abs(s.auslastung.find((x) => x.id === 'p2s-1').anteil24 - 0.5) < 1e-9);
  assert.ok(Math.abs(s.auslastungGesamt - 144 / 288) < 1e-9, 'Σ Druckstunden / Σ Live-Stunden');
  assert.strictEqual(s.datenSeit, jetzt - 240 * H);
  assert.strictEqual(s.druckerMitLive, 2);
});

