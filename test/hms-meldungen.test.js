// Meldungen der Drucker: Texttabelle (hier die Testtabelle), Art (Fehler/Wartung/intern/Hinweis),
// keine Fehlalarme durch Wartung oder Codes ohne Text, Kasten „Meldungen der Drucker"
// (Anlass: P2S standen wegen 0500_0600_0002_0070 auf „Störung")
process.env.TZ = 'Europe/Berlin';
// Texte aus der Testtabelle mit eigenen Texten (Bambus Tabelle gehört nicht ins Repo)
process.env.HMS_TEXTE = require('path').join(__dirname, 'fixtures', 'hms', 'texte.json');
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const hms = require('../src/drucker/hms');
const { normalisieren } = require('../src/drucker/normalisieren');
const { leererZustand, ampelFuer } = require('../src/drucker/normalform');
const { gruppeFuer } = require('../src/web/dringlichkeit');
const { kachelInfo, hinweiseListe, hinweiseHtml, werteHtml } = require('../src/web/kachel');
const { seiteUebersicht } = require('../src/web/seiten/uebersicht');
const { SseHub } = require('../src/web/sse');
const melder = require('../src/push/melder');
const { verdichten } = require('../tools/hms-texte');
const TABELLE = require('./fixtures/hms/texte.json');

const JETZT = Date.UTC(2026, 9, 16, 14, 30);
const SCHMIEREN = 'Gewindestangen schmieren (Wartung fällig).';

// HMS-Eintrag wie im MQTT-Bericht: '0500_0600_0002_0070' → { attr: 0x05000600, code: 0x00020070 }
const roh = (code) => {
  const [a, b, c, d] = code.split('_').map((x) => parseInt(x, 16));
  return { attr: (a * 0x10000 + b) >>> 0, code: (c * 0x10000 + d) >>> 0 };
};
const druckt = (codes) => ({
  print: { gcode_state: 'RUNNING', mc_percent: 69, mc_remaining_time: 214, subtask_name: '30x20 - V6 (1.2)', hms: codes.map(roh) },
});

test('Beobachtet: Wartung und Codes ohne Text färben nicht rot, der Drucker bleibt „Druckt"', () => {
  const z = normalisieren(druckt(['0501_0400_0003_0002', '0500_0600_0002_0070']), { id: 'p2s-1', zeit: JETZT, modell: 'P2S' });
  assert.deepStrictEqual(z.fehler, [
    { code: '0501_0400_0003_0002', text: SCHMIEREN, stufe: 'info', art: 'wartung' },
    { code: '0500_0600_0002_0070', text: null, stufe: 'info', art: 'intern' },
  ]);
  const d = { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', bekannt_hinweis: null, printflow: 0 };
  assert.strictEqual(ampelFuer(d, z), 'gruen');
  const e = { drucker: d, zustand: z, ampel: ampelFuer(d, z) };
  assert.strictEqual(gruppeFuer(e), 'druckt', 'nicht unter „Braucht dich"');
  // keine Code-Zeile auf der Kachel
  const info = kachelInfo({ ...e, gruppe: 'druckt' }, JETZT);
  assert.ok(!info.includes('0501_0400') && !info.includes('0500_0600') && !info.includes('class="hms'), info);
  // kein Push „Störung"
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, d, { ...z, fehler: [] }, JETZT);
  assert.deepStrictEqual(melder.zustandPruefen(m, d, z, JETZT + 1000), []);
  // P2S-2/-3: Codes ohne Text aus dem Netz-/Systembereich
  const z2 = normalisieren(druckt(['0500_0200_0003_000A', '0503_0000_0003_0027']), { id: 'p2s-3', modell: 'P2S' });
  assert.deepStrictEqual(z2.fehler.map((f) => [f.art, f.stufe]), [['intern', 'info'], ['intern', 'info']]);
});

