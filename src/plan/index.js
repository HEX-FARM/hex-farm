// ============================================================
//  Dienst „plan": sammelt Daten aus DB + Manager und ruft die reine
//  Berechnung (druckplan.js). Verwaltet Druckaufträge:
//    geplant (Warteschlange, warteschlange.js) → gestartet (an Drucker) → fertig | verworfen
//  Aufträge schließt in der Regel der Jobs-Dienst (Verknüpfung job.auftrag_id; Fehlschlag →
//  zurück an die Spitze der Warteschlange). Hier:
//    • „gestartet an" (Seite): ein Lauf wird abgeteilt. Druckt der Drucker gerade ohne Auftrag
//      (Datei unbekannt oder dieselbe), ist es dieser Druck → sofort verknüpft; läuft dieselbe
//      Datei schon als Auftrag, wird abgelehnt (sonst zählte ein Druck doppelt).
//    • Warteschlange (W1): ein Druck mit bekannter Druckdatei ohne Auftrag – beim Öffnen
//      ('geoeffnet') oder sobald der Name nachkommt bzw. von Hand gewählt wird ('datei') – nimmt
//      den ersten passenden geplanten Auftrag; eben „gestartet an" gemeldete Aufträge dieses
//      Druckers ohne Job gehen dann an die Spitze zurück. Nachgetragene und von Hand eingetragene
//      Drucke zählen am Ende ('abgeschlossen').
//    • druckauftrag.verknuepfung: 'warteschlange' (automatisch) und 'geraten' (ohne bekannte Datei
//      verknüpft) folgen der Druckdatei – passt sie, sobald sie feststeht oder korrigiert wird, nicht
//      mehr, geht der Auftrag an die Spitze zurück (auch wenn er schon als fertig galt) und der Druck
//      zählt aus der Warteschlange. Von Hand gemeldete mit passender Datei (NULL) bleiben bei ihrem Druck.
//    • die Lücke „gestartet an" erst nach Druckbeginn (jobAbgeschlossen)
//  vorschlagFuer(druckerId): Vorschlag des zuletzt gerechneten Plans für einen freien Drucker
//  (Backup auf der Karte, wenn die Warteschlange nichts Passendes hat). Nie während einer Anfrage
//  gerechnet: ist der Stand älter als 60 s oder der Drucker seitdem frei geworden, wird im
//  Hintergrund neu gerechnet (setImmediate, höchstens alle 5 s) – die nächste Karte zeigt ihn.
// ============================================================
const druckplan = require('./druckplan');
const lager = require('./lager');
const bedarfModul = require('./bedarf');
const verkaufModul = require('./verkauf');
const warteschlange = require('./warteschlange');
const { einstellung } = require('../db');
const vorgaben = require('../vorgaben');
const { materialRest } = require('../filament/spulen');
const { t, T } = require('../sprache');

// Status eines Auftrags in Meldungen – deutsch die Schlüssel selbst
const STATUS_WORT = { gestartet: T('started'), fertig: T('finished'), verworfen: T('discarded') };

const { spulenMaterialLaden, SPITZE_SQL } = warteschlange;
const VORSCHLAG_MAX_MS = 5 * 60000; // älter: kein Backup-Vorschlag auf der Karte
const VORSCHLAG_NEU_MS = 60000; // älter: im Hintergrund neu rechnen (wie die Abzeichen)
const VORSCHLAG_ABSTAND_MS = 5000; // höchstens so oft
const ANGELEGT_TOLERANZ_MS = 2 * 60000; // Auftrag kurz nach dem Druckstart angelegt (Uhr des Druckers)
const AM_ENDE = new Set(['erkennung', 'nachtragen', 'manuell']); // Abschlüsse, die aus der Warteschlange zählen

// Druckdateien inkl. Teile je Platte
function druckdateienLaden(db) {
  const dateien = db.prepare('SELECT * FROM druckdatei ORDER BY name, id').all();
  const teile = db.prepare('SELECT druckdatei_id, teil_id, stueck_platte FROM druckdatei_teil').all();
  const jeDatei = new Map(dateien.map((d) => [d.id, { ...d, teile: [] }]));
  for (const tl of teile) {
    const d = jeDatei.get(tl.druckdatei_id);
    if (d) d.teile.push({ teil_id: tl.teil_id, stueck_platte: tl.stueck_platte });
  }
  return [...jeDatei.values()];
}

