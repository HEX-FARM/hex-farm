#!/usr/bin/env node
// ============================================================
//  App-Symbole für die installierbare Web-App erzeugen – reines Node,
//  keine Grafik-Programme: Form je Pixel mit 4×4-Überabtastung
//  berechnen, PNG über zlib.deflateSync + CRC-32 schreiben.
//
//  Motiv: goldenes Sechseck (#c9a227) auf Dunkel (#1c1c1c) mit einem
//  dunklen „H“. Gleiches Motiv von Hand in icon.svg.
//
//  node tools/icons-erzeugen.js [zielordner]   (Vorgabe: src/web/public)
//   icon-192.png, icon-512.png       purpose "any", abgerundetes Quadrat, Ecken transparent
//   icon-maskable-512.png            purpose "maskable", vollflächig, Motiv in der Schutzzone (Kreis 80 %)
//   apple-touch-icon.png (180×180)   vollflächig und deckend (iOS rundet selbst)
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { crc32 } = require('../src/util/crc32');

const GOLD = [0xc9, 0xa2, 0x27];
const DUNKEL = [0x1c, 0x1c, 0x1c];
const UEBERABTASTUNG = 4;

// ---- PNG schreiben (8 Bit, Farbtyp 6 = RGBA bzw. 2 = RGB, Filter 0 je Zeile) ----
function block(typ, daten) {
  const laenge = Buffer.alloc(4);
  laenge.writeUInt32BE(daten.length, 0);
  const typDaten = Buffer.concat([Buffer.from(typ, 'latin1'), daten]);
  const pruef = Buffer.alloc(4);
  pruef.writeUInt32BE(crc32(typDaten), 0);
  return Buffer.concat([laenge, typDaten, pruef]);
}

// pixel: Buffer mit breite*hoehe*kanaele Bytes (kanaele 4 = RGBA, 3 = RGB)
function pngKodieren(breite, hoehe, pixel, kanaele = 4) {
  if (kanaele !== 3 && kanaele !== 4) throw new Error('kanaele must be 3 or 4');
  if (pixel.length !== breite * hoehe * kanaele) throw new Error('pixel count does not match');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(breite, 0);
  ihdr.writeUInt32BE(hoehe, 4);
  ihdr[8] = 8; // Bittiefe
  ihdr[9] = kanaele === 4 ? 6 : 2;
  ihdr[10] = 0; // Deflate
  ihdr[11] = 0; // Filtermethode
  ihdr[12] = 0; // kein Interlace
  const zeile = breite * kanaele;
  const roh = Buffer.alloc((zeile + 1) * hoehe);
  for (let y = 0; y < hoehe; y += 1) pixel.copy(roh, y * (zeile + 1) + 1, y * zeile, (y + 1) * zeile);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    block('IHDR', ihdr),
    block('IDAT', zlib.deflateSync(roh, { level: 9 })),
    block('IEND', Buffer.alloc(0)),
  ]);
}

// ---- Formen (Koordinaten in Pixeln) ----
// Sechseck mit Spitze oben: Umkreisradius r um (cx, cy)
function imSechseck(x, y, cx, cy, r) {
  const dx = Math.abs(x - cx);
  const dy = Math.abs(y - cy);
  const w = (r * Math.sqrt(3)) / 2; // halbe Breite (Seite zu Seite)
  if (dx > w) return false;
  return dy <= r - dx / Math.sqrt(3);
}

// „H“ in Einheiten des Umkreisradius (u, v relativ zur Mitte, v nach unten)
const H_BALKEN = [
  [-0.42, -0.5, -0.18, 0.5], // links  [u1, v1, u2, v2]
  [0.18, -0.5, 0.42, 0.5], // rechts
  [-0.18, -0.1, 0.18, 0.1], // Quersteg
];
const imH = (u, v) => H_BALKEN.some(([u1, v1, u2, v2]) => u >= u1 && u <= u2 && v >= v1 && v <= v2);

