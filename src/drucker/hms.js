// ============================================================
//  Bambu-Fehlercodes → lesbarer Code + kurzer deutscher Text.
//
//  HMS-Einträge ({ attr, code }, je 32 Bit) werden wie im Bambu-Wiki
//  geschrieben:  attr 0x07002000, code 0x00020001 → '0700_2000_0002_0001'
//  (Wiki: https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/<code>)
//
//  print_error (eine 32-Bit-Zahl) wird zweigeteilt:
//               50348044 = 0x0300400C → '0300_400C'
//
//  Texte: zuerst die eigenen (TEXTE/MUSTER, für den Alltag einer Druckfarm geschrieben),
//  sonst Bambus deutsche Tabelle (hms_texte.json, erzeugt mit tools/hms-texte.js),
//  je Modell, falls Bambu für ein Modell einen eigenen Text hat.
//  Unbekannte Codes → text null (die Oberfläche verlinkt dann das Bambu-Wiki, wikiLink).
//
//  Die Tabelle gehört nicht zum Code (fremde Texte). tabelleLaden() sucht sie in dieser Reihenfolge:
//    HMS_TEXTE (Pfad zur Datei) → <DATEN_DIR>/hms_texte.json
//  Ohne Tabelle gelten nur die eigenen Texte; die Codes, die Bambu ohne Text führt
//  (hms_ohne_text.js, nur Nummern), bleiben trotzdem „intern".
//
//  Stufe (für die Ampel, siehe normalform.ampelFuer):
//   • HMS: aus den oberen 16 Bit von code (1 fatal … 4 info); Codes der
//     externen Rolle sind mindestens 'ernst' (rot), auch wenn eine Firmware
//     sie mit milderer Schwere meldet (STUFE_MINDESTENS, ohne Schwere-Teil).
//   • print_error hat keine eigene Stufe. Festgelegt:
//       Rolle leer / klemmt / aufgebraucht (07FF_80xx) → 'ernst' (rot, du musst handeln)
//       Abbruch (0300_400C, 0500_400E)                  → 'info' (keine Ampelwirkung;
//         der Drucker steht danach ohnehin auf FAILED, und die Codes werden nach
//         ~2 s wieder auf 0 gesetzt – ein Abbruch soll nicht dauerhaft „rot" färben)
//       alles andere                                    → null (= rot, vorsichtig)
//   • Rot wird eine Meldung aber nur, solange der Drucker steht (normalform.meldungRot): gestoppt
//     (FAILED) oder pausiert, ohne dass ein Pausen-Code die Pause erklärt. Druckt er weiter, ist er
//     fertig oder frei, ist jede Meldung gelb – auch fatal; der Drucker hat selbst nicht angehalten.
//
//  Art (wohin die Meldung gehört, siehe kachel.js):
//   • 'fehler'  – betrifft den Druck; Kachel, Stufe wie oben
//   • 'wartung' – Wartungserinnerung (0501_0400_0003_xxxx: schmieren, reinigen …)
//                 → Stufe 'info', nur im Hinweis-Kasten
//   • 'intern'  – Bambu kennt den Code, hat aber keinen Text dafür → Stufe 'info',
//                 nur im Hinweis-Kasten (beobachtet: 0500_0600_0002_0070 an P2S)
//   • 'hinweis' – Systemplatine (Modul 05: Netz, Cloud, Kamera, Speicher, Zubehör)
//                 → höchstens 'normal' (gelb), nur im Hinweis-Kasten. Hält so etwas
//                 den Druck an, meldet der Drucker ohnehin PAUSE/FAILED.
//
//  Grund eines Fehlschlags (grundWaehlen, für Protokoll und Push): nur Art 'fehler'
//  (oder ohne Art, z. B. Moonraker/Creality) und nicht Stufe 'info' – also nie Wartung,
//  interne Codes, Systemhinweise oder Abbruch-Codes; dazu nie die Pausen-Codes
//  0300_8001 (Pause aus der Druckdatei) und 0300_8013 (am Drucker pausiert) und nie die
//  Dialoge beim Laden/Entladen von Filament („einführen", „herausziehen", „Düse beobachten" –
//  07FF/12FF_8003/8006/8007/C0xx; an einer A1 beim Rollenwechsel beobachtet).
//  Ebenso nie die HMS-Dialoge dazu: „(externes) Filament herausziehen" (07FF/12FF_2000_…_0004)
//  und „Kommt Filament aus der Düse?" (07FF/12FF_7000_…_0003); an einem AMS-Slot (070x/120x/180x)
//  sind dieselben Codes echte Fehler (Filament gebrochen, Extrusion fehlgeschlagen) und bleiben Grund.
//  Rang: print_error vor HMS (damit hält der Drucker an, HMS stehen oft tagelang),
//  dann fatal > ernst > ohne Stufe (rot) > normal, dann Reihenfolge der Liste.
// ============================================================
const fs = require('fs');
const path = require('path');
const OHNE_TEXT = require('./hms_ohne_text');
const { t, T } = require('../sprache');

