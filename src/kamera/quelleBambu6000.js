// ============================================================
//  Kameraquelle Bambu A1 / A1 mini (vermutlich auch A2L):
//  proprietäres JPEG-über-TLS auf TCP 6000 (selbstsigniertes Zertifikat).
//
//  Ablauf (Community-Dokumentation, am echten Gerät zu prüfen):
//   1. TLS 1.2 verbinden (neuere Bambu-Firmware beantwortet kein TLS 1.3;
//      Zertifikat wird NICHT geprüft – selbstsigniert, nur LAN)
//   2. Auth-Paket, 80 Bytes:
//        4 × uint32 LE [0x40, 0x3000, 0, 0]
//        + Benutzer 'bblp'  (mit Nullen auf 32 Bytes)
//        + Zugangscode      (mit Nullen auf 32 Bytes)
//   3. Je Bild: 16-Byte-Kopf (erstes uint32 LE = JPEG-Länge), dann das JPEG.
//
//  Defensiv: Jede Nutzlast wird geprüft (FF D8 … FF D9). Passt der Kopf
//  nicht, schaltet die Verbindung auf den JPEG-Trenner um (Suche nach
//  FF D8 / FF D9 im Rohstrom) – so gehen Bilder auch bei abweichendem
//  Kopfformat nicht verloren.
//
//  Ereignisse wie QuelleFfmpeg: 'bild', 'fehler', 'ende' (genau einmal).
// ============================================================
const { EventEmitter } = require('events');
const tls = require('tls');
const { JpegTrenner } = require('./jpegTrenner');
const { t } = require('../sprache');

// TLS fest auf 1.2 (siehe Kopf)
const TLS_OPTIONEN = Object.freeze({
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  rejectUnauthorized: false, // selbstsigniert (nur LAN)
});

const KOPF = 16;
const MAX_BILD = 4 * 1024 * 1024;
const MAX_PUFFER = 8 * 1024 * 1024;

function authPaket(code, benutzer = 'bblp') {
  const p = Buffer.alloc(80);
  p.writeUInt32LE(0x40, 0);
  p.writeUInt32LE(0x3000, 4);
  p.writeUInt32LE(0, 8);
  p.writeUInt32LE(0, 12);
  const b = Buffer.from(String(benutzer), 'ascii');
  const c = Buffer.from(String(code), 'ascii');
  if (b.length > 32 || c.length > 32) throw new Error(t('User or access code too long'));
  b.copy(p, 16);
  c.copy(p, 48);
  return p;
}

// Endet die Nutzlast auf FF D9 (evtl. mit wenigen Füllbytes dahinter)?
function jpegEnde(nutzlast) {
  const n = nutzlast.length;
  if (n >= 2 && nutzlast[n - 2] === 0xff && nutzlast[n - 1] === 0xd9) return n;
  const i = nutzlast.lastIndexOf(Buffer.from([0xff, 0xd9]));
  return i >= 0 && n - (i + 2) <= 64 ? i + 2 : -1;
}

class QuelleBambu6000 extends EventEmitter {
  constructor({
    host, code, port = 6000, ersteBildMs = 20000, stilleMs = 20000, verbindenMs = 10000, log = null, pruefen = null, tlsOptionen = {},
  } = {}) {
    super();
    this.pruefen = typeof pruefen === 'function' ? pruefen : null; // Zertifikat prüfen, bevor der Code rausgeht
    this.tlsOptionen = tlsOptionen; // nur für Tests
    this.host = host;
    this.code = String(code || '');
    this.port = port;
    this.ersteBildMs = ersteBildMs;
    this.stilleMs = stilleMs;
    this.verbindenMs = verbindenMs;
    this.log = log;
    this.protokoll = null;
    this.socket = null;
    this.puffer = Buffer.alloc(0);
    this.trenner = null; // gesetzt = Rückfallmodus (Kopf passte nicht)
    this.bilder = 0;
    this.letztesBild = 0;
    this.gestoppt = false;
    this.beendet = false;
    this.fehlerGemeldet = null;
    this.waechter = null;
  }

