// ============================================================
//  Moonraker-Adapter (Klipper) – für den gerooteten Creality Ender-5 Max.
//  Fragt alle 5 s per HTTP GET den Status ab (nur über nurLesen.js):
//    /printer/objects/query?print_stats&virtual_sdcard&extruder&heater_bed&display_status
//  und für die Job-Kennung einmal je Druck:
//    /server/history/list?limit=1&order=desc
//  Verbindungsfehler → online:false, Neuversuch mit Backoff 5 s → 60 s.
// ============================================================
const { EventEmitter } = require('events');
const { leererZustand, nichtEingerichtetText } = require('../normalform');
const { t, englisch } = require('../../sprache');
const { moonrakerGet } = require('../nurLesen');

const STATUS_PFAD = '/printer/objects/query?print_stats&virtual_sdcard&extruder&heater_bed&display_status';
const HISTORIE_PFAD = '/server/history/list?limit=1&order=desc';

const STATUS_AUS_KLIPPER = Object.freeze({
  printing: 'druckt',
  paused: 'pause',
  complete: 'fertig',
  error: 'fehler',
  standby: 'bereit',
  cancelled: 'bereit',
});
// nur eigene Einträge: state "constructor" oder "__proto__" vom Drucker darf nichts aus dem Prototyp holen
const statusAus = (roh) => (roh && Object.hasOwn(STATUS_AUS_KLIPPER, roh) ? STATUS_AUS_KLIPPER[roh] : 'unbekannt');

const istObjekt = (w) => w !== null && typeof w === 'object' && !Array.isArray(w);
const zahl = (w) => (typeof w === 'number' && Number.isFinite(w) ? w : null);
const MAX_TEXT = 500; // Dateinamen, Meldungen: mehr zeigt und speichert HEX-FARM nicht
const text = (w) => (typeof w === 'string' && w.trim() !== '' ? w.slice(0, MAX_TEXT) : null);

// Antwort von /printer/objects/query (result) → Normalform (ohne Job-Kennung)
function moonrakerNormalisieren(antwort, { id = null, online = true, sync = true, zeit = null } = {}) {
  const z = leererZustand(id);
  z.online = Boolean(online);
  z.sync = Boolean(sync);
  z.zeit = zeit;
  const s = istObjekt(antwort) && istObjekt(antwort.status) ? antwort.status : {};
  const ps = istObjekt(s.print_stats) ? s.print_stats : {};
  const vsd = istObjekt(s.virtual_sdcard) ? s.virtual_sdcard : {};
  const ds = istObjekt(s.display_status) ? s.display_status : {};
  const ex = istObjekt(s.extruder) ? s.extruder : {};
  const bett = istObjekt(s.heater_bed) ? s.heater_bed : {};

  z.rohStatus = text(ps.state);
  z.status = z.online ? statusAus(z.rohStatus) : 'offline';
  const laeuft = z.status === 'druckt' || z.status === 'pause';

  let anteil = zahl(vsd.progress);
  if (anteil === null) anteil = zahl(ds.progress);
  if (z.status === 'fertig') anteil = 1;
  z.prozent = anteil === null || z.status === 'bereit' ? null : Math.max(0, Math.min(100, Math.floor(anteil * 100)));

  // Restzeit grob aus bisheriger Druckdauer und Fortschritt
  const dauer = zahl(ps.print_duration);
  if (laeuft && anteil !== null && anteil > 0.005 && dauer !== null && dauer > 0) {
    z.restMin = Math.max(0, Math.round((dauer / anteil - dauer) / 60));
  } else if (z.status === 'fertig') {
    z.restMin = 0;
  }

  const info = istObjekt(ps.info) ? ps.info : {};
  z.schicht = zahl(info.current_layer);
  z.schichtenGesamt = zahl(info.total_layer);
  z.datei = text(ps.filename);
  z.filamentMm = zahl(ps.filament_used);
  z.temp = {
    duese: zahl(ex.temperature),
    dueseZiel: zahl(ex.target),
    bett: zahl(bett.temperature),
    bettZiel: zahl(bett.target),
    kammer: null,
  };
  z.slots = [{ slot: 'ext', material: null, farbe: null, restProzent: null, rfid: null, aktiv: laeuft }];
  if (z.status === 'fehler') z.fehler = [{ code: 'KLIPPER', text: text(ps.message) || t('Klipper reports an error') }];
  return z;
}

const VORGABEN = {
  port: 7125,
  intervallMs: 5000,
  backoffStartMs: 5000,
  backoffMaxMs: 60000,
  timeoutMs: 4000,
  jobSucheMs: 15000, // Historie höchstens so oft abfragen, solange kein passender Job gefunden ist
};

class MoonrakerAdapter extends EventEmitter {
  // optionen: nur für Tests (port, intervallMs, backoffStartMs, backoffMaxMs, timeoutMs)
  constructor(drucker, { config = {}, log = console, optionen = {} } = {}) {
    super();
    this.drucker = drucker;
    this.config = config;
    this.log = log;
    this.o = { ...VORGABEN, ...optionen };
    this.id = drucker.id;
    this.host = String(drucker.host || '').trim();
    this.basis = this.host ? `http://${this.host}:${this.o.port}` : null;
    this.online = false;
    this.zeit = null;
    this.backoff = this.o.backoffStartMs;
    this.timer = null;
    this.gestoppt = true;
    this.hinweis = null;
    this.letzterFehler = null;
    this.gemeldetePfade = new Set(); // 'ausgehend' je Pfad einmal pro Verbindung
    this.job = null; // { jobId, startZeit } des aktuellen/letzten Drucks
    this.warAktiv = false;
    this.letzteJobSuche = 0;
    this.letzterZustand = null;
  }

