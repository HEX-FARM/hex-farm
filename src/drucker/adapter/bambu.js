// ============================================================
//  Bambu-Lab-Adapter (P2S, A1, A2L, P1, X1 …) über den LAN-MQTT-Broker
//  des Druckers:  mqtts://<host>:8883, Benutzer „bblp", Passwort = LAN-Code.
//
//  Nur lesen: abonniert device/<SN>/report und schickt ausschließlich
//  „pushall" (Vollstand anfordern) über src/drucker/nurLesen.js.
//
//  Ablauf:
//   • Verbindung → online, sync=false → subscribe → pushall
//   • jede Nachricht → 'roh', tiefMerge in den Gesamtstand, 'zustand'
//     (der ganze Handler steckt in try/catch: kaputte oder präparierte
//     Nachrichten führen zu einer Fehlermeldung, nie zum Absturz)
//   • Vollstand erkannt (istVollstaendig) → sync=true
//   • pushall zusätzlich alle config.PUSHALL_MIN Minuten, aber nie öfter
//     als alle 10 min (0 = nur beim Verbinden; Bambu rät von häufigem
//     pushall ab, P1/A1 geraten sonst ins Stocken)
//   • Trennung → online=false, Neuverbindung mit Backoff 5 s → 60 s
//   • druckt, aber 60 s keine Nachricht → Zusatzfeld veraltet: true
//     (online bleibt der MQTT-Verbindungszustand)
//   • 90 s gar keine Nachricht, obwohl verbunden (bekanntes Hängen der
//     Bambu-Firmware; der TCP-Keepalive merkt das nicht) → Neuverbindung.
//     veraltet bleibt dabei gesetzt, bis wieder eine Nachricht kommt.
//
//  TLS: Die P2S-Firmware beantwortet kein TLS 1.3 (Verbindung hängt im
//  Handshake) → fest TLS 1.2 (TLS_OPTIONEN, auch für tools/mitschnitt.js).
//  Der Drucker weist sich mit einem selbst signierten Zertifikat
//  (CN = Seriennummer statt IP) aus. Node kann das nicht gegen eine CA
//  prüfen (rejectUnauthorized:false). Stattdessen merkt sich HEX-FARM das
//  Zertifikat beim ersten Verbinden und prüft es danach jedes Mal, BEVOR die
//  Anmeldung mit dem LAN-Code rausgeht (src/drucker/tlsPin.js,
//  config.tlsPruefen). Eingehende MQTT-Pakete über 1 MB trennen die Verbindung.
//
//  Der LAN-Zugangscode wird nie geloggt, nie gemeldet und nie gespeichert.
// ============================================================
const { EventEmitter } = require('events');
const crypto = require('crypto');
const mqtt = require('mqtt');
const { tiefMerge, umfangOk } = require('../tiefMerge');
const { normalisieren } = require('../normalisieren');
const { nichtEingerichtetText } = require('../normalform');
const { t, englisch } = require('../../sprache');
const { sendeNurLesen } = require('../nurLesen');
const { gepinnterTlsStrom, CODE_ZERTIFIKAT, CODE_ZU_GROSS } = require('../tlsPin');

const KERNFELDER = ['gcode_state', 'mc_percent'];
const MIN_FELDER_VOLLSTAND = 30;
const PUSHALL_MIN_MINUTEN = 10;
const MAX_TIEFE_NACHRICHT = 64;

// TLS für den Drucker-Broker: nur 1.2 (P2S), Zertifikat selbst signiert (siehe Kopf)
const TLS_OPTIONEN = Object.freeze({
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  rejectUnauthorized: false,
});

// Ist die Nachricht tiefer verschachtelt als erlaubt? (iterativ – kein Stapelüberlauf)
function zuTief(wert, max = MAX_TIEFE_NACHRICHT) {
  const stapel = [[wert, 0]];
  while (stapel.length) {
    const [w, tiefe] = stapel.pop();
    if (w === null || typeof w !== 'object') continue;
    if (tiefe >= max) return true;
    for (const k of Object.keys(w)) stapel.push([w[k], tiefe + 1]);
  }
  return false;
}

