// ============================================================
//  Job-Protokoll: führt die Aktionen der Erkennung in DB-Transaktionen aus.
//
//  Grundregeln
//   - Abschließen ist EINE Transaktion; sie wirkt nur, wenn
//     `UPDATE job … WHERE id=? AND ergebnis='laeuft'` genau 1 Zeile ändert.
//   - Lagerbuchungen (+stueck_platte × platten_ist je Teil, grund 'druck')
//     nur bei ergebnis 'fertig' und einstellung lagerquelle = 'lokal'.
//     Neu buchen = löschen + einfügen in derselben Transaktion → nie doppelt.
//   - Spulenbuchungen schreibt der Filament-Dienst (Ereignis 'abgeschlossen').
//     Hier werden sie nur beim Wiederöffnen gelöscht (er bucht nach dem
//     erneuten Abschluss frisch); Korrektur und Zuordnen passen sie auf
//     denselben Rollen an (spulenAnpassen).
//   - Offene Jobs liegen zusätzlich im Speicher; prozent_max/schleifen
//     werden höchstens alle 60 s und beim Abschluss geschrieben.
//   - Ein Abbruch-Code (nur ~2 s sichtbar) und ein nachgereichter
//     Dateiname werden sofort in die Job-Zeile geschrieben (fehlercode,
//     datei), damit sie auch einen App-Neustart überstehen.
//   - Dichte für mm → g: Material der eingesetzten Rolle (DB) vor der
//     Druckdatei und vor dem, was der Drucker meldet (A1 meldet ab Werk „PLA").
//   - Zeiten von Hand (Korrigieren, nur abgeschlossene Jobs): Quelle 'manuell', vor der
//     Auswertung gesetzt. Lager- und Spulenbuchungen ziehen aufs neue Ende mit – außer der
//     Teil wurde nach dem früheren der beiden Enden gezählt bzw. die Rolle gewogen: dann
//     bleiben Menge und Zeit (die Zählung/Wägung enthält den Druck schon) – auch bei späteren
//     Korrekturen und beim Zuordnen. Ein frischer Nachtrag bleibt „bitte prüfen", solange
//     sein Ende gesperrt ist (endeGesperrt).
//   - Spur: Nachtrag, Wiederöffnen und Fortsetzen nach einer Lücke schreiben in
//     derselben Transaktion eine ereignis-Zeile mit job_id (art 'nachtrag' |
//     'wiedergeoeffnet' | 'fortgesetzt', code = Grund aus SPUREN) – zählt tools/pruefung.js.
// ============================================================
const crypto = require('crypto');
const { einstellung } = require('../db');
const zuordnung = require('../katalog/zuordnung');
const { eintragAusCode, kommtInFrage } = require('../drucker/hms');
const { istAbbruchCode, abbruchCodeIn, NACHTRAG_RUECKNAHME_MS } = require('./erkennung');
const { t, T } = require('../sprache');

const ERGEBNISSE = ['fertig', 'fehlgeschlagen', 'abgebrochen', 'unbekannt'];
const FEHLSCHLAG = new Set(['fehlgeschlagen', 'abgebrochen']);
const SPEICHER_MS = 60000;
const ZUKUNFT_MS = 5 * 60000; // Zeiten von Hand: höchstens so weit in der Zukunft (Uhrabweichung)
const ABWEICHUNG_MS = 7 * 24 * 60 * 60000; // Zeiten von Hand: höchstens so weit vom bisherigen Wert (Tippfehler)
const IMMER = 8.64e15; // laufender Job: Ende offen (größte Date-Zeit)
const FILAMENT_RADIUS_MM = 0.875; // 1,75-mm-Filament
const DICHTE_VORGABE = 1.27;
// Spur der Erkennung: art → erlaubte Gründe (ereignis.code) – tools/pruefung.js liest dieselben
const SPUREN = Object.freeze({
  nachtrag: Object.freeze(['gesehen', 'ungesehen']),
  wiedergeoeffnet: Object.freeze(['ruecknahme', 'nachtrag', 'unbekannt']),
  fortgesetzt: Object.freeze(['strom', 'fortschritt']),
});
// Spur: Gründe (ereignis.code) → Text für die Drucker-Seite (mit t() anzeigen)
const SPUR_TEXT = {
  ruecknahme: T('running again right away'),
  nachtrag: T('added print starts running'),
  unbekannt: T('“unknown” keeps running'),
  strom: T('power loss'),
  fortschritt: T('same progress – please check'),
};
const spurText = (g) => (SPUR_TEXT[g] ? t(SPUR_TEXT[g]) : g);

const runden1 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const anteil = (prozent) => Math.max(0, Math.min(100, Number(prozent) || 0)) / 100;

// ---- reine Rechenregeln ----

// → { platten_ist, platten_quelle, pruefen }
function plattenBerechnen(ergebnis, datei, prozentMax) {
  if (!datei || ergebnis === 'laeuft') return { platten_ist: null, platten_quelle: null, pruefen: false };
  const n = Math.max(1, Number(datei.platten) || 1);
  if (ergebnis === 'fertig') return { platten_ist: n, platten_quelle: 'datei', pruefen: false };
  if (n > 1) {
    return { platten_ist: Math.floor(anteil(prozentMax) * n), platten_quelle: 'schaetzung', pruefen: true };
  }
  if (ergebnis === 'unbekannt') {
    return { platten_ist: Number(prozentMax) >= 100 ? 1 : 0, platten_quelle: 'schaetzung', pruefen: true };
  }
  return { platten_ist: 0, platten_quelle: 'datei', pruefen: false }; // Einzelplatte fehlgeschlagen
}

// → { gramm_ist, gramm_quelle }
function grammBerechnen({ ergebnis, datei, plattenIst, prozentMax, filamentMm, dichte }) {
  const mm = Number(filamentMm);
  if (Number.isFinite(mm) && mm > 0) {
    const g = (mm * Math.PI * FILAMENT_RADIUS_MM ** 2 * (dichte || DICHTE_VORGABE)) / 1000;
    return { gramm_ist: runden1(g), gramm_quelle: 'drucker' };
  }
  if (!datei || datei.gramm_platte == null || ergebnis === 'laeuft') return { gramm_ist: null, gramm_quelle: null };
  const gp = Number(datei.gramm_platte);
  if (ergebnis === 'fertig') {
    return { gramm_ist: runden1(gp * (plattenIst ?? Math.max(1, Number(datei.platten) || 1))), gramm_quelle: 'katalog' };
  }
  if (prozentMax == null) return { gramm_ist: null, gramm_quelle: null };
  const n = Math.max(1, Number(datei.platten) || 1);
  return { gramm_ist: runden1(gp * n * anteil(prozentMax)), gramm_quelle: 'katalog' };
}

// Nachtrag (App war aus) in seiner ersten Stunde: druckt der Drucker ihn doch noch, öffnet die Erkennung
// ihn wieder – nur solange sein Ende als nachgetragen gilt. So lange ist das Ende gesperrt (zeitenPruefen),
// und eine Korrektur bestätigt den Druck nicht: er bleibt „bitte prüfen", bis das Ende korrigiert ist.
function endeGesperrt(job, jetzt) {
  return job.ende_quelle === 'nachgetragen' && job.ende != null && jetzt - job.ende <= NACHTRAG_RUECKNAHME_MS;
}

function speicherJob(zeile, extra = {}) {
  return {
    id: zeile.id,
    drucker_id: zeile.drucker_id,
    fingerabdruck: zeile.fingerabdruck,
    fingerabdruck_art: zeile.fingerabdruck_art,
    datei: zeile.datei,
    start: zeile.start,
    start_quelle: zeile.start_quelle,
    prozent_max: zeile.prozent_max,
    schleifen_erkannt: zeile.schleifen_erkannt || 0,
    zuletztGesehen: null,
    bereitSeit: null,
    letzteSchicht: null,
    letzterProzent: null,
    letzteGrenze: null,
    filamentMmMax: null,
    letzteRestMin: null,
    aufwertungGesperrt: false,
    abbruchAltCode: null,
    // Abbruch-Code, der während des Laufs zu sehen war (überlebt Neustarts über job.fehlercode)
    abbruchCode: zeile.fehlercode && istAbbruchCode(zeile.fehlercode) ? zeile.fehlercode : null,
    geaendert: false,
    gespeichertUm: 0,
    ...extra,
  };
}

