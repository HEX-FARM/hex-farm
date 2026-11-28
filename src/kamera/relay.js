// ============================================================
//  Kamera-Relay: genau EINE Verbindung je Drucker, verteilt an viele.
//  (Viele Bambu-Drucker erlauben nur eine Kameraverbindung; solange wir
//  sie halten, zeigt Bambu Studio evtl. kein Live-Bild.)
//
//  - Lease: jede Standbild-Anfrage verlängert um 45 s; ein MJPEG-Abonnent
//    hält das Relay, solange er verbunden ist.
//  - Quelle startet erst bei Bedarf und stoppt, wenn kein Abonnent mehr da
//    und die Lease abgelaufen ist (Prüfung alle 5 s).
//  - Modi (nur wo die Quelle es kann, z. B. RTSPS über ffmpeg):
//      'standbild' = nur Schlüsselbilder dekodieren (wenig CPU),
//      'live'      = alle Bilder, 2/s.
//    Ein Live-Abonnent schaltet sofort auf 'live'; 15 s nach dem letzten
//    Live-Abonnenten geht es zurück auf 'standbild'.
//    festerModus (z. B. P2S): immer genau dieser Modus, nie umschalten –
//    jede Neuverbindung macht den RTSP-Server des P2S instabil.
//  - Quellfehler: Neuverbindung mit Backoff 5 s → 60 s (zurück auf 5 s,
//    sobald wieder ein Bild kommt).
//  - freigeben(): Verbindung sofort beenden, 60 s keine Neustarts.
//  - Langsame Clients: liefert res.write() false, bekommt dieser Client
//    bis 'drain' keine Bilder (nichts wird unbegrenzt gepuffert). Wer
//    60 s blockiert, wird getrennt.
//
//  Ereignisse: 'bild' (Buffer), 'quelleEnde' (Error|null), 'angehalten', 'status'
// ============================================================
const { EventEmitter } = require('events');
const { t } = require('../sprache');

const GRENZE = 'hexfarmbild';
const CRLF = Buffer.from('\r\n');

const MJPEG_KOEPFE = {
  'Content-Type': `multipart/x-mixed-replace; boundary=${GRENZE}`,
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
  Connection: 'close',
  'X-Accel-Buffering': 'no',
};

const VORGABEN = {
  leaseMs: 45000,
  pruefMs: 5000,
  backoffMinMs: 5000,
  backoffMaxMs: 60000,
  sperreMs: 60000,
  abwaertsMs: 15000, // so lange nach dem letzten Live-Abonnenten zurück auf 'standbild'
  blockiertMaxMs: 60000,
  mindestLaufMs: 10000, // so lange darf eine frisch gestartete Quelle ohne Bild nicht verdrängt werden
  genutztMs: 25000, // so lange nach der letzten Anfrage gilt eine Kamera als angesehen (Übersicht fragt alle 10 s)
  frischMs: 15000,
  stabilMs: 60000, // erst nach so langem stabilem Lauf den Backoff zurücksetzen
};

class KameraFehler extends Error {
  constructor(meldung, status = 503) {
    super(meldung);
    this.name = 'KameraFehler';
    this.status = status;
  }
}

class Relay extends EventEmitter {
  // fabrik(modus) → Quelle (EventEmitter mit start/stop, Ereignisse bild/fehler/ende)
  // platz(relay) → true oder wirft KameraFehler (Parallel-Limit)
  constructor({
    id, fabrik, modusWechsel = false, festerModus = null, platz = () => true, log = null, optionen = {}, uhr = Date.now,
  }) {
    super();
    this.id = id;
    this.fabrik = fabrik;
    this.festerModus = festerModus;
    this.modusWechsel = festerModus ? false : modusWechsel;
    this.platz = platz;
    this.log = log;
    this.o = { ...VORGABEN, ...optionen };
    this.uhr = uhr;

    this.abonnenten = new Set();
    this.leaseBis = 0;
    this.gesperrtBis = 0;
    this.zuletztBenutzt = 0;
    this.liveLeerSeit = 0;

    this.quelle = null;
    this.modus = null;
    this.seit = null;
    this.stoppend = null; // Quelle, die gerade beendet wird
    this.startNachStopp = null; // Modus, der nach dem Beenden gestartet wird
    this.neustartTimer = null;
    this.backoff = this.o.backoffMinMs;
    this.pruefTimer = null;
    this.gestoppt = false;

    this.letztesBild = null;
    this.bildZeit = 0;
    this.bilderSeitStart = 0;
    this.starts = 0;
    this.letzterFehler = null;
    this.fehlerZeit = 0;
    this.warten = null; // gemeinsames Promise für naechstesBild()
  }

