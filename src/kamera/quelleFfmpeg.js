// ============================================================
//  Kameraquelle über ffmpeg (RTSPS der P2S/X1/H2, beliebige URL,
//  lavfi-Testbild). ffmpeg liefert MJPEG über stdout, der JPEG-Trenner
//  zerlegt den Strom in Einzelbilder.
//
//  Ereignisse: 'bild' (Buffer), 'fehler' (Error), 'ende' (Error|null)
//  'ende' kommt genau einmal – auch nach stop().
//
//  Sicherheit: ffmpeg wird ohne Shell mit Argument-Liste gestartet.
//  Der Zugangscode steckt in der RTSP(S)-URL – er wird in allen Meldungen
//  maskiert und nie geloggt. (Hinweis: im Container ist die Kommandozeile
//  per `ps` für root sichtbar; ffmpeg kann die URL nicht anders annehmen.)
//
//  P2S (A2): Die Kamera stempelt alle Bilder mit demselben Zeitstempel, und
//  das GnuTLS-ffmpeg aus Debian trennt RTSPS nach wenigen Sekunden. Darum:
//   • ffmpeg liest über einen TLS-1.2-Proxy in Node (tlsProxy.js) reines RTSP,
//   • -use_wallclock_as_timestamps 1 (+ kleine probesize/analyzeduration),
//   • die Bildrate wird über die Wanduhr begrenzt (setpts mit RTCTIME vor dem
//     select-Filter) und in Node zusätzlich abgesichert (mindestAbstandMs) –
//     nie über die Zeitstempel des Stroms.
// ============================================================
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const { JpegTrenner } = require('./jpegTrenner');
const { TlsProxy } = require('./tlsProxy');
const { t } = require('../sprache');

const STDERR_MAX = 2048;

// Bildrate begrenzen, ohne Bilder zu verdoppeln (der fps-Filter würde bei
// langsamen Quellen – z. B. nur Schlüsselbilder – Duplikate erzeugen).
// setpts ersetzt die Zeitstempel durch die Wanduhr (RTCTIME, µs seit dem
// Start des Filters): Auch ein Strom, dessen Bilder alle denselben
// Zeitstempel tragen (P2S), liefert so ~1 Bild je `abstand` Sekunden.
const filterKette = (breite = 960, abstand = 0.45) =>
  `setpts=(RTCTIME-RTCSTART)/(TB*1000000),select='isnan(prev_selected_t)+gte(t-prev_selected_t,${abstand})',scale=${breite}:-2`;

// Zugangsdaten in URLs und bekannte Geheimnisse unkenntlich machen
function maskieren(text, geheimnisse = []) {
  let aus = String(text == null ? '' : text);
  const liste = geheimnisse.filter((g) => g && String(g).length >= 3).map(String).sort((a, b) => b.length - a.length);
  for (const g of liste) aus = aus.split(g).join('***');
  // benutzer:passwort@ in URLs
  aus = aus.replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]*):([^\s@/]*)@/gi, '$1$2:***@');
  return aus;
}

// ---- Eingabe-Argumente je Art ----

// Bambu RTSPS (P2S, X1, H2).
//  Vorgabe: über den TLS-1.2-Proxy (siehe Kopf). Die Argumente entstehen erst,
//  wenn der lokale Port feststeht → eingabe.argsFuer(port).
//  direkt: true → ffmpeg spricht selbst RTSPS (nur zum Vergleich vor Ort,
//  tools/kamera-probe.js --direkt).
//  modus 'standbild' = nur Schlüsselbilder dekodieren (wenig CPU).
function rtspsEingabe({ host, code, port = 322, modus = 'standbild', direkt = false, pruefen = null }) {
  const codeUrl = encodeURIComponent(String(code));
  const basis = [
    '-rtsp_transport', 'tcp', '-timeout', '10000000',
    '-use_wallclock_as_timestamps', '1', '-probesize', '1000000', '-analyzeduration', '500000',
  ];
  if (modus !== 'live') basis.push('-skip_frame', 'nokey');
  const geheimnisse = [String(code), codeUrl];
  if (direkt) {
    const url = `rtsps://bblp:${codeUrl}@${host}:${port}/streaming/live/1`;
    return { args: [...basis, '-i', url], geheimnisse: [...geheimnisse, url] };
  }
  return {
    args: null,
    geheimnisse,
    tlsProxy: { host, port, pruefen },
    argsFuer(lokalerPort) {
      const url = `rtsp://bblp:${codeUrl}@127.0.0.1:${lokalerPort}/streaming/live/1`;
      return { args: [...basis, '-i', url], geheimnisse: [url] };
    },
  };
}