// ---- Bambus Tabelle (siehe Kopf) ----
const LEER = Object.freeze({ hms: Object.freeze({}), fehler: Object.freeze({}), stand: null });
const ZWISCHENSPEICHER = new Map(); // Pfad → { mtimeMs, size, tabelle } – Tests starten den Server oft
let TABELLE = null;
let QUELLE = null;

function tabelleLesen(datei) {
  const st = fs.statSync(datei);
  const alt = ZWISCHENSPEICHER.get(datei);
  if (alt && alt.mtimeMs === st.mtimeMs && alt.size === st.size) return alt.tabelle;
  const tl = JSON.parse(fs.readFileSync(datei, 'utf8'));
  if (!tl || typeof tl !== 'object' || !tl.hms || typeof tl.hms !== 'object' || !tl.fehler || typeof tl.fehler !== 'object') {
    throw new Error(t('not a message table (parts “hms” and “fehler” missing)'));
  }
  ZWISCHENSPEICHER.set(datei, { mtimeMs: st.mtimeMs, size: st.size, tabelle: tl });
  return tl;
}

// → { art: 'HMS_TEXTE' | 'Datenordner' | 'keine', datei, stand, codes, fehler: [Text] }
function tabelleLaden({ datei = process.env.HMS_TEXTS || process.env.HMS_TEXTE, datenDir } = {}) {
  const ordner = datenDir === undefined ? require('../config').DATEN_DIR : datenDir;
  const kandidaten = [];
  if (datei && String(datei).trim()) kandidaten.push({ art: 'HMS_TEXTE', datei: path.resolve(String(datei).trim()) });
  if (ordner) kandidaten.push({ art: 'Datenordner', datei: path.join(ordner, 'hms_texte.json') });
  const fehler = [];
  for (const k of kandidaten) {
    if (!fs.existsSync(k.datei)) {
      if (k.art === 'HMS_TEXTE') fehler.push(t('HMS_TEXTS: file not found'));
      continue;
    }
    try {
      const tl = tabelleLesen(k.datei);
      TABELLE = tl;
      QUELLE = { art: k.art, datei: k.datei, stand: tl.stand || null, codes: Object.keys(tl.hms).length + Object.keys(tl.fehler).length, fehler };
      return QUELLE;
    } catch (e) {
      fehler.push(`${k.art === 'HMS_TEXTE' ? 'HMS_TEXTS' : t('Data folder')}: ${e.message}`);
    }
  }
  TABELLE = LEER;
  QUELLE = { art: 'keine', datei: null, stand: null, codes: 0, fehler };
  return QUELLE;
}
const tabelle = () => TABELLE || (tabelleLaden(), TABELLE);
const tabelleQuelle = () => QUELLE || (tabelleLaden(), QUELLE);

const hex4 = (n) => (n & 0xffff).toString(16).toUpperCase().padStart(4, '0');

function alsUint32(w) {
  const n = typeof w === 'string' && w.trim() !== '' ? Number(w) : w;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 0xffffffff) return null;
  return Math.floor(n) >>> 0;
}

// 32-Bit-Zahl → 'XXXX_XXXX'
function code32(w) {
  const n = alsUint32(w);
  if (n === null) return null;
  return `${hex4(n >>> 16)}_${hex4(n)}`;
}

// HMS attr + code → 'AAAA_AAAA_BBBB_BBBB'
function hmsCode(attr, code) {
  const a = code32(attr);
  const c = code32(code);
  if (!a || !c) return null;
  return `${a}_${c}`;
}

const AMS_BUCHSTABE = ['A', 'B', 'C', 'D'];

// Feste Texte (Schlüssel: fertiger Code-String)
const TEXTE = {
  // print_error
  '0300_400C': T('Print cancelled'),
  '0500_400E': T('Print cancelled'),
  '07FF_8010': T('External spool: filament stuck or tangled'),
  '07FF_8011': T('External spool: filament ran out'),
  '07FF_8030': T('External spool: filament used up'),
  // HMS
  '07FF_2000_0002_0001': T('External reel: filament used up'),
  '07FF_2000_0002_0002': T('External spool: no filament loaded'),
  '07FF_6000_0002_0001': T('External spool: filament tangled or stuck'),
  '0C00_0300_0003_0008': T('Possible spaghetti failure detected (AI monitoring)'),
};

