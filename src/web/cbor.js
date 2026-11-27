// ============================================================
//  Kleiner CBOR-Leser (RFC 8949) – nur für WebAuthn
//  (attestationObject, COSE-Schlüssel). Absichtlich knapp:
//   • Ganzzahlen (auch negative), Byte- und Textstrings, Arrays, Maps,
//     einfache Werte false/true/null/undefined
//   • abgelehnt: unbestimmte Längen, Tags, Gleitkommazahlen, reservierte
//     Zusatzinfos, Zahlen jenseits von Number.MAX_SAFE_INTEGER,
//     doppelte Map-Schlüssel, ungültiges UTF-8
//   • Grenzen: Gesamtgröße, Verschachtelungstiefe, Elemente je Container
//  Maps kommen als Map zurück (COSE nutzt negative Zahlen als Schlüssel).
// ============================================================

const GRENZEN = { maxBytes: 64 * 1024, maxTiefe: 8, maxElemente: 256 };
const utf8 = new TextDecoder('utf-8', { fatal: true });

class CborFehler extends Error {}

function leser(buf, grenzen) {
  let pos = 0;
  const brauche = (n) => {
    if (n < 0 || pos + n > buf.length) throw new CborFehler('CBOR: Daten zu kurz');
  };
  const u8 = () => { brauche(1); return buf[pos++]; };

  // Länge/Wert aus der Zusatzinfo (0–27)
  function argument(info) {
    if (info < 24) return info;
    if (info === 24) return u8();
    if (info === 25) { brauche(2); const v = buf.readUInt16BE(pos); pos += 2; return v; }
    if (info === 26) { brauche(4); const v = buf.readUInt32BE(pos); pos += 4; return v; }
    if (info === 27) {
      brauche(8);
      const v = buf.readBigUInt64BE(pos);
      pos += 8;
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new CborFehler('CBOR: Zahl zu groß');
      return Number(v);
    }
    if (info === 31) throw new CborFehler('CBOR: unbestimmte Länge nicht erlaubt');
    throw new CborFehler('CBOR: reservierte Zusatzinfo');
  }

  function element(tiefe) {
    if (tiefe > grenzen.maxTiefe) throw new CborFehler('CBOR: zu tief verschachtelt');
    const kopf = u8();
    const art = kopf >> 5;
    const info = kopf & 0x1f;
    switch (art) {
      case 0: return argument(info);
      case 1: return -1 - argument(info);
      case 2: {
        const n = argument(info);
        brauche(n);
        const b = Buffer.from(buf.subarray(pos, pos + n));
        pos += n;
        return b;
      }
      case 3: {
        const n = argument(info);
        brauche(n);
        let s;
        try { s = utf8.decode(buf.subarray(pos, pos + n)); } catch (e) { throw new CborFehler('CBOR: ungültiges UTF-8'); }
        pos += n;
        return s;
      }
      case 4: {
        const n = argument(info);
        if (n > grenzen.maxElemente) throw new CborFehler('CBOR: zu viele Elemente');
        const a = [];
        for (let i = 0; i < n; i += 1) a.push(element(tiefe + 1));
        return a;
      }
      case 5: {
        const n = argument(info);
        if (n > grenzen.maxElemente) throw new CborFehler('CBOR: zu viele Elemente');
        const m = new Map();
        for (let i = 0; i < n; i += 1) {
          const k = element(tiefe + 1);
          if (typeof k !== 'number' && typeof k !== 'string') throw new CborFehler('CBOR: Map-Schlüssel muss Zahl oder Text sein');
          if (m.has(k)) throw new CborFehler('CBOR: doppelter Map-Schlüssel');
          m.set(k, element(tiefe + 1));
        }
        return m;
      }
      case 6: throw new CborFehler('CBOR: Tags nicht unterstützt');
      default: // 7: einfache Werte / Gleitkomma
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        if (info === 23) return undefined;
        if (info === 31) throw new CborFehler('CBOR: unbestimmte Länge nicht erlaubt');
        throw new CborFehler('CBOR: Gleitkomma/einfacher Wert nicht unterstützt');
    }
  }

  return { element, get pos() { return pos; } };
}

// Liest EIN Element ab Anfang. { wert, laenge } – der Rest (z. B. Extensions
// hinter dem COSE-Schlüssel in authData) bleibt dem Aufrufer überlassen.
function dekodierenErstes(eingabe, optionen = {}) {
  const grenzen = { ...GRENZEN, ...optionen };
  if (!Buffer.isBuffer(eingabe) && !(eingabe instanceof Uint8Array)) throw new CborFehler('CBOR: Buffer erwartet');
  const buf = Buffer.isBuffer(eingabe) ? eingabe : Buffer.from(eingabe);
  if (!buf.length) throw new CborFehler('CBOR: leer');
  if (buf.length > grenzen.maxBytes) throw new CborFehler('CBOR: zu groß');
  const l = leser(buf, grenzen);
  const wert = l.element(0);
  return { wert, laenge: l.pos };
}

// Genau ein Element, ohne Rest
function dekodieren(eingabe, optionen = {}) {
  const { wert, laenge } = dekodierenErstes(eingabe, optionen);
  if (laenge !== eingabe.length) throw new CborFehler('CBOR: Daten nach dem Ende');
  return wert;
}

module.exports = { dekodieren, dekodierenErstes, CborFehler, GRENZEN };