// Ist diese Nachricht ein Vollstand (Antwort auf pushall bzw. vollständige Meldung)?
//   print.command === 'push_status' UND
//   ( print.msg === 0                                   – P1/A1: 0 = voll, 1 = Delta
//     ODER gcode_state + mc_percent gemeinsam enthalten und ≥ 30 Felder in print )
// Die Feldzahl schützt davor, ein Delta bei Statuswechseln (gcode_state und
// mc_percent ändern sich gleichzeitig, ~10–15 Felder) für einen Vollstand zu
// halten; ein echter Vollstand hat 60+ Felder. Mit echten Mitschnitten prüfen.
function istVollstaendig(nachricht) {
  const p = nachricht && typeof nachricht === 'object' ? nachricht.print : null;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  if (p.command !== 'push_status') return false;
  if (p.msg === 0) return true;
  const kern = KERNFELDER.every((k) => Object.prototype.hasOwnProperty.call(p, k));
  return kern && Object.keys(p).length >= MIN_FELDER_VOLLSTAND;
}

// Nur Statusmeldungen (print/push_status) und Versionsantworten (info) gehen
// in den Gesamtstand. Alles andere wird verworfen – z. B. Echos von
// project_file/gcode_line aus Bambu Studio und besonders „system"-Antworten
// wie get_access_code, die den LAN-Code enthalten (der Gesamtstand wird in
// zustand_letzt.roh_json und in Backups gespeichert).
const GESAMTSTAND_BEREICHE = new Set(['print', 'info']);
function fuerGesamtstand(nachricht) {
  const erg = {};
  for (const [k, v] of Object.entries(nachricht)) {
    if (!GESAMTSTAND_BEREICHE.has(k)) continue;
    if (k === 'print' && !(v && typeof v === 'object' && v.command === 'push_status')) continue;
    erg[k] = v;
  }
  return erg;
}

// Fehler → kurzer Hinweis für die Kachel (ohne Zugangscode)
function verbindungsHinweis(err) {
  if (!err) return t('No connection to the printer');
  const code = err.code;
  if (code === CODE_ZERTIFIKAT || code === CODE_ZU_GROSS) return err.message;
  if (code === 4 || code === 5) return t('Access code refused – wrong code, or the printer was off/newly linked to the account');
  if (code === 'ECONNREFUSED') return t('Printer not reachable (connection refused)');
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return t('Printer not reachable (no network)');
  if (code === 'ETIMEDOUT' || /timeout/i.test(err.message || '')) return t('Printer not reachable (timeout)');
  return t('No connection to the printer');
}

const VORGABEN = {
  port: 8883,
  backoffStartMs: 5000,
  backoffMaxMs: 60000,
  veraltetMs: 60000,
  nachfrageMs: 90000,                          // so lange ohne Nachricht → einmal pushall (nachfragen)
  stilleNeuMs: 300000,                         // so lange ohne Nachricht → neu verbinden (5 min)
  stilleNeuMaxMs: 1800000,                     // Backoff für wiederholte Funkstille bis 30 min
  pushallMinMs: PUSHALL_MIN_MINUTEN * 60000,   // Untergrenze für das periodische pushall
  pruefMs: 10000,
  verbindenTimeoutMs: 10000,
  keepaliveS: 30,
};

class BambuAdapter extends EventEmitter {
  #code;

  // optionen: nur für Tests (port, backoffStartMs, backoffMaxMs, veraltetMs, nachfrageMs, stilleNeuMs, stilleNeuMaxMs,
  //           pushallMinMs, pruefMs, verbindenTimeoutMs)
  constructor(drucker, { config = {}, code = '', log = console, optionen = {} } = {}) {
    super();
    this.drucker = drucker;
    this.config = config;
    this.log = log;
    this.#code = String(code || '');
    this.o = { ...VORGABEN, ...(config.BAMBU_PORT ? { port: config.BAMBU_PORT } : {}), ...optionen };
    this.id = drucker.id;
    this.host = String(drucker.host || '').trim();
    this.seriennummer = String(drucker.seriennummer || '').trim();
    this.reportTopic = `device/${this.seriennummer}/report`;

    this.roh = {};
    this.online = false;
    this.abonniert = false; // erst nach erfolgreichem subscribe pushall senden
    this.sync = false;
    this.zeit = null;
    this.veraltet = false;
    this.hinweis = null;
    this.letzteNachricht = 0;
    this.verbundenSeit = 0;
    this.stilleNeu = false; // Neuverbindung wegen Funkstille läuft (veraltet bleibt gesetzt)
    // Wächter: erst nachfragen, dann (mit wachsendem Abstand) neu verbinden. Zu häufiges
    // Neuverbinden verdrängt andere LAN-Clients (P1/A1 bedienen nur den letzten Client).
    this.nachgefragt = false;
    this.stilleFaktor = 1;
    this.letztesPushall = 0;
    this.backoff = this.o.backoffStartMs;
    this.client = null;
    this.timerNeu = null;
    this.timerPruef = null;
    this.gestoppt = true;
    this.letzterFehler = null;
    this.letzterZustand = null;
  }

