// ============================================================
//  Kamera-Dienst: ein Relay je Drucker, Parallel-Limit, Quellenwahl.
//  ctx.dienste.kamera – API:
//    relayFuer(id)        → Relay (wirft KameraFehler 404/503)
//    bild(id)             → Promise<Buffer|null>  (Standbild, ≤ 15 s alt)
//    live(id, req, res)   → MJPEG-Strom an res (wirft KameraFehler vor dem Kopf)
//    freigeben(id)        → Verbindung sofort beenden, 60 s Sperre
//    hinweis(id)          → kurzer Text, warum kein Bild da ist
//    grund(id)            → wie hinweis, startet aber nichts (für die Druckerseite)
//    status()             → { max, aktiv, max6000, aktiv6000, relays: [...] } für Einstellungen
//    stop()
//
//  Quelle je Drucker: SIM_ALLE → sim; sonst drucker.kamera:
//    rtsps (host + Code) · bambu6000 (host + Code) · url (kamera_url) · sim · keine (404)
//  Der Zugangscode kommt nur aus config.codeFuer(id) und wird nie geloggt.
//
//  Zwei Töpfe mit eigener Grenze: ffmpeg-Quellen (rtsps, url, sim) teilen sich
//  KAMERA_MAX_PARALLEL, Port-6000-Kameras (bambu6000, kein ffmpeg, wenig Last)
//  KAMERA_MAX_6000. Eine Standbild-Anfrage verdrängt nur Kameras, die seit
//  genutztMs niemand mehr angefragt hat – sonst würden sich mehrere Ansichten
//  (oder ein Neustart im Hintergrund) im 10-s-Takt gegenseitig abschießen.
//  Eine Live-Ansicht darf weiterhin jede Kamera ohne Live-Zuschauer verdrängen.
//  Drucker-Kameras (rtsps, bambu6000) starten nicht, solange der Drucker offline ist.
//
//  rtsps (P2S): ein fester Modus (config.KAMERA_RTSPS_MODUS, Vorgabe 'live'),
//  kein Umschalten Standbild↔Live und eine längere Lease (120 s) – jede
//  Neuverbindung macht den RTSP-Server des P2S instabil. ffmpeg liest über
//  den TLS-1.2-Proxy (tlsProxy.js).
// ============================================================
const { Relay, KameraFehler, MJPEG_KOEPFE } = require('./relay');
const { QuelleFfmpeg, rtspsEingabe, urlEingabe, urlErlaubt } = require('./quelleFfmpeg');
const { QuelleBambu6000 } = require('./quelleBambu6000');
const { QuelleSim } = require('./quelleSim');
const { t } = require('../sprache');

const ARTEN = ['rtsps', 'bambu6000', 'url', 'sim'];
const DRUCKER_KAMERAS = ['rtsps', 'bambu6000']; // im Drucker eingebaut – ohne Drucker kein Bild
const WARTEN_ERSTES_BILD_MS = 6000;
const RTSPS_LEASE_MS = 120000;
const RTSPS_MODI = ['live', 'standbild'];
const ABWEISUNG_MERKEN_MS = 60000; // so lange nennt grund() eine Abweisung an der Grenze
const OFFLINE_TEXT = t('Printer offline – camera not available');

// Topf einer Kamera-Art: 'port6000' (bambu6000) oder 'ffmpeg' (alles andere)
const topfVon = (art) => (art === 'bambu6000' ? 'port6000' : 'ffmpeg');

class KameraDienst {
  // optionen (für Tests): quelleFabrik(drucker, modus, art) → Quelle, relayOptionen, uhr
  constructor(ctx, optionen = {}) {
    this.ctx = ctx;
    this.config = ctx.config || {};
    this.log = ctx.log || console;
    this.optionen = optionen;
    this.max = Math.max(1, parseInt(this.config.KAMERA_MAX_PARALLEL, 10) || 4);
    this.max6000 = Math.max(1, parseInt(this.config.KAMERA_MAX_6000, 10) || 4);
    this.uhr = optionen.uhr || Date.now;
    this.relays = new Map(); // id → Relay
    this.gestoppt = false;
  }

