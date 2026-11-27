// ============================================================
//  Jobs-Dienst: hört auf den Drucker-Manager, lässt die reine Erkennung
//  entscheiden und das Protokoll buchen.
//
//  erstellen(ctx) → JobsDienst (EventEmitter)
//   Ereignisse:
//     'geoeffnet'      (job)            neuer Job angelegt
//     'abgeschlossen'  (job, { grund }) Job-Zeile nach dem Abschluss (inkl. slots_json,
//                                       gramm_ist, ergebnis). grund: erkennung | nachtragen |
//                                       manuell | korrektur | zuordnung. Kann für denselben Job
//                                       erneut kommen (Korrektur/Zuordnen) – dessen
//                                       Spulenbuchungen sind dann schon angepasst.
//     'wiedergeoeffnet'(job)            Abschluss zurückgenommen, Buchungen gelöscht
//     'umgestuft'      (job)            „fehlgeschlagen" → „abgebrochen" (Abbruch-Code kam nach FAILED)
//     'fortgesetzt'    (job)            offener Job läuft nach einer Lücke weiter (neue oder eigene Kennung)
//     'datei'          (job)            laufender Job hat seine Druckdatei bekommen oder gewechselt (Name kam
//                                       nach dem Start, „Druckdatei ändern") – für die Warteschlange (plan)
//   Methoden: nachtragen(), bestaetigen(id), korrigieren(id, {ergebnis, platten, gramm, notiz, start, ende}),
//             zuordnen(jobId, druckdateiId, {lernen, alleGleichen}),
//             offeneJobs(), verarbeiten(drucker, zustand, alt), takt(), stop()
//
//  Nach dem App-Start wird nichts entschieden, bevor ein Drucker nach dem
//  (Re-)Connect sync=true meldet – offene Jobs bleiben bis dahin offen.
// ============================================================
const { EventEmitter } = require('events');
const { einstellung, einstellungSetzen } = require('../db');
const { erkennen, gleicheDatei, LAUFEND } = require('./erkennung');
const { fingerabdruck } = require('./fingerabdruck');
const { Protokoll } = require('./protokoll');

const TAKT_MS = 30000;
const ROH_LAUFEND = new Set(['RUNNING', 'PREPARE', 'PAUSE', 'SLICING', 'INIT', 'PRINTING', 'PAUSED']);

class JobsDienst extends EventEmitter {
  constructor({ db, manager = null, log = console, uhr = Date.now, taktMs = TAKT_MS } = {}) {
    super();
    this.db = db;
    this.manager = manager;
    this.log = log;
    this.uhr = uhr;
    this.protokoll = new Protokoll(db, { log });
    this.letzte = new Map();        // drucker_id → { drucker, zustand } (für den Takt)
    this.startZustaende = new Map(); // drucker_id → Stand aus zustand_letzt vor dem App-Start
    this.st = {
      bekannt: db.prepare('SELECT 1 FROM job WHERE drucker_id = ? AND fingerabdruck = ? LIMIT 1'),
      nachgetragen: db.prepare(`SELECT id, ende FROM job WHERE drucker_id = ? AND fingerabdruck = ?
        AND ende_quelle = 'nachgetragen' AND ergebnis != 'laeuft' LIMIT 1`),
      // Dateinamen der Jobs dieses Druckers im Zeitfenster – verglichen wird in JS (gleicheDatei: ohne Pfad,
      // Endung, Groß/klein; Trenner und Plattennummer zählen)
      dateienSeit: db.prepare(`SELECT DISTINCT datei FROM job WHERE drucker_id = ? AND datei IS NOT NULL
        AND (COALESCE(ende, start, 0) >= ? OR COALESCE(start, 0) >= ?)`),
      letztesEnde: db.prepare("SELECT MAX(ende) AS ende FROM job WHERE drucker_id = ? AND ergebnis != 'laeuft'"),
      // jüngster Job des Druckers (höchste id; MAX über den Index statt Sortieren)
      letzterJob: db.prepare(`SELECT id, fingerabdruck, fingerabdruck_art, datei, ergebnis, ende, prozent_max,
          platten_quelle, gramm_quelle, start_quelle, ende_quelle
        FROM job WHERE id = (SELECT MAX(id) FROM job WHERE drucker_id = ?)`),
      markeLoeschen: db.prepare('DELETE FROM einstellung WHERE schluessel = ?'),
    };
    this.startZustaendeLaden();

    if (manager) {
      this.hoerer = (drucker, neu, alt) => this.verarbeiten(drucker, neu, alt);
      manager.on('zustand', this.hoerer);
    }
    this.timer = taktMs > 0 ? setInterval(() => this.takt(), taktMs) : null;
    if (this.timer && this.timer.unref) this.timer.unref();
  }