  start() {
    this.gestoppt = false;
    if (!this.basis) {
      this.hinweis = nichtEingerichtetText(t('IP address missing'));
      setImmediate(() => { if (!this.gestoppt) this.senden(leererZustand(this.id)); });
      return;
    }
    this.planen(0);
  }

  stop() {
    this.gestoppt = true;
    clearTimeout(this.timer);
    this.timer = null;
  }

  planen(ms) {
    if (this.gestoppt) return;
    clearTimeout(this.timer);
    // nie abstürzen: Fehler beim Verarbeiten einer Antwort werden gemeldet, der Takt läuft weiter
    this.timer = setTimeout(() => {
      this.timer = null;
      this.abfragen().catch((e) => {
        this.fehlerMelden(new Error(`response not processed: ${(e && e.message) || e}`));
        this.planen(this.o.intervallMs);
      });
    }, ms);
    if (this.timer.unref) this.timer.unref();
  }

  get(pfad) {
    return moonrakerGet(this.basis, pfad, {
      timeoutMs: this.o.timeoutMs,
      melden: (e) => {
        const schluessel = e.ziel.split('?')[0];
        if (this.gemeldetePfade.has(schluessel)) return;
        this.gemeldetePfade.add(schluessel);
        this.emit('ausgehend', e);
      },
    });
  }

  async abfragen() {
    if (this.gestoppt) return;
    let antwort;
    try {
      antwort = await this.get(STATUS_PFAD);
    } catch (err) {
      if (this.gestoppt) return;
      this.verbindungVerloren(err);
      return;
    }
    if (this.gestoppt) return;
    this.online = true;
    this.hinweis = null;
    this.letzterFehler = null;
    this.backoff = this.o.backoffStartMs;
    this.zeit = Date.now();

    const z = moonrakerNormalisieren(antwort, { id: this.id, online: true, sync: true, zeit: this.zeit });
    const aktiv = z.status === 'druckt' || z.status === 'pause';
    if (aktiv && !this.warAktiv) { // neuer Druck (auch bei gleicher Datei)
      this.job = null;
      this.letzteJobSuche = 0;
    }
    this.warAktiv = aktiv;
    const suchen = aktiv || z.status === 'fertig' || z.status === 'fehler';
    if (!this.job && suchen && Date.now() - this.letzteJobSuche >= this.o.jobSucheMs) {
      this.letzteJobSuche = Date.now();
      await this.jobSuchen(z, aktiv);
      if (this.gestoppt) return;
    }
    // Kennung bleibt bis zum nächsten Druck stehen (Abschluss des Jobs braucht sie)
    if (this.job) z.jobKennung = { startZeit: this.job.startZeit, taskId: null, moonrakerJobId: this.job.jobId };
    this.senden(z);
    this.planen(this.o.intervallMs);
  }

  // neuester Eintrag der Moonraker-Historie = laufender bzw. gerade beendeter Druck
  async jobSuchen(z, aktiv) {
    try {
      const h = await this.get(HISTORIE_PFAD);
      const neuester = h && Array.isArray(h.jobs) ? h.jobs[0] : null;
      if (!istObjekt(neuester) || neuester.job_id == null) return;
      const passt = aktiv
        ? neuester.status === 'in_progress' || (z.datei && neuester.filename === z.datei)
        : Boolean(z.datei && neuester.filename === z.datei);
      if (!passt) return;
      const start = zahl(neuester.start_time);
      const jobId = String(neuester.job_id);
      if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(jobId)) return; // Kennung landet in Fingerabdruck und Datenbank
      this.job = { jobId, startZeit: start !== null && start > 0 ? Math.floor(start) : null };
    } catch (err) {
      this.fehlerMelden(err); // Historie ist optional – beim nächsten Abruf erneut versuchen
    }
  }

  verbindungVerloren(err) {
    const warOnline = this.online;
    this.online = false;
    if (warOnline) this.gemeldetePfade.clear(); // nach Rückkehr jeden Pfad wieder einmal melden
    const hinweis = err && err.status
      ? t('Moonraker answers with HTTP {status} (Klipper not ready?)', { status: err.status })
      : t('Printer not reachable – reconnecting …');
    this.fehlerMelden(err);
    if (warOnline || !this.letzterZustand || hinweis !== this.hinweis) {
      this.hinweis = hinweis;
      const alt = this.letzterZustand || leererZustand(this.id);
      this.senden({ ...alt, online: false, sync: false, status: 'offline', zeit: this.zeit });
    }
    const warten = this.backoff;
    this.backoff = Math.min(this.backoff * 2, this.o.backoffMaxMs);
    this.planen(warten);
  }

  fehlerMelden(err) {
    const text = englisch((err && err.message) || String(err)); // Log englisch
    if (text === this.letzterFehler) return;
    this.letzterFehler = text;
    this.emit('fehler', new Error(`Moonraker ${this.id}: ${text}`));
  }

  senden(z) {
    const neu = { ...z };
    delete neu.hinweis;
    if (this.hinweis) neu.hinweis = this.hinweis;
    this.letzterZustand = neu;
    this.emit('zustand', neu);
  }
}

module.exports = MoonrakerAdapter;
module.exports.moonrakerNormalisieren = moonrakerNormalisieren;
module.exports.STATUS_PFAD = STATUS_PFAD;
module.exports.HISTORIE_PFAD = HISTORIE_PFAD;