// beliebige Kamera-URL (kamera='url') – nur Netzwerk-Schemata, nie Dateien
const ERLAUBTE_SCHEMATA = ['http:', 'https:', 'rtsp:', 'rtsps:'];
function urlErlaubt(url) {
  try {
    const u = new URL(String(url));
    return ERLAUBTE_SCHEMATA.includes(u.protocol) && !!u.hostname;
  } catch (e) {
    return false;
  }
}
function urlEingabe({ url, modus = 'standbild' }) {
  if (!urlErlaubt(url)) throw new Error(t('Camera URL invalid (allowed: http, https, rtsp, rtsps)'));
  const u = new URL(url);
  // ffmpeg bekommt die von Node normalisierte Form – keine Leer-/Steuerzeichen, kein „\", die ffmpeg anders lesen könnte
  if (/[\s\\\u0000-\u001f\u007f]/.test(String(url))) throw new Error(t('Camera URL invalid (spaces or control characters)'));
  const args = [];
  if (u.protocol === 'rtsp:' || u.protocol === 'rtsps:') {
    // nur Netzwerk-Protokolle – nie file:, pipe: o. Ä. (auch nicht über Wiedergabelisten)
    args.push('-protocol_whitelist', 'rtsp,rtsps,rtp,udp,tcp,tls', '-rtsp_transport', 'tcp', '-timeout', '10000000');
    if (modus !== 'live') args.push('-skip_frame', 'nokey');
  } else {
    args.push('-protocol_whitelist', 'http,https,tcp,tls', '-rw_timeout', '10000000');
  }
  args.push('-i', u.href);
  const geheimnisse = [url, u.href];
  if (u.password) geheimnisse.push(decodeURIComponent(u.password), u.password);
  return { args, geheimnisse };
}

// lavfi-Testbild in Echtzeit (-re, sonst rechnet ffmpeg so schnell es kann)
function lavfiEingabe(graph) {
  return { args: ['-re', '-f', 'lavfi', '-i', graph], geheimnisse: [] };
}

class QuelleFfmpeg extends EventEmitter {
  // eingabe = { args, geheimnisse } oder { tlsProxy: { host, port }, argsFuer(port), geheimnisse }
  // mindestAbstandMs: Bilder, die schneller kommen, werden in Node verworfen
  //                   (Absicherung der Bildrate unabhängig von ffmpeg)
  constructor({
    ffmpeg = 'ffmpeg', eingabe, breite = 960, qualitaet = 5, abstand = 0.45, mindestAbstandMs = null,
    ersteBildMs = 20000, stilleMs = 20000, log = null, name = 'kamera', proxyOptionen = {},
  } = {}) {
    super();
    const mitProxy = eingabe && eingabe.tlsProxy && typeof eingabe.argsFuer === 'function';
    if (!eingabe || (!Array.isArray(eingabe.args) && !mitProxy)) throw new Error('input missing');
    this.ffmpeg = ffmpeg;
    this.eingabe = eingabe;
    this.geheimnisse = [...(eingabe.geheimnisse || [])];
    this.breite = breite;
    this.qualitaet = qualitaet;
    this.abstand = abstand;
    this.mindestAbstandMs = mindestAbstandMs != null ? mindestAbstandMs : Math.round(abstand * 1000 * 0.6);
    this.proxyOptionen = proxyOptionen;
    this.proxy = null;
    this.proxyFehler = null;
    this.verworfen = 0;
    this.letzterEmpfang = 0;
    this.ersteBildMs = ersteBildMs;
    this.stilleMs = stilleMs;
    this.log = log;
    this.name = name;
    this.kind = null;
    this.trenner = new JpegTrenner();
    this.stderr = '';
    this.bilder = 0;
    this.letztesBild = 0;
    this.gestoppt = false;
    this.beendet = false;
    this.waechter = null;
    this.killTimer = null;
    this.fehlerGemeldet = null;
  }