  // Letzter gespeicherter Zustand je Drucker – MUSS vor manager.start() gelesen
  // werden, weil der Manager ihn beim ersten Statuswechsel überschreibt.
  startZustaendeLaden() {
    let zeilen = [];
    try {
      zeilen = this.db.prepare(`SELECT z.drucker_id, z.norm_json, z.zeit, d.seriennummer, d.id
        FROM zustand_letzt z JOIN drucker d ON d.id = z.drucker_id`).all();
    } catch (e) {
      this.log.warn(`[jobs] zustand_letzt nicht lesbar: ${e.message}`);
    }
    for (const r of zeilen) {
      let z = null;
      try { z = JSON.parse(r.norm_json); } catch (e) { z = null; }
      if (!z) continue;
      const fp = fingerabdruck({ id: r.id, seriennummer: r.seriennummer }, z);
      const lief = LAUFEND.has(z.status) || ROH_LAUFEND.has(String(z.rohStatus || '').toUpperCase());
      this.startZustaende.set(r.drucker_id, {
        fp: fp ? fp.wert : null, datei: z.datei || null, lief,
        zeit: Number(z.zeit) || Number(r.zeit) || null,
        prozent: z.prozent ?? null, restMin: z.restMin ?? null,
      });
      // offener Job, der zuletzt lief: „zuletzt gesehen" für ein späteres „unbekannt"
      const offen = this.protokoll.offenerJob(r.drucker_id);
      if (offen && lief && (fp ? fp.wert === offen.fingerabdruck : (z.datei || '') === (offen.datei || ''))) {
        offen.zuletztGesehen = Number(z.zeit) || Number(r.zeit) || null;
        // Restzeit des letzten Laufs (nur RUNNING/PAUSE) – für die Fortsetzung nach einer Lücke
        const rest = z.restMin == null || z.restMin === '' ? NaN : Number(z.restMin);
        if ((z.status === 'druckt' || z.status === 'pause') && Number.isFinite(rest)) offen.letzteRestMin = rest;
      }
    }
  }

  kontext(drucker, jetzt) {
    const id = drucker.id;
    return {
      jetzt,
      bekannterFingerabdruck: (fp) => Boolean(this.st.bekannt.get(id, fp)),
      nachgetragenerJob: (fp) => this.st.nachgetragen.get(id, fp) || null,
      letzterZustandLief: (fp, datei) => {
        const s = this.startZustaende.get(id);
        if (!s || !s.lief || s.zeit == null) return false;
        const passt = fp ? s.fp === fp : !s.fp && (s.datei || '') === (datei || '');
        return passt ? { zeit: s.zeit, prozent: s.prozent, restMin: s.restMin } : false;
      },
      dateiKuerzlich: (datei, seit) => this.st.dateienSeit.all(id, seit, seit).some((r) => gleicheDatei(r.datei, datei)),
      letztesEnde: () => {
        const r = this.st.letztesEnde.get(id);
        return r && r.ende != null ? r.ende : null;
      },
      letzterAbschluss: this.protokoll.letzterAbschluss(id),
      letzterJob: () => this.st.letzterJob.get(id) || null,
      // Wurde das aktuelle Ende (FINISH/FAILED mit dieser Datei) schon erfasst?
      // Schützt schwache Fingerabdrücke davor, einen stehenden FINISH-Zustand
      // nach Stunden erneut nachzutragen. Gelöscht, sobald ein neuer Druck beginnt.
      // Datei wie gleicheDatei: nach einem Fortsetzen kann der Name zwischen
      // subtask_name ('X') und gcode_file ('X.3mf') wechseln; eine andere Platte
      // desselben Projekts ('X_plate_2' nach 'X_plate_1') ist ein eigener Druck.
      endeBehandelt: (datei) => {
        const m = einstellung(this.db, `ende_behandelt:${id}`);
        return m != null && gleicheDatei(m, datei);
      },
    };
  }

