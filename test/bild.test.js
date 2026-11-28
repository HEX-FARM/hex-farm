const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const bild = require('../src/katalog/bild');
const { crc32 } = require('../src/util/crc32');
const { pngKodieren, symbolErzeugen, SYMBOLE } = require('../tools/icons-erzeugen');
const { zipBauen } = require('./helfer/zipBauen');

const PUBLIC = path.join(__dirname, '..', 'src', 'web', 'public');

// kleines echtes PNG (einfarbig)
function png(breite = 4, hoehe = 3, farbe = [10, 20, 30, 255]) {
  const pixel = Buffer.alloc(breite * hoehe * 4);
  for (let i = 0; i < breite * hoehe; i += 1) pixel.set(farbe, i * 4);
  return pngKodieren(breite, hoehe, pixel);
}

// nur Signatur + IHDR (mit korrekter Prüfsumme) – reicht für die Kopfprüfung
function pngKopf(breite, hoehe) {
  const daten = Buffer.alloc(13);
  daten.writeUInt32BE(breite, 0);
  daten.writeUInt32BE(hoehe, 4);
  daten[8] = 8;
  daten[9] = 6;
  const typDaten = Buffer.concat([Buffer.from('IHDR'), daten]);
  const laenge = Buffer.alloc(4);
  laenge.writeUInt32BE(13);
  const pruef = Buffer.alloc(4);
  pruef.writeUInt32BE(crc32(typDaten));
  return Buffer.concat([bild.PNG_SIGNATUR, laenge, typDaten, pruef]);
}

// PNG vollständig lesen (nur Farbtyp 2/6, 8 Bit, Filter 0 – so schreibt es icons-erzeugen.js)
function pngLesen(buf) {
  const kopf = { breite: buf.readUInt32BE(16), hoehe: buf.readUInt32BE(20), bittiefe: buf[24], farbtyp: buf[25] };
  const idat = [];
  let p = 8;
  while (p < buf.length) {
    const n = buf.readUInt32BE(p);
    const typ = buf.toString('latin1', p + 4, p + 8);
    assert.strictEqual(crc32(buf.subarray(p + 4, p + 8 + n)), buf.readUInt32BE(p + 8 + n), `CRC ${typ}`);
    if (typ === 'IDAT') idat.push(buf.subarray(p + 8, p + 8 + n));
    p += 12 + n;
    if (typ === 'IEND') break;
  }
  assert.strictEqual(p, buf.length, 'IEND am Ende');
  const kanaele = kopf.farbtyp === 6 ? 4 : 3;
  const roh = zlib.inflateSync(Buffer.concat(idat));
  const zeile = kopf.breite * kanaele;
  assert.strictEqual(roh.length, (zeile + 1) * kopf.hoehe);
  const pixel = (x, y) => {
    const z = y * (zeile + 1);
    assert.strictEqual(roh[z], 0, 'Filter 0');
    const i = z + 1 + x * kanaele;
    return [...roh.subarray(i, i + kanaele)];
  };
  return { ...kopf, kanaele, pixel };
}

test('pngPruefen: gültiges PNG, kein PNG, beschädigter Kopf', () => {
  assert.deepStrictEqual(bild.pngPruefen(png(4, 3)), { breite: 4, hoehe: 3 });
  assert.deepStrictEqual(bild.pngPruefen(pngKopf(2048, 2048)), { breite: 2048, hoehe: 2048 });
  assert.throws(() => bild.pngPruefen(Buffer.from('<svg onload="alert(1)"></svg>')), /Kein PNG/);
  assert.throws(() => bild.pngPruefen(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0])), /Kein PNG/);
  assert.throws(() => bild.pngPruefen('kein Buffer'), /Kein PNG/);
  assert.throws(() => bild.pngPruefen(bild.PNG_SIGNATUR), /IHDR/);
  const kaputt = Buffer.from(pngKopf(10, 10));
  kaputt[20] = 1; // Höhe verändert, Prüfsumme passt nicht mehr
  assert.throws(() => bild.pngPruefen(kaputt), /Prüfsumme/);
  assert.throws(() => bild.pngPruefen(pngKopf(0, 5)), /Größe 0/);
});

test('pngPruefen: mehr als 2048 px oder mehr als 2 MB abgelehnt', () => {
  assert.throws(() => bild.pngPruefen(pngKopf(2049, 100)), /2049×100/);
  assert.throws(() => bild.pngPruefen(pngKopf(100, 4096)), /zu groß/);
  assert.throws(() => bild.pngPruefen(pngKopf(0xffffffff, 1)), /zu groß/);
  const gross = Buffer.concat([pngKopf(100, 100), Buffer.alloc(bild.MAX_BYTES)]);
  assert.throws(() => bild.pngPruefen(gross), /zu groß.*2 MB/);
  const genau = Buffer.concat([pngKopf(100, 100), Buffer.alloc(bild.MAX_BYTES - 33)]);
  assert.deepStrictEqual(bild.pngPruefen(genau), { breite: 100, hoehe: 100 });
});

