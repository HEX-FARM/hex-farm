// ============================================================
//  Kleiner TLS-1.2-Proxy vor ffmpeg (RTSPS-Kamera des P2S, Port 322).
//
//  Warum: Die P2S-Firmware beantwortet kein TLS 1.3, und das ffmpeg aus
//  Debian (GnuTLS) trennt RTSPS-Ströme des P2S nach wenigen Sekunden.
//  Node übernimmt deshalb den TLS-Teil (fest TLS 1.2), ffmpeg liest
//  unverschlüsseltes RTSP von 127.0.0.1:<zufälliger Port>.
//
//  Sicherheit:
//   • lauscht nur auf 127.0.0.1 mit zufälligem Port, höchstens
//     maxVerbindungen gleichzeitig (ffmpeg braucht mit -rtsp_transport tcp eine)
//   • reicht nur Bytes durch – der Zugangscode steckt in der RTSP-Anmeldung
//     von ffmpeg und wird hier weder gelesen noch geloggt
//   • das Druckerzertifikat ist selbst signiert (nur LAN): geprüft wird es
//     mit pruefen(cert) (gemerktes Zertifikat, src/drucker/tlsPin.js) – erst
//     danach liest der Proxy von ffmpeg (RTSP-Anmeldung mit Code)
//
//  Ereignisse: 'fehler' (Error ohne Geheimnisse, z. B. Drucker nicht erreichbar)
// ============================================================
const { EventEmitter } = require('events');
const net = require('net');
const tls = require('tls');
const { t } = require('../sprache');

const TLS_OPTIONEN = Object.freeze({
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  rejectUnauthorized: false,
});

class TlsProxy extends EventEmitter {
  // host/port: Ziel (Drucker), verbindenMs: Zeitlimit für den TLS-Aufbau,
  // tlsOptionen: nur für Tests (z. B. ca)
  constructor({ host, port = 322, verbindenMs = 10000, maxVerbindungen = 2, tlsOptionen = {}, pruefen = null } = {}) {
    super();
    this.pruefen = typeof pruefen === 'function' ? pruefen : null;
    this.host = String(host || '').trim();
    this.zielPort = Number(port);
    this.verbindenMs = verbindenMs;
    this.maxVerbindungen = maxVerbindungen;
    this.tlsOptionen = tlsOptionen;
    this.server = null;
    this.port = null;
    this.paare = new Set(); // { client, ziel }
    this.gestoppt = false;
    this.verbindungen = 0; // angenommene Verbindungen insgesamt (für Tests/Status)
    this.protokolle = []; // ausgehandelte TLS-Versionen (für Tests)
  }

  // → Promise<lokaler Port>
  starten() {
    if (this.server) return Promise.resolve(this.port);
    if (!this.host) return Promise.reject(new Error(t('Address missing')));
    if (!Number.isInteger(this.zielPort) || this.zielPort < 1 || this.zielPort > 65535) {
      return Promise.reject(new Error(t('Port invalid')));
    }
    this.gestoppt = false;
    const server = net.createServer((client) => this.annehmen(client));
    this.server = server;
    server.on('error', (e) => this.emit('fehler', new Error(`Kamera-Proxy: ${e.code || e.message}`)));
    return new Promise((fertig, abbruch) => {
      server.once('error', abbruch);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', abbruch);
        if (this.server !== server) { // während des Starts gestoppt → sofort wieder zu
          server.close();
          abbruch(new Error('Proxy gestoppt'));
          return;
        }
        this.port = server.address().port;
        fertig(this.port);
      });
    });
  }

  annehmen(client) {
    if (this.gestoppt || this.paare.size >= this.maxVerbindungen) {
      client.destroy();
      return;
    }
    this.verbindungen += 1;
    client.setNoDelay(true);
    client.pause(); // erst lesen, wenn das Ziel steht
    const ziel = tls.connect({
      host: this.host,
      port: this.zielPort,
      ...TLS_OPTIONEN,
      ...this.tlsOptionen,
      timeout: this.verbindenMs,
    });
    const paar = { client, ziel };
    this.paare.add(paar);
    let ende = false;
    const schliessen = () => {
      if (ende) return;
      ende = true;
      this.paare.delete(paar);
      client.destroy();
      ziel.destroy();
    };
    ziel.once('secureConnect', () => {
      if (this.pruefen) {
        let r;
        try { r = this.pruefen(ziel.getPeerCertificate()); } catch (e) { r = { ok: false, fehler: e }; }
        if (!r || !r.ok) { // falsches Zertifikat: ffmpeg bekommt keine Verbindung, der Code geht nicht raus
          this.emit('fehler', new Error((r && r.fehler && r.fehler.message) || t('The printer’s certificate was rejected')));
          schliessen();
          return;
        }
      }
      ziel.setTimeout(0);
      ziel.setNoDelay(true);
      this.protokolle.push(ziel.getProtocol());
      client.pipe(ziel);
      ziel.pipe(client);
      client.resume();
    });
    ziel.on('timeout', () => {
      this.emit('fehler', new Error(t('Camera not reachable (timeout during the TLS handshake)')));
      schliessen();
    });
    // Node-Fehlertexte enthalten nur Host/Port, nie den Zugangscode
    ziel.on('error', (e) => {
      this.emit('fehler', new Error(t('Camera not reachable ({grund})', { grund: e.code || e.message })));
      schliessen();
    });
    client.on('error', schliessen);
    ziel.on('close', schliessen);
    client.on('close', schliessen);
  }

  // Server und alle Verbindungen schließen → Promise
  stoppen() {
    this.gestoppt = true;
    for (const p of [...this.paare]) {
      p.client.destroy();
      p.ziel.destroy();
    }
    this.paare.clear();
    const server = this.server;
    this.server = null;
    if (!server) return Promise.resolve();
    // noch nicht fertig gestartet → starten() schließt ihn nach 'listening'
    if (!server.listening) return Promise.resolve();
    return new Promise((fertig) => server.close(() => fertig()));
  }

  offen() {
    return this.paare.size;
  }
}

module.exports = { TlsProxy, TLS_OPTIONEN };
