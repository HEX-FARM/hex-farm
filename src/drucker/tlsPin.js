// ============================================================
//  Zertifikat des Druckers merken und prüfen (Sicherheitsprüfung 18.11.2026)
//
//  Bambu-Drucker weisen sich mit einem selbst signierten Zertifikat aus, das
//  Node nicht gegen eine CA prüfen kann. Ohne Prüfung bekäme jedes Gerät, das
//  sich im LAN unter der Drucker-Adresse meldet, den LAN-Zugangscode (MQTT-
//  Anmeldung, Kamera-Anmeldung auf Port 6000, RTSP-Anmeldung über den Proxy).
//
//  Darum „beim ersten Mal merken" (trust on first use): Der SHA-256 des
//  Zertifikats wird je Drucker und Dienst gespeichert. Ein weiterer Dienst
//  desselben Druckers (Kamera nach Status) gilt nur mit einem schon gemerkten
//  Zertifikat – sonst steht er zum Annehmen da (Endprüfung 26.11.). Bei jeder weiteren
//  Verbindung wird er geprüft, BEVOR der Zugangscode gesendet wird.
//  Weicht er ab, geht nichts raus; die Abweichung wird gespeichert und unter
//  Einstellungen › Drucker angezeigt. Erst wenn jemand sie dort (mit Touch ID)
//  annimmt, gilt das neue Zertifikat – genau dieses, kein beliebiges nächstes.
//
//  gepinnterTlsStrom(): TLS-Verbindung als Duplex-Strom für mqtt.js, der alle
//  Schreibvorgänge (CONNECT mit Code) zurückhält, bis das Zertifikat geprüft ist,
//  und eingehende MQTT-Pakete über maxPaket (1 MB) ablehnt.
// ============================================================
const crypto = require('crypto');
const tls = require('tls');
const { Duplex } = require('stream');
const { t, T } = require('../sprache');

const DIENSTE = Object.freeze(['mqtt', 'kamera6000', 'rtsps']);
// englisch (Log); auf Seiten und in Hinweisen mit t() in der Sprache der Oberfläche
const DIENST_NAME = Object.freeze({ mqtt: T('Status (MQTT)'), kamera6000: T('Camera'), rtsps: T('Camera (RTSPS)') });
const CODE_ZERTIFIKAT = 'HEXFARM_ZERTIFIKAT';
const CODE_ZU_GROSS = 'HEXFARM_ZU_GROSS';
const MAX_PAKET = 1024 * 1024;

const fingerabdruck = (cert) => (cert && Buffer.isBuffer(cert.raw) && cert.raw.length
  ? crypto.createHash('sha256').update(cert.raw).digest('hex') : null);

// AB:CD:… (erste 8 Bytes) für die Anzeige
const kurz = (fp) => (fp ? fp.slice(0, 16).toUpperCase().match(/../g).join(':') : '');

function zertifikatFehler(meldung) {
  const e = new Error(meldung);
  e.code = CODE_ZERTIFIKAT;
  return e;
}

class TlsPins {
  constructor(db, { log = console, uhr = Date.now } = {}) {
    this.db = db;
    this.log = log;
    this.uhr = uhr;
    this.st = {
      get: db.prepare('SELECT * FROM drucker_tls WHERE drucker_id = ? AND dienst = ?'),
      neu: db.prepare('INSERT INTO drucker_tls (drucker_id, dienst, sha256, erstmals) VALUES (?, ?, ?, ?)'),
      // weiterer Dienst mit einem Zertifikat, das zu keinem gemerkten passt: noch keins gemerkt, nur die Abweichung
      neuOffen: db.prepare(`INSERT INTO drucker_tls (drucker_id, dienst, sha256, erstmals, abweichung, abweichung_zeit)
        VALUES (?, ?, '', ?, ?, ?)`),
      abweichung: db.prepare('UPDATE drucker_tls SET abweichung = ?, abweichung_zeit = ? WHERE drucker_id = ? AND dienst = ?'),
      abweichungWeg: db.prepare('UPDATE drucker_tls SET abweichung = NULL, abweichung_zeit = NULL WHERE drucker_id = ? AND dienst = ?'),
      alle: db.prepare('SELECT * FROM drucker_tls WHERE drucker_id = ? ORDER BY dienst'),
      // nur genau das Zertifikat, das die Seite gezeigt hat (Fingerabdruck im Formular) – kein später gesehenes
      annehmen: db.prepare(`UPDATE drucker_tls SET sha256 = abweichung, erstmals = ?, abweichung = NULL, abweichung_zeit = NULL
        WHERE drucker_id = ? AND dienst = ? AND abweichung = ?`),
      vergessen: db.prepare('DELETE FROM drucker_tls WHERE drucker_id = ?'),
    };
  }