test('Texte aus der Tabelle, eigene Texte zuerst, je Modell; Art und Stufe', () => {
  // Systemplatine mit Text (Netz) → Hinweis, höchstens gelb
  assert.deepStrictEqual(hms.hmsEintrag(roh('0500_0200_0002_0001'), 'P2S'), {
    code: '0500_0200_0002_0001', text: 'Keine Internetverbindung – bitte das Netzwerk prüfen.', stufe: 'normal', art: 'hinweis',
  });
  assert.strictEqual(hms.hmsEintrag(roh('0500_0200_0004_0001')).stufe, 'info', 'Info bleibt Info');
  // echter Fehler bleibt rot und bekommt Bambus Text
  const bett = hms.hmsEintrag(roh('0300_0100_0001_0001'), 'P2S');
  assert.strictEqual(bett.art, 'fehler');
  assert.strictEqual(bett.stufe, 'fatal');
  assert.match(bett.text, /Heizbett/);
  // eigene Texte haben Vorrang (externe Rolle)
  assert.strictEqual(hms.hmsText('07FF_2000_0002_0001', 'P2S'), 'Externe Spule: Filament aufgebraucht');
  assert.strictEqual(hms.hmsEintrag(roh('07FF_6000_0003_0001')).stufe, 'ernst', 'Mindeststufe der externen Rolle bleibt');
  // modellabhängiger Text: P2S hat einen eigenen, A1 nimmt den allgemeinen
  assert.match(hms.hmsText('0300_1800_0001_0001', 'P2S'), /^Kraftsensor im Extruder: Frequenz/);
  assert.match(hms.hmsText('0300_1800_0001_0001', 'A1'), /^Kraftsensor im Extruder: Wert/);
  assert.match(hms.hmsText('0300_1800_0001_0001'), /: Wert/, 'ohne Modell der allgemeine');
  // alle Wartungserinnerungen sind Wartung (auch bei anderer Schwere-Angabe der Firmware)
  for (const c of ['0501_0400_0003_0001', '0501_0400_0003_0003', '0501_0400_0003_0007']) {
    assert.deepStrictEqual([hms.hmsEintrag(roh(c)).art, hms.hmsEintrag(roh(c)).stufe], ['wartung', 'info'], c);
  }
  // AMS-Firmware passt nicht (0501_0400_0001_0044) ist keine Wartung, sondern ein Systemhinweis
  assert.strictEqual(hms.hmsEintrag(roh('0501_0400_0001_0044')).art, 'hinweis');
  // unbekannter Code: vorsichtig, Stufe wie gemeldet
  assert.deepStrictEqual(hms.hmsEintrag(roh('0300_FFFF_0002_FFFF')), { code: '0300_FFFF_0002_FFFF', text: null, stufe: 'ernst', art: 'fehler' });
  // print_error: Text aus der Tabelle, eigene Texte zuerst
  assert.strictEqual(hms.druckFehlerEintrag(0x0300400c).text, 'Druck abgebrochen');
  const verstopft = hms.druckFehlerEintrag(0x03004006);
  assert.strictEqual(verstopft.text, hms.tabellenText('0300_4006'));
  assert.ok(verstopft.text && verstopft.stufe === null && verstopft.art === 'fehler', 'unbekannte Stufe → rot');
  assert.strictEqual(hms.tabellenText('0300_400C_FFFF'), undefined);
});

test('Detailseite: Meldungen mit Art und Text, Codes ohne Text erklärt', () => {
  const z = normalisieren(druckt(['0501_0400_0003_0002', '0500_0600_0002_0070']), { id: 'p2s-1', modell: 'P2S' });
  const html = werteHtml({ zustand: z });
  assert.ok(html.includes(`<td class="l">${SCHMIEREN}</td>`));
  assert.ok(html.includes('<td class="l" title="Stufe: info">Wartung</td>'), 'Art in Worten, die Stufe nur im Tooltip');
  assert.ok(html.includes('Interne Meldung – Bambu hat dazu keinen Text'));
  assert.ok(html.includes('<td class="l" title="Stufe: info">ohne Text</td>'));
  assert.ok(!html.includes(' · info'));
});

// Übersicht mit sechs P2S
function lager() {
  const codes = {
    'p2s-1': ['0501_0400_0003_0002', '0500_0600_0002_0070'],
    'p2s-2': ['0501_0400_0003_0002', '0500_0200_0003_000A'],
    'p2s-3': ['0500_0200_0003_000A', '0503_0000_0003_0027'],
    'p2s-4': ['0500_0600_0002_0070', '0501_0400_0003_0002'],
    'p2s-5': ['0500_0600_0002_0070'],
    'p2s-6': ['0500_0200_0002_0001'],
  };
  return Object.entries(codes).map(([id, c]) => {
    const drucker = { id, name: id.toUpperCase(), modell: 'P2S', kamera: 'keine', printflow: 0, bekannt_hinweis: null };
    const zustand = normalisieren(druckt(c), { id, zeit: JETZT, modell: 'P2S' });
    return { drucker, zustand, ampel: ampelFuer(drucker, zustand) };
  });
}