  argumente(eingabeArgs = this.eingabe.args) {
    // KEIN -nostdin: ffmpeg 7.1 ignoriert damit SIGTERM (am Mac gemessen) und
    // ließe sich nur per SIGKILL beenden. stdin ist ohnehin /dev/null.
    return [
      '-hide_banner', '-loglevel', 'error',
      ...eingabeArgs,
      '-an', '-sn', '-dn',
      '-vf', filterKette(this.breite, this.abstand),
      '-fps_mode', 'passthrough',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', String(this.qualitaet),
      'pipe:1',
    ];
  }

  start() {
    if (this.kind || this.beendet || this.proxy) return;
    this.gestartet = Date.now();
    if (this.eingabe.tlsProxy) {
      this.mitProxyStarten();
      return;
    }
    this.spawnen(this.eingabe.args);
  }

  // TLS-Proxy starten, dann ffmpeg auf 127.0.0.1:<port> ansetzen
  async mitProxyStarten() {
    const proxy = new TlsProxy({ ...this.eingabe.tlsProxy, ...this.proxyOptionen });
    this.proxy = proxy;
    proxy.on('fehler', (e) => { this.proxyFehler = e; });
    let port;
    try {
      port = await proxy.starten();
    } catch (e) {
      if (!this.beendet && !this.gestoppt) {
        this.fehler(new Error(t('Camera proxy cannot start: {fehler}', { fehler: e.message })), 'PROXY');
      }
      this.abschliessen();
      return;
    }
    if (this.beendet || this.gestoppt) { // während des Starts gestoppt
      this.abschliessen();
      return;
    }
    const { args, geheimnisse } = this.eingabe.argsFuer(port);
    this.geheimnisse.push(...(geheimnisse || []));
    this.spawnen(args);
  }