function erstellen(ctx) {
  const { db } = ctx;
  const log = ctx.log || console;
  const jetzt = typeof ctx.uhr === 'function' ? ctx.uhr : () => Date.now();

  const st = {
    auftrag: db.prepare('SELECT * FROM druckauftrag WHERE id = ?'),
    offene: db.prepare("SELECT * FROM druckauftrag WHERE status IN ('geplant', 'gestartet') ORDER BY erstellt, id"),
    neu: db.prepare(`INSERT INTO druckauftrag (druckdatei_id, platten, status, drucker_id, job_id, erstellt, gestartet, reihenfolge,
        drucker_ziel, verknuepfung)
      VALUES (@druckdatei_id, @platten, @status, @drucker_id, @job_id, @erstellt, @gestartet, @reihenfolge, @drucker_ziel, @verknuepfung)`),
    laufend: db.prepare("SELECT id, druckdatei_id, auftrag_id, start FROM job WHERE drucker_id = ? AND ergebnis = 'laeuft'"),
    job: db.prepare('SELECT id, drucker_id, druckdatei_id, auftrag_id, ergebnis, start, ende FROM job WHERE id = ?'),
    jobVerknuepfen: db.prepare('UPDATE job SET auftrag_id = ? WHERE id = ? AND auftrag_id IS NULL'),
    zurSpitze: db.prepare(`UPDATE druckauftrag SET status = 'geplant', drucker_id = NULL, job_id = NULL, gestartet = NULL,
      beendet = NULL, verknuepfung = NULL, reihenfolge = ${SPITZE_SQL} WHERE id = ?`),
  };
  const LOESBAR = new Set(['warteschlange', 'geraten']); // Verknüpfungen, die der Druckdatei folgen
  let letzteFreie = null; // { zeit, jeDrucker: Map(drucker_id → vorschlag), frei: Set(drucker_id) } aus dem letzten Plan ohne Filter
  let neuGeplant = null; // setImmediate-Handle

  const druckerVon = (id) => (ctx.manager && ctx.manager.drucker && ctx.manager.drucker.get(id))
    || db.prepare('SELECT * FROM drucker WHERE id = ?').get(id);

  function daten() {
    const bedarf = bedarfModul.bedarfLesen(db);
    const stueckliste = db.prepare(`SELECT at.sku, at.teil_id, at.menge FROM artikel_teil at
      JOIN artikel a ON a.sku = at.sku WHERE a.aktiv = 1`).all();
    const laufend = db.prepare(`SELECT id, drucker_id, druckdatei_id, platten_ist AS platten, auftrag_id
      FROM job WHERE ergebnis = 'laeuft' AND druckdatei_id IS NOT NULL`).all()
      .map((j) => ({ ...j, platten: j.platten || undefined }));
    const zeit = jetzt();
    const verkauf = verkaufModul.lesen(db, zeit); // Bestseller-Vorrat (Stufe 4) aus dem letzten Stand der Bedarfsquelle
    return {
      bedarfInfo: bedarf,
      bedarf: bedarf.eintraege,
      verkaufInfo: verkauf,
      verkauf: verkauf.je_sku,
      vorratTage: verkauf.tage,
      stueckliste,
      teile: db.prepare('SELECT * FROM teil').all(),
      bestand: lager.bestand(db),
      druckdateien: druckdateienLaden(db),
      auftraege: st.offene.all(),
      laufend,
      drucker: ctx.manager ? ctx.manager.liste() : [],
      spulenMaterial: spulenMaterialLaden(db),
      materialVorgabe: vorgaben.material(db),
      filamentRest: materialRest(db),
      jetzt: zeit,
    };
  }

  function berechnen(optionen = {}) {
    const d = daten();
    const erg = druckplan.berechnen(d, optionen);
    if (!optionen.modell) {
      letzteFreie = {
        zeit: d.jetzt,
        jeDrucker: new Map(erg.freieDrucker.filter((f) => f.vorschlag).map((f) => [f.drucker_id, f.vorschlag])),
        frei: new Set(erg.freieDrucker.map((f) => f.drucker_id)),
      };
    }
    const hinweise = [];
    if (d.bedarfInfo.hinweis) hinweise.push(d.bedarfInfo.hinweis);
    if (d.verkaufInfo.hinweis) hinweise.push(d.verkaufInfo.hinweis);
    return { ...erg, bedarfsquelle: d.bedarfInfo.quelle, bedarf: d.bedarf, bedarfInfo: d.bedarfInfo, hinweise };
  }

  // neuer geplanter Auftrag, hinten in der Warteschlange; druckerZiel: nur dieser Drucker (muss passen)
  function auftragAnlegen(druckdateiId, platten = 1, { druckerZiel = null } = {}) {
    const dd = db.prepare('SELECT id, name, aktiv, modelle, platten, material FROM druckdatei WHERE id = ?').get(Number(druckdateiId));
    if (!dd) throw new Error(t('Print file not found'));
    if (dd.aktiv === 0) throw new Error(t('{name} is deactivated', { name: dd.name }));
    const n = Number(platten);
    if (!Number.isInteger(n) || n < 1 || n > 999) throw new Error(t('Plates must be a whole number between 1 and 999'));
    const ziel = warteschlange.zielPruefen(db, dd, druckerZiel);
    return Number(st.neu.run({
      druckdatei_id: dd.id, platten: n, status: 'geplant', drucker_id: null, job_id: null, erstellt: jetzt(), gestartet: null,
      reihenfolge: warteschlange.naechsteNummer(db), drucker_ziel: ziel ? ziel.id : null, verknuepfung: null,
    }).lastInsertRowid);
  }

  // Einen Lauf (1 Platte, bei PrintFlow-Dateien bis zu druckdatei.platten) von Auftrag a an druckerId
  // starten, der Rest bleibt geplant → id des gestarteten Auftrags
  function laufStarten(a, druckerId, tl, { jobId = null, gestartet = tl, verknuepfung = null } = {}) {
    const dd = db.prepare('SELECT platten FROM druckdatei WHERE id = ?').get(a.druckdatei_id);
    const lauf = Math.min(a.platten, druckplan.plattenJeLauf(dd || { platten: 1 }));
    if (a.platten > lauf) {
      db.prepare('UPDATE druckauftrag SET platten = platten - ? WHERE id = ?').run(lauf, a.id);
      return Number(st.neu.run({
        druckdatei_id: a.druckdatei_id, platten: lauf, status: 'gestartet', drucker_id: druckerId, job_id: jobId,
        erstellt: tl, gestartet, reihenfolge: null, drucker_ziel: a.drucker_ziel || null, verknuepfung,
      }).lastInsertRowid);
    }
    db.prepare("UPDATE druckauftrag SET status = 'gestartet', drucker_id = ?, gestartet = ?, job_id = ?, verknuepfung = ? WHERE id = ?")
      .run(druckerId, gestartet, jobId, verknuepfung, a.id);
    return a.id;
  }

  // „gestartet an" (Seite). Ein noch „gestarteter" Auftrag auf demselben Drucker, dessen Druck nicht
  // mehr läuft (oder nie erkannt wurde), gilt damit als fertig – ein Drucker druckt nur eins
  // gleichzeitig. Mit laufendem Job verknüpfte Aufträge bleiben dem Jobs-Dienst überlassen.
  // → { id (gestarteter Auftrag), vorherigeFertig, job_id (sofort verknüpfter laufender Druck) | null }
  function gestartetAn(auftragId, druckerId) {
    const a = st.auftrag.get(Number(auftragId));
    if (!a) throw new Error(t('Job not found'));
    if (a.status !== 'geplant') throw new Error(t('Job is already {status}', { status: STATUS_WORT[a.status] ? t(STATUS_WORT[a.status]) : a.status }));
    const drucker = db.prepare('SELECT id, name FROM drucker WHERE id = ?').get(String(druckerId || ''));
    if (!drucker) throw new Error(t('Printer not found'));
    const nun = jetzt();
    return db.transaction(() => {
      const job = st.laufend.get(drucker.id);
      const verknuepft = job ? db.prepare(`SELECT * FROM druckauftrag WHERE status = 'gestartet' AND job_id = ?
        ORDER BY (id = ?) DESC, id LIMIT 1`).get(job.id, job.auftrag_id ?? -1) : null;
      if (verknuepft && verknuepft.druckdatei_id === a.druckdatei_id) {
        throw new Error(t('{name} is already printing this file as job #{id} – the queue takes the next print by itself', { name: drucker.name, id: verknuepft.id }));
      }
      // druckt er gerade ohne Auftrag – Datei (noch) unbekannt oder dieselbe –, ist es dieser Druck
      const sofort = Boolean(job && !job.auftrag_id && !verknuepft && (job.druckdatei_id == null || job.druckdatei_id === a.druckdatei_id));
      const vorherige = db.prepare(`UPDATE druckauftrag SET status = 'fertig', beendet = ?
        WHERE drucker_id = ? AND status = 'gestartet'
          AND (job_id IS NULL OR job_id NOT IN (SELECT id FROM job WHERE ergebnis = 'laeuft'))`).run(nun, drucker.id).changes;
      // Datei noch unbekannt (P2S: Name kommt nach) → 'geraten': passt der Name später nicht, zurück in die Warteschlange
      const id = laufStarten(a, drucker.id, nun, sofort
        ? { jobId: job.id, gestartet: job.start ?? nun, verknuepfung: job.druckdatei_id == null ? 'geraten' : null } : {});
      if (sofort) st.jobVerknuepfen.run(id, job.id);
      return { id, vorherigeFertig: vorherige, job_id: sofort ? job.id : null };
    })();
  }

  // Vorschlag direkt an einem Drucker starten (Auftrag anlegen + gestartet)
  function sofortStarten(druckdateiId, platten, druckerId) {
    return db.transaction(() => gestartetAn(auftragAnlegen(druckdateiId, platten), druckerId))();
  }

  function verwerfen(auftragId) {
    const r = db.prepare(`UPDATE druckauftrag SET status = 'verworfen', beendet = ?
      WHERE id = ? AND status IN ('geplant', 'gestartet')`).run(jetzt(), Number(auftragId));
    if (!r.changes) throw new Error(t('Job not found or already finished'));
    return true;
  }

  function auftraegeOffen() {
    return db.prepare(`SELECT a.*, d.name AS druckdatei, d.minuten_platte, d.gramm_platte, d.material, d.platten AS datei_platten,
        r.name AS drucker_name
      FROM druckauftrag a JOIN druckdatei d ON d.id = a.druckdatei_id LEFT JOIN drucker r ON r.id = a.drucker_id
      WHERE a.status IN ('geplant', 'gestartet') ORDER BY a.status DESC, a.erstellt, a.id`).all();
  }

  // ---- Warteschlange (W1) ----
  // Druck mit bekannter Druckdatei ohne Auftrag → erster passender geplanter Auftrag, der bis zum
  // Druckstart angelegt war. Läuft der Druck, sind eben „gestartet an" gemeldete Aufträge dieses
  // Druckers ohne Job nicht gedruckt worden (sonst hätte der Jobs-Dienst sie verknüpft) → zurück an die
  // Spitze, auch wenn die Warteschlange nichts hat. Ist er schon fertig (Nachtrag, Handeintrag), wird
  // der Lauf gleich als fertig gebucht.
  // erwartet: 'laeuft' (Start, Name) | 'fertig' (Abschluss) → { auftrag_id, aus (Auftrag in der Warteschlange), status } | null
  function ausWarteschlange(jobId, erwartet) {
    const job = st.job.get(jobId);
    if (!job || job.auftrag_id || job.druckdatei_id == null || job.ergebnis !== erwartet) return null;
    const drucker = druckerVon(job.drucker_id);
    if (!drucker) return null;
    const laeuft = job.ergebnis === 'laeuft';
    const vor = (job.start ?? job.ende ?? jetzt()) + ANGELEGT_TOLERANZ_MS;
    const nun = jetzt();
    return db.transaction(() => {
      if (laeuft) {
        const eben = db.prepare(`SELECT id FROM druckauftrag WHERE drucker_id = ? AND status = 'gestartet' AND job_id IS NULL
          AND gestartet >= ?`).all(job.drucker_id, nun - druckplan.EBEN_GESTARTET_MS);
        for (const e of eben) st.zurSpitze.run(e.id);
      }
      const a = warteschlange.passenderAuftrag(db, drucker, job.druckdatei_id, { vor });
      if (!a) return null;
      const id = laufStarten(st.auftrag.get(a.id), job.drucker_id, nun,
        { jobId: job.id, gestartet: job.start ?? nun, verknuepfung: 'warteschlange' });
      if (!laeuft) db.prepare("UPDATE druckauftrag SET status = 'fertig', beendet = ? WHERE id = ?").run(job.ende ?? nun, id);
      st.jobVerknuepfen.run(id, job.id);
      return { auftrag_id: id, aus: a.id, status: laeuft ? 'gestartet' : 'fertig' };
    })();
  }

  // Die Druckdatei eines Jobs steht fest oder wurde geändert: ein automatisch verknüpfter oder ohne Datei
  // geratener Auftrag mit anderer Druckdatei war nicht dieser Druck → zurück an die Spitze (auch „fertig"),
  // danach zählt der Druck aus der Warteschlange. Passt die Datei, ist ein geratener Auftrag bestätigt.
  // nurNachLoesen: einen Druck ohne Auftrag nicht neu verknüpfen (Zuordnung im Protokoll nach dem Druck)
  function verknuepfungPruefen(jobId, { nurNachLoesen = false } = {}) {
    const job = st.job.get(jobId);
    if (!job || job.druckdatei_id == null) return null;
    let geloest = false;
    if (job.auftrag_id) {
      const a = st.auftrag.get(job.auftrag_id);
      if (!a || a.job_id !== job.id || !LOESBAR.has(a.verknuepfung) || !['gestartet', 'fertig'].includes(a.status)) return null;
      if (a.druckdatei_id === job.druckdatei_id) {
        if (a.verknuepfung === 'geraten') db.prepare('UPDATE druckauftrag SET verknuepfung = NULL WHERE id = ?').run(a.id);
        return null;
      }
      db.transaction(() => {
        st.zurSpitze.run(a.id);
        db.prepare('UPDATE job SET auftrag_id = NULL WHERE id = ? AND auftrag_id = ?').run(job.id, a.id);
      })();
      geloest = true;
    }
    if (nurNachLoesen && !geloest) return null;
    const neu = ausWarteschlange(job.id, job.ergebnis === 'laeuft' ? 'laeuft' : 'fertig');
    return neu || (geloest ? { auftrag_id: null, zurueck: job.auftrag_id, status: 'geplant' } : null);
  }

  function jobGeoeffnet(job) {
    if (!job || job.id == null || job.auftrag_id) return null;
    return ausWarteschlange(job.id, 'laeuft');
  }

  // Druckdatei eines laufenden Jobs steht fest (Name nach dem Start, „Druckdatei ändern") – nur laufende;
  // nach dem Druck kommt eine Zuordnung als 'abgeschlossen' (grund zuordnung)
  function jobDatei(job) {
    const j = job && job.id != null ? st.job.get(job.id) : null;
    if (!j || j.ergebnis !== 'laeuft') return null;
    return verknuepfungPruefen(j.id);
  }

  // ---- Jobs-Ereignisse ----
  // Der Jobs-Dienst verknüpft beim Öffnen eines Jobs den zuletzt „gestarteten"
  // Auftrag des Druckers (job.auftrag_id) und pflegt dessen Status selbst.
  // Hier wird die Lücke geschlossen: „gestartet an" wurde erst gedrückt, als
  // der Job schon lief → job.auftrag_id ist leer. Dann wird der passende Auftrag
  // (gleicher Drucker, gleiche Druckdatei, vor Jobende gestartet) hier gepflegt.
  // Gibt es keinen, zählt ein fertiger Druck aus der Warteschlange (Nachtrag, Handeintrag). Nach einer
  // Zuordnung im Protokoll folgt ein automatisch verknüpfter Auftrag der neuen Druckdatei.
  function jobAbgeschlossen(job, info = {}) {
    if (!job || job.id == null || !job.drucker_id) return null;
    const grund = info && info.grund;
    if (grund === 'zuordnung') {
      const r = verknuepfungPruefen(job.id, { nurNachLoesen: true });
      if (r) return r;
    }
    if (job.auftrag_id) return null;
    let a = db.prepare("SELECT * FROM druckauftrag WHERE job_id = ? AND status IN ('gestartet', 'fertig')").get(job.id);
    if (!a) {
      a = db.prepare(`SELECT * FROM druckauftrag WHERE status = 'gestartet' AND drucker_id = ? AND job_id IS NULL
          AND (? IS NULL OR druckdatei_id = ?) AND (? IS NULL OR gestartet <= ?)
        ORDER BY gestartet, id LIMIT 1`)
        .get(job.drucker_id, job.druckdatei_id ?? null, job.druckdatei_id ?? null, job.ende ?? null, job.ende ?? null);
    }
    if (!a) return AM_ENDE.has(grund) ? ausWarteschlange(job.id, 'fertig') : null;
    if (job.ergebnis === 'fehlgeschlagen' || job.ergebnis === 'abgebrochen') {
      // nichts entstanden → zurück in die Planung, und zwar an die Spitze der Warteschlange
      st.zurSpitze.run(a.id);
      return { auftrag_id: a.id, status: 'geplant' };
    }
    // ohne bekannte Druckdatei nur geraten → folgt der Datei, falls sie später zugeordnet wird
    const verknuepfung = a.job_id === job.id ? a.verknuepfung : (job.druckdatei_id == null ? 'geraten' : null);
    if (job.ergebnis === 'fertig') {
      db.prepare("UPDATE druckauftrag SET status = 'fertig', job_id = ?, beendet = ?, verknuepfung = ? WHERE id = ?")
        .run(job.id, job.ende || jetzt(), verknuepfung, a.id);
      return { auftrag_id: a.id, status: 'fertig' };
    }
    // unbekannt: verknüpfen, aber offen lassen, bis das Ergebnis im Protokoll bestätigt/korrigiert ist
    db.prepare("UPDATE druckauftrag SET status = 'gestartet', job_id = ?, beendet = NULL, verknuepfung = ? WHERE id = ?")
      .run(job.id, verknuepfung, a.id);
    return { auftrag_id: a.id, status: 'gestartet' };
  }

  function jobWiedergeoeffnet(job) {
    if (!job || job.id == null || job.auftrag_id) return 0;
    return db.prepare(`UPDATE druckauftrag SET status = 'gestartet', beendet = NULL
      WHERE job_id = ? AND status = 'fertig'`).run(job.id).changes;
  }

  // Warteschlange (Seite Druckplan)
  function warteschlangeListe() {
    return warteschlange.liste(db);
  }

  function verschieben(auftragId, richtung) {
    if (!['hoch', 'runter', 'oben'].includes(richtung)) throw new Error('Unbekannte Richtung');
    return warteschlange.verschieben(db, auftragId, richtung);
  }

  function zielSetzen(auftragId, druckerId) {
    return warteschlange.zielSetzen(db, auftragId, druckerId);
  }

  // im Hintergrund neu rechnen (nach der laufenden Arbeit, höchstens alle VORSCHLAG_ABSTAND_MS)
  function neuRechnenPlanen(tl) {
    if (neuGeplant || (letzteFreie && tl - letzteFreie.zeit < VORSCHLAG_ABSTAND_MS)) return;
    neuGeplant = setImmediate(() => {
      neuGeplant = null;
      try {
        berechnen();
      } catch (e) {
        log.warn(`[plan] Vorschlag im Hintergrund: ${e.message}`);
      }
    });
  }

  // Backup-Vorschlag des zuletzt gerechneten Plans für einen freien Drucker (null, wenn zu alt oder keiner)
  function vorschlagFuer(druckerId, jetztMs = jetzt()) {
    const s = letzteFreie;
    if (!s || jetztMs - s.zeit >= VORSCHLAG_NEU_MS || !s.frei.has(druckerId)) neuRechnenPlanen(jetztMs);
    if (!s || jetztMs - s.zeit > VORSCHLAG_MAX_MS) return null;
    return s.jeDrucker.get(druckerId) || null;
  }

  const hoerer = [];
  const jobs = ctx.dienste && ctx.dienste.jobs;
  if (jobs && typeof jobs.on === 'function') {
    const sicher = (fn) => (job, info) => {
      try { fn(job, info); } catch (e) { log.error(`[plan] ${e.message}`); }
    };
    for (const [ereignis, fn] of [['abgeschlossen', jobAbgeschlossen], ['wiedergeoeffnet', jobWiedergeoeffnet],
      ['geoeffnet', jobGeoeffnet], ['datei', jobDatei]]) {
      const h = sicher(fn);
      jobs.on(ereignis, h);
      hoerer.push([ereignis, h]);
    }
  }

  return {
    daten, berechnen, auftragAnlegen, gestartetAn, sofortStarten, verwerfen, auftraegeOffen,
    jobAbgeschlossen, jobWiedergeoeffnet, jobGeoeffnet, jobDatei, warteschlange: warteschlangeListe, verschieben, zielSetzen,
    vorschlagFuer,
    stop() {
      for (const [ereignis, fn] of hoerer) jobs.removeListener(ereignis, fn);
      hoerer.length = 0;
      if (neuGeplant) clearImmediate(neuGeplant);
      neuGeplant = null;
    },
  };
}

module.exports = { erstellen, druckdateienLaden, spulenMaterialLaden };
