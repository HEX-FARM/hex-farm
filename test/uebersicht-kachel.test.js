// Übersicht: Kachel-HTML (Escaping, Statusband, Zeit, Rolle, „Platte ist leer", Rauschen weg)
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const { leererZustand } = require('../src/drucker/normalform');
const { gruppeFuer } = require('../src/web/dringlichkeit');
const { kachel, kachelKopf, kachelInfo, gesamtText, werteHtml, dateiKurz, tempKarte } = require('../src/web/kachel');

const MIN = 60000;
const JETZT = Date.UTC(2026, 8, 29, 8, 0); // 10:00 MESZ

// angereicherter Eintrag wie aus kachelDaten.anreichern
function eintrag(status, extra = {}, drucker = {}, anreicherung = {}) {
  const e = {
    drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', kamera: 'rtsps', printflow: 0, bekannt_hinweis: null, ...drucker },
    zustand: {
      ...leererZustand('p2s-1'), online: status !== 'offline', sync: true, status, zeit: JETZT,
      temp: { duese: 250, dueseZiel: 250, bett: 70, bettZiel: 70, kammer: 38 }, ...extra,
    },
    ampel: 'gruen',
  };
  return { ...e, gruppe: gruppeFuer(e), seit: null, teil: null, rolle: null, restBedarf_g: null, knapp: false, ...anreicherung };
}
const ganz = (e) => kachel(e, JETZT) + kachelKopf(e, JETZT) + kachelInfo(e, JETZT);