  verarbeiten(drucker, zustand, alt = null, jetzt = this.uhr()) {
    if (!drucker || !zustand) return [];
    this.letzte.set(drucker.id, { drucker, zustand });
    try {
      const synchron = zustand.online && zustand.sync === true;
      if (synchron && LAUFEND.has(zustand.status)) this.st.markeLoeschen.run(`ende_behandelt:${drucker.id}`);
      const offen = this.protokoll.offenerJob(drucker.id);
      const aktionen = erkennen(offen, drucker, zustand, alt, this.kontext(drucker, jetzt));
      if (!aktionen.length) return [];
      const ereignisse = this.protokoll.ausfuehren(drucker, zustand, aktionen, jetzt);
      if (synchron && (zustand.status === 'fertig' || zustand.status === 'fehler')
        && ereignisse.some((e) => e.art === 'abgeschlossen')) {
        einstellungSetzen(this.db, `ende_behandelt:${drucker.id}`, String(zustand.datei || ''));
      }
      for (const e of ereignisse) this.senden(e.art, e.job, e.info);
      return ereignisse;
    } catch (e) {
      this.log.error(`[jobs ${drucker.id}] Verarbeitung fehlgeschlagen: ${e.message}`);
      return [];
    }
  }

  // Zeitregeln (bereit ≥ 2 min) greifen auch, wenn der Drucker nichts mehr sendet
  takt(jetzt = this.uhr()) {
    for (const { drucker, zustand } of this.letzte.values()) {
      if (zustand && zustand.status === 'bereit' && this.protokoll.offenerJob(drucker.id)) {
        this.verarbeiten(drucker, zustand, zustand, jetzt);
      }
    }
    try {
      this.protokoll.speichern(jetzt);
    } catch (e) {
      this.log.error(`[jobs] Zwischenstand speichern fehlgeschlagen: ${e.message}`);
    }
  }

  // Ereignisse so senden, dass ein fehlerhafter Zuhörer die anderen nicht stört
  senden(art, job, info) {
    for (const fn of this.rawListeners(art)) {
      try {
        fn.call(this, job, info);
      } catch (e) {
        this.log.error(`[jobs] Zuhörer für '${art}' fehlgeschlagen: ${e.message}`);
      }
    }
  }

  // ---- Bedienung ----

  offeneJobs() {
    return [...this.protokoll.offene.values()].map((j) => ({ ...j }));
  }

  // { druckerId, druckdateiId?, datei?, start (ms), ende? (ms), ergebnis, platten?, gramm?, notiz? }
  nachtragen(eingabe) {
    const job = this.protokoll.nachtragenManuell(eingabe, this.uhr());
    this.senden('abgeschlossen', job, { grund: 'manuell' });
    return job;
  }

  bestaetigen(id) {
    return this.protokoll.bestaetigen(id);
  }

  // änderungen: { ergebnis?, platten?, gramm?, notiz?, start?, ende? } – start/ende in ms
  //  (Zeiten von Hand, nur abgeschlossene Jobs; null = unverändert)
  korrigieren(id, aenderungen = {}) {
    const job = this.protokoll.korrigieren(id, aenderungen, this.uhr());
    this.senden('abgeschlossen', job, { grund: 'korrektur' });
    return job;
  }

  // optionen: { lernen, alleGleichen } → { job, gelernt, konflikt, auch, weitere, uebrig, alt, neu, unveraendert }
  //  (konflikt/auch aus dem Lernen, uebrig: gleichnamige Drucke, die „alle" nicht mitnahm – siehe Protokoll.zuordnen)
  zuordnen(jobId, druckdateiId, optionen = { lernen: true }) {
    const erg = this.protokoll.zuordnen(jobId, druckdateiId, optionen, this.uhr());
    // gleiche Druckdatei: der Job selbst ist nicht neu gebucht → kein Ereignis für ihn
    for (const j of [erg.unveraendert ? null : erg.job, ...erg.weitere]) {
      if (j && j.ergebnis !== 'laeuft') this.senden('abgeschlossen', j, { grund: 'zuordnung' });
      else if (j) this.senden('datei', j);
    }
    return erg;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.manager && this.hoerer) this.manager.removeListener('zustand', this.hoerer);
    this.hoerer = null;
    try {
      this.protokoll.speichern(this.uhr(), { alle: true });
    } catch (e) {
      this.log.error(`[jobs] Speichern beim Stopp fehlgeschlagen: ${e.message}`);
    }
  }
}

function erstellen(ctx) {
  return new JobsDienst({ db: ctx.db, manager: ctx.manager, log: ctx.log || console, uhr: ctx.uhr || Date.now });
}

module.exports = { erstellen, JobsDienst };