  fehlendeAngaben() {
    const fehlt = [];
    if (!this.host) fehlt.push(t('IP address missing'));
    if (!this.seriennummer) fehlt.push(t('Serial number missing'));
    else if (!/^[A-Za-z0-9_-]{1,64}$/.test(this.seriennummer)) fehlt.push(t('Serial number invalid'));
    if (!this.#code) {
      const env = typeof this.config.envName === 'function' ? ` (${this.config.envName(this.id, 'CODE')})` : '';
      fehlt.push(`${t('Access code missing')}${env}`);
    }
    return fehlt;
  }

  start() {
    this.gestoppt = false;
    const fehlt = this.fehlendeAngaben();
    if (fehlt.length) {
      this.hinweis = nichtEingerichtetText(fehlt.join(', '));
      setImmediate(() => { if (!this.gestoppt) this.zustandSenden(); });
      return;
    }
    this.verbinden();
    this.timerPruef = setInterval(() => this.pruefen(), this.o.pruefMs);
    if (this.timerPruef.unref) this.timerPruef.unref();
  }

  stop() {
    this.gestoppt = true;
    clearTimeout(this.timerNeu);
    clearInterval(this.timerPruef);
    this.timerNeu = null;
    this.timerPruef = null;
    this.clientSchliessen();
  }

  clientSchliessen() {
    const c = this.client;
    this.client = null;
    if (!c) return;
    c.removeAllListeners();
    c.on('error', () => {}); // späte Fehler des alten Clients schlucken
    c.end(true);
  }

  verbinden() {
    if (this.gestoppt) return;
    // eigener TLS-Strom: Zertifikat prüfen, bevor mqtt.js die Anmeldung (mit Code) schreiben darf
    const pruefen = typeof this.config.tlsPruefen === 'function' ? (cert) => this.config.tlsPruefen(this.id, 'mqtt', cert) : null;
    const strom = () => gepinnterTlsStrom({ host: this.host, port: this.o.port, tlsOptionen: TLS_OPTIONEN, pruefen });
    const client = new mqtt.MqttClient(strom, {
      host: this.host,
      port: this.o.port,
      protocol: 'mqtts',
      username: 'bblp',
      password: this.#code,
      clientId: `hexfarm_${crypto.randomBytes(4).toString('hex')}`, // ≤ 23 Zeichen (MQTT 3.1.1)
      protocolVersion: 4,
      clean: true,
      keepalive: this.o.keepaliveS,
      connectTimeout: this.o.verbindenTimeoutMs,
      reconnectPeriod: 0, // Neuverbindung selbst mit Backoff
      log: () => {}, // mqtt.js würde mit DEBUG=mqttjs* das CONNECT samt Code ausgeben
    });
    this.client = client;
    client.on('connect', () => this.beiVerbindung(client));
    client.on('message', (topic, payload) => this.beiNachricht(client, topic, payload));
    client.on('error', (err) => this.beiFehler(client, err));
    client.on('close', () => this.beiTrennung(client));
  }

  beiVerbindung(client) {
    if (client !== this.client || this.gestoppt) return;
    this.online = true;
    this.abonniert = false;
    this.sync = false;
    if (!this.stilleNeu) this.veraltet = false; // nach Funkstille erst mit der ersten Nachricht frisch
    this.verbundenSeit = Date.now();
    this.hinweis = null;
    this.letzterFehler = null;
    this.backoff = this.o.backoffStartMs;
    this.zeit = Date.now(); // Lebenszeichen – Manager nimmt zeit als Ereigniszeit
    this.zustandSenden();
    client.subscribe(this.reportTopic, { qos: 0 }, (err) => {
      if (client !== this.client || this.gestoppt) return;
      if (err) {
        this.fehlerMelden(new Error(`subscribing failed: ${err.message}`));
        client.end(true); // → close → Neuverbindung
        return;
      }
      this.abonniert = true;
      this.pushallSenden();
    });
  }