test('Kasten: gleiche Meldung einmal mit allen Druckern, Hinweis → Wartung → ohne Text, offline nicht', () => {
  const liste = lager();
  assert.ok(liste.every((e) => gruppeFuer(e) === 'druckt'), 'keiner auf „Störung"');
  assert.deepStrictEqual(hinweiseListe(liste).map((h) => [h.art, h.code, h.drucker.map((d) => d.id).join(',')]), [
    ['hinweis', '0500_0200_0002_0001', 'p2s-6'],
    ['wartung', '0501_0400_0003_0002', 'p2s-1,p2s-2,p2s-4'],
    ['intern', '0500_0200_0003_000A', 'p2s-2,p2s-3'],
    ['intern', '0500_0600_0002_0070', 'p2s-1,p2s-4,p2s-5'],
    ['intern', '0503_0000_0003_0027', 'p2s-3'],
  ]);
  const html = hinweiseHtml(liste);
  assert.ok(html.includes(`<span class="hw-text">${SCHMIEREN}</span>`));
  assert.ok(html.includes('<a href="/drucker/p2s-1">P2S-1</a>, <a href="/drucker/p2s-2">P2S-2</a>, <a href="/drucker/p2s-4">P2S-4</a>'));
  assert.ok(html.includes('Am Drucker bestätigen'), 'Hinweis zur Wartung');
  assert.ok(html.includes('keine Beschreibung hinterlegt'), 'Hinweis zu Codes ohne Text');
  assert.ok(html.includes('<span class="hw-text mono">0500_0600_0002_0070</span>'), 'ohne Text: die Nummer statt eines leeren Satzes');
  assert.ok(!html.includes('Interne Meldung'), 'kein wiederholter Satz');
  // Codes ohne Text eingeklappt, Erklärung hinter „Was heißt das?"
  assert.ok(html.includes('<details class="hw-ohne"><summary>3 Codes ohne Text</summary><ul class="hw-liste"><li class="hw hw-intern">'));
  assert.ok(html.includes('<details class="hw-notiz"><summary>Was heißt das?</summary><p class="klein">Lösen keinen Alarm aus'));
  assert.ok(html.indexOf('hw-wartung') < html.indexOf('hw-ohne'), 'Meldungen mit Text zuerst');
  // Drucker in der Zeile nach Name, auch wenn die Liste nach Dringlichkeit sortiert ist
  assert.deepStrictEqual(hinweiseListe([...liste].reverse())[1].drucker.map((d) => d.name), ['P2S-1', 'P2S-2', 'P2S-4']);
  // offline: alter Stand, gehört nicht in den Kasten
  liste[5].zustand = { ...liste[5].zustand, online: false, status: 'offline' };
  assert.ok(!hinweiseListe(liste).some((h) => h.code === '0500_0200_0002_0001'));
  assert.strictEqual(hinweiseHtml([]), '');
  // Escaping (Text und Name kommen vom Drucker bzw. aus der DB)
  const boese = [{ drucker: { id: 'x"><b', name: '<i>X</i>' }, zustand: { online: true, fehler: [{ code: '<c>', text: '<script>', stufe: 'info', art: 'wartung' }] } }];
  const b = hinweiseHtml(boese);
  assert.ok(!/<script>|<i>X|<c>/.test(b), b);
  assert.ok(b.includes('/drucker/x%22%3E%3Cb'));
});

class FakeManager extends EventEmitter {
  constructor(liste) { super(); this.l = liste; }
  liste() { return this.l; }
  eintrag(id) { return this.l.find((e) => e.drucker.id === id) || null; }
  statusSeit() { return null; }
}

test('Übersicht und Live-Kanal: Kasten nur mit Meldungen, Zahl und Inhalt kommen mit „gesamt"', () => {
  const html = seiteUebersicht(new FakeManager(lager()), { jetzt: JETZT });
  assert.match(html, /<section class="hinweise" id="hinweise" aria-live="polite">/);
  assert.ok(html.includes('<span class="anzahl" id="anzahl-hinweise">5</span>'));
  assert.ok(!html.includes('Braucht dich <span class="anzahl" id="anzahl-dich">1'), 'niemand braucht dich');
  const ohne = seiteUebersicht(new FakeManager([]), { jetzt: JETZT });
  assert.ok(!ohne.includes('id="hinweise"'), 'ohne Drucker gar keine Übersicht');
  const ruhig = lager().map((e) => ({ ...e, zustand: { ...e.zustand, fehler: [] } }));
  assert.match(seiteUebersicht(new FakeManager(ruhig), { jetzt: JETZT }), /id="hinweise" aria-live="polite" hidden>/);

  const hub = new SseHub(new FakeManager(lager()), { taktMs: 0, herzMs: 0, uhr: () => JETZT });
  const g = hub.gesamtDaten(hub.liste(JETZT), JETZT);
  assert.strictEqual(g.hinweise.anzahl, 5);
  assert.ok(g.hinweise.html.includes(SCHMIEREN));
  assert.strictEqual(g.ampel, 'gelb', 'nur der Netz-Hinweis (P2S-6) färbt gelb');
  hub.stop();
});