// Abgerundetes Quadrat über die ganze Fläche mit Eckradius rr
function imRundQuadrat(x, y, groesse, rr) {
  const px = Math.min(Math.max(x, rr), groesse - rr);
  const py = Math.min(Math.max(y, rr), groesse - rr);
  return (x - px) ** 2 + (y - py) ** 2 <= rr * rr;
}

// Motiv relativ zur Kantenlänge: r = Sechseck-Umkreisradius als Anteil
// hintergrund: 'rund' (Ecken transparent) | 'voll' (vollflächig)
function motiv(groesse, { r, hintergrund }) {
  const cx = groesse / 2;
  const cy = groesse / 2;
  const R = r * groesse;
  const rr = 0.2 * groesse;
  return (x, y) => {
    let farbe = null;
    if (hintergrund === 'voll' || imRundQuadrat(x, y, groesse, rr)) farbe = DUNKEL;
    if (imSechseck(x, y, cx, cy, R)) {
      farbe = GOLD;
      if (imH((x - cx) / R, (y - cy) / R)) farbe = DUNKEL;
    }
    return farbe; // null = transparent
  };
}

function rastern(groesse, form, kanaele) {
  const pixel = Buffer.alloc(groesse * groesse * kanaele);
  const n = UEBERABTASTUNG;
  for (let y = 0; y < groesse; y += 1) {
    for (let x = 0; x < groesse; x += 1) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let sy = 0; sy < n; sy += 1) {
        for (let sx = 0; sx < n; sx += 1) {
          const f = form(x + (sx + 0.5) / n, y + (sy + 0.5) / n);
          if (!f) continue;
          r += f[0]; g += f[1]; b += f[2]; a += 1;
        }
      }
      const i = (y * groesse + x) * kanaele;
      const s = n * n;
      if (kanaele === 3) {
        // deckend: Transparentes wird Dunkel (kommt bei 'voll' nicht vor)
        pixel[i] = Math.round((r + (s - a) * DUNKEL[0]) / s);
        pixel[i + 1] = Math.round((g + (s - a) * DUNKEL[1]) / s);
        pixel[i + 2] = Math.round((b + (s - a) * DUNKEL[2]) / s);
      } else if (a) {
        // Farbe ohne Vormultiplikation, Deckkraft = Anteil der Treffer
        pixel[i] = Math.round(r / a);
        pixel[i + 1] = Math.round(g / a);
        pixel[i + 2] = Math.round(b / a);
        pixel[i + 3] = Math.round((255 * a) / s);
      }
    }
  }
  return pixel;
}

const SYMBOLE = [
  { datei: 'icon-192.png', groesse: 192, r: 0.36, hintergrund: 'rund', kanaele: 4 },
  { datei: 'icon-512.png', groesse: 512, r: 0.36, hintergrund: 'rund', kanaele: 4 },
  // Schutzzone: Kreis mit 40 % Radius – Sechseck-Spitzen liegen bei 30 %
  { datei: 'icon-maskable-512.png', groesse: 512, r: 0.3, hintergrund: 'voll', kanaele: 4 },
  { datei: 'apple-touch-icon.png', groesse: 180, r: 0.33, hintergrund: 'voll', kanaele: 3 },
];

function symbolErzeugen({ groesse, r, hintergrund, kanaele }) {
  return pngKodieren(groesse, groesse, rastern(groesse, motiv(groesse, { r, hintergrund }), kanaele), kanaele);
}

function alleErzeugen(ziel) {
  fs.mkdirSync(ziel, { recursive: true });
  return SYMBOLE.map((s) => {
    const png = symbolErzeugen(s);
    fs.writeFileSync(path.join(ziel, s.datei), png);
    return { datei: s.datei, bytes: png.length };
  });
}

if (require.main === module) {
  const ziel = path.resolve(process.argv[2] || path.join(__dirname, '..', 'src', 'web', 'public'));
  for (const e of alleErzeugen(ziel)) console.log(`${e.datei}: ${e.bytes} bytes`);
  console.log(`→ ${ziel}`);
}

module.exports = { pngKodieren, symbolErzeugen, alleErzeugen, SYMBOLE };