  pushallSenden() {
    if (!this.client || !this.online || !this.abonniert) return;
    try {
      sendeNurLesen(this.client, this.seriennummer, 'pushing.pushall', (e) => this.emit('ausgehend', e));
      this.letztesPushall = Date.now();
    } catch (e) {
      this.fehlerMelden(e);
    }
  }

  beiNachricht(client, topic, payload) {
    try {
      this.nachrichtVerarbeiten(client, topic, payload);
    } catch (e) {
      // S7: nie abstürzen – weder durch kaputtes JSON noch durch Fehler in Zuhörern
      this.fehlerMelden(new Error(`message not processed: ${(e && e.message) || e}`));
    }
  }

  nachrichtVerarbeiten(client, topic, payload) {
    if (client !== this.client || this.gestoppt || topic !== this.reportTopic) return;
    let nachricht;
    try {
      nachricht = JSON.parse(payload.toString('utf8'));
    } catch (e) {
      this.fehlerMelden(new Error('unreadable message from the printer (not JSON)'));
      return;
    }
    if (!nachricht || typeof nachricht !== 'object' || Array.isArray(nachricht)) return;
    const jetzt = Date.now();
    this.letzteNachricht = jetzt; // Lebenszeichen, auch wenn die Nachricht verworfen wird
    if (zuTief(nachricht)) {
      this.fehlerMelden(new Error('message nested too deeply – discarded'));
      return;
    }
    // schon die Nachricht selbst prüfen (vor dem Zusammenführen, das kostet bei riesigen Listen Zeit)
    if (!umfangOk(nachricht)) {
      this.fehlerMelden(new Error('message too large – discarded'));
      return;
    }
    this.emit('roh', nachricht);
    this.zeit = jetzt;
    this.veraltet = false;
    this.stilleNeu = false;
    this.nachgefragt = false;
    this.stilleFaktor = 1;
    if (istVollstaendig(nachricht)) this.sync = true;
    const stand = tiefMerge(this.roh, fuerGesamtstand(nachricht));
    if (umfangOk(stand)) this.roh = stand;
    else this.fehlerMelden(new Error('full state would get too large – message not taken over'));
    this.zustandSenden();
  }

  beiFehler(client, err) {
    if (client !== this.client || this.gestoppt) return;
    if (this.online) {
      this.fehlerMelden(err);
      if (err && (err.code === CODE_ZU_GROSS || err.code === CODE_ZERTIFIKAT)) this.trennGrund = err.message;
      return;
    }
    // Verbindungsaufbau gescheitert → Hinweis merken; gemeldet wird in beiTrennung (einmal je Text)
    const hinweis = verbindungsHinweis(err);
    if (hinweis !== this.hinweis) {
      this.hinweis = hinweis;
      this.zustandSenden();
    }
  }

  beiTrennung(client) {
    if (client !== this.client) return;
    const warOnline = this.online;
    this.online = false;
    this.abonniert = false;
    this.sync = false;
    // eigene Trennung wegen Funkstille → veraltet bleibt; scheitert danach der
    // Verbindungsaufbau, gilt der Drucker ganz normal als nicht erreichbar
    if (!(this.stilleNeu && warOnline)) {
      this.stilleNeu = false;
      this.veraltet = false;
    }
    this.clientSchliessen();
    if (this.gestoppt) return;
    // TLS-Verbindungsfehler (ECONNREFUSED …) meldet mqtt.js bei rejectUnauthorized:false
    // nicht als 'error' – nur als 'close'. Darum hier Hinweis und Fehler setzen.
    let hinweis;
    if (this.stilleNeu) hinweis = t('No data for a while – reconnecting …');
    else if (warOnline) hinweis = this.trennGrund || t('Connection to the printer lost – reconnecting …');
    else hinweis = this.hinweis || t('Printer not reachable – reconnecting …');
    this.trennGrund = null;
    if (!warOnline) this.fehlerMelden(new Error(hinweis));
    if (warOnline || !this.letzterZustand || hinweis !== this.hinweis) {
      this.hinweis = hinweis;
      this.zustandSenden();
    }
    const warten = this.backoff;
    this.backoff = Math.min(this.backoff * 2, this.o.backoffMaxMs);
    clearTimeout(this.timerNeu);
    this.timerNeu = setTimeout(() => { this.timerNeu = null; this.verbinden(); }, warten);
    if (this.timerNeu.unref) this.timerNeu.unref();
  }