  get gesperrt() {
    return this.uhr() < this.gesperrtBis;
  }

  gewuenscht() {
    return !this.gestoppt && (this.abonnenten.size > 0 || this.uhr() < this.leaseBis);
  }

  laeuft() {
    return !!this.quelle;
  }

  // darf für ein anderes Relay beendet werden?
  verdraengbar() {
    if (!this.quelle || this.abonnenten.size > 0) return false;
    return this.bilderSeitStart > 0 || this.uhr() - this.seit >= this.o.mindestLaufMs;
  }

  // fragt gerade jemand nach (Standbild oder Live in den letzten genutztMs)?
  inBenutzung() {
    return this.abonnenten.size > 0 || this.uhr() - this.zuletztBenutzt < this.o.genutztMs;
  }

  // ---- Anfragen ----

  // Standbild-Anfrage: Lease verlängern, Quelle bei Bedarf starten (wirft KameraFehler)
  anfordern() {
    if (this.gesperrt) return false;
    const jetzt = this.uhr();
    this.zuletztBenutzt = jetzt;
    this.leaseBis = Math.max(this.leaseBis, jetzt + this.o.leaseMs);
    this.sicherstellen(this.abonnenten.size ? 'live' : 'standbild');
    return true;
  }

  frischesBild(maxAlterMs = this.o.frischMs) {
    return this.letztesBild && this.uhr() - this.bildZeit < maxAlterMs ? this.letztesBild : null;
  }

  // nächstes Bild abwarten (null bei Zeitüberschreitung, Quellfehler oder Stopp)
  naechstesBild(ms = 6000) {
    if (this.warten) return this.warten;
    this.warten = new Promise((fertig) => {
      const ende = (b) => {
        clearTimeout(timer);
        this.off('bild', ende);
        this.off('quelleEnde', ohne);
        this.off('angehalten', ohne);
        this.warten = null;
        fertig(b || null);
      };
      const ohne = () => ende(null);
      const timer = setTimeout(ohne, ms);
      this.on('bild', ende);
      this.on('quelleEnde', ohne);
      this.on('angehalten', ohne);
    });
    return this.warten;
  }

  // MJPEG-Abonnent (res: http.ServerResponse o. ä.). kopf() wird aufgerufen,
  // nachdem alle Prüfungen bestanden sind und bevor das erste Bild geht.
  abonnieren(res, kopf = null) {
    if (this.gesperrt) throw new KameraFehler(t('The camera is released – available again in {n} s', { n: this.sperreRestS() }), 503);
    const jetzt = this.uhr();
    this.zuletztBenutzt = jetzt;
    // zuerst eintragen (zählt als „gewünscht" beim Moduswechsel), aber erst nach kopf() beliefern
    const a = { res, bereit: false, blockiert: false, blockiertSeit: 0, gesendet: 0, verworfen: 0, seit: jetzt };
    this.abonnenten.add(a);
    try {
      this.sicherstellen('live', { neuerZuschauer: true }); // wirft bei Limit – dann kein Abonnement
    } catch (e) {
      this.abonnenten.delete(a);
      throw e;
    }
    if (kopf) kopf();
    a.bereit = true;
    const weg = () => this.abmelden(a);
    if (typeof res.once === 'function') {
      res.once('close', weg);
      res.once('error', weg);
    }
    const frisch = this.frischesBild();
    if (frisch) this.senden(a, this.teil(frisch));
    this.emit('status');
    return weg;
  }

  abmelden(a) {
    if (!this.abonnenten.delete(a)) return;
    if (this.abonnenten.size === 0) this.liveLeerSeit = this.uhr();
    this.emit('status');
  }

  // Verbindung sofort beenden und 60 s keine Neustarts
  freigeben() {
    this.gesperrtBis = this.uhr() + this.o.sperreMs;
    this.leaseBis = 0;
    this.alleAbonnentenBeenden();
    this.anhalten();
    this.letzterFehler = null;
    this.emit('status');
  }

