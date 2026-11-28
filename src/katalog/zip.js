// ============================================================
//  Kleiner, vorsichtiger ZIP-Leser – nur um das Vorschaubild aus einer
//  geslicten .3mf (Bambu Studio/Orca, ZIP über miniz, evtl. ZIP64) zu holen.
//
//  Regeln (die Datei kommt aus einem Upload und gilt als feindlich):
//   • Verzeichnisende (EOCD) nur in den letzten 65.557 Bytes suchen
//   • ZIP64 (Locator + EOCD64 + Zusatzfeld 0x0001) wird verstanden
//   • jeder Offset und jede Länge wird gegen buf.length geprüft
//   • verschlüsselte Einträge (Bit 0/6) werden abgelehnt
//   • nur Methode 0 (gespeichert) und 8 (Deflate)
//   • Entpacken mit maxOutputLength = angegebene Größe (≤ maxEntpackt)
//     → eine Zip-Bombe bricht ab, statt den Speicher zu füllen
//   • CRC-32 und entpackte Größe werden geprüft
//   • Namen werden nur verglichen, nie als Dateipfad benutzt
//
//  eintraege(buf, { maxEintraege })              → [{ name, methode, flags, crc, gepackt, groesse, lokalOffset }]
//  eintragLesen(buf, name, { maxEntpackt, maxEintraege }) → Buffer | null (Name nicht vorhanden)
//  eintragEntpacken(buf, eintrag, { maxEntpackt })        → Buffer
//  Fehler: ZipFehler mit deutschem Text (für die Meldung an den Nutzer)
// ============================================================
const zlib = require('zlib');
const { crc32 } = require('../util/crc32');
const { t } = require('../sprache');

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_LOCATOR64 = 0x07064b50;
const SIG_ZENTRAL = 0x02014b50;
const SIG_LOKAL = 0x04034b50;

const EOCD_LAENGE = 22;
const EOCD64_MIN = 56;
const LOCATOR64_LAENGE = 20;
const ZENTRAL_MIN = 46;
const LOKAL_MIN = 30;
const SUCHBEREICH = EOCD_LAENGE + 0xffff; // 65.557: EOCD + längster Kommentar
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

const MAX_ENTPACKT = 2 * 1024 * 1024;
const MAX_EINTRAEGE = 5000;

class ZipFehler extends Error {
  constructor(text) {
    super(text);
    this.name = 'ZipFehler';
  }
}

// Namen nur für Meldungen: kurz und ohne Steuerzeichen
const kurz = (name) => String(name).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 80);

function bereichPruefen(buf, ab, laenge, was, grenze = buf.length) {
  if (!Number.isSafeInteger(ab) || !Number.isSafeInteger(laenge) || ab < 0 || laenge < 0 || ab + laenge > grenze) {
    throw new ZipFehler(t('{was} lies outside the file – ZIP damaged or cut off', { was }));
  }
}

// 64-Bit-Wert (little endian) als sichere Ganzzahl
function u64(buf, ab) {
  const lo = buf.readUInt32LE(ab);
  const hi = buf.readUInt32LE(ab + 4);
  if (hi > 0x1fffff) throw new ZipFehler(t('ZIP64 value too large'));
  return hi * 0x100000000 + lo;
}

function grenzeLesen(wert, vorgabe, was) {
  if (wert == null) return vorgabe;
  if (!Number.isSafeInteger(wert) || wert < 1) throw new TypeError(`${was} must be a positive integer`);
  return wert;
}

function eocdFinden(buf) {
  const grenze = Math.max(0, buf.length - SUCHBEREICH);
  for (let i = buf.length - EOCD_LAENGE; i >= grenze; i -= 1) {
    if (buf.readUInt32LE(i) !== SIG_EOCD) continue;
    if (i + EOCD_LAENGE + buf.readUInt16LE(i + 20) <= buf.length) return i;
  }
  throw new ZipFehler(t('No ZIP directory found – file cut off or not a ZIP/.3mf'));
}