  // → { ok: true, neu } oder { ok: false, fehler } (fehler.code = HEXFARM_ZERTIFIKAT)
  pruefen(druckerId, dienst, cert) {
    if (!DIENSTE.includes(dienst)) return { ok: false, fehler: zertifikatFehler(`unbekannter Dienst ${dienst}`) };
    const fp = fingerabdruck(cert);
    if (!fp) return { ok: false, fehler: zertifikatFehler(t('The printer shows no certificate – access code not sent')) };
    const z = this.st.get.get(druckerId, dienst);
    if (!z) {
      // Ist für einen anderen Dienst desselben Druckers schon ein Zertifikat gemerkt, muss dieser Dienst eines davon zeigen –
      // sonst bekäme ein Gerät, das sich nur für diesen Port (z. B. die Kamera) dazwischenschaltet, den Zugangscode.
      const andere = this.st.alle.all(druckerId).filter((x) => x.sha256);
      if (!andere.length || andere.some((x) => x.sha256 === fp)) {
        this.st.neu.run(druckerId, dienst, fp, this.uhr());
        this.log.log(`[${druckerId}] certificate for ${DIENST_NAME[dienst]} remembered (${kurz(fp)}).`);
        return { ok: true, neu: true };
      }
      const jetzt = this.uhr();
      this.st.neuOffen.run(druckerId, dienst, jetzt, fp, jetzt);
      this.log.warn(`[${druckerId}] certificate for ${DIENST_NAME[dienst]} (${kurz(fp)}) matches none remembered for this printer – `
        + 'access code NOT sent. Check it and accept it under Settings › Printers.');
      return { ok: false, fehler: zertifikatFehler(t('{dienst}: different certificate than for the status – access code not sent. Check and accept it under Settings › Printers.', { dienst: t(DIENST_NAME[dienst]) })) };
    }
    if (fp === z.sha256) { // Fingerabdruck eines öffentlichen Zertifikats – kein Geheimnis, einfacher Vergleich genügt
      if (z.abweichung) this.st.abweichungWeg.run(druckerId, dienst);
      return { ok: true, neu: false };
    }
    if (z.abweichung !== fp) {
      this.st.abweichung.run(fp, this.uhr(), druckerId, dienst);
      this.log.warn(`[${druckerId}] certificate for ${DIENST_NAME[dienst]} has changed (${kurz(z.sha256)} → ${kurz(fp)}) – `
        + 'access code NOT sent. Check it and accept it under Settings › Printers.');
    }
    return { ok: false, fehler: zertifikatFehler(t('The printer’s certificate has changed – access code not sent. Check and accept it under Settings › Printers.')) };
  }

  // für config.tlsPruefen: (druckerId, dienst, cert) → Ergebnis wie pruefen
  pruefer() {
    return (druckerId, dienst, cert) => this.pruefen(druckerId, dienst, cert);
  }

  // Anzeige: [{ dienst, name, kurz, erstmals, abweichung, abweichungKurz, abweichungZeit }]
  stand(druckerId) {
    return this.st.alle.all(druckerId).map((z) => ({
      dienst: z.dienst,
      name: t(DIENST_NAME[z.dienst] || z.dienst),
      kurz: kurz(z.sha256),
      erstmals: z.erstmals,
      abweichung: Boolean(z.abweichung),
      abweichungVoll: z.abweichung || null,
      abweichungKurz: kurz(z.abweichung),
      abweichungZeit: z.abweichung_zeit,
    }));
  }

  // das abweichende Zertifikat eines Dienstes übernehmen – nur, wenn es noch genau das angezeigte ist → true/false
  annehmen(druckerId, dienst, sha256) {
    if (!DIENSTE.includes(dienst) || !/^[0-9a-f]{64}$/.test(String(sha256 || ''))) return false;
    return this.st.annehmen.run(this.uhr(), druckerId, dienst, sha256).changes === 1;
  }

  vergessen(druckerId) {
    return this.st.vergessen.run(druckerId).changes;
  }
}

