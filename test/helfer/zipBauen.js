// ============================================================
//  Test-Helfer: ZIP-Archive von Hand bauen – auch absichtlich kaputte.
//  eintraege: [{ name, daten, methode = 8, flags = 0,
//               crc?, groesse?, gepackt?  (angegebene Werte überschreiben)
//               roh?        (gepackte Bytes überschreiben)
//               lokalOffset? (Offset im Inhaltsverzeichnis überschreiben) }]
//  optionen:  { zip64 = false (EOCD64 + Locator + Zusatzfeld 0x0001),
//               anzahl?, cdOffset?, cdGroesse? (EOCD überschreiben), kommentar = '' }
// ============================================================
const zlib = require('zlib');
const { crc32 } = require('../../src/util/crc32');

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n, 0); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n), 0); return b; };

function zipBauen(eintraege, { zip64 = false, anzahl, cdOffset, cdGroesse, kommentar = '' } = {}) {
  const lokal = [];
  const zentral = [];
  let offset = 0;
  for (const e of eintraege) {
    const daten = Buffer.isBuffer(e.daten) ? e.daten : Buffer.from(e.daten || '');
    const methode = e.methode ?? 8;
    const roh = e.roh || (methode === 8 ? zlib.deflateRawSync(daten) : daten);
    const name = Buffer.from(e.name, 'utf8');
    const flags = (e.flags ?? 0) | 0x800;
    const crc = e.crc ?? crc32(daten);
    const groesse = e.groesse ?? daten.length;
    const gepackt = e.gepackt ?? roh.length;
    const lokalOffset = e.lokalOffset ?? offset;
    const version = zip64 ? 45 : 20;

    const kopf = Buffer.concat([
      u32(0x04034b50), u16(version), u16(flags), u16(methode), u16(0), u16(0x21),
      u32(crc), u32(zip64 ? 0xffffffff : gepackt), u32(zip64 ? 0xffffffff : groesse),
      u16(name.length), u16(zip64 ? 20 : 0), name,
      zip64 ? Buffer.concat([u16(1), u16(16), u64(groesse), u64(gepackt)]) : Buffer.alloc(0),
    ]);
    lokal.push(kopf, roh);

    const extra = zip64 ? Buffer.concat([u16(1), u16(24), u64(groesse), u64(gepackt), u64(lokalOffset)]) : Buffer.alloc(0);
    zentral.push(Buffer.concat([
      u32(0x02014b50), u16(0x031e), u16(version), u16(flags), u16(methode), u16(0), u16(0x21),
      u32(crc), u32(zip64 ? 0xffffffff : gepackt), u32(zip64 ? 0xffffffff : groesse),
      u16(name.length), u16(extra.length), u16(0), u16(0), u16(0), u32(0),
      u32(zip64 ? 0xffffffff : lokalOffset), name, extra,
    ]));
    offset += kopf.length + roh.length;
  }
  const cd = Buffer.concat(zentral);
  const cdAb = offset;
  const n = anzahl ?? eintraege.length;
  const kommentarBuf = Buffer.from(kommentar, 'latin1');
  const teile = [...lokal, cd];
  if (zip64) {
    const eocd64Ab = cdAb + cd.length;
    teile.push(
      Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0),
        u64(n), u64(n), u64(cdGroesse ?? cd.length), u64(cdOffset ?? cdAb)]),
      Buffer.concat([u32(0x07064b50), u32(0), u64(eocd64Ab), u32(1)]),
      Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(0xffff), u16(0xffff),
        u32(0xffffffff), u32(0xffffffff), u16(kommentarBuf.length), kommentarBuf]),
    );
  } else {
    teile.push(Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(n & 0xffff), u16(n & 0xffff),
      u32(cdGroesse ?? cd.length), u32(cdOffset ?? cdAb), u16(kommentarBuf.length), kommentarBuf]));
  }
  return Buffer.concat(teile);
}

module.exports = { zipBauen };