// print_error-Stufen (siehe Kopf)
const DRUCKFEHLER_STUFEN = {
  '0300_400C': 'info',
  '0500_400E': 'info',
  '07FF_8010': 'ernst',
  '07FF_8011': 'ernst',
  '07FF_8030': 'ernst',
};

// Abbruch-Codes (print_error) – vom Nutzer oder aus der App abgebrochen
const ABBRUCH_CODES = ['0300_400C', '0500_400E'];
// print_error „Rolle leer" (für den Status-Hinweis „Pause: Rolle leer")
const ROLLE_LEER_CODES = ['07FF_8011', '07FF_8030'];

// HMS-Codes, die mindestens diese Stufe bekommen (falls der Drucker sie milder meldet).
// Schlüssel: attr + untere 16 Bit von code, OHNE den Schwere-Teil (0002 in 07FF_6000_0002_0001).
const STUFE_MINDESTENS = {
  '07FF_6000_0001': 'ernst', // externe Rolle verheddert/klemmt – der Druck steht → rot
  '07FF_2000_0001': 'ernst', // externe Rolle aufgebraucht
  '07FF_2000_0002': 'ernst', // externes Filament fehlt
};
const ohneSchwere = (codeString) => codeString.replace(/^(\w{4}_\w{4})_\w{4}_(\w{4})$/, '$1_$2');
const STUFE_RANG = { fatal: 1, ernst: 2, normal: 3, info: 4 };

// Muster-Texte für Codefamilien
const MUSTER = [
  // AMS n, Slot m: Filament aufgebraucht – 070n_2m00_0002_0001
  {
    re: /^070([0-3])_2([0-3])00_0002_0001$/,
    text: (m) => `AMS ${AMS_BUCHSTABE[Number(m[1])]} Slot ${Number(m[2]) + 1}: Filament aufgebraucht`,
  },
];

// Bambus Tabelle: Text zum Code (je Modell) | '' (bekannt, ohne Text) | undefined (unbekannt)
function tabellenText(codeString, modell = null) {
  const schluessel = codeString.replace(/_/g, '');
  const tab = tabelle();
  const teil = schluessel.length === 16 ? tab.hms : tab.fehler;
  if (!teil || !Object.prototype.hasOwnProperty.call(teil, schluessel)) return OHNE_TEXT.has(schluessel) ? '' : undefined;
  const tl = teil[schluessel];
  if (typeof tl === 'string') return tl;
  const m = typeof modell === 'string' ? modell.toUpperCase() : '';
  return (m && typeof tl[m] === 'string' ? tl[m] : tl['*']) || '';
}

function hmsText(codeString, modell = null) {
  if (typeof codeString !== 'string') return null;
  const c = codeString.toUpperCase();
  if (TEXTE[c]) return t(TEXTE[c]);
  for (const m of MUSTER) {
    const treffer = c.match(m.re);
    if (treffer) return m.text(treffer);
  }
  return tabellenText(c, modell) || null;
}

// Schweregrad steht in den oberen 16 Bit von code (1 fatal … 4 Info)
const STUFEN = { 1: 'fatal', 2: 'ernst', 3: 'normal', 4: 'info' };
function hmsStufe(code) {
  const n = alsUint32(code);
  return n === null ? null : STUFEN[n >>> 16] || null;
}

const WARTUNG = /^0501_0400_0003_/; // Bambus Wartungserinnerungen (schmieren, reinigen, Filter)
const SYSTEM = /^05/; // Modul 05 = Systemplatine: Netz, Cloud, Kamera, Speicher, Zubehör

// Art einer HMS-Meldung (siehe Kopf) – text: fertiger Text (null = keiner)
function hmsArt(codeString, text, modell = null) {
  if (WARTUNG.test(codeString)) return 'wartung';
  if (!text && tabellenText(codeString, modell) === '') return 'intern';
  if (SYSTEM.test(codeString)) return 'hinweis';
  return 'fehler';
}

// Stufe passend zur Art: Wartung/intern ohne Ampelwirkung, Systemhinweise höchstens gelb
function stufeFuerArt(art, stufe) {
  if (art === 'wartung' || art === 'intern') return 'info';
  if (art === 'hinweis' && stufe !== 'info') return 'normal';
  return stufe;
}

// Ein HMS-Eintrag aus print.hms → { code, text, stufe, art } oder null
function hmsEintrag(e, modell = null) {
  if (!e || typeof e !== 'object') return null;
  const code = hmsCode(e.attr, e.code);
  if (!code) return null;
  let stufe = hmsStufe(e.code);
  const mindestens = STUFE_MINDESTENS[ohneSchwere(code)];
  if (mindestens && (!stufe || STUFE_RANG[stufe] > STUFE_RANG[mindestens])) stufe = mindestens;
  const text = hmsText(code, modell);
  const art = hmsArt(code, text, modell);
  return { code, text, stufe: stufeFuerArt(art, stufe), art };
}