test('Kachel escapt Name, Teil, Datei, Hinweise und Fehler (Kopf und Info)', () => {
  const e = eintrag('pause', {
    datei: '<img src=x onerror=alert(1)>.3mf', hinweis: '<script>alert(2)</script>',
    fehler: [{ code: '<b>', text: '"><script>alert(3)</script>' }],
  }, { id: 'p2s-1', name: '<P2S>"', bekannt_hinweis: '<i>bekannt</i>' }, {
    teil: { name: '<svg onload=alert(4)>', stueck: 2, bildUrl: '/bilder/druckdatei/1.png?v="><x' },
  });
  const html = ganz(e);
  assert.ok(!/<img src=x/.test(html), 'Datei escapt');
  assert.ok(!/<script>/.test(html), 'Hinweis/Fehler escapt');
  assert.ok(!/<svg onload/.test(html), 'Teilname escapt');
  assert.ok(!/<i>bekannt/.test(html), 'bekannter Hinweis escapt');
  assert.ok(!/v="><x/.test(html), 'Bild-URL escapt');
  assert.ok(html.includes('&lt;P2S&gt;&quot;'), 'Name im Statusband escapt');
  assert.ok(html.includes('&lt;b&gt;'), 'HMS-Code escapt');
  assert.ok(html.includes('&lt;svg onload=alert(4)&gt;'), 'Teilname sichtbar, aber escapt');
});

test('Kachel: article mit data-gruppe, Name und Suchtext, Band als Link, Kamera nur wenn vorhanden', () => {
  const e = eintrag('druckt', { restMin: 30, prozent: 50 });
  const html = kachel(e, JETZT);
  // data-name (Sortieren nach Name) und data-suche (Suche im Browser) – ohne Datei nur der Name
  assert.match(html, /^<article class="dk g-druckt ampel-gruen" id="k-p2s-1" data-id="p2s-1" data-gruppe="druckt" data-name="P2S-1" data-suche="p2s-1">/);
  assert.match(html, /<a class="dk-kopf" id="kopf-p2s-1" href="\/drucker\/p2s-1">/);
  assert.match(html, /<img class="kamera" data-kamera="p2s-1" data-kamera-topf="ffmpeg" alt="" hidden>/);
  assert.match(html, /<div class="dk-info" id="info-p2s-1">/);
  assert.ok(!kachel(eintrag('druckt', {}, { kamera: 'keine' }), JETZT).includes('data-kamera'));
  // Topf für die Grenze in app.js; offline Drucker mit eingebauter Kamera: kein Bild, externe URL-Kamera schon
  assert.ok(kachel(eintrag('druckt', {}, { kamera: 'bambu6000' }), JETZT).includes('data-kamera-topf="port6000"'));
  assert.ok(!kachel(eintrag('offline', { zeit: JETZT - 10 * MIN }), JETZT).includes('data-kamera='));
  assert.ok(!kachel(eintrag('offline', {}, { kamera: 'bambu6000' }), JETZT).includes('data-kamera='));
  assert.ok(kachel(eintrag('offline', {}, { kamera: 'url', kamera_url: 'http://192.0.2.9/c.mjpg' }), JETZT).includes('data-kamera-topf="ffmpeg"'));
  // ältere Zeile: Ender mit „rtsps" (frühere Formular-Vorgabe) → weder Bild noch Kamera-Kapsel
  const ender = kachel(eintrag('druckt', {}, { adapter: 'creality', kamera: 'rtsps' }), JETZT);
  assert.ok(!ender.includes('data-kamera=') && !ender.includes('kamera-pill'));
  assert.ok(!kachel(e, JETZT, { kamera: false }).includes('data-kamera'), 'Detailseite ohne Kachel-Kamera');
  assert.ok(kachel(e, JETZT, { klasse: 'detail' }).includes('class="dk g-druckt ampel-gruen detail"'));
});

test('Statusband: lauter Status je Gruppe', () => {
  const text = (e) => kachelKopf(e, JETZT).match(/<span class="k-status">(?:<svg[\s\S]*?<\/svg>)?([^<]*)</)[1];
  assert.strictEqual(text(eintrag('fehler')), 'Störung');
  // Störung und offline zusätzlich mit Warnsymbol – die Farbe allein reicht nicht
  for (const s of ['fehler', 'offline']) assert.match(kachelKopf(eintrag(s), JETZT), /<span class="k-status"><svg class="sym"[^>]*aria-hidden="true"/, s);
  for (const s of ['fertig', 'pause', 'druckt', 'bereit']) assert.ok(!kachelKopf(eintrag(s), JETZT).includes('<svg'), s);
  assert.strictEqual(text(eintrag('fertig')), 'Platte abnehmen');
  assert.strictEqual(text(eintrag('pause')), 'Pause');
  assert.strictEqual(text(eintrag('offline')), 'Offline');
  assert.strictEqual(text(eintrag('druckt')), 'Druckt');
  assert.strictEqual(text(eintrag('vorbereiten')), 'Bereitet vor');
  assert.strictEqual(text(eintrag('bereit')), 'Frei');
  assert.strictEqual(text(eintrag('manuell', { online: false })), 'Ohne Live-Daten');
});

test('Platte abnehmen: „wartet seit 1 h 20" und Knopf nur ohne PrintFlow', () => {
  const e = eintrag('fertig', { datei: 'Schiene.gcode.3mf', prozent: 100 }, {}, { seit: JETZT - 80 * MIN });
  assert.ok(kachelKopf(e, JETZT).includes('wartet seit 1 h 20'));
  const info = kachelInfo(e, JETZT);
  assert.match(info, /<form class="platte-leer" method="post" action="\/drucker\/p2s-1\/platte-leer" data-schnell>/);
  assert.ok(info.includes('<input type="hidden" name="weiter" value="/">'));
  assert.ok(info.includes('Platte ist leer'));
  // PrintFlow wechselt die Platte selbst
  const pf = eintrag('fertig', {}, { printflow: 1 });
  assert.strictEqual(pf.gruppe, 'abnehmen');
  assert.ok(!kachelInfo(pf, JETZT).includes('platte-leer'));
  // andere Gruppen nie
  for (const s of ['druckt', 'bereit', 'pause', 'fehler', 'offline']) {
    assert.ok(!kachelInfo(eintrag(s), JETZT).includes('platte-leer'), s);
  }
});

test('Große Zeitangabe „fertig in 2 h 13 · heute 12:13" und dicker Fortschrittsbalken', () => {
  const e = eintrag('druckt', { restMin: 133, prozent: 41.6 });
  const info = kachelInfo(e, JETZT);
  assert.ok(info.includes('fertig in <b>2 h 13</b>'));
  assert.ok(info.includes('· heute 12:13'));
  assert.ok(info.includes('<div style="width:42%"></div>'));
  assert.ok(info.includes('<span class="prozent">42 %</span>'));
  assert.ok(kachelInfo(eintrag('druckt', { restMin: 900 }), JETZT).includes('· morgen 01:00'));
  assert.ok(kachelInfo(eintrag('pause', { restMin: 70 }), JETZT).includes('noch <b>1 h 10</b> · pausiert'));
});

test('Kein Rauschen: keine Schicht; Temperaturen als Kacheln, solange er arbeitet oder heizt, nur gemeldete Werte; AMS nur mit Fächern', () => {
  const ext = [{ slot: 'ext', material: 'PETG', farbe: '#1C1C1C', restProzent: null, aktiv: true }];
  const druckt = kachelInfo(eintrag('druckt', { restMin: 10, prozent: 5, schicht: 12, schichtenGesamt: 300, slots: ext }), JETZT);
  assert.ok(!/Schicht/.test(druckt), 'keine Schicht-Anzeige');
  assert.ok(!/class="ams/.test(druckt), 'externe Rolle: keine AMS-Fächer');
  // Temperaturen: Kacheln mit Messstelle und „Ist / Ziel", Kammer nur, wenn der Drucker sie meldet
  const kachelnVon = (html) => [...html.matchAll(/<div class="temp t-(\w+)(?: im-soll)?">[\s\S]*?<span class="t-name">([^<]*)<\/span><b>([^<]*)<\/b><\/div>/g)]
    .map((m) => `${m[1]}:${m[2]}:${m[3]}`);
  // im Soll (Ziel erreicht) → Klasse für die Listenansicht; die Kammer hat kein Ziel
  assert.ok(druckt.includes('<div class="temp t-duese im-soll">') && druckt.includes('<div class="temp t-bett im-soll">'));
  assert.ok(druckt.includes('<div class="temp t-kammer">'));
  assert.ok(druckt.includes('<div class="mikro">Temperaturen</div>'));
  assert.deepStrictEqual(kachelnVon(druckt), ['duese:Düse:250 / 250°', 'bett:Bett:70 / 70°', 'kammer:Kammer:38°'], 'auch beim Drucken');
  // solange er arbeitet (vorbereiten, Pause, Störung) – auch ohne Ziel, z. B. Düse in der Pause abgekühlt
  const kalt = { temp: { duese: 28, dueseZiel: 0, bett: 30, bettZiel: 0, kammer: 25 } };
  for (const s of ['vorbereiten', 'pause', 'fehler']) {
    assert.strictEqual(kachelnVon(kachelInfo(eintrag(s), JETZT)).length, 3, `${s}: mit Ziel`);
    assert.strictEqual(kachelnVon(kachelInfo(eintrag(s, kalt), JETZT)).length, 3, `${s}: auch ohne Ziel`);
  }
  // frei und abnehmen: nur Messstellen mit gesetztem Ziel (heizt oder hält) – nach dem Druck kühlt er ab,
  // die Karte bleibt ruhig; die Kammer hat kein Ziel
  for (const s of ['bereit', 'fertig']) {
    assert.deepStrictEqual(kachelnVon(kachelInfo(eintrag(s), JETZT)), ['duese:Düse:250 / 250°', 'bett:Bett:70 / 70°'], `${s}: heizt (Ziel gesetzt)`);
    assert.ok(!/Temperaturen|class="temps/.test(kachelInfo(eintrag(s, kalt), JETZT)), `${s}: ohne Ziel keine Temperaturen`);
  }
  assert.deepStrictEqual(kachelnVon(kachelInfo(eintrag('fertig', { temp: { duese: 40, dueseZiel: 0, bett: 58, bettZiel: 60, kammer: 30 } }), JETZT)),
    ['bett:Bett:60 / 60°'], 'hält nur das Bett sein Ziel, steht nur das Bett da – die abkühlende Düse nicht');
  assert.ok(!/class="temps/.test(kachelInfo(eintrag('offline'), JETZT)), 'offline: keine alten Werte');
  assert.ok(!/class="temps/.test(kachelInfo(eintrag('manuell', { online: false }), JETZT)), 'ohne Live-Anbindung keine');
  const ohneKammer = kachelInfo(eintrag('pause', { temp: { duese: 28, dueseZiel: 0, bett: 30, bettZiel: 0, kammer: null } }), JETZT);
  assert.deepStrictEqual(kachelnVon(ohneKammer), ['duese:Düse:28°', 'bett:Bett:30°'], 'ohne Ziel nur der Wert, ohne Kammer keine Kachel');
  const nichts = kachelInfo(eintrag('bereit', { temp: { duese: null, dueseZiel: null, bett: null, bettZiel: null, kammer: null } }), JETZT);
  assert.ok(!/Temperaturen/.test(nichts), 'meldet er nichts, gibt es auch keine Überschrift');
  // am Ziel (± 2 °C) steht das Ziel – Reglerzittern ändert die Karte nicht (sonst SSE jede Sekunde)
  assert.strictEqual(tempKarte(251.6, 250), '250 / 250°');
  assert.strictEqual(tempKarte(247.9, 250), '248 / 250°');
  assert.strictEqual(tempKarte(180, 250), '180 / 250°', 'beim Aufheizen der echte Wert');
  assert.strictEqual(tempKarte(null, 250), null);
  assert.strictEqual(tempKarte(26.4, 0), '26°');
  // AMS: nur wenn der Drucker Fächer meldet – je Fach ein Chip, das aktive markiert
  const ams = [{ slot: 'A1', material: 'PETG', farbe: '#FF0000', restProzent: 50, aktiv: true }, { slot: 'A2', material: 'PLA', farbe: null, restProzent: null, aktiv: false }];
  const mitAms = kachelInfo(eintrag('druckt', { restMin: 10, slots: ams }), JETZT);
  assert.strictEqual((mitAms.match(/<span class="ams-slot/g) || []).length, 2);
  assert.ok(mitAms.includes('<span class="ams-slot aktiv"><i class="rz-farbe" style="background:#FF0000"></i><b>A1</b> PETG · 50 %<span class="vh"> (aktiv)</span></span>'));
  assert.ok(mitAms.includes('<span class="ams-slot"><i class="rz-farbe ohne"></i><b>A2</b> PLA</span>'));
  // Detailseite zeigt weiterhin alles
  const werte = werteHtml(eintrag('druckt', { schicht: 12, schichtenGesamt: 300, slots: ams }));
  assert.ok(werte.includes('Düse') && werte.includes('12 / 300') && werte.includes('Kammer'));
});

test('HMS: deutscher Text zuerst, Code klein, Info ausgeblendet, höchstens 2', () => {
  const info = kachelInfo(eintrag('fehler', {
    fehler: [
      { code: '07FF_6000_0002_0001', text: 'Filament verheddert', stufe: 'ernst' },
      { code: '0300_0001', text: 'Nur zur Info', stufe: 'info' },
      { code: '0500_0002', text: 'Zweiter', stufe: 'normal' },
      { code: '0500_0003', text: 'Dritter', stufe: 'ernst' },
    ],
  }), JETZT);
  assert.ok(info.includes('<div class="hms"><span class="hms-text">Filament verheddert</span> <span class="hms-code">07FF_6000_0002_0001</span></div>'));
  assert.ok(!info.includes('Nur zur Info'));
  assert.ok(info.includes('class="hms leicht"'), 'normale Stufe gelb statt rot');
  assert.ok(!info.includes('Dritter'), 'höchstens 2 Meldungen');
});

test('Offline und veraltete Daten: „seit 2 h offline", „keine Daten seit 3 min"', () => {
  const kopf = (e) => kachelKopf(e, JETZT);
  assert.ok(kopf(eintrag('offline', {}, {}, { seit: JETZT - 125 * MIN })).includes('seit 2 h 05 offline'));
  assert.ok(kopf(eintrag('offline', { zeit: JETZT - 3 * MIN })).includes('keine Daten seit 3 min'), 'ohne statusSeit: letzte Nachricht');
  const veraltet = kopf(eintrag('druckt', { veraltet: true, zeit: JETZT - 3 * MIN, hinweis: 'Seit über 60 s keine Daten' }));
  assert.ok(veraltet.includes('<span class="k-seit warn">keine Daten seit 3 min</span>'));
  assert.ok(kopf(eintrag('druckt', { zeit: JETZT - 5 * MIN })).includes('keine Daten seit 5 min'), 'alter Zeitstempel beim Drucken');
  assert.ok(!kopf(eintrag('bereit', { zeit: JETZT - 30 * MIN })).includes('keine Daten'), 'im Leerlauf melden Drucker selten');
  // Hinweis des Adapters steht dann nicht doppelt in der Info
  assert.ok(!kachelInfo(eintrag('druckt', { veraltet: true, hinweis: 'Seit über 60 s keine Daten' }), JETZT).includes('Seit über'));
  // Hinweis beim Offline-Drucker bleibt sichtbar
  assert.ok(kachelInfo(eintrag('offline', { hinweis: 'Drucker nicht erreichbar' }), JETZT).includes('Drucker nicht erreichbar'));
});

test('Pause/Störung: Hinweis („Pause: Rolle leer") steht im Band', () => {
  const e = eintrag('pause', { hinweis: 'Pause: Rolle leer' }, {}, { seit: JETZT - 12 * MIN });
  assert.ok(kachelKopf(e, JETZT).includes('Pause: Rolle leer · pausiert seit 12 min'));
  assert.ok(!kachelInfo(e, JETZT).includes('Pause: Rolle leer'), 'nicht doppelt');
});

test('Teil statt Datei: Name groß, Stückzahl, Bild nur mit bildUrl, Datei klein darunter', () => {
  const mit = kachelInfo(eintrag('druckt', { datei: 'Klammer_16er_4x.gcode.flow.3mf', restMin: 10 }, {}, {
    teil: { name: 'Klammer', stueck: 80, bildUrl: '/bilder/druckdatei/3.png?v=abc' },
  }), JETZT);
  assert.ok(mit.includes('<div class="teil-name">Klammer <span class="stueck">× 80</span></div>'));
  assert.ok(mit.includes('<img class="teil-bild" src="/bilder/druckdatei/3.png?v=abc"'));
  assert.ok(mit.includes('<div class="datei" title="Klammer_16er_4x.gcode.flow.3mf">Klammer_16er_4x.gcode.flow.3mf</div>'));
  const ohneBild = kachelInfo(eintrag('druckt', { datei: 'x.3mf' }, { kamera: 'keine' }, { teil: { name: 'X', stueck: 1, bildUrl: null } }), JETZT);
  assert.ok(!ohneBild.includes('<img'), 'kein <img> ohne Bild (und ohne Kamera)');
  assert.ok(!kachelInfo(eintrag('druckt', { datei: 'x.3mf' }, {}, { teil: { name: 'X', stueck: 1, bildUrl: null } }), JETZT)
    .includes('class="teil-bild"'), 'mit Kamera: nur das Kamerabild, kein leeres Teil-Bild');
  const unbekannt = kachelInfo(eintrag('druckt', { datei: 'Neu_v2.gcode.3mf' }), JETZT);
  assert.ok(unbekannt.includes('>Neu_v2</div>') && unbekannt.includes('nicht im Katalog'));
  assert.ok(unbekannt.includes('<div class="datei katalog-fehlt">nicht im Katalog · <a href="/protokoll#zuordnen">zuordnen</a></div>'));
  assert.strictEqual(dateiKurz('/sdcard/Teil.gcode'), 'Teil');
  // Nach „Platte leer" (bereit) kein alter Dateiname mehr
  assert.ok(!kachelInfo(eintrag('bereit', { datei: 'Alt.3mf' }), JETZT).includes('Alt'));
});

test('Rolle: Zeile mit Farbe, Material, Marke, „1,8 kg · 37 %" und Balken; Warnung, wenn der Rest nicht reicht', () => {
  const rolle = { id: 1, rest_g: 1834, netto_g: 5000, material: 'PETG', marke: 'Muster', farbe: 'Schwarz', farbe_hex: '#1C1C1C' };
  const ok = kachelInfo(eintrag('druckt', { restMin: 10 }, {}, { rolle, restBedarf_g: 90 }), JETZT);
  assert.ok(ok.includes('<div class="mikro">Filament</div><div class="rolle-zeile"><i class="rz-farbe" style="background:#1C1C1C"></i>'
    + '<span class="rz-name"><b>PETG</b> Muster · Schwarz</span><span class="rz-rest"><b>1,8 kg</b> · 37 %</span>'
    + '<span class="rz-balken"><i style="width:37%"></i></span></div>'), ok);
  assert.ok(!/class="rolle[ "]/.test(ok), 'reicht: kein Hinweis-Kästchen');
  // Farbe: ohne Farbe in der Datenbank die des Druckers (Slot), ungültige nie ins style
  const slotFarbe = kachelInfo(eintrag('druckt', { slots: [{ slot: 'ext', farbe: '#00FF00', aktiv: true }] }, {},
    { rolle: { ...rolle, farbe_hex: null } }), JETZT);
  assert.ok(slotFarbe.includes('<i class="rz-farbe" style="background:#00FF00"></i>'));
  const boese = kachelInfo(eintrag('druckt', {}, {}, { rolle: { ...rolle, farbe_hex: 'red;background:url(x)', material: '<b>', marke: '"><i>' } }), JETZT);
  assert.ok(!/url\(x\)/.test(boese) && boese.includes('<i class="rz-farbe ohne"></i>'), 'ungültige Farbe: leerer Kreis');
  assert.ok(boese.includes('<b>&lt;b&gt;</b> &quot;&gt;&lt;i&gt; · Schwarz'), 'Material und Marke escapt');
  const knapp = kachelInfo(eintrag('druckt', { restMin: 10 }, {}, { rolle: { id: 1, rest_g: 300 }, restBedarf_g: 500, knapp: true }), JETZT);
  assert.ok(knapp.includes('class="rolle knapp"') && knapp.includes('reicht nicht für diesen Druck') && knapp.includes('500 g'));
  assert.ok(knapp.includes('⚠ Rolle reicht nicht für diesen Druck (noch ca. 300 g drauf, braucht noch ca. 500 g)'), 'ohne Schätzung: Rest laut Buchung, keine Uhrzeit');
  const mitZeit = kachelInfo(eintrag('druckt', { restMin: 10 }, {}, {
    rolle: { id: 1, rest_g: 300 }, restBedarf_g: 500, knapp: true, rolleJetzt_g: 120, leerUm: JETZT + 30 * MIN,
  }), JETZT);
  assert.ok(mitZeit.includes('⚠ Rolle reicht nicht für diesen Druck – leer ca. <b>heute 10:30</b> (noch ca. 120 g drauf, braucht noch ca. 500 g)'));
  assert.ok(kachelInfo(eintrag('bereit'), JETZT).includes('Rolle nicht erfasst'));
  // laut Buchung leer: gelber Hinweis mit Weg zum Nachwiegen (nach dem Druck), kein roter Alarm
  const leer = kachelInfo(eintrag('druckt', { restMin: 10 }, {}, { rolle: { id: 1, rest_g: 0 }, restBedarf_g: 500, rolleLeer: true }), JETZT);
  assert.ok(leer.includes('class="rolle unklar"') && leer.includes('nach dem Druck nachwiegen oder Wechsel buchen') && leer.includes('href="/filament"'));
  assert.ok(!leer.includes('reicht nicht') && !leer.includes('rolle knapp'));
  // nicht angereichert (z. B. alter Aufruf) → keine Rollenzeile
  const roh = eintrag('bereit');
  delete roh.rolle;
  assert.ok(!kachelInfo(roh, JETZT).includes('Rolle'));
});

test('Manuell und bekannter Hinweis: steht nur einmal da (früher doppelt)', () => {
  const info = kachelInfo(eintrag('manuell', { online: false }, { bekannt_hinweis: 'Ohne Root keine Live-Daten' }), JETZT);
  assert.ok(info.includes('ℹ Ohne Root keine Live-Daten'));
  assert.ok(!info.includes('Keine Live-Anbindung'), 'der bekannte Hinweis sagt es genauer');
  assert.ok(kachelInfo(eintrag('manuell', { online: false }), JETZT).includes('Keine Live-Anbindung'), 'ohne bekannten Hinweis der allgemeine');
});

test('Nicht eingerichtet: grau ans Ende, eigenes Statusband, nur was fehlt, keine Rolle, kein „seit … offline"', () => {
  const { ampelFuer } = require('../src/drucker/normalform');
  const z = { online: false, status: 'offline', hinweis: 'Nicht eingerichtet: Zugangscode fehlt (DRUCKER_A1_1_CODE)' };
  const e = eintrag('offline', z, { id: 'a1-1', name: 'A1 PrintFlow' }, { seit: JETZT - 254 * MIN, rolle: null });
  assert.strictEqual(e.gruppe, 'ohne', 'nicht unter „Braucht dich"');
  assert.strictEqual(ampelFuer(e.drucker, e.zustand), 'grau', 'kein roter Gesamtpunkt');
  const kopf = kachelKopf(e, JETZT);
  assert.ok(kopf.includes('<span class="k-status">Nicht eingerichtet</span>'));
  assert.ok(!kopf.includes('offline'), 'kein „seit 4 h 14 offline" – er war nie verbunden');
  const info = kachelInfo(e, JETZT);
  assert.ok(info.includes('<div class="hinweis">Zugangscode fehlt (DRUCKER_A1_1_CODE)</div>'), 'ohne doppeltes „Nicht eingerichtet"');
  assert.ok(!info.includes('Rolle nicht erfasst'), 'Rolle erst, wenn er verbunden ist');
  // echter Ausfall bleibt „Offline" unter „Braucht dich"
  const weg = eintrag('offline', { online: false, hinweis: 'Drucker nicht erreichbar' }, {}, { rolle: null });
  assert.strictEqual(weg.gruppe, 'offline');
  assert.ok(!kachelInfo(weg, JETZT).includes('Rolle nicht erfasst'));
  assert.ok(kachelInfo(eintrag('druckt', {}, {}, { rolle: null }), JETZT).includes('Rolle nicht erfasst'), 'online weiter sichtbar');
});

test('Kachel ohne Anreicherung (roher Manager-Eintrag) funktioniert', () => {
  const e = { drucker: { id: 'a', name: 'A', kamera: 'keine' }, zustand: { ...leererZustand('a'), online: true, status: 'fertig' }, ampel: 'gelb' };
  const html = kachel(e, JETZT);
  assert.ok(html.includes('data-gruppe="abnehmen"') && html.includes('Platte ist leer'));
});

test('gesamtText nach Gruppen', () => {
  const liste = [eintrag('druckt'), eintrag('druckt'), eintrag('fertig'), eintrag('fehler'), eintrag('bereit')];
  assert.strictEqual(gesamtText(liste), '1 Störung · 1 abnehmen · 2 drucken · 1 frei');
  assert.strictEqual(gesamtText([]), '0 Drucker');
});