  // Abstand des periodischen pushall in ms (0 = nur beim Verbinden), nie unter 10 min
  pushallAbstandMs() {
    const minuten = Number(this.config.PUSHALL_MIN);
    if (!Number.isFinite(minuten) || minuten <= 0) return 0;
    return Math.max(this.o.pushallMinMs, minuten * 60000);
  }

  // periodisch: pushall, „veraltet"-Prüfung und Funkstille-Wächter
  pruefen() {
    if (this.gestoppt || !this.online) return;
    const jetzt = Date.now();
    const zuletzt = Math.max(this.letzteNachricht || 0, this.verbundenSeit || 0);
    const stille = zuletzt ? jetzt - zuletzt : 0;
    if (zuletzt && stille > this.stilleGrenzeMs()) {
      this.stilleNeuVerbinden();
      return;
    }
    if (!this.abonniert) return;
    if (zuletzt && stille > this.o.nachfrageMs && !this.nachgefragt) {
      // erst einmal nachfragen – ein stiller Drucker antwortet meist auf pushall
      this.nachgefragt = true;
      if (!this.veraltet) { this.veraltet = true; this.zustandSenden(); }
      this.pushallSenden();
      return;
    }
    const abstand = this.pushallAbstandMs();
    if (abstand > 0 && jetzt - this.letztesPushall >= abstand) this.pushallSenden();
    const druckt = this.letzterZustand && this.letzterZustand.status === 'druckt';
    if (!this.veraltet && druckt && this.letzteNachricht && jetzt - this.letzteNachricht > this.o.veraltetMs) {
      this.veraltet = true;
      this.zustandSenden();
    }
  }

  // aktuelle Schwelle für „Funkstille → neu verbinden" (wächst bei wiederholter Stille)
  stilleGrenzeMs() {
    return Math.min(this.o.stilleNeuMs * this.stilleFaktor, Math.max(this.o.stilleNeuMs, this.o.stilleNeuMaxMs));
  }

  // verbunden, aber stumm → Verbindung beenden; beiTrennung plant die Neuverbindung
  stilleNeuVerbinden() {
    const c = this.client;
    if (!c) return;
    const sekunden = Math.round(this.stilleGrenzeMs() / 1000);
    this.stilleNeu = true;
    this.veraltet = true;
    this.nachgefragt = false;
    this.stilleFaktor = Math.min(this.stilleFaktor * 2, 64); // nächstes Mal länger warten
    this.fehlerMelden(new Error(`no data for over ${sekunden} s – reconnecting`));
    c.end(true); // → 'close' → beiTrennung
  }

  // gleiche Fehlermeldung nicht bei jedem Neuversuch wiederholen
  fehlerMelden(err) {
    const text = englisch((err && err.message) || String(err)); // Log englisch – auch Hinweise, die die Karte zeigt
    if (text === this.letzterFehler) return;
    this.letzterFehler = text;
    const e = new Error(`Bambu ${this.id}: ${text}`);
    if (err && err.code !== undefined) e.code = err.code;
    this.emit('fehler', e);
  }

  zustandSenden() {
    const z = normalisieren(this.roh, {
      id: this.id, online: this.online, sync: this.sync, zeit: this.zeit, modell: this.drucker.modell || null,
    });
    if (this.veraltet) {
      z.veraltet = true;
      z.hinweis = this.stilleNeu && this.hinweis
        ? this.hinweis
        : t('No data from the printer for over {n} s', { n: Math.round(this.o.veraltetMs / 1000) });
    } else if (this.hinweis) {
      z.hinweis = this.hinweis;
    }
    this.letzterZustand = z;
    this.emit('zustand', z);
  }
}

module.exports = BambuAdapter;
module.exports.istVollstaendig = istVollstaendig;
module.exports.fuerGesamtstand = fuerGesamtstand;
module.exports.verbindungsHinweis = verbindungsHinweis;
module.exports.zuTief = zuTief;
module.exports.TLS_OPTIONEN = TLS_OPTIONEN;
module.exports.VORGABEN = VORGABEN;