  maxFuer(topf) {
    return topf === 'port6000' ? this.max6000 : this.max;
  }

  // Drucker meldet sich gerade nicht (Live-Daten offline) – nur für eingebaute Kameras von Belang
  offline(id, art) {
    if (!DRUCKER_KAMERAS.includes(art)) return false;
    const z = this.ctx.manager && this.ctx.manager.zustaende && this.ctx.manager.zustaende.get(id);
    return Boolean(z && z.online === false);
  }

  // Abweisung an der Grenze merken (für grund() und die Tabelle in den Einstellungen)
  abgewiesen(relay, e) {
    if (e && e.status === 503 && /^(Zu viele Kameras|Kamera belegt)/.test(e.message)) {
      relay.abweisung = { text: e.message, zeit: this.uhr() };
    }
  }

  // Druckerzeile nur aus der bekannten Liste (nie Pfade/URLs aus Roh-Eingaben)
  drucker(id) {
    const m = this.ctx.manager && this.ctx.manager.drucker;
    if (!m || typeof id !== 'string' || !m.has(id)) return null;
    return m.get(id);
  }

  art(d) {
    if (!d || !d.kamera || d.kamera === 'keine' || !ARTEN.includes(d.kamera)) return null;
    return this.config.SIM_ALLE ? 'sim' : d.kamera;
  }

  code(id) {
    return typeof this.config.codeFuer === 'function' ? this.config.codeFuer(id) : '';
  }

  // Zertifikat des Druckers prüfen, bevor der Code gesendet wird (src/drucker/tlsPin.js); ohne Speicher: keine Prüfung
  pinPruefer(id, dienst) {
    return typeof this.config.tlsPruefen === 'function' ? (cert) => this.config.tlsPruefen(id, dienst, cert) : null;
  }

  // null = in Ordnung, sonst Grund (ohne Geheimnisse)
  konfigFehler(d, art) {
    // eingebaute Bambu-Kamera an einem anderen Drucker (z. B. alte Formular-Vorgabe „rtsps" bei einem Ender)
    if (DRUCKER_KAMERAS.includes(art) && d.adapter && d.adapter !== 'bambu') {
      return t('Camera not set up: “{art}” only exists on Bambu printers – choose “{keine}” in the settings', { art, keine: t('none') });
    }
    if (art === 'rtsps' || art === 'bambu6000') {
      if (!d.host) return t('Camera not set up: address (host) missing');
      if (!this.code(d.id)) return t('Camera not set up: access code missing ({name})', { name: this.config.envName ? this.config.envName(d.id, 'CODE') : 'PRINTER_<ID>_CODE' });
    }
    if (art === 'url' && !urlErlaubt(d.kamera_url)) return t('Camera not set up: kamera_url missing or invalid');
    return null;
  }

  quelleErzeugen(d, art, modus) {
    if (this.optionen.quelleFabrik) return this.optionen.quelleFabrik(d, modus, art);
    const ffmpeg = this.config.FFMPEG || 'ffmpeg';
    const log = this.log;
    switch (art) {
      case 'sim':
        return new QuelleSim({ ffmpeg, name: d.name, log });
      case 'rtsps':
        return new QuelleFfmpeg({
          ffmpeg, eingabe: rtspsEingabe({ host: d.host, code: this.code(d.id), modus, pruefen: this.pinPruefer(d.id, 'rtsps') }), log, name: d.id,
        });
      case 'bambu6000':
        return new QuelleBambu6000({ host: d.host, code: this.code(d.id), log, pruefen: this.pinPruefer(d.id, 'kamera6000') });
      case 'url':
        return new QuelleFfmpeg({ ffmpeg, eingabe: urlEingabe({ url: d.kamera_url, modus }), log, name: d.id });
      default:
        throw new KameraFehler('Keine Kamera', 404);
    }
  }