// MQTT-Pakete zählen: fester Kopf (1 Byte) + Restlänge (1–4 Bytes, 7 Bit je Byte) + Rest.
// Meldet Pakete über max, bevor sie gepuffert werden.
function paketWaechter(max) {
  let zustand = 'kopf'; // kopf → laenge → rest
  let laenge = 0;
  let faktor = 1;
  let laengeBytes = 0;
  let rest = 0;
  return (buf) => {
    let i = 0;
    while (i < buf.length) {
      if (zustand === 'kopf') {
        i += 1;
        zustand = 'laenge';
        laenge = 0;
        faktor = 1;
        laengeBytes = 0;
      } else if (zustand === 'laenge') {
        const b = buf[i];
        i += 1;
        laenge += (b & 0x7f) * faktor;
        faktor *= 128;
        laengeBytes += 1;
        if (laenge > max) return false;
        if (b & 0x80) {
          if (laengeBytes >= 4) return false; // ungültig
        } else if (laenge === 0) {
          zustand = 'kopf';
        } else {
          rest = laenge;
          zustand = 'rest';
        }
      } else {
        const n = Math.min(rest, buf.length - i);
        rest -= n;
        i += n;
        if (rest === 0) zustand = 'kopf';
      }
    }
    return true;
  };
}

// Duplex-Strom für mqtt.js (new MqttClient(() => strom, …)):
//   • schreibt erst, wenn pruefen(cert) ok ist – vorher geht kein Byte (also kein Code) an den Drucker
//   • Fehler VOR dem TLS-Aufbau werden wie bei mqtt.js (rejectUnauthorized:false) nur als „close" gemeldet,
//     ein abweichendes Zertifikat und zu große Pakete als Fehler mit code (→ mqtt.js 'error')
//   • ein Paket geht in EINEM Stück raus: mqtt-packet schreibt das CONNECT in ~13 Teilen (gebündelt mit cork) –
//     einzeln weitergereicht kämen 13 TLS-Records an, und A1/A2L trennen dann sofort (Farm 28.11.2026; die P2S
//     nehmen es hin). Darum writev und beim Freigeben alles Wartende zusammen, wie bei einem echten TLS-Socket.
function gepinnterTlsStrom({ host, port, tlsOptionen = {}, pruefen, maxPaket = MAX_PAKET }) {
  const sock = tls.connect({ host, port, ...tlsOptionen });
  const warten = [];
  let frei = false;
  let gesichert = false;
  const waechter = paketWaechter(maxPaket);
  const senden = (teile, cb) => {
    const buf = teile.length === 1 ? teile[0] : Buffer.concat(teile);
    if (frei) sock.write(buf, cb);
    else warten.push([buf, cb]);
  };
  const strom = new Duplex({
    write(chunk, enc, cb) {
      senden([chunk], cb);
    },
    writev(stuecke, cb) {
      senden(stuecke.map((s) => s.chunk), cb);
    },
    read() {
      if (sock.isPaused()) sock.resume();
    },
    final(cb) {
      sock.end();
      cb();
    },
    destroy(err, cb) {
      sock.destroy();
      for (const [, w] of warten.splice(0)) w(err || new Error('connection closed'));
      cb(err);
    },
  });
  sock.on('secureConnect', () => {
    gesichert = true;
    let r;
    try {
      r = typeof pruefen === 'function' ? pruefen(sock.getPeerCertificate()) : { ok: true };
    } catch (e) {
      r = { ok: false, fehler: zertifikatFehler(t('Certificate cannot be checked ({fehler})', { fehler: e.message })) };
    }
    if (!r || !r.ok) {
      strom.destroy((r && r.fehler) || zertifikatFehler(t('The printer’s certificate was rejected')));
      return;
    }
    frei = true;
    const alle = warten.splice(0);
    if (alle.length) sock.write(Buffer.concat(alle.map(([buf]) => buf)), (err) => { for (const [, cb] of alle) cb(err); });
  });
  sock.on('data', (buf) => {
    if (!waechter(buf)) {
      const e = new Error(t('Message from the printer larger than {kb} KB – connection closed', { kb: Math.round(maxPaket / 1024) }));
      e.code = CODE_ZU_GROSS;
      strom.destroy(e);
      return;
    }
    if (!strom.push(buf)) sock.pause();
  });
  sock.on('end', () => strom.push(null));
  sock.on('error', (e) => {
    if (gesichert) strom.destroy(e);
    else strom.destroy(); // wie mqtt.js bei rejectUnauthorized:false: nur schließen
  });
  sock.on('close', () => { if (!strom.destroyed) strom.destroy(); });
  return strom;
}

module.exports = {
  TlsPins, gepinnterTlsStrom, paketWaechter, fingerabdruck, kurz, zertifikatFehler,
  DIENSTE, DIENST_NAME, CODE_ZERTIFIKAT, CODE_ZU_GROSS, MAX_PAKET,
};
