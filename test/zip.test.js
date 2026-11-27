const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const zip = require('../src/katalog/zip');
const { crc32 } = require('../src/util/crc32');
const { zipBauen } = require('./helfer/zipBauen');

const { ZipFehler } = zip;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(3000, 7)]);
const MODELL = Buffer.from('<model>'.repeat(500));

const wirft = (fn, muster) => assert.throws(fn, (e) => {
  assert.ok(e instanceof ZipFehler, `ZipFehler erwartet, war ${e && e.name}: ${e && e.message}`);
  if (muster) assert.match(e.message, muster);
  return true;
});

test('CRC-32: bekannte Werte und fortgesetzt', () => {
  assert.strictEqual(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.strictEqual(crc32(Buffer.alloc(0)), 0);
  assert.strictEqual(crc32(Buffer.from('56789'), crc32(Buffer.from('1234'))), 0xcbf43926);
  const gross = Buffer.alloc(100000, 0xab);
  assert.strictEqual(crc32(gross), crc32(gross.subarray(50000), crc32(gross.subarray(0, 50000))));
});

test('ZIP: Deflate und gespeichert lesen, Namen auflisten', () => {
  const buf = zipBauen([
    { name: '3D/3dmodel.model', daten: MODELL },
    { name: 'Metadata/plate_1.png', daten: PNG, methode: 0 },
    { name: 'leer.txt', daten: Buffer.alloc(0) },
  ], { kommentar: 'Bambu' });
  const liste = zip.eintraege(buf);
  assert.deepStrictEqual(liste.map((e) => e.name), ['3D/3dmodel.model', 'Metadata/plate_1.png', 'leer.txt']);
  assert.deepStrictEqual(liste.map((e) => e.methode), [8, 0, 8]);
  assert.ok(zip.eintragLesen(buf, '3D/3dmodel.model').equals(MODELL));
  assert.ok(zip.eintragLesen(buf, 'Metadata/plate_1.png').equals(PNG));
  assert.strictEqual(zip.eintragLesen(buf, 'leer.txt').length, 0);
  assert.strictEqual(zip.eintragLesen(buf, 'gibtsnicht.png'), null);
});

test('ZIP64: EOCD64, Locator und Zusatzfeld', () => {
  const buf = zipBauen([
    { name: '3D/3dmodel.model', daten: MODELL },
    { name: 'Metadata/plate_1.png', daten: PNG },
  ], { zip64: true });
  const liste = zip.eintraege(buf);
  assert.strictEqual(liste.length, 2);
  assert.strictEqual(liste[1].groesse, PNG.length);
  assert.ok(liste[1].lokalOffset > 0);
  assert.ok(zip.eintragLesen(buf, 'Metadata/plate_1.png').equals(PNG));
  // ZIP64-Kennung im EOCD, aber Locator fehlt → abgelehnt
  const ohneLocator = Buffer.concat([buf.subarray(0, buf.length - 42), buf.subarray(buf.length - 22)]);
  wirft(() => zip.eintraege(ohneLocator), /ZIP64/);
  // Zusatzfeld zu kurz
  const kurz = Buffer.from(buf);
  const i = kurz.indexOf(Buffer.from([0x01, 0x00, 0x18, 0x00]), kurz.indexOf(Buffer.from('PK\x01\x02', 'latin1')));
  kurz.writeUInt16LE(8, i + 2); // nur 8 statt 24 Bytes
  wirft(() => zip.eintraege(kurz));
});

test('ZIP-Bombe: klein angegeben, riesig entpackt → maxOutputLength bricht ab', () => {
  const riesig = Buffer.alloc(20 * 1024 * 1024); // 20 MB Nullen → ~20 KB gepackt
  const roh = zlib.deflateRawSync(riesig);
  assert.ok(roh.length < 100000);
  const buf = zipBauen([{ name: 'Metadata/plate_1.png', daten: Buffer.alloc(1000), roh, crc: crc32(Buffer.alloc(1000)) }]);
  wirft(() => zip.eintragLesen(buf, 'Metadata/plate_1.png'), /größer als angegeben/);
  // ehrlich angegeben, aber über der Grenze → gar nicht erst entpackt
  const ehrlich = zipBauen([{ name: 'Metadata/plate_1.png', daten: riesig, roh }]);
  wirft(() => zip.eintragLesen(ehrlich, 'Metadata/plate_1.png'), /zu groß/);
  assert.strictEqual(zip.eintragLesen(ehrlich, 'Metadata/plate_1.png', { maxEntpackt: 21 * 1024 * 1024 }).length, riesig.length);
});

test('ZIP: angegebene Größe über der Grenze, falsche Größe, CRC falsch', () => {
  const zuGross = zipBauen([{ name: 'a.png', daten: PNG, groesse: 10 * 1024 * 1024 }]);
  wirft(() => zip.eintragLesen(zuGross, 'a.png'), /zu groß/);
  const kleiner = zipBauen([{ name: 'a.png', daten: PNG, groesse: PNG.length + 5 }]);
  wirft(() => zip.eintragLesen(kleiner, 'a.png'), /Größe/);
  const gespeichertFalsch = zipBauen([{ name: 'a.png', daten: PNG, methode: 0, groesse: PNG.length - 1 }]);
  wirft(() => zip.eintragLesen(gespeichertFalsch, 'a.png'), /widersprechen/);
  const crcFalsch = zipBauen([{ name: 'a.png', daten: PNG, crc: (crc32(PNG) ^ 1) >>> 0 }]);
  wirft(() => zip.eintragLesen(crcFalsch, 'a.png'), /CRC/);
  const crcFalschGespeichert = zipBauen([{ name: 'a.png', daten: PNG, methode: 0, crc: 12345 }]);
  wirft(() => zip.eintragLesen(crcFalschGespeichert, 'a.png'), /CRC/);
  const kaputt = zipBauen([{ name: 'a.png', daten: PNG, roh: Buffer.from([0xff, 0xff, 0xff, 0xff, 0x00, 0x12]) }]);
  wirft(() => zip.eintragLesen(kaputt, 'a.png'), /entpacken/);
});

test('ZIP: Offsets und Längen außerhalb der Datei', () => {
  const ok = zipBauen([{ name: 'a.png', daten: PNG }]);
  wirft(() => zip.eintragLesen(zipBauen([{ name: 'a.png', daten: PNG, lokalOffset: ok.length + 100 }]), 'a.png'), /außerhalb/);
  wirft(() => zip.eintragLesen(zipBauen([{ name: 'a.png', daten: PNG, lokalOffset: 0xfffffff0 }]), 'a.png'), /außerhalb/);
  wirft(() => zip.eintragLesen(zipBauen([{ name: 'a.png', daten: PNG, gepackt: ok.length * 3 }]), 'a.png'), /außerhalb/);
  wirft(() => zip.eintraege(zipBauen([{ name: 'a.png', daten: PNG }], { cdOffset: ok.length + 5 })), /außerhalb/);
  wirft(() => zip.eintraege(zipBauen([{ name: 'a.png', daten: PNG }], { cdGroesse: 0x7fffffff })), /außerhalb/);
  wirft(() => zip.eintraege(zipBauen([{ name: 'a.png', daten: PNG }], { cdOffset: 3 })), /beschädigt/);
  // lokaler Kopf zeigt auf Datenmüll
  wirft(() => zip.eintragLesen(zipBauen([{ name: 'a.png', daten: PNG, lokalOffset: 7 }]), 'a.png'), /Kopf/);
  // ZIP64-EOCD zeigt ins Leere
  const z64 = zipBauen([{ name: 'a.png', daten: PNG }], { zip64: true });
  const loc = z64.length - 22 - 20;
  const falsch = Buffer.from(z64);
  falsch.writeBigUInt64LE(BigInt(z64.length + 10), loc + 8);
  wirft(() => zip.eintraege(falsch), /außerhalb/);
  falsch.writeBigUInt64LE(2n ** 60n, loc + 8);
  wirft(() => zip.eintraege(falsch), /zu groß/);
});

test('ZIP: abgeschnittene Datei, Müll, kein Buffer', () => {
  const buf = zipBauen([{ name: '3D/3dmodel.model', daten: MODELL }, { name: 'Metadata/plate_1.png', daten: PNG }]);
  for (const n of [0, 1, 4, 21, 22, 30, 100, Math.floor(buf.length / 2), buf.length - 23, buf.length - 1]) {
    wirft(() => zip.eintragLesen(buf.subarray(0, n), 'Metadata/plate_1.png'));
  }
  // vorne abgeschnitten: Verzeichnis passt nicht mehr
  wirft(() => zip.eintragLesen(buf.subarray(40), 'Metadata/plate_1.png'));
  wirft(() => zip.eintraege(Buffer.from('kein zip, nur Text '.repeat(100))), /Inhaltsverzeichnis/);
  wirft(() => zip.eintraege('PK'), /Keine Daten/);
});

test('ZIP: verschlüsselte Einträge und fremde Methoden abgelehnt', () => {
  wirft(() => zip.eintragLesen(zipBauen([{ name: 'a.png', daten: PNG, flags: 1 }]), 'a.png'), /verschlüsselt/);
  wirft(() => zip.eintragLesen(zipBauen([{ name: 'a.png', daten: PNG, flags: 0x40 }]), 'a.png'), /verschlüsselt/);
  wirft(() => zip.eintragLesen(zipBauen([{ name: 'a.png', daten: PNG, methode: 12, roh: Buffer.from('BZh9') }]), 'a.png'), /methode 12/);
  wirft(() => zip.eintragLesen(zipBauen([{ name: 'a.png', daten: PNG, methode: 99, roh: Buffer.alloc(8) }]), 'a.png'), /methode 99/);
  // nur der verschlüsselte Eintrag ist betroffen
  const gemischt = zipBauen([{ name: 'geheim', daten: MODELL, flags: 1 }, { name: 'a.png', daten: PNG }]);
  assert.ok(zip.eintragLesen(gemischt, 'a.png').equals(PNG));
});

test('ZIP: „../evil“ wird nur als Name verglichen, nie normalisiert', () => {
  const buf = zipBauen([
    { name: '../evil', daten: Buffer.from('boese') },
    { name: '/etc/passwd', daten: Buffer.from('boese') },
    { name: 'Metadata/../Metadata/plate_1.png', daten: Buffer.from('boese') },
    { name: 'Metadata/plate_1.png', daten: PNG },
  ]);
  assert.deepStrictEqual(zip.eintraege(buf).map((e) => e.name), ['../evil', '/etc/passwd', 'Metadata/../Metadata/plate_1.png', 'Metadata/plate_1.png']);
  assert.strictEqual(zip.eintragLesen(buf, 'evil'), null);
  assert.strictEqual(zip.eintragLesen(buf, 'etc/passwd'), null);
  assert.strictEqual(zip.eintragLesen(buf, '../evil').toString(), 'boese');
  assert.ok(zip.eintragLesen(buf, 'Metadata/plate_1.png').equals(PNG), 'exakter Name gewinnt, kein Pfad-Auflösen');
});

test('ZIP: riesige Eintragszahl abgelehnt, bevor etwas gelesen wird', () => {
  const buf = zipBauen([{ name: 'a.png', daten: PNG }], { anzahl: 60000 });
  wirft(() => zip.eintraege(buf), /Zu viele Einträge/);
  wirft(() => zip.eintraege(zipBauen([{ name: 'a.png', daten: PNG }], { anzahl: 4000 })), /zu klein/);
  const viele = zipBauen(Array.from({ length: 30 }, (_, i) => ({ name: `d${i}`, daten: Buffer.from(String(i)) })));
  assert.strictEqual(zip.eintraege(viele).length, 30);
  wirft(() => zip.eintraege(viele, { maxEintraege: 10 }), /Zu viele Einträge im ZIP \(30, erlaubt 10\)/);
  // ZIP64 mit 2^40 Einträgen
  const z64 = Buffer.from(zipBauen([{ name: 'a.png', daten: PNG }], { zip64: true }));
  const e64 = z64.length - 22 - 20 - 56;
  z64.writeBigUInt64LE(2n ** 40n, e64 + 24);
  z64.writeBigUInt64LE(2n ** 40n, e64 + 32);
  wirft(() => zip.eintraege(z64), /Zu viele Einträge/);
});

test('ZIP: Zufallsfehler führen nur zu ZipFehler, nie zu Abstürzen', () => {
  const basis = zipBauen([{ name: '3D/3dmodel.model', daten: MODELL }, { name: 'Metadata/plate_1.png', daten: PNG }], { zip64: true });
  let x = 12345;
  const zufall = (n) => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x % n; };
  let gelesen = 0;
  for (let runde = 0; runde < 400; runde += 1) {
    const b = Buffer.from(basis);
    const stellen = 1 + zufall(4);
    for (let k = 0; k < stellen; k += 1) b[zufall(b.length)] = zufall(256);
    try {
      const png = zip.eintragLesen(b, 'Metadata/plate_1.png');
      if (png) { assert.ok(png.equals(PNG), 'gelesene Daten stimmen (CRC schützt)'); gelesen += 1; }
    } catch (e) {
      assert.ok(e instanceof ZipFehler, `Runde ${runde}: ${e.name}: ${e.message}`);
    }
  }
  assert.ok(gelesen > 0, 'manche Änderungen treffen nur unwichtige Bytes');
});

test('ZIP: Mehrteilige Archive abgelehnt', () => {
  const buf = Buffer.from(zipBauen([{ name: 'a.png', daten: PNG }]));
  buf.writeUInt16LE(1, buf.length - 22 + 4); // Nummer dieser Disk
  wirft(() => zip.eintraege(buf), /Mehrteilige/);
});