const PERSISTENT = ['prozent_max', 'schleifen_erkannt'];

// Neue Drucke je Drucker und Stunde, die die Erkennung anlegen darf: echte Drucker schaffen wenige – mehr meldet nur ein
// Gerät, das Unsinn schickt (sonst füllte es Protokoll, Lager- und Filamentbuchungen; Endprüfung 26.11.)
const MAX_NEUE_JOBS_STUNDE = 30;
const STUNDE = 60 * 60 * 1000;

class Protokoll {
  constructor(db, { log = console } = {}) {
    this.db = db;
    this.log = log;
    this.neueJobs = new Map();    // drucker_id → Zeiten neuer Jobs (letzte Stunde)
    this.gebremst = new Map();    // drucker_id → Zeit der letzten Warnung
    this.offene = new Map();      // drucker_id → Speicherjob
    this.abschluesse = new Map(); // drucker_id → { id, fingerabdruck, fingerabdruck_art, datei, zeit }
    this.st = {
      job: db.prepare('SELECT * FROM job WHERE id = ?'),
      offene: db.prepare("SELECT * FROM job WHERE ergebnis = 'laeuft'"),
      datei: db.prepare('SELECT * FROM druckdatei WHERE id = ?'),
      drucker: db.prepare('SELECT * FROM drucker WHERE id = ?'),
      jobNeu: db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, fingerabdruck_art, datei, start, start_quelle,
          ende, ende_quelle, ergebnis, fehlercode, prozent_max, schleifen_erkannt, druckdatei_id, slots_json, geprueft, notiz)
        VALUES (@drucker_id, @fingerabdruck, @fingerabdruck_art, @datei, @start, @start_quelle,
          @ende, @ende_quelle, @ergebnis, @fehlercode, @prozent_max, @schleifen_erkannt, @druckdatei_id, @slots_json, @geprueft, @notiz)`),
      jobSchliessen: db.prepare(`UPDATE job SET ergebnis = @ergebnis, ende = @ende, ende_quelle = @ende_quelle,
          fehlercode = CASE WHEN @ergebnis = 'fertig' THEN NULL ELSE COALESCE(@fehlercode, fehlercode) END,
          prozent_max = @prozent_max, schleifen_erkannt = @schleifen_erkannt,
          geprueft = CASE WHEN @geprueft = 0 THEN 0 ELSE geprueft END
        WHERE id = @id AND ergebnis = 'laeuft'`),
      jobSpeichern: db.prepare(`UPDATE job SET prozent_max = ?, schleifen_erkannt = ? WHERE id = ? AND ergebnis = 'laeuft'`),
      jobAufwerten: db.prepare('UPDATE OR IGNORE job SET fingerabdruck = ?, fingerabdruck_art = ? WHERE id = ?'),
      jobAbbruchCode: db.prepare("UPDATE job SET fehlercode = ? WHERE id = ? AND ergebnis = 'laeuft'"),
      jobDatei: db.prepare("UPDATE job SET datei = ?, druckdatei_id = COALESCE(?, druckdatei_id) WHERE id = ? AND ergebnis = 'laeuft'"),
      spuleMaterial: db.prepare(`SELECT material FROM spule WHERE drucker_id = ? AND status = 'aktiv'
        ORDER BY (slot = 'ext') DESC, id DESC LIMIT 1`),
      jobWerte: db.prepare(`UPDATE job SET druckdatei_id = @druckdatei_id, platten_ist = @platten_ist,
          platten_quelle = @platten_quelle, gramm_ist = @gramm_ist, gramm_quelle = @gramm_quelle,
          start = @start, start_quelle = @start_quelle, ende = @ende,
          geprueft = CASE WHEN @pruefen = 1 THEN 0 ELSE geprueft END WHERE id = @id`),
      jobWiederoeffnen: db.prepare(`UPDATE job SET ergebnis = 'laeuft', ende = NULL, ende_quelle = NULL, fehlercode = NULL,
          platten_ist = NULL, platten_quelle = NULL, gramm_ist = NULL, gramm_quelle = NULL, geprueft = 1
        WHERE id = ? AND ergebnis != 'laeuft' AND COALESCE(fingerabdruck_art, '') != 'manuell'`),
      // Nachtrag läuft doch an: Start (meist „Ende − Katalogzeit") und prozent_max 100 stimmen nicht
      jobStartNeu: db.prepare("UPDATE job SET start = ?, start_quelle = ?, prozent_max = NULL WHERE id = ? AND ergebnis = 'laeuft'"),
      jobUmstufen: db.prepare(`UPDATE job SET ergebnis = 'abgebrochen', fehlercode = @fehlercode
        WHERE id = @id AND ergebnis = 'fehlgeschlagen'`),
      // Fortsetzung nach einer Lücke: neue Kennung übernehmen – ohne (NULL) bleibt die gespeicherte;
      // ohne Stromausfall-Code „bitte prüfen"
      jobFortsetzen: db.prepare(`UPDATE OR IGNORE job SET fingerabdruck = COALESCE(@fingerabdruck, fingerabdruck),
          fingerabdruck_art = CASE WHEN @fingerabdruck IS NULL THEN fingerabdruck_art ELSE @art END,
          geprueft = CASE WHEN @geprueft = 0 THEN 0 ELSE geprueft END WHERE id = @id AND ergebnis = 'laeuft'`),
      // Spur der Erkennung (nachgetragen, wieder geöffnet, fortgesetzt) – zählt tools/pruefung.js
      spur: db.prepare('INSERT INTO ereignis (drucker_id, zeit, art, code, text, job_id) VALUES (?, ?, ?, ?, ?, ?)'),
      lagerLoeschen: db.prepare("DELETE FROM lagerbuchung WHERE job_id = ? AND grund = 'druck'"),
      lagerBuchen: db.prepare(`INSERT OR IGNORE INTO lagerbuchung (teil_id, zeit, menge, grund, job_id, notiz)
        VALUES (?, ?, ?, 'druck', ?, ?)`),
      spulenLoeschen: db.prepare('DELETE FROM spulenbuchung WHERE job_id = ?'),
      // eingefroren: Rolle NACH dieser Buchung nachgewogen (nur die Buchungszeit – Korrektur und
      // Zuordnen nehmen spulenDesJobsBis)
      spulenDesJobs: db.prepare(`SELECT b.id, b.gramm, s.status,
          EXISTS (SELECT 1 FROM spulenbuchung w WHERE w.spule_id = b.spule_id
            AND w.grund = 'wiegen' AND w.zeit >= b.zeit) AS eingefroren
        FROM spulenbuchung b LEFT JOIN spule s ON s.id = b.spule_id WHERE b.job_id = ? ORDER BY b.id`),
      // dasselbe mit dem Job-Ende (bei Zeiten von Hand dem neuen): auch eingefroren, wenn erst nach dem Ende
      // gewogen – so bleibt eine von einer Zeitkorrektur eingefrorene Buchung auch bei späteren Korrekturen
      // und beim Zuordnen fest (wie lagerNeuBuchen, tools/pruefung.js); ohne Ende zählt die Buchungszeit
      spulenDesJobsBis: db.prepare(`SELECT b.id, b.gramm, s.status,
          EXISTS (SELECT 1 FROM spulenbuchung w WHERE w.spule_id = b.spule_id
            AND w.grund = 'wiegen' AND w.zeit >= MIN(b.zeit, COALESCE(@ende, b.zeit))) AS eingefroren
        FROM spulenbuchung b LEFT JOIN spule s ON s.id = b.spule_id WHERE b.job_id = @id ORDER BY b.id`),
      spulenGramm: db.prepare('UPDATE spulenbuchung SET gramm = ? WHERE id = ?'),
      // Zeiten von Hand: Verbrauch aufs neue Ende – nicht, wenn die Rolle danach gewogen wurde
      spulenZeit: db.prepare(`UPDATE spulenbuchung SET zeit = @ende WHERE job_id = @id AND grund = 'druck' AND zeit != @ende
        AND NOT EXISTS (SELECT 1 FROM spulenbuchung w WHERE w.spule_id = spulenbuchung.spule_id
          AND w.grund = 'wiegen' AND w.zeit >= MIN(spulenbuchung.zeit, @ende))`),
      // letzte Zählung (Inventur/Korrektur) eines Teils – ältere Druckbuchungen sind darin enthalten
      letzteZaehlung: db.prepare("SELECT MAX(zeit) AS zeit FROM lagerbuchung WHERE teil_id = ? AND grund IN ('inventur', 'korrektur')"),
      lagerDesJobs: db.prepare("SELECT id, teil_id, zeit FROM lagerbuchung WHERE job_id = ? AND grund = 'druck'"),
      lagerBuchungLoeschen: db.prepare('DELETE FROM lagerbuchung WHERE id = ?'),
      teileDerDatei: db.prepare('SELECT teil_id, stueck_platte FROM druckdatei_teil WHERE druckdatei_id = ?'),
      auftrag: db.prepare('SELECT * FROM druckauftrag WHERE id = ?'),
      // neuester „gestartet"-Auftrag dieses Druckers ohne Job; passende Druckdatei, wenn bekannt
      auftragFrei: db.prepare(`SELECT id FROM druckauftrag WHERE status = 'gestartet' AND drucker_id = @drucker AND job_id IS NULL
          AND (@datei IS NULL OR druckdatei_id = @datei) AND (@bis IS NULL OR gestartet IS NULL OR gestartet <= @bis)
        ORDER BY COALESCE(gestartet, erstellt) DESC, id DESC LIMIT 1`),
      // verknuepfung 'geraten': ohne bekannte Druckdatei verknüpft – folgt der Druckdatei, sobald sie feststeht (plan)
      auftragJob: db.prepare('UPDATE druckauftrag SET job_id = ?, verknuepfung = ? WHERE id = ?'),
      jobAuftrag: db.prepare('UPDATE job SET auftrag_id = ? WHERE id = ?'),
      auftragFertig: db.prepare(`UPDATE druckauftrag SET status = 'fertig', beendet = ?, job_id = ?, drucker_id = ? WHERE id = ?`),
      // nichts entstanden → zurück in die Warteschlange, an die Spitze (wie warteschlange.SPITZE_SQL)
      auftragZurueck: db.prepare(`UPDATE druckauftrag SET status = 'geplant', drucker_id = NULL, job_id = NULL,
          gestartet = NULL, beendet = NULL, verknuepfung = NULL,
          reihenfolge = (SELECT COALESCE(MIN(reihenfolge), 1) - 1 FROM druckauftrag WHERE status = 'geplant') WHERE id = ?`),
      auftragGestartet: db.prepare(`UPDATE druckauftrag SET status = 'gestartet', beendet = NULL, job_id = ?, drucker_id = ?,
          gestartet = COALESCE(gestartet, ?) WHERE id = ?`),
      dichte: db.prepare('SELECT dichte FROM material WHERE code = ?'),
      jobGeprueft: db.prepare('UPDATE job SET geprueft = 1 WHERE id = ?'),
      dateiNamen: db.prepare('SELECT name FROM druckdatei'),
      druckerModelle: db.prepare('SELECT id, modell FROM drucker'),
      aktiveDateien: db.prepare('SELECT * FROM druckdatei WHERE aktiv = 1 ORDER BY id'),
      jobZeiten: db.prepare(`UPDATE job SET start = @start, start_quelle = @start_quelle, ende = @ende, ende_quelle = @ende_quelle
        WHERE id = @id AND ergebnis != 'laeuft'`),
      // anderer Druck desselben Druckers, der sich mit den neuen Zeiten überschneidet, mit den
      // bisherigen aber nicht (alte Überschneidungen aus Schätzungen sperren keine Korrektur).
      // Ohne Start zählt das Ende als Zeitpunkt; ein laufender Druck reicht bis „immer".
      ueberschneidung: db.prepare(`SELECT id, ergebnis FROM job WHERE drucker_id = @drucker AND id != @id
          AND COALESCE(start, ende) IS NOT NULL
          AND COALESCE(start, ende) < @neuEnde AND COALESCE(ende, ${IMMER}) > @neuStart
          AND NOT (COALESCE(start, ende) < @altEnde AND COALESCE(ende, ${IMMER}) > @altStart)
        ORDER BY (ergebnis = 'laeuft') DESC, COALESCE(start, ende) LIMIT 1`),
    };
    this.ladeOffene();
  }

  ladeOffene() {
    this.offene.clear();
    for (const z of this.st.offene.all()) this.offene.set(z.drucker_id, speicherJob(z));
  }

  offenerJob(druckerId) {
    return this.offene.get(druckerId) || null;
  }

  letzterAbschluss(druckerId) {
    return this.abschluesse.get(druckerId) || null;
  }

  // darf die Erkennung für diesen Drucker jetzt noch einen Job anlegen?
  neuErlaubt(druckerId, jetzt) {
    const tl = Number.isFinite(jetzt) ? jetzt : Date.now();
    const liste = (this.neueJobs.get(druckerId) || []).filter((x) => tl - x < STUNDE && x <= tl);
    this.neueJobs.set(druckerId, liste);
    if (liste.length >= MAX_NEUE_JOBS_STUNDE) {
      const zuletzt = this.gebremst.get(druckerId);
      if (zuletzt == null || tl - zuletzt >= STUNDE) {
        this.gebremst.set(druckerId, tl);
        this.log.warn(`[jobs ${druckerId}] more than ${MAX_NEUE_JOBS_STUNDE} new prints in one hour – further ones are not logged `
          + '(check the printer or the device at its address).');
      }
      return false;
    }
    liste.push(tl);
    return true;
  }

  // ---- Aktionen der Erkennung ----

  // → Liste { art: 'geoeffnet'|'abgeschlossen'|'wiedergeoeffnet'|'umgestuft'|'fortgesetzt'|'datei', job, info }
  ausfuehren(drucker, zustand, aktionen, jetzt) {
    const ereignisse = [];
    for (const a of aktionen) {
      try {
        if ((a.art === 'oeffnen' || a.art === 'nachtragen') && !this.neuErlaubt(drucker.id, jetzt)) continue;
        if (a.art === 'aktualisieren') {
          // Druckdatei kam erst nach dem Start (P2S: Name nach gcode_file) → 'datei' für die Warteschlange
          if (this.aktualisieren(drucker.id, a, jetzt)) {
            const job = this.st.job.get(a.jobId);
            if (job && job.ergebnis === 'laeuft') ereignisse.push({ art: 'datei', job });
          }
        } else if (a.art === 'oeffnen') {
          const job = this.oeffnen(drucker, zustand, a, jetzt);
          if (job) ereignisse.push({ art: 'geoeffnet', job });
        } else if (a.art === 'schliessen') {
          const job = this.schliessen(drucker, zustand, a, jetzt);
          if (job) ereignisse.push({ art: 'abgeschlossen', job, info: { grund: 'erkennung' } });
        } else if (a.art === 'nachtragen') {
          const job = this.nachtragen(drucker, zustand, a, jetzt);
          if (job) ereignisse.push({ art: 'abgeschlossen', job, info: { grund: 'nachtragen' } });
        } else if (a.art === 'wiederoeffnen') {
          const job = this.wiederoeffnen(drucker, a, jetzt);
          if (job) ereignisse.push({ art: 'wiedergeoeffnet', job });
        } else if (a.art === 'umstufen') {
          // kein erneutes 'abgeschlossen': Buchungen sind für beide Ergebnisse gleich, und der Plan
          // würde sonst einen schon für den nächsten Druck gestarteten Auftrag zurücksetzen
          const job = this.umstufen(drucker, a);
          if (job) ereignisse.push({ art: 'umgestuft', job });
        } else if (a.art === 'fortsetzen') {
          const job = this.fortsetzen(drucker, a, jetzt);
          if (job) ereignisse.push({ art: 'fortgesetzt', job });
        }
      } catch (e) {
        this.log.error(`[jobs ${drucker.id}] ${a.art} failed: ${e.message}`);
      }
    }
    return ereignisse;
  }

  // → true, wenn der laufende Job dabei eine (andere) Druckdatei bekommen hat
  aktualisieren(druckerId, a, jetzt) {
    const job = this.offene.get(druckerId);
    if (!job || job.id !== a.jobId) return false;
    const aend = { ...a.aenderungen };
    let dateiNeu = false;
    if (aend.abbruchCode) this.st.jobAbbruchCode.run(aend.abbruchCode, job.id);
    if (aend.datei) {
      const drucker = this.st.drucker.get(druckerId);
      const modell = drucker && drucker.modell;
      // Druckdatei nur nachziehen, solange sie automatisch kam (keine oder die zum bisherigen
      // Namen) – eine im Protokoll von Hand gewählte („Druckdatei ändern") bleibt
      const zeile = this.st.job.get(job.id);
      const bisher = zeile && zeile.druckdatei_id != null ? zuordnung.finden(this.db, zeile.datei, { modell }) : null;
      const automatisch = !zeile || zeile.druckdatei_id == null || Boolean(bisher && bisher.id === zeile.druckdatei_id);
      const treffer = automatisch ? zuordnung.finden(this.db, aend.datei, { modell }) : null;
      this.st.jobDatei.run(aend.datei, treffer ? treffer.id : null, job.id);
      dateiNeu = Boolean(treffer) && treffer.id !== (zeile ? zeile.druckdatei_id : null);
    }
    if (aend.fingerabdruck) {
      const r = this.st.jobAufwerten.run(aend.fingerabdruck, aend.fingerabdruck_art, job.id);
      if (r.changes !== 1) {
        delete aend.fingerabdruck;
        delete aend.fingerabdruck_art;
        aend.aufwertungGesperrt = true;
      }
    }
    for (const f of PERSISTENT) if (f in aend && aend[f] !== job[f]) job.geaendert = true;
    Object.assign(job, aend);
    if (job.geaendert && jetzt - job.gespeichertUm >= SPEICHER_MS) this.jobSpeichern(job, jetzt);
    return dateiNeu;
  }

  jobSpeichern(job, jetzt) {
    this.st.jobSpeichern.run(job.prozent_max ?? null, job.schleifen_erkannt || 0, job.id);
    job.geaendert = false;
    job.gespeichertUm = jetzt;
  }

  // gedrosselte Zwischenstände schreiben (Takt oder Stopp)
  speichern(jetzt, { alle = false } = {}) {
    for (const job of this.offene.values()) {
      if (job.geaendert && (alle || jetzt - job.gespeichertUm >= SPEICHER_MS)) this.jobSpeichern(job, jetzt);
    }
  }

  // druckdateiId: bekannte Druckdatei des Jobs (dann nur passende Aufträge), bis: spätester Auftragsstart
  auftragVerknuepfen(jobId, druckerId, { druckdateiId = null, bis = null } = {}) {
    const a = this.st.auftragFrei.get({ drucker: druckerId, datei: druckdateiId, bis });
    if (!a) return null;
    this.st.auftragJob.run(jobId, druckdateiId == null ? 'geraten' : null, a.id);
    this.st.jobAuftrag.run(a.id, jobId);
    return a.id;
  }

  // Auftrag erst nach Druckbeginn als „gestartet" markiert → beim Abschluss verknüpfen,
  // aber nur bei bekannter, passender Druckdatei (sonst wäre es eher der nächste Druck)
  spaeterAuftrag(jobId, drucker) {
    const job = this.st.job.get(jobId);
    if (!job || job.auftrag_id) return;
    const datei = job.druckdatei_id || (zuordnung.finden(this.db, job.datei, { modell: drucker && drucker.modell }) || {}).id;
    if (datei) this.auftragVerknuepfen(job.id, job.drucker_id, { druckdateiId: datei, bis: job.ende });
  }

  oeffnen(drucker, zustand, a, jetzt) {
    const j = a.job;
    const zeile = this.db.transaction(() => {
      const datei = zuordnung.finden(this.db, j.datei, { modell: drucker.modell });
      const info = this.st.jobNeu.run({
        drucker_id: drucker.id, fingerabdruck: j.fingerabdruck, fingerabdruck_art: j.fingerabdruck_art,
        datei: j.datei, start: j.start, start_quelle: j.start_quelle, ende: null, ende_quelle: null,
        ergebnis: 'laeuft', fehlercode: j.abbruchCode || null, prozent_max: j.prozent_max ?? null, schleifen_erkannt: 0,
        druckdatei_id: datei ? datei.id : null,
        slots_json: JSON.stringify((zustand && zustand.slots) || []), geprueft: 1, notiz: null,
      });
      const id = Number(info.lastInsertRowid);
      this.auftragVerknuepfen(id, drucker.id, { druckdateiId: datei ? datei.id : null });
      return this.st.job.get(id);
    })();
    this.offene.set(drucker.id, speicherJob(zeile, {
      zuletztGesehen: j.zuletztGesehen ?? jetzt,
      letzteSchicht: j.letzteSchicht ?? null,
      letzterProzent: j.letzterProzent ?? null,
      filamentMmMax: j.filamentMmMax ?? null,
      letzteRestMin: j.letzteRestMin ?? null,
      abbruchAltCode: j.abbruchAltCode ?? null, // Code vom vorigen Druck – zählt nicht für diesen Job
      gespeichertUm: jetzt,
    }));
    return zeile;
  }

  schliessen(drucker, zustand, a, jetzt) {
    const speicher = this.offene.get(drucker.id);
    const zeile = this.db.transaction(() => {
      const r = this.st.jobSchliessen.run({
        id: a.jobId, ergebnis: a.ergebnis, ende: a.ende, ende_quelle: a.ende_quelle,
        fehlercode: a.fehlercode ?? null, prozent_max: a.prozent_max ?? null,
        schleifen_erkannt: a.schleifen_erkannt || 0, geprueft: a.geprueft === 0 ? 0 : 1,
      });
      if (r.changes !== 1) return null; // schon abgeschlossen → keine Wirkung
      this.spaeterAuftrag(a.jobId, drucker);
      this.auswerten(a.jobId, { drucker, filamentMm: a.filamentMm, slots: zustand && zustand.slots, jetzt });
      return this.st.job.get(a.jobId);
    })();
    if (speicher && speicher.id === a.jobId) this.offene.delete(drucker.id);
    // „fehlgeschlagen" trotz anstehendem Abbruch-Code: der Code ist vom vorigen Druck übrig
    if (zeile) this.abschlussMerken(zeile, jetzt, zeile.ergebnis === 'fehlgeschlagen' ? abbruchCodeIn(zustand) : null);
    return zeile;
  }

  nachtragen(drucker, zustand, a, jetzt) {
    const j = a.job;
    const zeile = this.db.transaction(() => {
      const info = this.st.jobNeu.run({
        drucker_id: drucker.id, fingerabdruck: j.fingerabdruck, fingerabdruck_art: j.fingerabdruck_art,
        datei: j.datei, start: j.start ?? null, start_quelle: j.start_quelle, ende: j.ende, ende_quelle: j.ende_quelle,
        ergebnis: j.ergebnis, fehlercode: j.fehlercode ?? null, prozent_max: j.prozent_max ?? null, schleifen_erkannt: 0,
        druckdatei_id: null, slots_json: JSON.stringify((zustand && zustand.slots) || []),
        geprueft: j.geprueft === 0 ? 0 : 1, notiz: null,
      });
      const id = Number(info.lastInsertRowid);
      const treffer = zuordnung.finden(this.db, j.datei, { modell: drucker.modell });
      this.auftragVerknuepfen(id, drucker.id, { druckdateiId: treffer ? treffer.id : null, bis: j.ende });
      this.auswerten(id, {
        drucker, filamentMm: a.filamentMm, slots: zustand && zustand.slots, jetzt, zeitenSchaetzen: true,
      });
      // gesehen: lief vor dem App-Start (Ende geschätzt) · ungesehen: nie laufend gesehen
      this.st.spur.run(drucker.id, jetzt, 'nachtrag', j.ende_quelle === 'geschaetzt' ? 'gesehen' : 'ungesehen',
        `Job #${id} nachgetragen (${j.ergebnis})`, id);
      return this.st.job.get(id);
    })();
    if (zeile) this.abschlussMerken(zeile, jetzt);
    return zeile;
  }

  wiederoeffnen(drucker, a, jetzt) {
    let nachtrag = false;
    const zeile = this.db.transaction(() => {
      const vorher = this.st.job.get(a.jobId);
      const r = this.st.jobWiederoeffnen.run(a.jobId);
      if (r.changes !== 1) return null;
      this.st.lagerLoeschen.run(a.jobId);
      this.st.spulenLoeschen.run(a.jobId);
      // nur ein Nachtrag bekommt einen neuen Start – beobachtete Abschlüsse behalten ihren
      nachtrag = Boolean(vorher && vorher.ende_quelle === 'nachgetragen' && a.start != null);
      if (nachtrag) this.st.jobStartNeu.run(a.start, a.start_quelle || 'beobachtet', a.jobId);
      // „unbekannt" läuft mit neuer Kennung weiter (erkennung.unbekanntLaeuftWeiter)
      if (a.fingerabdruck) this.st.jobAufwerten.run(a.fingerabdruck, a.fingerabdruck_art, a.jobId);
      const grund = a.grund || (vorher && vorher.ende_quelle === 'nachgetragen' ? 'nachtrag' : 'ruecknahme');
      this.st.spur.run(drucker.id, jetzt, 'wiedergeoeffnet', grund,
        t('Print #{id} reopened ({grund}{kennung})', { id: a.jobId, grund: spurText(grund), kennung: a.fingerabdruck ? t(', new identification') : '' }), a.jobId);
      const job = this.st.job.get(a.jobId);
      this.auftragAktualisieren(job);
      return job;
    })();
    if (zeile) {
      this.offene.set(drucker.id, speicherJob(zeile, {
        zuletztGesehen: jetzt, gespeichertUm: jetzt, abbruchAltCode: a.abbruchAltCode ?? null,
      }));
      this.abschluesse.delete(drucker.id);
      if (nachtrag) this.log.log(`[jobs ${drucker.id}] added print #${zeile.id} starts running – reopened, new start (${zeile.start_quelle})`);
    }
    return zeile;
  }

  // Offener Job läuft nach einer Lücke weiter (erkennung.fortsetzungPruefen): eine neue Kennung übernehmen
  // (ohne bleibt die gespeicherte – in DB und Speicher, nie NULL), ohne Stromausfall-Code „bitte prüfen", Spur schreiben
  fortsetzen(drucker, a, jetzt) {
    const job = this.offene.get(drucker.id);
    if (!job || job.id !== a.jobId) return null;
    const kennung = a.fingerabdruck || null;
    const zeile = this.db.transaction(() => {
      const r = this.st.jobFortsetzen.run({
        id: a.jobId, fingerabdruck: kennung, art: kennung ? (a.fingerabdruck_art ?? null) : null,
        geprueft: a.geprueft === 0 ? 0 : 1,
      });
      if (r.changes !== 1) return null;
      this.st.spur.run(drucker.id, jetzt, 'fortgesetzt', a.grund,
        kennung ? t('Print #{id} resumed with a new identification ({grund}, {prozent} %)', { id: a.jobId, grund: spurText(a.grund), prozent: a.prozent })
          : t('Print #{id} resumed after a gap ({grund}, {prozent} %)', { id: a.jobId, grund: spurText(a.grund), prozent: a.prozent }), a.jobId);
      return this.st.job.get(a.jobId);
    })();
    if (!zeile) return null;
    job.fingerabdruck = zeile.fingerabdruck;
    job.fingerabdruck_art = zeile.fingerabdruck_art;
    this.log.log(`[jobs ${drucker.id}] print #${zeile.id} resumed after a gap (${a.grund}${kennung ? ', new identification' : ''})`);
    return zeile;
  }

  // „fehlgeschlagen" → „abgebrochen" (Abbruch-Code kam erst nach FAILED). Fehlercode wie beim
  // Schließen: ein roter Grund (auch der im Lauf gemerkte) bleibt, ein gelber weicht dem Abbruch-Code.
  umstufen(drucker, a) {
    const vorher = this.st.job.get(a.jobId);
    if (!vorher) return null;
    const e = vorher.fehlercode ? eintragAusCode(vorher.fehlercode, drucker && drucker.modell) : null;
    const rot = Boolean(e) && kommtInFrage(e) && e.stufe !== 'normal';
    const fehlercode = rot ? vorher.fehlercode : (a.fehlercode ?? vorher.fehlercode ?? null);
    const r = this.st.jobUmstufen.run({ id: a.jobId, fehlercode });
    if (r.changes !== 1) return null;
    const zeile = this.st.job.get(a.jobId);
    const la = this.abschluesse.get(drucker.id);
    if (la && la.id === zeile.id) la.ergebnis = zeile.ergebnis;
    return zeile;
  }

  abschlussMerken(zeile, jetzt, abbruchStehend = null) {
    this.abschluesse.set(zeile.drucker_id, {
      id: zeile.id, fingerabdruck: zeile.fingerabdruck, fingerabdruck_art: zeile.fingerabdruck_art,
      datei: zeile.datei, ergebnis: zeile.ergebnis, abbruchStehend, zeit: jetzt,
    });
  }

  // ---- Auswertung eines abgeschlossenen Jobs (immer innerhalb einer Transaktion) ----
  //  optionen: drucker, filamentMm, slots, jetzt,
  //            datei (erzwungene Druckdatei), platten / gramm (Handwerte),
  //            plattenBehalten, grammBehalten, zeitenSchaetzen,
  //            auftragBehalten (Ergebnis unverändert → Druckauftrag nicht anfassen)
  auswerten(jobId, optionen = {}) {
    const job = this.st.job.get(jobId);
    if (!job || job.ergebnis === 'laeuft') return job;
    const drucker = optionen.drucker || this.st.drucker.get(job.drucker_id);
    let pruefen = false;

    let datei = optionen.datei || (job.druckdatei_id ? this.st.datei.get(job.druckdatei_id) : null);
    if (!datei) datei = zuordnung.finden(this.db, job.datei, { modell: drucker && drucker.modell });
    if (!datei && job.auftrag_id) {
      const auftrag = this.st.auftrag.get(job.auftrag_id);
      if (auftrag) datei = this.st.datei.get(auftrag.druckdatei_id) || null;
      if (datei) pruefen = true; // nur über den Druckauftrag zugeordnet → bitte bestätigen
    }

    // Platten
    let platten = { platten_ist: job.platten_ist, platten_quelle: job.platten_quelle };
    if (optionen.platten != null) {
      platten = { platten_ist: optionen.platten, platten_quelle: 'manuell' };
    } else if (!optionen.plattenBehalten) {
      const p = plattenBerechnen(job.ergebnis, datei, job.prozent_max);
      platten = { platten_ist: p.platten_ist, platten_quelle: p.platten_quelle };
      if (p.pruefen) pruefen = true;
    }

    // Gramm
    let gramm = { gramm_ist: job.gramm_ist, gramm_quelle: job.gramm_quelle };
    if (optionen.gramm != null) {
      gramm = { gramm_ist: runden1(optionen.gramm), gramm_quelle: 'manuell' };
    } else if (!optionen.grammBehalten) {
      gramm = grammBerechnen({
        ergebnis: job.ergebnis, datei, plattenIst: platten.platten_ist, prozentMax: job.prozent_max,
        filamentMm: optionen.filamentMm, dichte: this.dichteFuer(datei, optionen.slots, job.drucker_id),
      });
    }

    // Zeiten beim Nachtragen aus dem Katalog schätzen
    let { start, start_quelle: startQuelle, ende } = job;
    if (optionen.zeitenSchaetzen && datei && datei.minuten_platte) {
      const dauerMs = datei.minuten_platte * Math.max(1, Number(datei.platten) || 1) * 60000;
      if (start == null && ende != null) {
        start = ende - dauerMs;
        startQuelle = 'geschaetzt';
      } else if (start != null && job.ende_quelle === 'nachgetragen' && job.ergebnis === 'fertig') {
        ende = Math.max(start, Math.min(ende, start + dauerMs));
      }
    }

    this.st.jobWerte.run({
      id: job.id, druckdatei_id: datei ? datei.id : null,
      platten_ist: platten.platten_ist ?? null, platten_quelle: platten.platten_quelle ?? null,
      gramm_ist: gramm.gramm_ist ?? null, gramm_quelle: gramm.gramm_quelle ?? null,
      start: start ?? null, start_quelle: startQuelle ?? null, ende: ende ?? null, pruefen: pruefen ? 1 : 0,
    });
    const neu = this.st.job.get(job.id);
    this.lagerNeuBuchen(neu, datei, optionen.jetzt);
    if (!optionen.auftragBehalten) this.auftragAktualisieren(neu);
    return neu;
  }

  // Material: eingesetzte Rolle (DB) → Druckdatei → Meldung des Druckers → Vorgabe
  dichteFuer(datei, slots, druckerId = null) {
    const rolle = druckerId ? this.st.spuleMaterial.get(druckerId) : null;
    let code = (rolle && rolle.material) || (datei && datei.material);
    if (!code && Array.isArray(slots) && slots.length) {
      const s = slots.find((x) => x && x.aktiv) || slots[0];
      code = s && s.material;
    }
    const z = code ? this.st.dichte.get(String(code).toUpperCase()) : null;
    return z && z.dichte ? z.dichte : DICHTE_VORGABE;
  }

  // Druckbuchungen eines Jobs neu schreiben. Teile, die NACH dem Druckende
  // gezählt wurden (Inventur/Korrektur), bleiben unangetastet: Die Zählung
  // enthält den Druck schon – neu buchen oder löschen würde den Bestand verfälschen.
  // Eine vorhandene Buchung bleibt auch, wenn erst nach IHRER Zeit gezählt wurde
  // (Zeiten von Hand: das Ende kann danach später liegen) – sie steckt in der Zählung.
  lagerNeuBuchen(job, datei, jetzt) {
    const zeitpunkt = job.ende || jetzt || Date.now();
    const eingefroren = (teilId, seit = zeitpunkt) => {
      const r = this.st.letzteZaehlung.get(teilId);
      return Boolean(r && r.zeit != null && Math.min(seit, zeitpunkt) <= r.zeit);
    };
    for (const b of this.st.lagerDesJobs.all(job.id)) {
      if (!eingefroren(b.teil_id, b.zeit)) this.st.lagerBuchungLoeschen.run(b.id);
    }
    if (job.ergebnis !== 'fertig' || !datei || !(job.platten_ist > 0)) return 0;
    if (einstellung(this.db, 'lagerquelle', 'lokal') !== 'lokal') return 0; // nie beide Quellen addieren
    let n = 0;
    for (const tl of this.st.teileDerDatei.all(datei.id)) {
      if (eingefroren(tl.teil_id)) continue;
      const menge = tl.stueck_platte * job.platten_ist;
      if (menge > 0) n += this.st.lagerBuchen.run(tl.teil_id, zeitpunkt, menge, job.id, null).changes;
    }
    return n;
  }

  // Nach Korrektur/Zuordnung: Filamentverbrauch auf DENSELBEN Spulen anpassen
  // (nicht auf die Spule umbuchen, die heute im Slot steckt). Ohne bisherige
  // Buchung bucht der Filament-Dienst beim Ereignis „abgeschlossen".
  // Eine Rolle, die NACH dem Druck nachgewogen wurde, behält ihre Buchung (wie das
  // Lager nach einer Zählung): Der gewogene Rest enthält den Druck schon – anpassen
  // würde die Differenz doppelt abziehen.
  spulenAnpassen(buchungen, grammAlt, grammNeu) {
    if (!buchungen.length || grammAlt === grammNeu) return;
    const neu = -(Number(grammNeu) || 0);
    // Rollenwechsel mitten im Druck: die alte (leere) Rolle hat ihren Rest ganz
    // abgegeben – ihr Anteil bleibt, die Differenz geht auf die eingesetzte Rolle.
    const fest = buchungen.filter((b) => b.status === 'leer' || b.eingefroren);
    const beweglich = buchungen.filter((b) => b.status !== 'leer' && !b.eingefroren);
    if (fest.length && beweglich.length) {
      const festSumme = fest.reduce((a, b) => a + b.gramm, 0); // negativ
      const rest = Math.min(0, neu - festSumme);
      beweglich.forEach((b, i) => this.st.spulenGramm.run(i === 0 ? Math.round(rest * 10) / 10 : 0, b.id));
      return;
    }
    if (buchungen.some((b) => b.eingefroren)) return; // nur nachgewogene (und leere) Rollen → nichts ändern
    const summe = buchungen.reduce((a, b) => a + b.gramm, 0);
    buchungen.forEach((b, i) => {
      const anteil = summe ? b.gramm / summe : (i === 0 ? 1 : 0);
      this.st.spulenGramm.run(Math.round(neu * anteil * 10) / 10, b.id);
    });
  }


  auftragAktualisieren(job) {
    if (!job || !job.auftrag_id) return;
    const a = this.st.auftrag.get(job.auftrag_id);
    if (!a) return;
    const meiner = a.job_id === job.id;
    const frei = a.job_id == null && a.status === 'geplant';
    if (job.ergebnis === 'fertig') {
      if (meiner || frei) this.st.auftragFertig.run(job.ende, job.id, job.drucker_id, a.id);
    } else if (FEHLSCHLAG.has(job.ergebnis)) {
      if (meiner) this.st.auftragZurueck.run(a.id);
    } else if (job.ergebnis === 'laeuft') {
      if (meiner || frei) this.st.auftragGestartet.run(job.id, job.drucker_id, job.start, a.id);
    } else if (job.ergebnis === 'unbekannt') {
      if (meiner && a.status === 'fertig') this.st.auftragGestartet.run(job.id, job.drucker_id, job.start, a.id);
    }
  }

  // ---- Bedienung aus der Oberfläche ----

  // Druck von Hand nachtragen (z. B. Ender ohne Live-Daten)
  nachtragenManuell(e, jetzt = Date.now()) {
    const drucker = this.st.drucker.get(String(e.druckerId || ''));
    if (!drucker) throw new Error(t('Printer unknown.'));
    const ergebnis = e.ergebnis || 'fertig';
    if (!ERGEBNISSE.includes(ergebnis)) throw new Error(t('Result invalid.'));
    const dd = e.druckdateiId ? this.st.datei.get(Number(e.druckdateiId)) : null;
    if (e.druckdateiId && !dd) throw new Error(t('Print file not found.'));
    const datei = String(e.datei || '').trim() || (dd ? dd.name : '');
    if (!datei) throw new Error(t('Please enter a file or print file.'));
    const start = Number(e.start);
    if (!Number.isFinite(start) || start <= 0) throw new Error(t('Please enter the start.'));
    if (start > jetzt + ZUKUNFT_MS) throw new Error(t('The start is in the future.'));
    const datei2 = dd || zuordnung.finden(this.db, datei, { modell: drucker.modell });
    const plattenDatei = datei2 ? Math.max(1, Number(datei2.platten) || 1) : 1;
    let platten = e.platten == null || e.platten === '' ? null : Number(e.platten);
    if (platten != null && (!Number.isInteger(platten) || platten < 0 || platten > 999)) throw new Error(t('Plates invalid.'));
    let ende = e.ende == null || e.ende === '' ? null : Number(e.ende);
    if (ende == null && datei2 && datei2.minuten_platte) ende = start + datei2.minuten_platte * (platten || plattenDatei) * 60000;
    if (ende == null || !Number.isFinite(ende)) throw new Error(t('Please enter the end.'));
    if (ende < start) throw new Error(t('The end is before the start.'));
    if (platten == null) platten = ergebnis === 'fertig' ? null : 0;
    const gramm = e.gramm == null || e.gramm === '' ? null : Number(e.gramm);
    if (gramm != null && (!Number.isFinite(gramm) || gramm < 0)) throw new Error(t('Grams invalid.'));

    return this.db.transaction(() => {
      const info = this.st.jobNeu.run({
        drucker_id: drucker.id, fingerabdruck: `manuell:${crypto.randomUUID()}`, fingerabdruck_art: 'manuell',
        datei, start, start_quelle: 'manuell', ende, ende_quelle: 'manuell', ergebnis, fehlercode: null,
        prozent_max: ergebnis === 'fertig' ? 100 : null, schleifen_erkannt: 0,
        druckdatei_id: datei2 ? datei2.id : null, slots_json: null, geprueft: 1,
        notiz: e.notiz ? String(e.notiz).slice(0, 500) : null,
      });
      const id = Number(info.lastInsertRowid);
      this.auftragVerknuepfen(id, drucker.id, { druckdateiId: datei2 ? datei2.id : null, bis: ende });
      return this.auswerten(id, { drucker, datei: datei2 || undefined, platten, gramm, jetzt });
    })();
  }

  bestaetigen(id) {
    const r = this.db.prepare('UPDATE job SET geprueft = 1 WHERE id = ?').run(Number(id));
    return r.changes ? this.st.job.get(Number(id)) : null;
  }

  // Ergebnis/Platten/Gramm/Zeiten korrigieren → Lager neu buchen (löschen + einfügen).
  //  start/ende (ms; null = unverändert) = Zeiten von Hand: vor der Auswertung gesetzt, damit
  //  Lagerbuchungen und Druckauftrag (beendet) das neue Ende bekommen; Spulenbuchungen ziehen
  //  danach mit. Laufende Drucke nicht – ihr Start steht auch im Speicher der Erkennung.
  korrigieren(id, { ergebnis, platten, gramm, notiz, start, ende } = {}, jetzt = Date.now()) {
    return this.db.transaction(() => {
      const job = this.st.job.get(Number(id));
      if (!job) throw new Error(t('Print not found.'));
      if (job.ergebnis === 'laeuft') throw new Error(t('Running prints cannot be corrected.'));
      const neuErgebnis = ergebnis == null || ergebnis === '' ? job.ergebnis : ergebnis;
      if (!ERGEBNISSE.includes(neuErgebnis)) throw new Error(t('Result invalid.'));
      const p = platten == null || platten === '' ? null : Number(platten);
      if (p != null && (!Number.isInteger(p) || p < 0 || p > 999)) throw new Error(t('Plates invalid.'));
      const g = gramm == null || gramm === '' ? null : Number(gramm);
      if (g != null && (!Number.isFinite(g) || g < 0)) throw new Error(t('Grams invalid.'));
      const zeiten = this.zeitenPruefen(job, { start, ende }, jetzt);
      // frischer Nachtrag mit gesperrtem Ende (endeGesperrt): die Korrektur bestätigt ihn nicht
      const geprueft = endeGesperrt(job, jetzt) ? (job.geprueft ? 1 : 0) : 1;
      const ergebnisGeaendert = neuErgebnis !== job.ergebnis;
      this.db.prepare('UPDATE job SET ergebnis = ?, geprueft = ?, notiz = COALESCE(?, notiz) WHERE id = ?')
        .run(neuErgebnis, geprueft, notiz ? String(notiz).slice(0, 500) : null, job.id);
      if (zeiten) this.st.jobZeiten.run({ id: job.id, ...zeiten });
      // eingefroren gegen das (neue) Ende – auch ohne Zeitänderung, sonst taute eine von einer
      // früheren Zeitkorrektur eingefrorene Buchung wieder auf
      const spulen = this.st.spulenDesJobsBis.all({ id: job.id, ende: zeiten ? zeiten.ende : job.ende });
      const neu = this.auswerten(job.id, {
        platten: p, gramm: g, jetzt,
        plattenBehalten: p == null && !ergebnisGeaendert && job.platten_quelle === 'manuell',
        grammBehalten: g == null && ['drucker', 'manuell'].includes(job.gramm_quelle),
      });
      this.spulenAnpassen(spulen, job.gramm_ist, neu ? neu.gramm_ist : job.gramm_ist);
      if (zeiten && zeiten.ende != null) this.st.spulenZeit.run({ id: job.id, ende: zeiten.ende });
      // Korrektur durch den Nutzer gilt als geprüft (auch wenn geschätzt) – außer bei gesperrtem Ende (oben)
      this.db.prepare('UPDATE job SET geprueft = ? WHERE id = ?').run(geprueft, job.id);
      return { ...neu, geprueft };
    })();
  }

  // Zeiten von Hand prüfen → null (keine Änderung) | { start, start_quelle, ende, ende_quelle }
  zeitenPruefen(job, { start, ende } = {}, jetzt = Date.now()) {
    const ms = (wert, name) => {
      if (wert == null || wert === '') return null;
      const n = Number(wert);
      if (!Number.isFinite(n) || n <= 0) throw new Error(t('{name} invalid.', { name }));
      return Math.round(n);
    };
    const s = ms(start, t('Start'));
    const e = ms(ende, t('End'));
    const startNeu = s != null && s !== job.start;
    const endeNeu = e != null && e !== job.ende;
    if (!startNeu && !endeNeu) return null;
    if (startNeu && s > jetzt + ZUKUNFT_MS) throw new Error(t('The start is in the future.'));
    if (endeNeu && e > jetzt + ZUKUNFT_MS) throw new Error(t('The end is in the future.'));
    // Tippfehler (z. B. falsches Jahr): höchstens 7 Tage vom bisherigen Wert des Feldes
    // (ohne ihn: vom anderen Feld) – sonst verschwände der Druck aus jedem Zeitfenster
    const weitWeg = (neu, bisher, anderes) => {
      const bezug = bisher != null ? bisher : anderes;
      return bezug != null && Math.abs(neu - bezug) > ABWEICHUNG_MS;
    };
    if ((startNeu && weitWeg(s, job.start, job.ende)) || (endeNeu && weitWeg(e, job.ende, job.start))) {
      throw new Error(t('The time is more than 7 days off – please check.'));
    }
    const neuStart = startNeu ? s : job.start;
    const neuEnde = endeNeu ? e : job.ende;
    if (neuStart != null && neuEnde != null && neuEnde < neuStart) throw new Error(t('The end is before the start.'));
    // Nachtrag (App war aus) in seiner ersten Stunde: druckt der Drucker ihn doch noch, öffnet
    // die Erkennung ihn wieder – nur solange sein Ende als nachgetragen gilt (endeGesperrt)
    if (endeNeu && endeGesperrt(job, jetzt)) {
      throw new Error(t('The added print is less than an hour old – if it is still running, HEX-FARM reopens it. Please correct the end later.'));
    }
    const punkt = (a, b) => (a != null ? a : b); // ohne Start: das Ende als Zeitpunkt
    const k = this.st.ueberschneidung.get({
      drucker: job.drucker_id, id: job.id,
      neuStart: punkt(neuStart, neuEnde), neuEnde: punkt(neuEnde, IMMER),
      altStart: punkt(job.start, job.ende), altEnde: punkt(job.ende, IMMER),
    });
    if (k) {
      throw new Error(k.ergebnis === 'laeuft'
        ? t('The times reach into the running print #{id} on the same printer.', { id: k.id })
        : t('The times overlap with print #{id} on the same printer – please check its times first.', { id: k.id }));
    }
    return {
      start: neuStart, start_quelle: startNeu ? 'manuell' : job.start_quelle,
      ende: neuEnde, ende_quelle: endeNeu ? 'manuell' : job.ende_quelle,
    };
  }

  // Druckdatei zuordnen oder ändern (+ Muster lernen) – laufende und abgeschlossene Jobs.
  //  lernen:       Muster lernen (zuordnung.lernen, für das Modell dieses Druckers); andere
  //                NICHT zugeordnete Jobs mit gleichem normalisiertem Dateinamen werden mit
  //                zugeordnet – nur wenn gelernt oder bestätigt wurde.
  //  alleGleichen: hatte der Job vorher eine ANDERE Druckdatei (alt), werden auch die Jobs
  //                mit gleichem normalisiertem Dateinamen umgebucht, die noch auf alt stehen
  //                (laufend oder abgeschlossen) – nur von Druckern desselben Modells.
  //                Gleichnamige Jobs auf einer dritten Druckdatei bleiben, wie sie sind.
  //  Mitgenommen wird in beiden Fällen nur, wo die Druckdatei zum Modell des Druckers passt
  //  und der Katalog (nach dem Lernen) für dieses Modell genau sie liefert.
  //  Abgeschlossene Jobs werden neu ausgewertet (Lager neu, Gramm neu außer vom Drucker
  //  oder von Hand, Spulenbuchungen angepasst); laufende bekommen nur die neue Druckdatei,
  //  gebucht wird beim Druckende. Jeder Job wird höchstens einmal bearbeitet.
  //  Das Ergebnis eines Jobs ändert sich dabei nicht: Druckaufträge bleiben, wie sie sind,
  //  und ein schon geprüfter Job bleibt geprüft, solange seine Plattenzahl gleich bleibt.
  //  Ziel = bisherige Druckdatei → der Job selbst wird nicht neu gebucht (lernen darf das
  //  Muster bestätigen und nicht zugeordnete Gleichnamige mitnehmen).
  //  Von Hand nachgetragen mit gewählter Druckdatei: datei ist nur deren Name → weder
  //  lernen noch Gleichnamige (sonst wanderte der Druckdatei-Name als Muster mit).
  // → { job, gelernt, konflikt, auch, weitere: [job…], uebrig, alt: { id, name } | null, neu: { id, name }, unveraendert }
  //    konflikt, auch: aus zuordnung.lernen (konflikt → nichts gelernt; auch: weitere umgelenkte Modelle)
  //    uebrig:   gleichnamige Jobs desselben Modells auf alt, die „alle" nicht mitnahm
  zuordnen(jobId, druckdateiId, { lernen = true, alleGleichen = false } = {}, jetzt = Date.now()) {
    return this.db.transaction(() => {
      const job = this.st.job.get(Number(jobId));
      if (!job) throw new Error(t('Print not found.'));
      const dd = this.st.datei.get(Number(druckdateiId));
      if (!dd) throw new Error(t('Print file not found.'));
      const drucker = this.st.drucker.get(job.drucker_id);
      const bisher = job.druckdatei_id != null ? this.st.datei.get(job.druckdatei_id) : null;
      const alt = job.druckdatei_id != null ? { id: job.druckdatei_id, name: bisher ? bisher.name : `#${job.druckdatei_id}` } : null;
      const ziel = { id: dd.id, name: dd.name };
      const unveraendert = Boolean(alt && alt.id === dd.id);
      // Dateiname, über den gelernt und Gleichnamige gesucht werden (ohne Namen: nichts davon)
      const namen = new Set(this.st.dateiNamen.all().map((d) => zuordnung.normalisieren(d.name)));
      const norm = nurDruckdateiName(job, namen) ? '' : zuordnung.normalisieren(job.datei);
      let lern = { gelernt: false, bestaetigt: false, konflikt: null, auch: [] };
      if (lernen && norm) lern = zuordnung.lernen(this.db, job.datei, dd.id, { modell: drucker && drucker.modell });

      const setzen = this.db.prepare('UPDATE job SET druckdatei_id = ? WHERE id = ?');
      const einen = (j) => {
        setzen.run(dd.id, j.id);
        if (j.ergebnis === 'laeuft') return this.st.job.get(j.id);
        const spulen = this.st.spulenDesJobsBis.all({ id: j.id, ende: j.ende });
        const neu = this.auswerten(j.id, {
          drucker, datei: dd, jetzt, auftragBehalten: true,
          plattenBehalten: j.platten_quelle === 'manuell',
          grammBehalten: ['drucker', 'manuell'].includes(j.gramm_quelle),
        });
        this.spulenAnpassen(spulen, j.gramm_ist, neu ? neu.gramm_ist : j.gramm_ist);
        // schon geprüft, gleiche (geschätzte) Plattenzahl → nicht erneut „bitte prüfen"
        if (neu && j.geprueft && !neu.geprueft && neu.platten_ist === j.platten_ist) {
          this.st.jobGeprueft.run(j.id);
          return { ...neu, geprueft: 1 };
        }
        return neu;
      };
      const haupt = unveraendert ? job : einen(job);
      // weitere Jobs mit gleichem normalisiertem Dateinamen – nur wo der Katalog (Stand nach
      // dem Lernen) für das Modell ihres Druckers genau diese Druckdatei liefert
      const modellVon = new Map(this.st.druckerModelle.all().map((d) => [d.id, String(d.modell || '').trim().toUpperCase()]));
      const eigenesModell = modellVon.get(job.drucker_id) || '';
      const katalog = norm ? this.st.aktiveDateien.all() : [];
      const liefertZiel = (j) => {
        const modell = modellVon.get(j.drucker_id) || null;
        if (!zuordnung.passtModell(dd, modell)) return false;
        const tl = zuordnung.findenIn(katalog, j.datei, { modell });
        return Boolean(tl && tl.id === dd.id);
      };
      const erledigt = new Set([job.id]);
      const weitere = [];
      let uebrig = 0;
      const mitnehmen = (kandidaten, { gleichesModell = false } = {}) => {
        for (const j of kandidaten) {
          if (erledigt.has(j.id) || zuordnung.normalisieren(j.datei) !== norm) continue;
          if (gleichesModell && (modellVon.get(j.drucker_id) || '') !== eigenesModell) continue;
          if (!liefertZiel(j)) {
            if (gleichesModell) uebrig += 1;
            continue;
          }
          erledigt.add(j.id);
          weitere.push(einen(j));
        }
      };
      if (norm && lernen && (lern.gelernt || lern.bestaetigt)) {
        mitnehmen(this.db.prepare('SELECT * FROM job WHERE druckdatei_id IS NULL AND id != ? AND datei IS NOT NULL').all(job.id));
      }
      if (norm && alleGleichen && alt && !unveraendert) {
        mitnehmen(this.db.prepare('SELECT * FROM job WHERE druckdatei_id = ? AND id != ? AND datei IS NOT NULL ORDER BY id').all(alt.id, job.id),
          { gleichesModell: true });
      }
      return { job: haupt, gelernt: lern.gelernt, konflikt: lern.konflikt || null, auch: lern.auch || [], weitere, uebrig, alt, neu: ziel, unveraendert };
    })();
  }
}

// Von Hand nachgetragen und nur die Druckdatei gewählt (kein Dateiname eingegeben):
// job.datei ist dann deren Name. namen: Set der normalisierten Namen aller Druckdateien.
// Protokoll-Seite und zuordnen() prüfen damit gleich.
function nurDruckdateiName(job, namen) {
  return Boolean(job && job.fingerabdruck_art === 'manuell' && namen.has(zuordnung.normalisieren(job.datei)));
}

module.exports = { Protokoll, plattenBerechnen, grammBerechnen, speicherJob, nurDruckdateiName, ERGEBNISSE, SPEICHER_MS, SPUREN };