// Inhaltsverzeichnis-Eckdaten aus EOCD bzw. EOCD64
function verzeichnisEnde(buf) {
  const e = eocdFinden(buf);
  let ende = e; // Das Inhaltsverzeichnis muss davor enden
  let disk = buf.readUInt16LE(e + 4);
  let cdDisk = buf.readUInt16LE(e + 6);
  let anzahlDisk = buf.readUInt16LE(e + 8);
  let anzahl = buf.readUInt16LE(e + 10);
  let cdGroesse = buf.readUInt32LE(e + 12);
  let cdOffset = buf.readUInt32LE(e + 16);

  const loc = e - LOCATOR64_LAENGE;
  if (loc >= 0 && buf.readUInt32LE(loc) === SIG_LOCATOR64) {
    if (buf.readUInt32LE(loc + 4) !== 0 || buf.readUInt32LE(loc + 16) > 1) {
      throw new ZipFehler(t('Multi-part ZIP archives are not supported'));
    }
    const e64 = u64(buf, loc + 8);
    bereichPruefen(buf, e64, EOCD64_MIN, 'ZIP64-Verzeichnisende', loc);
    if (buf.readUInt32LE(e64) !== SIG_EOCD64) throw new ZipFehler(t('ZIP64 end of directory damaged'));
    disk = buf.readUInt32LE(e64 + 16);
    cdDisk = buf.readUInt32LE(e64 + 20);
    anzahlDisk = u64(buf, e64 + 24);
    anzahl = u64(buf, e64 + 32);
    cdGroesse = u64(buf, e64 + 40);
    cdOffset = u64(buf, e64 + 48);
    ende = e64;
  } else if (anzahl === MAX16 || cdGroesse === MAX32 || cdOffset === MAX32) {
    throw new ZipFehler(t('ZIP64 end of directory missing'));
  }
  if (disk !== 0 || cdDisk !== 0 || anzahlDisk !== anzahl) throw new ZipFehler(t('Multi-part ZIP archives are not supported'));
  return { anzahl, cdGroesse, cdOffset, ende };
}

// ZIP64-Zusatzfeld (0x0001) im Extra-Bereich suchen → { ab, laenge } | null
function zip64Feld(buf, ab, laenge) {
  let q = ab;
  const ende = ab + laenge;
  while (q + 4 <= ende) {
    const id = buf.readUInt16LE(q);
    const n = buf.readUInt16LE(q + 2);
    if (q + 4 + n > ende) return null; // kaputtes Zusatzfeld – nicht weiterlesen
    if (id === 0x0001) return { ab: q + 4, laenge: n };
    q += 4 + n;
  }
  return null;
}

function eintraege(buf, { maxEintraege } = {}) {
  if (!Buffer.isBuffer(buf)) throw new ZipFehler(t('No data'));
  const maxE = grenzeLesen(maxEintraege, MAX_EINTRAEGE, 'maxEintraege');
  const v = verzeichnisEnde(buf);
  if (v.anzahl > maxE) throw new ZipFehler(t('Too many entries in the ZIP ({n}, allowed {max})', { n: v.anzahl, max: maxE }));
  if (v.anzahl * ZENTRAL_MIN > v.cdGroesse) throw new ZipFehler(t('ZIP directory too small for the stated number of entries'));
  bereichPruefen(buf, v.cdOffset, v.cdGroesse, 'ZIP-Inhaltsverzeichnis', v.ende);

  const cdEnde = v.cdOffset + v.cdGroesse;
  const liste = [];
  let p = v.cdOffset;
  for (let i = 0; i < v.anzahl; i += 1) {
    if (p + ZENTRAL_MIN > cdEnde) throw new ZipFehler(t('ZIP directory cut off'));
    if (buf.readUInt32LE(p) !== SIG_ZENTRAL) throw new ZipFehler(t('ZIP directory damaged'));
    const flags = buf.readUInt16LE(p + 8);
    const methode = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    let gepackt = buf.readUInt32LE(p + 20);
    let groesse = buf.readUInt32LE(p + 24);
    const nameLaenge = buf.readUInt16LE(p + 28);
    const extraLaenge = buf.readUInt16LE(p + 30);
    const kommentarLaenge = buf.readUInt16LE(p + 32);
    let diskStart = buf.readUInt16LE(p + 34);
    let lokalOffset = buf.readUInt32LE(p + 42);
    const naechster = p + ZENTRAL_MIN + nameLaenge + extraLaenge + kommentarLaenge;
    if (naechster > cdEnde) throw new ZipFehler(t('ZIP directory cut off'));
    // Bit 11 = UTF-8, sonst CP437 – für den reinen Vergleich mit ASCII-Namen genügt latin1
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + ZENTRAL_MIN, p + ZENTRAL_MIN + nameLaenge);

    if (groesse === MAX32 || gepackt === MAX32 || lokalOffset === MAX32 || diskStart === MAX16) {
      const feld = zip64Feld(buf, p + ZENTRAL_MIN + nameLaenge, extraLaenge);
      if (!feld) throw new ZipFehler(t('ZIP64 data missing for “{name}”', { name: kurz(name) }));
      let q = feld.ab;
      const qEnde = feld.ab + feld.laenge;
      const lies64 = () => {
        if (q + 8 > qEnde) throw new ZipFehler(t('ZIP64 extra field too short for “{name}”', { name: kurz(name) }));
        const w = u64(buf, q);
        q += 8;
        return w;
      };
      // Reihenfolge laut Spezifikation, nur die im Kopf auf FFFFFFFF gesetzten Felder
      if (groesse === MAX32) groesse = lies64();
      if (gepackt === MAX32) gepackt = lies64();
      if (lokalOffset === MAX32) lokalOffset = lies64();
      if (diskStart === MAX16) {
        if (q + 4 > qEnde) throw new ZipFehler(t('ZIP64 extra field too short for “{name}”', { name: kurz(name) }));
        diskStart = buf.readUInt32LE(q);
      }
    }
    if (diskStart !== 0) throw new ZipFehler(t('Multi-part ZIP archives are not supported'));
    liste.push({ name, methode, flags, crc, gepackt, groesse, lokalOffset });
    p = naechster;
  }
  return liste;
}