  // vom Dienst: Platz für ein anderes Relay machen (ohne Sperre)
  verdraengen() {
    this.leaseBis = 0;
    this.anhalten();
    this.emit('status');
  }

  // endgültig (Dienst wird beendet)
  stop() {
    this.gestoppt = true;
    this.alleAbonnentenBeenden();
    this.anhalten();
  }

  // ---- Quelle ----

  // neuerZuschauer: Aufruf aus abonnieren() für einen neuen Live-Zuschauer. Nur dann wird während
  // des Beendens der Platz geprüft und ein geplanter Neustart (Backoff) sofort versucht – Standbild-
  // Anfragen bei schon verbundenen Zuschauern dürfen den Backoff nicht aushebeln (P2S-RTSP-Server).
  sicherstellen(modus, { neuerZuschauer = false } = {}) {
    this.pruefenPlanen();
    if (this.quelle) {
      if (this.modusWechsel && modus === 'live' && this.modus !== 'live') {
        this.startNachStopp = 'live';
        this.quelleAnhalten();
      }
      return;
    }
    if (this.stoppend) {
      // Live nur annehmen, wenn nach dem Beenden Platz ist (wirft sonst) – sonst bliebe der Zuschauer schwarz
      if (neuerZuschauer) this.platz(this);
      this.startNachStopp = modus === 'live' || this.startNachStopp === 'live' ? 'live' : modus;
      return;
    }
    if (this.neustartTimer) {
      if (!neuerZuschauer) return; // Wiederverbindung ist schon geplant
      // ein neuer Live-Zuschauer wartet nicht auf den Backoff: jetzt versuchen, bei vollem Topf ablehnen
      clearTimeout(this.neustartTimer);
      this.neustartTimer = null;
    }
    this.starten(modus);
  }

  starten(gewuenschterModus) {
    if (this.gestoppt) return;
    const modus = this.festerModus || gewuenschterModus;
    this.platz(this); // wirft KameraFehler, wenn kein Platz
    const q = this.fabrik(modus);
    this.quelle = q;
    this.modus = modus;
    this.seit = this.uhr();
    this.bilderSeitStart = 0;
    this.starts += 1;
    q.on('bild', (b) => {
      if (this.quelle === q) this.bildEmpfangen(b);
    });
    q.on('fehler', (e) => {
      if (this.quelle !== q) return;
      this.letzterFehler = (e && e.message) || t('Error');
      this.fehlerZeit = this.uhr();
      if (this.log && this.log.warn) this.log.warn(`[camera ${this.id}] ${this.letzterFehler}`);
    });
    q.on('ende', (e) => {
      if (this.stoppend === q) {
        this.stoppend = null;
        const m = this.startNachStopp;
        this.startNachStopp = null;
        if (m && this.gewuenscht() && !this.gesperrt && !this.quelle) this.startenOderPlanen(m);
        return;
      }
      if (this.quelle === q) this.quelleBeendet(e);
    });
    this.emit('status');
    q.start();
  }

  startenOderPlanen(modus) {
    try {
      this.starten(modus);
    } catch (e) {
      this.letzterFehler = e.message;
      this.fehlerZeit = this.uhr();
      this.neustartPlanen();
    }
  }

  // laufende Quelle beenden; 'ende' kommt ggf. asynchron
  quelleAnhalten() {
    const q = this.quelle;
    if (!q) return;
    this.quelle = null;
    this.modus = null;
    this.seit = null;
    this.stoppend = q;
    q.stop();
  }

  quelleBeendet(err) {
    this.quelle = null;
    this.modus = null;
    this.seit = null;
    this.emit('quelleEnde', err || null);
    if (!this.gewuenscht() || this.gesperrt) {
      this.anhalten();
      return;
    }
    this.neustartPlanen();
  }

  neustartPlanen() {
    if (this.neustartTimer || this.gestoppt) return;
    const warte = this.backoff;
    this.backoff = Math.min(this.backoff * 2, this.o.backoffMaxMs);
    this.neustartTimer = setTimeout(() => {
      this.neustartTimer = null;
      if (!this.gewuenscht() || this.gesperrt || this.quelle || this.stoppend) return;
      this.startenOderPlanen(this.abonnenten.size ? 'live' : 'standbild');
    }, warte);
    if (this.neustartTimer.unref) this.neustartTimer.unref();
    this.emit('status');
  }