  spawnen(eingabeArgs) {
    let kind;
    try {
      // ohne die Umgebung von HEX-FARM (dort stehen u. U. Schlüssel und Codes aus der .env) – ffmpeg braucht nur PATH
      kind = spawn(this.ffmpeg, this.argumente(eingabeArgs), {
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', LC_ALL: 'C' },
      });
    } catch (e) {
      this.fehler(new Error(t('ffmpeg cannot start: {fehler}', { fehler: maskieren(e.message, this.geheimnisse) })), e.code);
      this.abschliessen();
      return;
    }
    this.kind = kind;

    kind.stdout.on('data', (chunk) => {
      if (this.gestoppt) return;
      for (const bild of this.trenner.schreiben(chunk)) {
        const jetzt = Date.now();
        this.letzterEmpfang = jetzt;
        // Bildrate nach Wanduhr absichern (falls ffmpeg doch schneller liefert)
        if (this.bilder > 0 && this.mindestAbstandMs > 0 && jetzt - this.letztesBild < this.mindestAbstandMs) {
          this.verworfen += 1;
          continue;
        }
        this.bilder += 1;
        this.letztesBild = jetzt;
        this.emit('bild', bild);
      }
    });
    kind.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-STDERR_MAX);
    });
    kind.on('error', (e) => {
      // ENOENT = ffmpeg nicht installiert
      const text = e.code === 'ENOENT' ? t('ffmpeg not found ({pfad})', { pfad: this.ffmpeg }) : t('ffmpeg error: {fehler}', { fehler: e.message });
      this.fehler(new Error(maskieren(text, this.geheimnisse)), e.code);
      this.abschliessen();
    });
    kind.on('close', (code, signal) => {
      if (!this.gestoppt && !this.fehlerGemeldet) {
        // Fehler des Proxys (Drucker nicht erreichbar …) sagen mehr als ffmpegs „End of file"
        const letzte = this.proxyFehler ? this.proxyFehler.message : this.letzteStderrZeile();
        const grund = signal ? `Signal ${signal}` : `Code ${code}`;
        if (code !== 0 || this.bilder === 0) {
          this.fehler(new Error(`${t('ffmpeg stopped ({grund})', { grund })}${letzte ? `: ${letzte}` : ''}`), 'BEENDET');
        }
      }
      this.abschliessen();
    });
    this.waechterStarten();
  }

  // Wächter: erstes Bild und danach Stille überwachen
  waechterStarten() {
    if (this.waechter) return;
    this.waechter = setInterval(() => {
      const jetzt = Date.now();
      const zuLangsam = this.bilder === 0
        ? jetzt - this.gestartet > this.ersteBildMs
        : jetzt - Math.max(this.letztesBild, this.letzterEmpfang) > this.stilleMs;
      if (zuLangsam && !this.gestoppt) {
        this.fehler(new Error(this.bilder === 0 ? t('No camera image (timeout)') : t('The camera no longer delivers images')), 'ZEIT');
        this.beenden();
      }
    }, 1000);
    if (this.waechter.unref) this.waechter.unref();
  }

  letzteStderrZeile() {
    const zeilen = maskieren(this.stderr, this.geheimnisse).split(/\r?\n/).map((z) => z.trim()).filter(Boolean);
    return (zeilen[zeilen.length - 1] || '').slice(0, 300);
  }

  fehler(err, code) {
    if (this.fehlerGemeldet) return;
    err.code = code;
    err.message = maskieren(err.message, this.geheimnisse);
    this.fehlerGemeldet = err;
    this.emit('fehler', err);
  }

  // Prozess beenden (SIGTERM, nach 2 s SIGKILL)
  beenden() {
    const kind = this.kind;
    if (!kind || kind.exitCode !== null || kind.signalCode !== null) return;
    try { kind.kill('SIGTERM'); } catch (e) { /* schon weg */ }
    this.killTimer = setTimeout(() => {
      if (kind.exitCode === null && kind.signalCode === null) {
        try { kind.kill('SIGKILL'); } catch (e) { /* schon weg */ }
      }
    }, 2000);
    if (this.killTimer.unref) this.killTimer.unref();
  }

  stop() {
    this.gestoppt = true;
    if (!this.kind) {
      this.abschliessen();
      return;
    }
    this.beenden();
  }

  abschliessen() {
    if (this.waechter) { clearInterval(this.waechter); this.waechter = null; }
    if (this.beendet) return;
    this.beendet = true;
    if (this.proxy) this.proxy.stoppen().catch(() => {});
    this.trenner.zuruecksetzen();
    // Kill-Timer erst löschen, wenn der Prozess wirklich weg ist
    const kind = this.kind;
    if (this.killTimer && (!kind || kind.exitCode !== null || kind.signalCode !== null)) clearTimeout(this.killTimer);
    this.emit('ende', this.gestoppt ? null : this.fehlerGemeldet);
  }

  // läuft der Prozess noch? (für Tests / Status)
  laeuft() {
    return !!this.kind && this.kind.exitCode === null && this.kind.signalCode === null;
  }
}

// Kurzprüfung, ob ffmpeg vorhanden ist (für Tests und Sim)
function ffmpegVorhanden(ffmpeg = 'ffmpeg') {
  const { spawnSync } = require('child_process');
  try {
    const r = spawnSync(ffmpeg, ['-hide_banner', '-version'], { stdio: 'ignore', timeout: 5000 });
    return r.status === 0;
  } catch (e) {
    return false;
  }
}

module.exports = {
  QuelleFfmpeg, rtspsEingabe, urlEingabe, lavfiEingabe, urlErlaubt, maskieren, ffmpegVorhanden, filterKette,
};