test('pngAusUpload: PNG direkt, .3mf-Vorschau in fester Reihenfolge', () => {
  const p1 = png(4, 4, [1, 1, 1, 255]);
  const p2 = png(5, 5, [2, 2, 2, 255]);
  const p10 = png(6, 6, [10, 10, 10, 255]);
  const thumb = png(7, 7, [7, 7, 7, 255]);
  const pick = png(8, 8, [9, 9, 9, 255]);
  const top = png(9, 9, [3, 3, 3, 255]);
  const modell = { name: '3D/3dmodel.model', daten: Buffer.from('<model/>') };
  assert.strictEqual(bild.pngAusUpload(p1), p1);

  const mit = (liste) => bild.pngAusUpload(zipBauen([modell, ...liste]));
  assert.ok(mit([{ name: 'Metadata/plate_2.png', daten: p2 }, { name: 'Metadata/plate_1.png', daten: p1 }, { name: 'Metadata/thumbnail.png', daten: thumb }]).equals(p1));
  assert.ok(mit([{ name: 'Metadata/plate_10.png', daten: p10 }, { name: 'Metadata/plate_2.png', daten: p2 }]).equals(p2), 'kleinste Platte, numerisch');
  assert.ok(mit([{ name: 'Metadata/pick_1.png', daten: pick }, { name: 'Metadata/thumbnail.png', daten: thumb }]).equals(thumb));
  assert.ok(mit([{ name: 'Metadata/pick_1.png', daten: pick }, { name: 'Metadata/top_1.png', daten: top }]).equals(top), 'pick_ nur als letzter Ausweg');
  assert.ok(mit([{ name: 'Metadata/pick_1.png', daten: pick }]).equals(pick));
  // gespeichert (Methode 0) und ZIP64 wie bei miniz
  assert.ok(bild.pngAusUpload(zipBauen([modell, { name: 'Metadata/plate_1.png', daten: p1, methode: 0 }], { zip64: true })).equals(p1));
});

test('pngAusUpload: Fehlerfälle mit verständlichem Text', () => {
  assert.throws(() => bild.pngAusUpload(Buffer.alloc(0)), /Leere Datei/);
  assert.throws(() => bild.pngAusUpload(Buffer.from('GIF89a......')), /Weder PNG noch \.3mf/);
  const modell = { name: '3D/3dmodel.model', daten: Buffer.from('<model/>') };
  assert.throws(() => bild.pngAusUpload(zipBauen([modell])), /Keine Vorschau/);
  // Pfad-Tricks zählen nicht als Vorschau
  assert.throws(() => bild.pngAusUpload(zipBauen([modell,
    { name: '../Metadata/plate_1.png', daten: png() },
    { name: 'Metadata/sub/plate_1.png', daten: png() },
    { name: 'x/Metadata/plate_1.png', daten: png() }])), /Keine Vorschau/);
  // Vorschau ist kein PNG
  assert.throws(() => bild.pngAusUpload(zipBauen([{ name: 'Metadata/plate_1.png', daten: Buffer.from('<html>') }])), /kein PNG/);
  // Vorschau entpackt größer als 2 MB
  const gross = Buffer.concat([png(), Buffer.alloc(3 * 1024 * 1024)]);
  assert.throws(() => bild.pngAusUpload(zipBauen([{ name: 'Metadata/plate_1.png', daten: gross }])), /\.3mf nicht lesbar: .*zu groß/);
  // kaputtes ZIP
  const z = zipBauen([{ name: 'Metadata/plate_1.png', daten: png() }]);
  assert.throws(() => bild.pngAusUpload(z.subarray(0, z.length - 30)), /\.3mf nicht lesbar/);
  assert.throws(() => bild.pngAusUpload(zipBauen([{ name: 'Metadata/plate_1.png', daten: png(), flags: 1 }])), /verschlüsselt/);
});