  // Relay für einen Drucker (angelegt bei Bedarf). Wirft KameraFehler.
  relayFuer(id) {
    if (this.gestoppt) throw new KameraFehler(t('Camera service stopped'), 503);
    const d = this.drucker(id);
    if (!d) throw new KameraFehler(t('Unknown printer'), 404);
    const art = this.art(d);
    if (!art) throw new KameraFehler('Keine Kamera eingerichtet', 404);
    const grund = this.konfigFehler(d, art);
    if (grund) throw new KameraFehler(grund, 503);

    // Einstellungen geändert (Art, Adresse, URL)? → altes Relay beenden
    const signatur = JSON.stringify([art, d.host || '', d.kamera_url || '']);
    let relay = this.relays.get(id);
    if (relay && relay.signatur !== signatur) {
      relay.stop();
      this.relays.delete(id);
      relay = null;
    }
    if (!relay) {
      const istUrlRtsp = art === 'url' && /^rtsps?:/i.test(String(d.kamera_url || ''));
      const bambuRtsps = art === 'rtsps';
      relay = new Relay({
        id,
        fabrik: (modus) => {
          const aktuell = this.drucker(id) || d;
          return this.quelleErzeugen(aktuell, art, modus);
        },
        modusWechsel: this.optionen.modusWechsel != null ? this.optionen.modusWechsel : istUrlRtsp,
        festerModus: bambuRtsps ? this.rtspsModus() : null,
        platz: (r) => this.platz(r),
        log: this.log,
        optionen: { ...(bambuRtsps ? { leaseMs: RTSPS_LEASE_MS } : {}), ...(this.optionen.relayOptionen || {}) },
        uhr: this.uhr,
      });
      relay.signatur = signatur;
      relay.art = art;
      relay.topf = topfVon(art);
      relay.abweisung = null;
      this.relays.set(id, relay);
    }
    return relay;
  }

  // fester Modus der P2S-Kamera ('live' = alle Bilder dekodieren, 2/s;
  // 'standbild' = nur Schlüsselbilder, weniger CPU – Abstand vor Ort messen)
  rtspsModus() {
    const m = String(this.config.KAMERA_RTSPS_MODUS || '').trim().toLowerCase();
    return RTSPS_MODI.includes(m) ? m : 'live';
  }

  // Grenze je Topf: bei Bedarf das am längsten unbenutzte Relay ohne Live-Zuschauer beenden.
  // Für eine Standbild-Anfrage (oder einen Neustart im Hintergrund) weicht nur ein Relay,
  // das gerade niemand anfragt; für eine Live-Ansicht jedes ohne Live-Zuschauer.
  platz(relay) {
    // gilt für jeden Start, auch für Neustarts nach einem Quellfehler: nicht zu einem ausgeschalteten Drucker verbinden
    if (this.offline(relay.id, relay.art)) throw new KameraFehler(OFFLINE_TEXT, 503);
    const topf = relay.topf || 'ffmpeg';
    const max = this.maxFuer(topf);
    const aktive = [...this.relays.values()].filter((r) => r !== relay && (r.topf || 'ffmpeg') === topf && r.laeuft());
    if (aktive.length < max) return true;
    const zuViel = aktive.length - max + 1;
    const fuerLive = relay.abonnenten.size > 0;
    const kandidaten = aktive.filter((r) => r.verdraengbar() && (fuerLive || !r.inBenutzung()))
      .sort((a, b) => a.zuletztBenutzt - b.zuletztBenutzt);
    if (kandidaten.length < zuViel) {
      throw new KameraFehler(fuerLive
        ? t('Too many cameras at once (at most {max}) – please close a live view', { max })
        : t('Camera busy – at most {max} at once, another one is being watched', { max }), 503);
    }
    for (const r of kandidaten.slice(0, zuViel)) {
      if (this.log && this.log.log) this.log.log(`[camera] ${r.id} ended (limit ${max}, needed for ${relay.id})`);
      r.verdraengen();
    }
    return true;
  }