function eintragEntpacken(buf, eintrag, { maxEntpackt } = {}) {
  const maxB = grenzeLesen(maxEntpackt, MAX_ENTPACKT, 'maxEntpackt');
  const { name, methode, flags, gepackt, groesse, lokalOffset } = eintrag;
  if (flags & 0x41) throw new ZipFehler(t('“{name}” is encrypted', { name: kurz(name) }));
  if (methode !== 0 && methode !== 8) {
    throw new ZipFehler(t('“{name}” uses compression method {methode} – only 0 and 8 (deflate) are supported', { name: kurz(name), methode }));
  }
  if (groesse > maxB) throw new ZipFehler(t('“{name}” is too large unpacked ({n} bytes, allowed {max})', { name: kurz(name), n: groesse, max: maxB }));

  bereichPruefen(buf, lokalOffset, LOKAL_MIN, 'Lokaler ZIP-Kopf');
  if (buf.readUInt32LE(lokalOffset) !== SIG_LOKAL) throw new ZipFehler(t('Local ZIP header of “{name}” damaged', { name: kurz(name) }));
  if (buf.readUInt16LE(lokalOffset + 6) & 0x41) throw new ZipFehler(t('“{name}” is encrypted', { name: kurz(name) }));
  const datenAb = lokalOffset + LOKAL_MIN + buf.readUInt16LE(lokalOffset + 26) + buf.readUInt16LE(lokalOffset + 28);
  bereichPruefen(buf, datenAb, gepackt, t('content of “{name}”', { name: kurz(name) }));
  const roh = buf.subarray(datenAb, datenAb + gepackt);

  let daten;
  if (methode === 0) {
    if (gepackt !== groesse) throw new ZipFehler(t('The sizes of “{name}” contradict each other', { name: kurz(name) }));
    daten = Buffer.from(roh); // Kopie: hält den großen Upload nicht fest
  } else {
    try {
      // nie mehr entpacken als angegeben (≤ maxB) – Zip-Bomben brechen hier ab
      daten = zlib.inflateRawSync(roh, { maxOutputLength: Math.max(1, groesse) });
    } catch (e) {
      if (e && e.code === 'ERR_BUFFER_TOO_LARGE') {
        throw new ZipFehler(t('“{name}” unpacks larger than stated (zip bomb?)', { name: kurz(name) }));
      }
      throw new ZipFehler(t('“{name}” cannot be unpacked ({grund})', { name: kurz(name), grund: (e && e.code) || t('data damaged') }));
    }
  }
  if (daten.length !== groesse) throw new ZipFehler(t('The unpacked size of “{name}” is wrong', { name: kurz(name) }));
  if (crc32(daten) !== eintrag.crc) throw new ZipFehler(t('The CRC checksum of “{name}” is wrong – file damaged', { name: kurz(name) }));
  return daten;
}

// Eintrag mit genau diesem Namen (exakter Vergleich, keine Pfad-Normalisierung)
function eintragLesen(buf, name, optionen = {}) {
  const e = eintraege(buf, optionen).find((x) => x.name === name);
  return e ? eintragEntpacken(buf, e, optionen) : null;
}

module.exports = {
  eintraege, eintragLesen, eintragEntpacken, ZipFehler, MAX_ENTPACKT, MAX_EINTRAEGE, SUCHBEREICH,
};