test('speichern/loeschen: atomar unter bilder/druckdatei-<id>.png, IDs streng geprüft', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-bild-'));
  try {
    const a = png(4, 4, [1, 2, 3, 255]);
    const b = png(5, 5, [4, 5, 6, 255]);
    const ziel = bild.speichern(dir, 7, a);
    assert.strictEqual(ziel, path.join(dir, 'bilder', 'druckdatei-7.png'));
    assert.ok(fs.readFileSync(ziel).equals(a));
    bild.speichern(dir, 7, b); // überschreiben
    assert.ok(fs.readFileSync(ziel).equals(b));
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'bilder')), ['druckdatei-7.png'], 'keine Reste (.tmp)');
    for (const falsch of [0, -1, 1.5, '7', '../x', NaN, null, 2 ** 60]) {
      assert.throws(() => bild.speichern(dir, falsch, a), /Ungültige Druckdatei-ID/, String(falsch));
      assert.throws(() => bild.loeschen(dir, falsch), /Ungültige Druckdatei-ID/);
    }
    assert.throws(() => bild.speichern(dir, 8, Buffer.from('kein png')), /Kein PNG/);
    assert.ok(!fs.existsSync(path.join(dir, 'bilder', 'druckdatei-8.png')));
    assert.strictEqual(bild.loeschen(dir, 7), true);
    assert.strictEqual(bild.loeschen(dir, 7), false);
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'bilder')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bildUrl: nur mit Stand und gültiger ID', () => {
  assert.strictEqual(bild.bildUrl({ id: 3, bild_stand: 1700000000000 }), '/bilder/druckdatei/3.png?v=1700000000000');
  assert.strictEqual(bild.bildUrl({ id: 3, bild_stand: null }), null);
  assert.strictEqual(bild.bildUrl({ id: '3', bild_stand: 1 }), null);
  assert.strictEqual(bild.bildUrl(null), null);
});

test('App-Symbole: erzeugte PNGs gültig, Größen und Manifest passen', () => {
  const erwartet = {
    'icon-192.png': [192, 6], 'icon-512.png': [512, 6], 'icon-maskable-512.png': [512, 6], 'apple-touch-icon.png': [180, 2],
  };
  for (const [datei, [kante, farbtyp]] of Object.entries(erwartet)) {
    const buf = fs.readFileSync(path.join(PUBLIC, datei));
    assert.deepStrictEqual(bild.pngPruefen(buf), { breite: kante, hoehe: kante }, datei);
    const p = pngLesen(buf);
    assert.strictEqual(p.bittiefe, 8);
    assert.strictEqual(p.farbtyp, farbtyp, `${datei}: Farbtyp`);
    const mitte = Math.floor(kante / 2);
    // Sechseck (Gold) oben in der Mitte unterhalb der Spitze, Mitte ist Quersteg des „H“ (dunkel)
    assert.deepStrictEqual(p.pixel(mitte, Math.round(kante * 0.5 - kante * 0.06)).slice(0, 3), [0xc9, 0xa2, 0x27], `${datei}: Gold`);
    assert.deepStrictEqual(p.pixel(mitte, mitte).slice(0, 3), [0x1c, 0x1c, 0x1c], `${datei}: H`);
    const ecke = p.pixel(0, 0);
    if (datei.startsWith('icon-') && !datei.includes('maskable')) assert.strictEqual(ecke[3], 0, `${datei}: Ecke transparent`);
    else assert.deepStrictEqual(ecke.slice(0, 3), [0x1c, 0x1c, 0x1c], `${datei}: vollflächig`);
    if (p.kanaele === 4 && datei.includes('maskable')) assert.strictEqual(ecke[3], 255, 'maskable deckend');
  }
  // Werkzeug erzeugt reproduzierbar dieselben Dateien
  for (const s of SYMBOLE) assert.ok(symbolErzeugen(s).equals(fs.readFileSync(path.join(PUBLIC, s.datei))), `${s.datei} aktuell`);

  const svg = fs.readFileSync(path.join(PUBLIC, 'icon.svg'), 'utf8');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 512 512"/);
  assert.doesNotMatch(svg, /<script|on\w+=|href=/i);

  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.webmanifest'), 'utf8'));
  assert.strictEqual(manifest.name, 'HEX-FARM print farm');
  assert.strictEqual(manifest.short_name, 'HEX-FARM');
  assert.strictEqual(manifest.start_url, '/');
  assert.strictEqual(manifest.scope, '/');
  assert.strictEqual(manifest.display, 'standalone');
  assert.strictEqual(manifest.lang, 'en');
  assert.strictEqual(manifest.background_color, '#1c1c1c');
  assert.strictEqual(manifest.theme_color, '#1c1c1c');
  const icons = manifest.icons.map((i) => `${i.src} ${i.sizes} ${i.type} ${i.purpose}`);
  assert.deepStrictEqual(icons, [
    '/static/icon-192.png 192x192 image/png any',
    '/static/icon-512.png 512x512 image/png any',
    '/static/icon-maskable-512.png 512x512 image/png maskable',
    '/static/icon.svg any image/svg+xml any',
  ]);
  for (const i of manifest.icons) assert.ok(fs.existsSync(path.join(PUBLIC, i.src.replace(/^\/static\//, ''))), i.src);
});