  // Standbild: frisches Bild aus dem Speicher, sonst bis zu 6 s auf das erste warten
  async bild(id) {
    const relay = this.relayFuer(id);
    if (relay.gesperrt) return null;
    const frisch = relay.frischesBild();
    if (!relay.laeuft() && this.offline(id, relay.art)) {
      if (frisch) return frisch;
      throw new KameraFehler(OFFLINE_TEXT, 503);
    }
    // Grenze erreicht und Bild noch frisch → aus dem Speicher, ohne eine andere Kamera zu verdrängen
    if (frisch && !relay.laeuft() && this.aktivAnzahl(relay.topf) >= this.maxFuer(relay.topf)) return frisch;
    try {
      relay.anfordern();
    } catch (e) {
      this.abgewiesen(relay, e);
      if (frisch) return frisch;
      throw e;
    }
    if (relay.laeuft()) relay.abweisung = null; // hat jetzt Platz – alte Abweisung gilt nicht mehr
    if (frisch) return frisch;
    return relay.naechstesBild(this.optionen.wartenMs || WARTEN_ERSTES_BILD_MS);
  }

  // laufende Relays, ohne topf alle
  aktivAnzahl(topf = null) {
    let n = 0;
    for (const r of this.relays.values()) if (r.laeuft() && (!topf || (r.topf || 'ffmpeg') === topf)) n += 1;
    return n;
  }

  // Warum gerade kein Bild? (kurz, ohne Geheimnisse)
  hinweis(id) {
    const relay = this.relays.get(id);
    if (!relay) return t('No camera image');
    if (relay.gesperrt) return t('Camera released – available again in {n} s', { n: relay.sperreRestS() });
    if (relay.letzterFehler) return t('No camera image: {fehler}', { fehler: relay.letzterFehler });
    return t('No camera image (no connection yet)');
  }

  // Warum gerade kein Bild? Wie hinweis(), aber auch für Konfigurations- und Offline-Fälle
  // und für Abweisungen an der Grenze. Startet nichts und verlängert keine Lease.
  grund(id) {
    const d = this.drucker(id);
    if (!d) return t('Unknown printer');
    const art = this.art(d);
    if (!art) return 'Keine Kamera eingerichtet';
    const konfig = this.konfigFehler(d, art);
    if (konfig) return konfig;
    const relay = this.relays.get(id);
    if (relay && relay.gesperrt) return this.hinweis(id);
    if (!(relay && relay.laeuft()) && this.offline(id, art)) return OFFLINE_TEXT;
    if (relay && relay.abweisung && this.uhr() - relay.abweisung.zeit < ABWEISUNG_MERKEN_MS) return relay.abweisung.text;
    return this.hinweis(id);
  }

  // MJPEG-Strom. Wirft KameraFehler, solange noch nichts gesendet wurde.
  live(id, req, res) {
    const relay = this.relayFuer(id);
    if (!relay.laeuft() && this.offline(id, relay.art)) throw new KameraFehler(OFFLINE_TEXT, 503);
    let abmelden;
    try {
      abmelden = relay.abonnieren(res, () => {
        res.writeHead(200, MJPEG_KOEPFE);
        if (res.socket && res.socket.setNoDelay) res.socket.setNoDelay(true);
      });
    } catch (e) {
      this.abgewiesen(relay, e);
      throw e;
    }
    relay.abweisung = null;
    if (req && typeof req.once === 'function') req.once('close', abmelden);
    return abmelden;
  }

  freigeben(id) {
    const relay = this.relayFuer(id);
    relay.freigeben();
    if (this.log && this.log.log) this.log.log(`[kamera] ${id} freigegeben`);
    return true;
  }

  status() {
    const jetzt = this.uhr();
    const relays = [...this.relays.values()].map((r) => {
      const ab = r.abweisung && jetzt - r.abweisung.zeit < ABWEISUNG_MERKEN_MS ? r.abweisung : null;
      return { ...r.status(), topf: r.topf || 'ffmpeg', abweisung: ab ? ab.text : null, abweisungZeit: ab ? ab.zeit : null };
    });
    return {
      max: this.max, aktiv: this.aktivAnzahl('ffmpeg'), max6000: this.max6000, aktiv6000: this.aktivAnzahl('port6000'), relays,
    };
  }

  stop() {
    this.gestoppt = true;
    for (const r of this.relays.values()) r.stop();
  }
}

function erstellen(ctx, optionen = {}) {
  return new KameraDienst(ctx, optionen);
}

module.exports = { erstellen, KameraDienst, KameraFehler };
