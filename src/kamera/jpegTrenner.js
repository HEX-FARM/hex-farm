// ============================================================
//  JPEG-Trenner: zerlegt einen Bytestrom in vollständige JPEG-Bilder
//  (FF D8 … FF D9). Robust gegen Bilder, die über mehrere Chunks
//  verteilt sind, und gegen Müll zwischen den Bildern.
//
//  Statt nur nach FF D9 zu suchen, werden die JPEG-Segmente anhand ihrer
//  Längenfelder übersprungen. So beendet ein eingebettetes Vorschaubild
//  (EXIF/APP1 mit eigenem FF D8 … FF D9) das Bild nicht zu früh.
//  Im komprimierten Teil (nach SOS) kann FF D9 nicht zufällig vorkommen
//  (FF wird dort als FF 00 maskiert).
//
//  Der Puffer ist gedeckelt: wird ein Bild größer als maxBytes, wird es
//  verworfen und am nächsten FF D8 neu aufgesetzt.
// ============================================================

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const LEER = Buffer.alloc(0);

// Position des nächsten FF D8 ab „ab", sonst -1
function sucheSoi(puffer, ab = 0) {
  let i = puffer.indexOf(0xff, ab);
  while (i >= 0 && i + 1 < puffer.length) {
    if (puffer[i + 1] === SOI) return i;
    i = puffer.indexOf(0xff, i + 1);
  }
  return -1;
}

class JpegTrenner {
  constructor({ maxBytes = 8 * 1024 * 1024 } = {}) {
    this.maxBytes = maxBytes;
    this.puffer = LEER;
    this.imBild = false; // Puffer beginnt mit FF D8
    this.pos = 0; // Leseposition innerhalb des aktuellen Bildes
    this.imScan = false; // innerhalb der komprimierten Bilddaten (nach SOS)
    this.verworfen = 0; // verworfene Bytes (Müll, kaputte oder zu große Bilder)
    this.bilder = 0; // Anzahl gelieferter Bilder
  }

  // Chunk anhängen → Liste vollständiger Bilder (jeweils eigene Kopie)
  schreiben(chunk) {
    const fertig = [];
    if (!chunk || !chunk.length) return fertig;
    this.puffer = this.puffer.length ? Buffer.concat([this.puffer, chunk]) : chunk;

    for (;;) {
      if (!this.imBild) {
        const s = sucheSoi(this.puffer, 0);
        if (s < 0) {
          // ein einzelnes FF am Ende könnte der Anfang von FF D8 sein
          const behalten = this.puffer.length && this.puffer[this.puffer.length - 1] === 0xff ? 1 : 0;
          this.verworfen += this.puffer.length - behalten;
          this.puffer = behalten ? Buffer.from([0xff]) : LEER;
          break;
        }
        this.verworfen += s;
        this.puffer = this.puffer.subarray(s);
        this.imBild = true;
        this.pos = 2;
        this.imScan = false;
      }

      const ende = this.scannen();
      if (ende > 0) {
        fertig.push(Buffer.from(this.puffer.subarray(0, ende))); // Kopie: Puffer darf freigegeben werden
        this.bilder += 1;
        this.puffer = this.puffer.subarray(ende);
        this.imBild = false;
        continue;
      }
      if (ende === -2) { // kaputt → ab dem nächsten FF D8 neu aufsetzen
        this.neuAufsetzen();
        continue;
      }
      // ende === -1: es fehlen Daten
      if (this.puffer.length > this.maxBytes) {
        this.neuAufsetzen();
        continue;
      }
      break;
    }
    // Kopie behalten, damit große Chunk-Puffer nicht dauerhaft festgehalten werden
    if (this.puffer.length && this.puffer.buffer.byteLength > this.puffer.length * 4 + 65536) {
      this.puffer = Buffer.from(this.puffer);
    }
    return fertig;
  }

  // aktuelles (angefangenes) Bild aufgeben, ab dem nächsten FF D8 weiter
  neuAufsetzen() {
    const s = sucheSoi(this.puffer, 1);
    const weg = s < 0 ? Math.max(0, this.puffer.length - 1) : s;
    this.verworfen += weg;
    this.puffer = this.puffer.subarray(weg);
    this.imBild = false;
    this.imScan = false;
    this.pos = 0;
  }

  // Liefert Ende (exklusiv) des Bildes, -1 = mehr Daten nötig, -2 = kaputt
  scannen() {
    const b = this.puffer;
    let i = this.pos;
    while (i < b.length) {
      if (this.imScan) {
        const ff = b.indexOf(0xff, i);
        if (ff < 0) { i = b.length; break; }
        if (ff + 1 >= b.length) { i = ff; break; }
        const m = b[ff + 1];
        if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { i = ff + 2; continue; } // Maskierung / RSTn
        if (m === 0xff) { i = ff + 1; continue; } // Füllbyte
        this.imScan = false; // Marker beendet die Bilddaten
        i = ff;
        continue;
      }
      // hier muss ein Marker stehen
      if (i + 1 >= b.length) break;
      if (b[i] !== 0xff) return -2;
      const m = b[i + 1];
      if (m === 0xff) { i += 1; continue; } // Füllbyte vor Marker
      if (m === EOI) { this.pos = i + 2; return i + 2; }
      if (m === SOI || m === 0x00) return -2; // neues Bild ohne Ende → kaputt
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // Marker ohne Länge
      if (i + 3 >= b.length) break;
      const laenge = b.readUInt16BE(i + 2);
      if (laenge < 2) return -2;
      i += 2 + laenge; // darf hinter dem Pufferende liegen – dann auf mehr Daten warten
      if (m === SOS) this.imScan = true;
    }
    this.pos = i;
    return -1;
  }

  // alles verwerfen (z. B. nach Neuverbindung)
  zuruecksetzen() {
    this.puffer = LEER;
    this.imBild = false;
    this.imScan = false;
    this.pos = 0;
  }
}

// Kurzprüfung für ein einzelnes Bild
const istJpeg = (b) => Buffer.isBuffer(b) && b.length > 4
  && b[0] === 0xff && b[1] === SOI && b[b.length - 2] === 0xff && b[b.length - 1] === EOI;

module.exports = { JpegTrenner, sucheSoi, istJpeg };
