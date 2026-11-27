const test = require('node:test');
const assert = require('node:assert');
const { JpegTrenner, istJpeg, sucheSoi } = require('../src/kamera/jpegTrenner');
const { PLATZHALTER } = require('../src/kamera/quelleSim');
const { kuenstlichesJpeg } = require('./helfer/fakeKamera6000');

// Strom in Stücke der angegebenen Größen zerlegen (zyklisch)
function inStuecken(strom, groessen) {
  const aus = [];
  let i = 0;
  let k = 0;
  while (i < strom.length) {
    const n = groessen[k % groessen.length];
    aus.push(strom.subarray(i, i + n));
    i += n;
    k += 1;
  }
  return aus;
}

function alleBilder(trenner, stuecke) {
  const bilder = [];
  for (const s of stuecke) bilder.push(...trenner.schreiben(s));
  return bilder;
}

test('Trenner: ein Bild in einem Stück, echtes JPEG', () => {
  const t = new JpegTrenner();
  const bilder = t.schreiben(PLATZHALTER);
  assert.strictEqual(bilder.length, 1);
  assert.ok(bilder[0].equals(PLATZHALTER));
  assert.ok(istJpeg(bilder[0]));
  assert.strictEqual(t.puffer.length, 0);
});

test('Trenner: Bilder byteweise und in krummen Stücken', () => {
  const originale = [kuenstlichesJpeg(1), PLATZHALTER, kuenstlichesJpeg(2, { groesse: 2000 }), kuenstlichesJpeg(3)];
  const strom = Buffer.concat(originale);
  for (const groessen of [[1], [7, 13, 2, 333, 5], [4096], [strom.length]]) {
    const bilder = alleBilder(new JpegTrenner(), inStuecken(strom, groessen));
    assert.strictEqual(bilder.length, originale.length, `Stückgrößen ${groessen}`);
    bilder.forEach((b, i) => assert.ok(b.equals(originale[i]), `Bild ${i} bei ${groessen}`));
  }
});

test('Trenner: Müll zwischen den Bildern (auch FF-Bytes und falsche Anfänge)', () => {
  const a = kuenstlichesJpeg(10);
  const b = kuenstlichesJpeg(11);
  const c = PLATZHALTER;
  const muell1 = Buffer.from([0x00, 0xff, 0xff, 0x12, 0xff, 0xd8, 0x00, 0x00, 0x33]); // FF D8 ohne gültigen Marker danach
  const muell2 = Buffer.from('HTTP/1.1 200 OK\r\n\r\n');
  const muell3 = Buffer.from([0xff]);
  const strom = Buffer.concat([muell2, a, muell1, b, muell3, muell3, c, muell1]);
  for (const groessen of [[1], [3, 5, 1], [100000]]) {
    const t = new JpegTrenner();
    const bilder = alleBilder(t, inStuecken(strom, groessen));
    assert.strictEqual(bilder.length, 3, `Stückgrößen ${groessen}`);
    assert.ok(bilder[0].equals(a));
    assert.ok(bilder[1].equals(b));
    assert.ok(bilder[2].equals(c));
    assert.ok(t.verworfen > 0);
  }
});

test('Trenner: eingebettetes Vorschaubild (APP1) beendet das Bild nicht', () => {
  const mit = kuenstlichesJpeg(5, { mitVorschau: true });
  const bilder = alleBilder(new JpegTrenner(), inStuecken(Buffer.concat([mit, mit]), [9]));
  assert.strictEqual(bilder.length, 2);
  assert.ok(bilder[0].equals(mit));
});

test('Trenner: abgeschnittenes Bild wird verworfen, das nächste kommt heil an', () => {
  const kaputt = kuenstlichesJpeg(20, { groesse: 500 }).subarray(0, 200); // endet mitten in den Bilddaten
  const gut = kuenstlichesJpeg(21);
  const bilder = alleBilder(new JpegTrenner(), inStuecken(Buffer.concat([kaputt, gut, gut]), [17]));
  assert.strictEqual(bilder.length, 2);
  assert.ok(bilder[0].equals(gut));
  assert.ok(bilder[1].equals(gut));
});

test('Trenner: Puffer ist gedeckelt (Bild ohne Ende)', () => {
  const t = new JpegTrenner({ maxBytes: 4000 });
  const anfang = kuenstlichesJpeg(30, { groesse: 20000 });
  const ohneEnde = anfang.subarray(0, anfang.length - 2); // kein FF D9
  let groessterPuffer = 0;
  for (const s of inStuecken(ohneEnde, [1000])) {
    assert.deepStrictEqual(t.schreiben(s), []);
    groessterPuffer = Math.max(groessterPuffer, t.puffer.length);
  }
  assert.ok(groessterPuffer <= 4000 + 1000, `Puffer ${groessterPuffer}`);
  assert.ok(t.verworfen > 10000);
  const gut = kuenstlichesJpeg(31);
  const bilder = t.schreiben(gut);
  assert.strictEqual(bilder.length, 1);
  assert.ok(bilder[0].equals(gut));
});

test('Trenner: gelieferte Bilder sind Kopien (unabhängig vom Eingangspuffer)', () => {
  const quelle = Buffer.from(kuenstlichesJpeg(40));
  const [bild] = new JpegTrenner().schreiben(quelle);
  const vorher = Buffer.from(bild);
  quelle.fill(0);
  assert.ok(bild.equals(vorher));
});

test('Trenner-Helfer: sucheSoi und istJpeg', () => {
  assert.strictEqual(sucheSoi(Buffer.from([0, 0xff, 0xff, 0xd8])), 2);
  assert.strictEqual(sucheSoi(Buffer.from([0xff, 0xd9, 0xff])), -1);
  assert.ok(!istJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xd9]).subarray(0, 3)));
  assert.ok(!istJpeg('kein Buffer'));
});