test('Tabellenformat (wie tools/hms-texte.js es schreibt), Verdichtung der Modell-Varianten', () => {
  assert.match(TABELLE.stand, /^\d{4}-\d{2}-\d{2}$/);
  assert.strictEqual(hms.tabelleQuelle().art, 'HMS_TEXTE');
  for (const [teil, laenge] of [['hms', 16], ['fehler', 8]]) {
    for (const [k, v] of Object.entries(TABELLE[teil])) {
      assert.match(k, new RegExp(`^[0-9A-F]{${laenge}}$`), k);
      assert.ok(typeof v === 'string' || (v && typeof v['*'] === 'string'), k);
    }
  }
  assert.strictEqual(verdichten({ 'Nur einer': [] }), 'Nur einer');
  assert.deepStrictEqual(verdichten({ ' Allgemein ': [], 'Für P2S': ['P2S', 'h2s'] }), { '*': 'Allgemein', P2S: 'Für P2S', H2S: 'Für P2S' });
  assert.deepStrictEqual(verdichten({ 'Nur H2D': ['H2D'] }), 'Nur H2D');
  assert.deepStrictEqual(verdichten({ 'A': ['A1'], 'B': ['P2S'] }), { A1: 'A', P2S: 'B', '*': 'A' });
});

test('leererZustand hat keine Meldungen (Kasten bleibt leer)', () => {
  assert.deepStrictEqual(hinweiseListe([{ drucker: { id: 'a', name: 'A' }, zustand: { ...leererZustand('a'), online: true } }]), []);
});

test('Grund eines Fehlschlags: nie Wartung, intern, Hinweis, Abbruch oder Pause; print_error vor HMS, rot vor gelb', () => {
  const roh = (hmsListe, printError = 0) => normalisieren({
    print: { gcode_state: 'FAILED', print_error: printError, hms: hmsListe },
  }, { id: 'p2s-1', online: true, sync: true, zeit: JETZT, modell: 'P2S' }).fehler;
  const WARTUNG = { attr: 0x05010400, code: 0x00030002 }; // 0501_0400_0003_0002 Gewindestangen schmieren
  const INTERN = { attr: 0x05000600, code: 0x00020070 }; // 0500_0600_0002_0070 (Bambu ohne Text)
  const fehler = roh([WARTUNG, INTERN], 0x0500806e); // print_error 0500_806E Fremdkörper
  assert.strictEqual(fehler[0].code, '0501_0400_0003_0002', 'HMS stehen in der Liste vorn – darum hilft liste[0] nicht');
  assert.strictEqual(hms.grundWaehlen(fehler).code, '0500_806E');
  assert.strictEqual(hms.grundWaehlen(roh([WARTUNG, INTERN])), null, 'nur Wartung und intern → kein Grund');
  assert.strictEqual(hms.grundWaehlen(roh([], 0x0300400c)), null, 'Abbruch-Code ist kein Grund (Stufe info)');
  assert.strictEqual(hms.grundWaehlen([{ code: '0300_8013' }, { code: '0300_8001' }]), null, 'eigene/geplante Pause');
  assert.strictEqual(hms.grundWaehlen([{ code: '0500_4008' }]).code, '0500_4008', 'ohne Art/Stufe (Moonraker, alte Zustände) zählt');
  assert.strictEqual(hms.grundWaehlen([{ code: '0C00_0300_0003_0008', stufe: 'normal', art: 'fehler' }, { code: '0300_8003', stufe: null, art: 'fehler' }]).code,
    '0300_8003', 'print_error vor HMS');
  assert.strictEqual(hms.grundWaehlen([{ code: '0C00_0300_0003_0008', stufe: 'normal', art: 'fehler' }, { code: '0700_2000_0001_0001', stufe: 'fatal', art: 'fehler' }]).code,
    '0700_2000_0001_0001', 'fatal vor normal');
  assert.strictEqual(hms.grundWaehlen([{ code: '0500_0200_0002_0005', stufe: 'normal', art: 'hinweis' }]), null, 'Systemhinweis (Netz) nie');
});