// print_error → { code, text, stufe, art: 'fehler' } oder null (0 / ungültig)
function druckFehlerEintrag(printError, modell = null) {
  const n = alsUint32(printError);
  if (!n) return null;
  const code = code32(n);
  return { code, text: hmsText(code, modell), stufe: DRUCKFEHLER_STUFEN[code] || null, art: 'fehler' };
}

// ---- Grund eines Fehlschlags (siehe Kopf) ----
// Pausen-Codes (print_error): Pause aus der Druckdatei, am Drucker pausiert – nie Grund, nie rot (normalform.meldungRot)
const PAUSEN_CODES = new Set(['0300_8001', '0300_8013']);
const NIE_GRUND = PAUSEN_CODES;
const LADE_DIALOG = [
  /^(07FF|12FF)_(8003|8006|8007|C003|C006|C008|C009|C00A|C010|C011|C012)$/i,
  /^12FF_8005$/i, // A1: Lade-Dialog „Filament einführen" (07FF_8005 ist dagegen ein AMS-Fehler)
  /^(07FF|12FF)_2000_[0-9A-F]{4}_0004$/i, // Dialog „Filament herausziehen"
  /^(07FF|12FF)_7000_[0-9A-F]{4}_0003$/i, // „Kommt Filament aus der Düse?" (070x/180x_7000_…_0003 bleibt Grund)
];
const PRINT_ERROR = /^[0-9A-F]{4}_[0-9A-F]{4}$/i;
const HMS16 = /^[0-9A-F]{4}(_[0-9A-F]{4}){3}$/i;
const GRUND_RANG = { fatal: 0, ernst: 1, normal: 3 }; // ohne Stufe (= rot) dazwischen
const grundRang = (stufe) => (stufe in GRUND_RANG ? GRUND_RANG[stufe] : 2);

function kommtInFrage(f) {
  if (!f || !f.code) return false;
  const c = String(f.code).toUpperCase();
  return !NIE_GRUND.has(c) && !LADE_DIALOG.some((re) => re.test(c))
    && f.stufe !== 'info' && (!f.art || f.art === 'fehler');
}

// fehler: Liste aus der Normalform → der Eintrag, der den Fehlschlag am besten erklärt, oder null
function grundWaehlen(fehler) {
  const k = (Array.isArray(fehler) ? fehler : []).map((f, i) => ({ f, i })).filter((x) => kommtInFrage(x.f));
  k.sort((a, b) => (PRINT_ERROR.test(a.f.code) ? 0 : 1) - (PRINT_ERROR.test(b.f.code) ? 0 : 1)
    || grundRang(a.f.stufe) - grundRang(b.f.stufe) || a.i - b.i);
  return k.length ? k[0].f : null;
}

// Gespeicherter Code (z. B. job.fehlercode) → Eintrag wie in der Normalform, oder null.
// Creality/Klipper: Texte wie in adapter/creality.js und adapter/moonraker.js.
function eintragAusCode(code, modell = null) {
  const c = String(code || '').trim().toUpperCase();
  if (PRINT_ERROR.test(c)) return druckFehlerEintrag(parseInt(c.replace('_', ''), 16), modell);
  if (HMS16.test(c)) {
    const [a, b, d, e] = c.split('_').map((x) => parseInt(x, 16));
    return hmsEintrag({ attr: (a * 0x10000 + b) >>> 0, code: (d * 0x10000 + e) >>> 0 }, modell);
  }
  const creality = /^CREALITY_(\d+)$/.exec(c);
  let text = null;
  if (creality) text = t('Creality reports error {code}', { code: creality[1] });
  else if (c === 'CREALITY') text = t('Creality reports an error');
  else if (c === 'KLIPPER') text = t('Klipper reports an error');
  return c ? { code: String(code).trim(), text, stufe: null, art: 'fehler' } : null;
}

// Bambu-Wiki zum HMS-Code (für Meldungen ohne Text) – nur HMS-Codes haben dort eine eigene Seite
const WIKI = 'https://wiki.bambulab.com/en/x1/troubleshooting/hmscode/';
function wikiLink(code) {
  const c = String(code || '').trim().toUpperCase();
  return HMS16.test(c) ? `${WIKI}${c}` : null;
}

module.exports = {
  hmsStufe, hmsCode, code32, hmsText, hmsArt, hmsEintrag, druckFehlerEintrag, tabellenText, TEXTE,
  ABBRUCH_CODES, ROLLE_LEER_CODES, DRUCKFEHLER_STUFEN, tabelleLaden, tabelleQuelle, wikiLink,
  kommtInFrage, grundWaehlen, eintragAusCode, PAUSEN_CODES,
};
