// ============================================================
//  Bambu-Meldungstexte (deutsch) → hms_texte.json im Datenordner (oder HMS_TEXTE)
//  und die Nummern der Codes ohne Text → src/drucker/hms_ohne_text.js
//
//    node tools/hms-texte.js <hms_de.json.gz> [Stand JJJJ-MM-TT]
//
//  Die Texte gehören Bambu Lab – sie stehen nicht unter der Lizenz von HEX-FARM und liegen deshalb weder im Repo
//  noch im Release. Das Werkzeug erzeugt die Tabelle nur auf dem eigenen Rechner; HEX-FARM lädt sie beim Start
//  (src/drucker/hms.js, tabelleLaden) und zeigt ohne sie die Codes.
//
//  Quelle: die deutsche Meldungstabelle, die Bambu Studio und Bambu Handy von Bambu laden. Eine Kopie liegt in der
//  Home-Assistant-Integration ha-bambulab unter custom_components/bambu_lab/pybambu/hms_error_text/hms_de.json.gz
//  (die MIT-Lizenz dort gilt für deren Code, nicht für Bambus Texte).
//  Herunterladen z. B. mit:
//    gh api repos/greghesp/ha-bambulab/contents/custom_components/bambu_lab/pybambu/hms_error_text/hms_de.json.gz \
//      -H 'Accept: application/vnd.github.raw' > hms_de.json.gz
//
//  Ausgabe (kompakt):
//    hms:    { '0500060000020070': '', '0501040000030002': '<Text>', … }
//    fehler: { '0300400C': '<Text>', … }   (print_error)
//    Mehrere Texte je Code (modellabhängig): { '*': Standard, 'P2S': …, 'H2D': … }
//    Leerer Text = Bambu kennt den Code, hat aber keinen Text dafür (hms.js: „intern").
//  Das Werkzeug liest nur die angegebene Datei und schreibt nur die beiden Ausgaben.
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OHNE_TEXT_ZIEL = path.join(__dirname, '..', 'src', 'drucker', 'hms_ohne_text.js');
const ziel = () => {
  const config = require('../src/config');
  return config.HMS_TEXTE ? path.resolve(config.HMS_TEXTE) : path.join(config.DATEN_DIR, 'hms_texte.json');
};
const QUELLE = 'ha-bambulab (MIT): custom_components/bambu_lab/pybambu/hms_error_text/hms_de.json.gz';

// { 'Text': [Modelle] } → 'Text' oder { '*': …, Modell: … }
function verdichten(varianten) {
  const eintraege = Object.entries(varianten || {});
  if (eintraege.length === 1) return String(eintraege[0][0]).trim();
  const erg = {};
  for (const [text, modelle] of eintraege) {
    const t = String(text).trim();
    if (!Array.isArray(modelle) || !modelle.length) erg['*'] = t;
    else for (const m of modelle) erg[String(m).toUpperCase()] = t;
  }
  if (!('*' in erg)) erg['*'] = String(eintraege[0][0]).trim();
  return erg;
}

function tabelle(roh, schluesselLaenge) {
  const erg = {};
  for (const code of Object.keys(roh || {}).sort()) {
    const c = code.toUpperCase();
    if (!new RegExp(`^[0-9A-F]{${schluesselLaenge}}$`).test(c)) continue;
    erg[c] = verdichten(roh[code]);
  }
  return erg;
}

// Codes, die Bambu ohne Text führt (bei jedem Modell leer) → Quelltext von hms_ohne_text.js
function ohneTextModul(aus) {
  const leer = (v) => v === '' || (v && typeof v === 'object' && Object.values(v).every((t) => t === ''));
  const liste = (teil) => Object.keys(aus[teil]).filter((k) => leer(aus[teil][k])).sort();
  const zeilen = (codes) => {
    const z = [];
    for (let i = 0; i < codes.length; i += 4) z.push(`  ${codes.slice(i, i + 4).map((c) => `'${c}',`).join(' ')}`);
    return z.join('\n');
  };
  return `// ============================================================
//  Bambu-Codes, die Bambu kennt, aber ohne Text führt – nur die Nummern, keine Texte.
//  Damit bleiben sie „intern" (Hinweis-Kasten, keine Ampel), auch wenn keine Tabelle
//  hms_texte.json geladen ist (siehe hms.js, tabelleLaden).
//  Erzeugt von tools/hms-texte.js aus der Tabelle (Stand ${aus.stand}) – nicht von Hand ändern.
// ============================================================
const HMS = [
${zeilen(liste('hms'))}
];
const FEHLER = [
${zeilen(liste('fehler'))}
];

module.exports = new Set([...HMS, ...FEHLER]);
`;
}

function main() {
  const [datei, stand] = process.argv.slice(2);
  if (!datei) {
    console.error('Usage: node tools/hms-texte.js <hms_de.json.gz> [as of YYYY-MM-DD]');
    process.exit(2);
  }
  const roh = JSON.parse(zlib.gunzipSync(fs.readFileSync(datei)).toString('utf8'));
  const aus = {
    quelle: QUELLE,
    stand: stand || new Date().toISOString().slice(0, 10),
    hms: tabelle(roh.device_hms, 16),
    fehler: tabelle(roh.device_error, 8),
  };
  const ausgabe = ziel();
  fs.mkdirSync(path.dirname(ausgabe), { recursive: true });
  fs.writeFileSync(ausgabe, `${JSON.stringify(aus, null, 1)}\n`);
  fs.writeFileSync(OHNE_TEXT_ZIEL, ohneTextModul(aus));
  const leer = Object.values(aus.hms).filter((t) => t === '').length;
  console.log(`${Object.keys(aus.hms).length} HMS codes (${leer} without text), ${Object.keys(aus.fehler).length} print error codes → ${ausgabe}`);
  console.log(`Numbers without text → ${path.relative(process.cwd(), OHNE_TEXT_ZIEL)}`);
}

if (require.main === module) main();

module.exports = { verdichten, tabelle, ohneTextModul };