  start() {
    if (this.socket || this.beendet) return;
    if (!this.host || !this.code) {
      this.fehler(new Error(t('Address or access code missing')), 'KONFIG');
      this.abschliessen();
      return;
    }
    let paket;
    try {
      paket = authPaket(this.code);
    } catch (e) {
      this.fehler(e, 'KONFIG');
      this.abschliessen();
      return;
    }
    this.gestartet = Date.now();
    const socket = tls.connect({
      host: this.host,
      port: this.port,
      ...TLS_OPTIONEN,
      ...this.tlsOptionen,
      timeout: this.verbindenMs,
    });
    this.socket = socket;
    socket.once('secureConnect', () => {
      if (this.pruefen) {
        let r;
        try { r = this.pruefen(socket.getPeerCertificate()); } catch (e) { r = { ok: false, fehler: e }; }
        if (!r || !r.ok) {
          this.fehler(new Error((r && r.fehler && r.fehler.message) || t('The printer’s certificate was rejected')), 'ZERTIFIKAT');
          socket.destroy();
          return;
        }
      }
      this.protokoll = socket.getProtocol(); // für Tests/Probe: 'TLSv1.2'
      socket.setTimeout(0);
      socket.setNoDelay(true);
      socket.write(paket);
    });
    socket.on('timeout', () => {
      this.fehler(new Error(t('Connection to the camera: timeout')), 'ZEIT');
      socket.destroy();
    });
    socket.on('data', (chunk) => this.daten(chunk));
    socket.on('error', (e) => {
      // Fehlermeldungen von Node enthalten nur Host/Port, nie den Code
      this.fehler(new Error(t('Camera connection: {fehler}', { fehler: e.code || e.message })), e.code);
    });
    socket.on('close', () => {
      if (!this.gestoppt && !this.fehlerGemeldet) {
        this.fehler(new Error(this.bilder
          ? t('The camera ended the connection')
          : t('The camera ended the connection without an image (wrong access code or camera busy?)')), 'BEENDET');
      }
      this.abschliessen();
    });

    this.waechter = setInterval(() => {
      const jetzt = Date.now();
      const zuLangsam = this.bilder === 0
        ? jetzt - this.gestartet > this.ersteBildMs
        : jetzt - this.letztesBild > this.stilleMs;
      if (zuLangsam && !this.gestoppt) {
        this.fehler(new Error(this.bilder === 0 ? t('No camera image (timeout)') : t('The camera no longer delivers images')), 'ZEIT');
        socket.destroy();
      }
    }, 1000);
    if (this.waechter.unref) this.waechter.unref();
  }

  daten(chunk) {
    if (this.gestoppt) return;
    if (this.trenner) {
      for (const b of this.trenner.schreiben(chunk)) this.bildMelden(b);
      return;
    }
    this.puffer = this.puffer.length ? Buffer.concat([this.puffer, chunk]) : chunk;
    while (this.puffer.length >= KOPF) {
      const laenge = this.puffer.readUInt32LE(0);
      if (laenge < 4 || laenge > MAX_BILD) { this.rueckfall(t('Header with invalid length')); return; }
      if (this.puffer.length < KOPF + laenge) {
        if (this.puffer.length > MAX_PUFFER) { this.rueckfall(t('Buffer too large')); return; }
        break;
      }
      const nutzlast = this.puffer.subarray(KOPF, KOPF + laenge);
      const ende = jpegEnde(nutzlast);
      if (nutzlast[0] !== 0xff || nutzlast[1] !== 0xd8 || ende < 0) { this.rueckfall(t('Payload is not a JPEG')); return; }
      this.bildMelden(Buffer.from(nutzlast.subarray(0, ende)));
      this.puffer = this.puffer.subarray(KOPF + laenge);
    }
    if (this.puffer.length && this.puffer.buffer.byteLength > this.puffer.length * 4 + 65536) {
      this.puffer = Buffer.from(this.puffer);
    }
  }

  // Kopfformat passt nicht → ab hier Rohstrom nach FF D8 … FF D9 durchsuchen
  rueckfall(grund) {
    if (this.log && this.log.warn) this.log.warn(`[kamera ${this.host}] Port 6000: ${grund} – suche JPEG-Grenzen im Rohstrom`);
    this.rueckfallGrund = grund;
    this.trenner = new JpegTrenner({ maxBytes: MAX_PUFFER });
    const rest = this.puffer;
    this.puffer = Buffer.alloc(0);
    for (const b of this.trenner.schreiben(rest)) this.bildMelden(b);
  }

  bildMelden(bild) {
    this.bilder += 1;
    this.letztesBild = Date.now();
    this.emit('bild', bild);
  }

  fehler(err, code) {
    if (this.fehlerGemeldet) return;
    if (this.code) err.message = err.message.split(this.code).join('***');
    err.code = code;
    this.fehlerGemeldet = err;
    this.emit('fehler', err);
  }

  stop() {
    this.gestoppt = true;
    if (!this.socket) {
      this.abschliessen();
      return;
    }
    this.socket.destroy();
  }

  abschliessen() {
    if (this.waechter) { clearInterval(this.waechter); this.waechter = null; }
    if (this.beendet) return;
    this.beendet = true;
    this.puffer = Buffer.alloc(0);
    this.emit('ende', this.gestoppt ? null : this.fehlerGemeldet);
  }

  laeuft() {
    return !!this.socket && !this.socket.destroyed;
  }
}

module.exports = { QuelleBambu6000, authPaket, jpegEnde, TLS_OPTIONEN };
