// ============================================================
//  SPRACHE – Oberfläche auf Englisch (Vorgabe) oder Deutsch (0.11.0)
//  Im Code steht jeder sichtbare Text englisch; de.json ordnet ihm den deutschen Wortlaut zu.
//  Fehlt ein Eintrag, erscheint der englische Text.
//    t('Plate is clear')                     Text
//    t('{n} to clear', { n: 2 })             Platzhalter {name}
//    tx('Plate is clear')                    Text für den Inhalt eines Elements: & < > escapt (Anführungszeichen bleiben)
//    th('Next done: {name}', { name: html }) wie tx, die Werte sind fertiges HTML (vom Aufrufer escapt)
//    In Attributen immer esc(t(…)) – dort müssen auch Anführungszeichen escapt sein.
//    tn(n, 'one plate', '{n} plates')        Einzahl/Mehrzahl, {n} = n (oder werte.n)
//    T('Fault')                              nur Markierung (Tabellen, Listen) – übersetzt wird beim Anzeigen mit t(wert)
//  Eine Sprache je Installation: Einstellung „sprache" (Settings → Appearance), UI_LANGUAGE in der .env hat Vorrang.
//  Gesetzt beim Start (src/server.js) und beim Speichern der Einstellung. Log-Meldungen sind immer englisch.
//  test/sprache.test.js prüft: jeder Text in t/th/tn/T hat einen deutschen Eintrag, keiner ist übrig, Platzhalter passen.
// ============================================================
const fs = require('fs');
const path = require('path');

const SPRACHEN = Object.freeze(['en', 'de']);
const NAMEN = Object.freeze({ en: 'English', de: 'Deutsch' });
const LOCALE = Object.freeze({ en: 'en-GB', de: 'de-DE' });
const DE = require('./de.json');

let sprache = 'en';

const gueltig = (s) => SPRACHEN.includes(s);
// 'de', 'DE', ' de ' → 'de'; Unbekanntes → null
const lesen = (s) => {
  const k = String(s ?? '').trim().toLowerCase();
  return gueltig(k) ? k : null;
};
function setzen(s) {
  const k = lesen(s);
  if (k) sprache = k;
  return sprache;
}
const aktuell = () => sprache;
const locale = () => LOCALE[sprache];

// Inhalt eines Elements: & < > reichen (wie die Texte vor der Übersetzung, die als Literal im HTML standen)
const escText = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

const roh = (text) => (sprache === 'de' && Object.prototype.hasOwnProperty.call(DE, text) ? DE[text] : text);
const einsetzen = (s, werte) => (werte
  ? s.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(werte, k) ? String(werte[k] ?? '') : m))
  : s);

const t = (text, werte) => einsetzen(roh(String(text ?? '')), werte);
const tx = (text, werte) => escText(t(text, werte));
const th = (text, werte) => einsetzen(escText(roh(String(text ?? ''))), werte);
const tn = (n, eins, mehrere, werte) => t(Number(n) === 1 ? eins : mehrere, { n, ...werte });
const txn = (n, eins, mehrere, werte) => escText(tn(n, eins, mehrere, werte));
const T = (text) => text;

// Für das Log (immer englisch): Hinweise, die zugleich auf einer Seite stehen (z. B. „Drucker nicht erreichbar –
// verbinde neu …" auf der Karte), entstehen in der Sprache der Oberfläche. englisch() führt einen deutschen Text aus
// de.json auf seinen englischen Quelltext zurück – auch Vorlagen mit {platzhaltern}. Unbekanntes bleibt, wie es ist.
let rueckwaerts = null;
function englisch(text) {
  const s = String(text ?? '');
  if (!rueckwaerts) {
    const genau = new Map();
    const vorlagen = [];
    for (const [en, de] of Object.entries(DE)) {
      if (!genau.has(de)) genau.set(de, en);
      if (/\{\w+\}/.test(de)) {
        const muster = de.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{(\w+)\\?\}/g, (m, k) => `(?<${k}>[\\s\\S]+?)`);
        try { vorlagen.push([new RegExp(`^${muster}$`), en]); } catch (e) { /* doppelter Platzhalter – nur genau */ }
      }
    }
    rueckwaerts = { genau, vorlagen };
  }
  if (rueckwaerts.genau.has(s)) return rueckwaerts.genau.get(s);
  for (const [re, en] of rueckwaerts.vorlagen) {
    const m = re.exec(s);
    if (m) return einsetzen(en, m.groups);
  }
  return s;
}

// ---- Texte im Quelltext finden (Test und Client) ----
// Nur Literale in '…' oder "…" (ohne ${…}); tn: die beiden Literale nach dem ersten Argument.
const LITERAL = String.raw`'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"`;
const AUFRUF = new RegExp(String.raw`(?<![\w.$])(?:t|tx|th|T)\(\s*(${LITERAL})`, 'g');
const MEHRZAHL = new RegExp(String.raw`(?<![\w.$])(?:tn|txn)\([^'"\n]*?,\s*(${LITERAL})\s*,\s*(${LITERAL})`, 'g');

function entschluesseln(lit) {
  const innen = lit.slice(1, -1);
  let aus = '';
  for (let i = 0; i < innen.length; i += 1) {
    const c = innen[i];
    if (c !== '\\') { aus += c; continue; }
    i += 1;
    const n = innen[i];
    if (n === 'n') aus += '\n';
    else if (n === 't') aus += '\t';
    else if (n === 'u') { aus += String.fromCharCode(parseInt(innen.slice(i + 1, i + 5), 16)); i += 4; }
    else aus += n;
  }
  return aus;
}

// Zeilen, die nur Kommentar sind (//, /*, *), zählen nicht
function texteIn(quelltext) {
  const code = String(quelltext).split('\n').filter((z) => !/^\s*(\/\/|\/\*|\*)/.test(z)).join('\n');
  const gefunden = new Set();
  for (const m of code.matchAll(AUFRUF)) gefunden.add(entschluesseln(m[1]));
  for (const m of code.matchAll(MEHRZAHL)) { gefunden.add(entschluesseln(m[1])); gefunden.add(entschluesseln(m[2])); }
  return gefunden;
}

// Texte der Skripte im Browser (src/web/public/*.js): rahmen legt sie bei Deutsch der Seite bei (<script id="texte">)
const PUBLIC = path.join(__dirname, '..', 'web', 'public');
let clientSchluessel = null;
function clientTexte() {
  if (sprache === 'en') return null;
  if (!clientSchluessel) {
    clientSchluessel = new Set();
    for (const f of fs.readdirSync(PUBLIC).filter((n) => n.endsWith('.js'))) {
      for (const s of texteIn(fs.readFileSync(path.join(PUBLIC, f), 'utf8'))) clientSchluessel.add(s);
    }
  }
  const aus = {};
  for (const s of clientSchluessel) if (Object.prototype.hasOwnProperty.call(DE, s)) aus[s] = DE[s];
  return aus;
}

module.exports = {
  SPRACHEN, NAMEN, LOCALE, DE, setzen, aktuell, locale, lesen, t, tx, th, tn, txn, T, englisch, escText, texteIn, entschluesseln, clientTexte,
};
