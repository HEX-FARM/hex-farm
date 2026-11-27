// ============================================================
//  Falscher Bambu-Drucker für Tests: aedes-MQTT-Broker hinter TLS
//  (selbst signiertes Test-Zertifikat aus test/fixtures/tls/) auf
//  127.0.0.1 und zufälligem Port.
//   • verlangt Benutzer „bblp" + Zugangscode
//   • zeichnet JEDE Nachricht auf, die ein Client veröffentlicht
//     (ausgehend → Beweis „nur lesen")
//   • beantwortet pushall mit dem Vollstand (this.vollstand)
//   • spielt Szenarien (JSONL: { t, msg } je Zeile, Format von
//     tools/mitschnitt.js) auf device/<SN>/report ab
//   • neustarten(): alle Verbindungen trennen, kurz weg, gleicher Port
//   • protokolle: ausgehandelte TLS-Versionen je Verbindung (Server kann
//     TLS 1.3 – der Adapter muss trotzdem 1.2 wählen, wie es der P2S braucht)
//   • sendenRoh(text): beliebige (auch kaputte) Nutzlast veröffentlichen
// ============================================================
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const Aedes = require('aedes');

const TLS_DIR = path.join(__dirname, '..', 'fixtures', 'tls');
const SZENARIO_DIR = path.join(__dirname, '..', 'fixtures', 'bambu', 'synthetisch');

const warte = (ms) => new Promise((r) => setTimeout(r, ms));

function szenarioLesen(datei) {
  const pfad = path.isAbsolute(datei) ? datei : path.join(SZENARIO_DIR, datei);
  return fs.readFileSync(pfad, 'utf8')
    .split('\n')
    .map((z) => z.trim())
    .filter((z) => z && !z.startsWith('//'))
    .map((z) => JSON.parse(z));
}

class FakeBambu {
  // tlsDir: anderes Zertifikat (z. B. fixtures/tls-anders – „falscher Drucker" unter derselben Adresse)
  constructor({ seriennummer = 'SN-FAKE-1', code = 'geheim12', vollstand = null, tlsDir = TLS_DIR } = {}) {
    this.tlsDir = tlsDir;
    this.anmeldeversuche = 0; // jede MQTT-Anmeldung, ob richtig oder falsch
    this.seriennummer = seriennummer;
    this.code = code;
    this.vollstand = vollstand; // Antwort auf pushall (ganze Nachricht { print: … })
    this.empfangen = []; // { zeit, topic, msg, clientId } – alles, was Clients veröffentlichen
    this.verbindungen = 0; // erfolgreiche Anmeldungen
    this.abgelehnt = 0; // falscher Benutzer/Code
    this.pushallAntworten = true;
    this.protokolle = [];
    this.port = null;
    this.sockets = new Set();
    this.broker = null;
    this.server = null;
  }

  get reportTopic() { return `device/${this.seriennummer}/report`; }
  get requestTopic() { return `device/${this.seriennummer}/request`; }

  brokerBauen() {
    const broker = new Aedes();
    broker.authenticate = (client, benutzer, passwort, fertig) => {
      this.anmeldeversuche += 1;
      const ok = benutzer === 'bblp' && passwort != null && passwort.toString() === this.code;
      if (!ok) {
        this.abgelehnt += 1;
        const err = new Error('Nicht autorisiert');
        err.returnCode = 5;
        fertig(err, false);
        return;
      }
      this.verbindungen += 1;
      fertig(null, true);
    };
    broker.authorizePublish = (client, packet, fertig) => {
      if (client) {
        let msg = null;
        try { msg = JSON.parse(packet.payload.toString('utf8')); } catch (e) { msg = packet.payload.toString('utf8'); }
        this.empfangen.push({ zeit: Date.now(), topic: packet.topic, msg, clientId: client.id });
        if (packet.topic === this.requestTopic && msg && msg.pushing && msg.pushing.command === 'pushall') {
          setImmediate(() => this.pushallBeantworten());
        }
      }
      fertig(null);
    };
    return broker;
  }

  async starten(port = 0) {
    this.broker = this.brokerBauen();
    this.server = tls.createServer({
      key: fs.readFileSync(path.join(this.tlsDir, 'key.pem')),
      cert: fs.readFileSync(path.join(this.tlsDir, 'cert.pem')),
    }, this.broker.handle);
    this.server.on('secureConnection', (s) => {
      this.protokolle.push(s.getProtocol());
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
    });
    this.server.on('tlsClientError', () => {});
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => resolve());
    });
    this.port = this.server.address().port;
    return this;
  }

  async stoppen() {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (this.server) await new Promise((r) => this.server.close(() => r()));
    if (this.broker) await new Promise((r) => this.broker.close(() => r()));
    this.server = null;
    this.broker = null;
  }

  // Broker „stürzt ab" und kommt auf demselben Port wieder
  async neustarten(pauseMs = 100) {
    const port = this.port;
    await this.stoppen();
    await warte(pauseMs);
    await this.starten(port);
  }

  senden(msg) {
    if (!this.broker) return Promise.resolve();
    const text = JSON.stringify(msg).split('SERIAL').join(this.seriennummer);
    return new Promise((r) => this.broker.publish({ topic: this.reportTopic, payload: Buffer.from(text), qos: 0, retain: false }, () => r()));
  }

  sendenRoh(text) {
    if (!this.broker) return Promise.resolve();
    return new Promise((r) => this.broker.publish({ topic: this.reportTopic, payload: Buffer.from(String(text)), qos: 0, retain: false }, () => r()));
  }

  pushallBeantworten() {
    if (this.pushallAntworten && this.vollstand) this.senden(this.vollstand);
  }

  // Szenario abspielen. tempo: Faktor auf die t-Abstände (0 = so schnell wie möglich,
  // mit abstandMs Pause je Zeile). Eine Zeile mit print.msg === 0 wird neuer Vollstand.
  async abspielen(datei, { tempo = 0, abstandMs = 5 } = {}) {
    const zeilen = Array.isArray(datei) ? datei : szenarioLesen(datei);
    let letztesT = null;
    for (const z of zeilen) {
      if (tempo > 0 && letztesT !== null && typeof z.t === 'number') await warte(Math.max(0, (z.t - letztesT) * tempo));
      else await warte(abstandMs);
      letztesT = typeof z.t === 'number' ? z.t : letztesT;
      if (z.msg && z.msg.print && z.msg.print.msg === 0) this.vollstand = z.msg;
      await this.senden(z.msg);
    }
  }

  // Menge der Nachrichtenarten, die Clients an /request geschickt haben: 'pushing.pushall' …
  anfrageArten() {
    const arten = new Set();
    for (const e of this.empfangen) {
      if (e.topic !== this.requestTopic) continue;
      const m = e.msg;
      if (!m || typeof m !== 'object') { arten.add('KEIN_JSON'); continue; }
      for (const [bereich, inhalt] of Object.entries(m)) {
        arten.add(`${bereich}.${inhalt && typeof inhalt === 'object' ? inhalt.command : '?'}`);
      }
    }
    return arten;
  }
}

module.exports = { FakeBambu, szenarioLesen, SZENARIO_DIR, warte };