test('Gespeicherter Fehlercode → Eintrag mit Art und Stufe (für Prüfung und Push)', () => {
  assert.deepStrictEqual(hms.eintragAusCode('0501_0400_0003_0002'), {
    code: '0501_0400_0003_0002', text: SCHMIEREN, stufe: 'info', art: 'wartung',
  });
  assert.strictEqual(hms.kommtInFrage(hms.eintragAusCode('0501_0400_0003_0002')), false);
  const fremd = hms.eintragAusCode('0500_806e');
  assert.strictEqual(fremd.code, '0500_806E');
  assert.strictEqual(fremd.art, 'fehler');
  assert.strictEqual(hms.kommtInFrage(fremd), true);
  assert.strictEqual(hms.kommtInFrage(hms.eintragAusCode('0300_400C')), false, 'Abbruch');
  // Dialoge beim Laden/Entladen (an einer A1 beobachtet: 07FF_8007 beim Rollenwechsel) sind nie ein Grund
  for (const c of ['07FF_8007', '07FF_8003', '07FF_8006', '12FF_8007', '12FF_8005', '07FF_C00A', '12FF_C006', '12FF_2000_0002_0004',
    '07FF_7000_0002_0003', '12FF_7000_0002_0003']) {
    assert.strictEqual(hms.kommtInFrage(hms.eintragAusCode(c, 'A1')), false, c);
  }
  assert.strictEqual(hms.kommtInFrage(hms.eintragAusCode('07FF_8005')), true, 'AMS-Fehler, kein Dialog');
  assert.strictEqual(hms.kommtInFrage(hms.eintragAusCode('07FF_8011')), true, 'Rolle leer kann ein Grund sein');
  assert.strictEqual(hms.grundWaehlen([hms.eintragAusCode('07FF_8007'), hms.eintragAusCode('0300_8009')]).code, '0300_8009');
  // Creality/Klipper: Texte wie in den Adaptern; unbekannte Codes ohne Text, aber rot
  assert.deepStrictEqual(hms.eintragAusCode('CREALITY_2001'), { code: 'CREALITY_2001', text: 'Creality meldet Fehler 2001', stufe: null, art: 'fehler' });
  assert.strictEqual(hms.eintragAusCode('CREALITY').text, 'Creality meldet einen Fehler');
  assert.strictEqual(hms.eintragAusCode('KLIPPER').text, 'Klipper meldet einen Fehler');
  assert.deepStrictEqual(hms.eintragAusCode('XYZ'), { code: 'XYZ', text: null, stufe: null, art: 'fehler' });
  assert.strictEqual(hms.eintragAusCode(''), null);
  assert.strictEqual(hms.eintragAusCode(null), null);
});

test('HMS-Dialoge beim Laden/Entladen („Kommt Filament aus der Düse?", „Filament herausziehen") sind nie ein Grund – dieselben Codes der AMS-Slots bleiben es', () => {
  // externe Rolle (07FF) und A1-Spulenhalter (12FF): Dialoge, jede Schwere-Angabe
  for (const c of ['07FF_7000_0002_0003', '07FF_7000_0003_0003', '12FF_7000_0002_0003', '07FF_2000_0002_0004', '07FF_2000_0003_0004']) {
    assert.strictEqual(hms.kommtInFrage(hms.eintragAusCode(c, 'P2S')), false, c);
  }
  // gleiche Familie, andere Bedeutung: AMS-Slot „Filament kommt nicht aus der Düse" (070x/180x),
  // Zuordnungstabelle (…_0008), AMS lite (120x), AMS-Slot „Filament im Werkzeugkopf gebrochen" (…_2000_…_0004)
  for (const c of ['0700_7000_0002_0003', '0703_7000_0002_0003', '1800_7000_0002_0003', '07FF_7000_0002_0008', '1200_7000_0002_0001',
    '0700_2000_0002_0004', '1200_2000_0002_0004', '1800_2000_0002_0004']) {
    assert.strictEqual(hms.kommtInFrage(hms.eintragAusCode(c, 'P2S')), true, c);
  }
  // so kommt es vom Drucker: print_error 07FF_8007 + HMS 07FF_7000_0002_0003
  const z = normalisieren({ print: { gcode_state: 'PAUSE', print_error: 0x07ff8007, hms: [roh('07FF_7000_0002_0003')] } }, { id: 'p2s-1', online: true, sync: true, zeit: JETZT, modell: 'P2S' });
  assert.deepStrictEqual(z.fehler.map((f) => [f.code, f.stufe, f.art]), [['07FF_7000_0002_0003', 'ernst', 'fehler'], ['07FF_8007', null, 'fehler']], 'Eintrag und Kachel unverändert');
  assert.match(z.fehler[0].text, /^Kommt Filament aus der Düse\?/);
  assert.strictEqual(hms.grundWaehlen(z.fehler), null);
  assert.strictEqual(hms.grundWaehlen([...z.fehler, hms.eintragAusCode('0300_8016')]).code, '0300_8016', 'ein echter Grund daneben zählt');
});