  // alles aus: Quelle, Neustart, Prüf-Timer
  anhalten() {
    this.startNachStopp = null;
    if (this.neustartTimer) { clearTimeout(this.neustartTimer); this.neustartTimer = null; }
    this.quelleAnhalten();
    this.backoff = this.o.backoffMinMs;
    if (this.pruefTimer) { clearInterval(this.pruefTimer); this.pruefTimer = null; }
    this.emit('angehalten');
    this.emit('status');
  }

  pruefenPlanen() {
    if (this.pruefTimer || this.gestoppt) return;
    this.pruefTimer = setInterval(() => this.pruefen(), this.o.pruefMs);
    if (this.pruefTimer.unref) this.pruefTimer.unref();
  }

  pruefen() {
    const jetzt = this.uhr();
    for (const a of [...this.abonnenten]) {
      if (a.blockiert && jetzt - a.blockiertSeit > this.o.blockiertMaxMs) {
        this.abmelden(a);
        try { a.res.destroy(); } catch (e) { /* schon zu */ }
      }
    }
    if (!this.gewuenscht()) {
      this.anhalten();
      return;
    }
    if (this.modusWechsel && this.quelle && this.modus === 'live' && this.abonnenten.size === 0
      && jetzt - this.liveLeerSeit >= this.o.abwaertsMs) {
      this.startNachStopp = 'standbild';
      this.quelleAnhalten();
    }
  }

  // ---- Bilder verteilen ----

  bildEmpfangen(bild) {
    this.letztesBild = bild;
    this.bildZeit = this.uhr();
    this.bilderSeitStart += 1;
    // Backoff erst nach stabilem Lauf zurücksetzen – ein Stream, der nach jedem Bild
    // abbricht, soll nicht alle 5 s neu verbinden (das verträgt der P2S-RTSP-Server nicht)
    if (this.seit != null && this.uhr() - this.seit >= this.o.stabilMs) this.backoff = this.o.backoffMinMs;
    if (this.abonnenten.size) {
      const teil = this.teil(bild);
      for (const a of this.abonnenten) this.senden(a, teil);
    }
    this.emit('bild', bild);
  }

  teil(bild) {
    return Buffer.concat([
      Buffer.from(`--${GRENZE}\r\nContent-Type: image/jpeg\r\nContent-Length: ${bild.length}\r\n\r\n`),
      bild,
      CRLF,
    ]);
  }

  senden(a, teil) {
    if (!a.bereit) return;
    if (a.blockiert) {
      a.verworfen += 1;
      return;
    }
    let ok;
    try {
      ok = a.res.write(teil);
    } catch (e) {
      this.abmelden(a);
      return;
    }
    a.gesendet += 1;
    if (ok === false) {
      a.blockiert = true;
      a.blockiertSeit = this.uhr();
      a.res.once('drain', () => {
        a.blockiert = false;
        a.blockiertSeit = 0;
      });
    }
  }

  alleAbonnentenBeenden() {
    for (const a of [...this.abonnenten]) {
      this.abonnenten.delete(a);
      try { a.res.end(); } catch (e) { /* schon zu */ }
    }
  }

  sperreRestS() {
    return Math.max(0, Math.ceil((this.gesperrtBis - this.uhr()) / 1000));
  }

  status() {
    const jetzt = this.uhr();
    return {
      id: this.id,
      laeuft: !!this.quelle,
      modus: this.modus,
      seit: this.seit,
      abonnenten: this.abonnenten.size,
      leaseRestS: Math.max(0, Math.ceil((this.leaseBis - jetzt) / 1000)),
      gesperrt: this.gesperrt,
      sperreRestS: this.sperreRestS(),
      neustartGeplant: !!this.neustartTimer,
      bildZeit: this.bildZeit || null,
      bilderSeitStart: this.bilderSeitStart,
      starts: this.starts,
      fehler: this.letzterFehler,
      fehlerZeit: this.fehlerZeit || null,
      zuletztBenutzt: this.zuletztBenutzt || null,
    };
  }
}

module.exports = { Relay, KameraFehler, GRENZE, MJPEG_KOEPFE, VORGABEN };
