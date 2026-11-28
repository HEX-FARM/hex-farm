// ============================================================
//  Teil-Bild je Druckdatei.
//  Quelle: ein PNG oder die geslicte .3mf (Bambu Studio/Orca). Aus der
//  .3mf wird nur das Vorschaubild gelesen (Metadata/plate_1.png) – kein
//  Zugriff auf Drucker, nichts wird entpackt außer diesem einen Eintrag.
//  Ablage: <DATEN_DIR>/bilder/druckdatei-<id>.png (id = positive Ganzzahl,
//  der Pfad entsteht nie aus Benutzereingaben).
//
//  pngAusUpload(buf)                 → PNG-Buffer (wirft Error mit Text für den Nutzer)
//  pngPruefen(buf)                   → { breite, hoehe } (wirft bei ungültig/zu groß)
//  speichern(datenDir, id, png)      → Zielpfad (atomar: tmp + rename)
//  loeschen(datenDir, id)            → true, wenn eine Datei entfernt wurde
//  bildPfad(datenDir, id), bildUrl(druckdatei) → '/bilder/druckdatei/<id>.png?v=<stand>' | null
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zip = require('./zip');
const { crc32 } = require('../util/crc32');
const { t } = require('../sprache');

const PNG_SIGNATUR = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_KANTE = 2048;

const istPng = (buf) => Buffer.isBuffer(buf) && buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATUR);
// ZIP beginnt mit einem lokalen Kopf „PK\x03\x04“ (leeres ZIP: „PK\x05\x06“)
const istZip = (buf) => Buffer.isBuffer(buf) && buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b
  && ((buf[2] === 3 && buf[3] === 4) || (buf[2] === 5 && buf[3] === 6));

function pngPruefen(buf) {
  if (!istPng(buf)) throw new Error(t('Not a PNG image'));
  if (buf.length > MAX_BYTES) throw new Error(t('Image too large ({kb} KB, allowed {mb} MB)', { kb: Math.ceil(buf.length / 1024), mb: MAX_BYTES / 1024 / 1024 }));
  // erster Block muss IHDR mit 13 Bytes sein: Signatur(8) Länge(4) Typ(4) Daten(13) CRC(4)
  if (buf.length < 33 || buf.readUInt32BE(8) !== 13 || buf.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error(t('PNG damaged (IHDR missing)'));
  }
  if (crc32(buf.subarray(12, 29)) !== buf.readUInt32BE(29)) throw new Error(t('PNG damaged (IHDR checksum)'));
  const breite = buf.readUInt32BE(16);
  const hoehe = buf.readUInt32BE(20);
  if (breite < 1 || hoehe < 1) throw new Error(t('PNG damaged (size 0)'));
  if (breite > MAX_KANTE || hoehe > MAX_KANTE) {
    throw new Error(t('Image too large ({breite}×{hoehe} px, at most {max}×{max} allowed)', { breite, hoehe, max: MAX_KANTE }));
  }
  return { breite, hoehe };
}

// Welches Vorschaubild aus der .3mf? plate_1 → kleinste plate_N → thumbnail → sonstiges PNG in Metadata/
// (pick_*.png sind Farbkarten zur Objektauswahl, nur als letzter Ausweg)
function vorschauWaehlen(liste) {
  const pngs = liste.filter((e) => /^metadata\/[^/]+\.png$/i.test(e.name));
  const datei = (e) => e.name.slice(e.name.indexOf('/') + 1).toLowerCase();
  const platte = (e) => {
    const m = /^plate_(\d{1,4})\.png$/.exec(datei(e));
    return m ? parseInt(m[1], 10) : null;
  };
  const platten = pngs.filter((e) => platte(e) != null).sort((a, b) => platte(a) - platte(b));
  return platten[0]
    || pngs.find((e) => datei(e) === 'thumbnail.png')
    || pngs.find((e) => !/^pick_/.test(datei(e)))
    || pngs[0]
    || null;
}

function pngAusUpload(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error(t('Empty file'));
  if (istPng(buf)) return buf;
  if (istZip(buf)) {
    let png;
    try {
      const liste = zip.eintraege(buf);
      const wahl = vorschauWaehlen(liste);
      if (!wahl) throw new Error(t('No preview found in the .3mf (Metadata/plate_1.png) – slice the file in Bambu Studio/Orca and upload the sliced .3mf'));
      png = zip.eintragEntpacken(buf, wahl, { maxEntpackt: MAX_BYTES });
    } catch (e) {
      if (e instanceof zip.ZipFehler) throw new Error(t('.3mf not readable: {fehler}', { fehler: e.message }));
      throw e;
    }
    if (!istPng(png)) throw new Error(t('The preview in the .3mf is not a PNG'));
    return png;
  }
  throw new Error(t('Neither PNG nor .3mf – please upload the sliced .3mf or a PNG'));
}

function idPruefen(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error(t('Invalid print file ID'));
  return id;
}

const bilderDir = (datenDir) => path.join(path.resolve(String(datenDir)), 'bilder');
const bildPfad = (datenDir, id) => path.join(bilderDir(datenDir), `druckdatei-${idPruefen(id)}.png`);

function speichern(datenDir, id, png) {
  const ziel = bildPfad(datenDir, id);
  pngPruefen(png);
  fs.mkdirSync(path.dirname(ziel), { recursive: true });
  const tmp = path.join(path.dirname(ziel), `.druckdatei-${id}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, png, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, ziel);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (x) { /* schon weg */ }
    throw e;
  }
  return ziel;
}

function loeschen(datenDir, id) {
  try {
    fs.unlinkSync(bildPfad(datenDir, id));
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

// URL für <img>, mit Stand als Cache-Brecher; null ohne Bild
function bildUrl(druckdatei) {
  if (!druckdatei || !Number.isSafeInteger(druckdatei.id) || druckdatei.id < 1 || !druckdatei.bild_stand) return null;
  return `/bilder/druckdatei/${druckdatei.id}.png?v=${encodeURIComponent(String(druckdatei.bild_stand))}`;
}

module.exports = {
  pngAusUpload, pngPruefen, speichern, loeschen, bildPfad, bildUrl, istPng, istZip, vorschauWaehlen,
  MAX_BYTES, MAX_KANTE, PNG_SIGNATUR,
};
