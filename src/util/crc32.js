// ============================================================
//  CRC-32 (IEEE 802.3, Polynom 0xEDB88320) – wie in ZIP und PNG.
//  Node 20.10 hat noch kein zlib.crc32, darum tabellenbasiert selbst.
//  crc32(buf)                  → Prüfsumme (vorzeichenlos, 32 Bit)
//  crc32(teil2, crc32(teil1))  → fortgesetzt über mehrere Stücke
// ============================================================

const TABELLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(daten, vorher = 0) {
  const buf = Buffer.isBuffer(daten) || daten instanceof Uint8Array ? daten : Buffer.from(String(daten));
  let c = (vorher ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i += 1) c = TABELLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

module.exports = { crc32 };
