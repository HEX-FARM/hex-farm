// ============================================================
//  Kachel-Daten: reichert einen Manager-Eintrag für die Übersicht an.
//    anreichern(e, jetzt) → { ...e, gruppe, seit, teil, rolle, restBedarf_g, knapp, rolleJetzt_g, leerUm, rolleLeer, zuletzt }
//      gruppe        Dringlichkeits-Gruppe (dringlichkeit.gruppeFuer)
//      seit          ms seit dem letzten Statuswechsel (manager.statusSeit) | null
//      teil          { name, stueck, bildUrl, druckdatei_id } | null   (katalog/teilInfo: Druckdatei des Jobs,
//                    sonst Katalog-Zuordnung)
//      rolle         { id, rest_g, netto_g, material, marke, farbe, farbe_hex } | null   (Rolle am Platz)
//      restBedarf_g  Gramm, die der laufende Druck noch braucht | null
//      knapp         true, wenn die Rolle für den laufenden Druck nicht reicht (Rest > 0, aber
//                    weniger als der GANZE Druck, und der Druck braucht noch etwas). rest_g ist der
//                    Rest beim Druckstart – gebucht wird erst am Druckende –, darum hängt das bis
//                    zum Ende nicht vom Fortschritt ab.
//      rolleJetzt_g  geschätzt noch auf der Rolle (Rest beim Start − schon gedruckt), nur bei knapp | null
//      leerUm        geschätzter Zeitpunkt (ms), an dem die Rolle leer läuft – nur bei knapp, mit
//                    Restzeit und nicht in der Pause (da läuft keine Zeit) | null
//      rolleLeer     true, wenn die Rolle laut Buchung leer ist (Rest ≤ 0). Das ist eine
//                    Schätzung (Katalog-Gramm, Netto der Rolle) – druckt der Drucker
//                    weiter, stimmt die Buchung nicht: nachwiegen statt Alarm.
//      zuletzt       letzter abgeschlossener Druck { teil, datei, ende, ergebnis, bildUrl } | null
//                    („Zuletzt: Klammer · fertig 14:32" auf der Karte freier Drucker)
//      naechster     nur bei „frei" und „abnehmen": der Auftrag der Warteschlange, den der Drucker bekommt –
//                    verteilt wie im Druckplan (warteschlange.verteilen: freie Drucker der Reihe nach, dann
//                    die mit voller Platte), { art: 'auftrag', auftrag_id, druckdatei, teil, platten, rest }
//                    („Als Nächstes" / „Danach"), sonst bei „frei" der Vorschlag des zuletzt gerechneten
//                    Plans { art: 'vorschlag', … } | null (Backup nach Bedarf und Mindestbestand; nie hier
//                    gerechnet, siehe plan.vorschlagFuer)
//      abkuehlen     nur bei „abnehmen": { kalt, abUm, heizt, grenze } vom Dienst abkuehlen – bewusst ohne die
//                    Bett-Temperatur (sie änderte sich jede Sekunde, die Karte würde ständig neu gezeichnet) | null
//      wartung       { faellig: [Name der Aufgabe] } – fällig im Wartungsprogramm (Dienst wartung) | null
//  DB-Abfragen sind gepuffert (Teil 60 s, Rolle 10 s), weil SSE bei jeder
//  Druckermeldung die ganze Liste neu bewertet. „Zuletzt" und die Verteilung der Warteschlange
//  holen EINE Rechnung für alle Drucker auf einmal: neu nach 30 s bzw. 10 s oder sobald ein Drucker
//  seinen Status wechselt (ein Druck ist zu Ende, die Platte geleert …) – nie je Drucker und Sekunde.
// ============================================================
const teilInfo = require('../katalog/teilInfo');
const spulen = require('../filament/spulen');
const warteschlange = require('../plan/warteschlange');
const { gruppeFuer, endeZeit } = require('./dringlichkeit');

const TEIL_MS = 60000;
const ROLLE_MS = 10000;
const NAECHSTER_MS = 10000;
const MIT_NAECHSTEM = new Set(['frei', 'abnehmen']);
const ZULETZT_MS = 30000;
const CACHE_MAX = 500;
// „Zuletzt" liest die Drucke rückwärts nach Ende (Index job_ende) und hört auf, sobald jeder
// Drucker einen hat – höchstens so viele Zeilen (ein Drucker ohne Drucke kostet sonst die ganze Tabelle)
const ZULETZT_MAX_ZEILEN = 2000;
const LAUFEND = new Set(['druckt', 'vorbereiten', 'pause']);
const MIT_JOB = new Set(['druckt', 'vorbereiten', 'pause', 'fertig', 'fehler']);

// Teile der Druckdatei in der Reihenfolge von teilInfo (Stück je Platte, dann Name), getrennt durch \x1f
const ZULETZT_SQL = `SELECT j.drucker_id, j.datei, j.ende, j.ergebnis, j.druckdatei_id, dd.name AS druckdatei, dd.bild_stand,
    (SELECT group_concat(t.name, char(31) ORDER BY dt.stueck_platte DESC, t.name)
       FROM druckdatei_teil dt JOIN teil t ON t.id = dt.teil_id WHERE dt.druckdatei_id = j.druckdatei_id) AS teile
  FROM job j LEFT JOIN druckdatei dd ON dd.id = j.druckdatei_id
  WHERE j.ende IS NOT NULL AND j.ergebnis != 'laeuft'
  ORDER BY j.ende DESC`;

const instanzen = new WeakMap(); // manager → Instanz

function erstellen(ctx = {}) {
  const manager = ctx.manager || null;
  const db = ctx.db || (manager && manager.db) || null;
  const log = ctx.log || null;
  const teilCache = new Map();
  const rolleCache = new Map();
  let verteilungStand = null; // { zeit, karte: Map(id → nächster), status: Map(id → Status beim Rechnen) }
  let zuletztStand = null; // { zeit, karte: Map(id → zuletzt), status: Map(id → Status beim letzten Blick) }
  let zuletztAbfrage = null;

  function warnen(e) {
    if (log) log.warn(`[übersicht] ${e.message}`);
  }

  function gepuffert(cache, schluessel, dauerMs, jetzt, laden) {
    const c = cache.get(schluessel);
    if (c && jetzt >= c.zeit && jetzt - c.zeit < dauerMs) return c.wert;
    let wert = null;
    try {
      wert = laden();
    } catch (e) {
      warnen(e);
      wert = null;
    }
    if (cache.size > CACHE_MAX) cache.clear();
    cache.set(schluessel, { zeit: jetzt, wert });
    return wert;
  }

  function rolleLaden(druckerId, slot) {
    let s = spulen.spuleAmPlatz(db, druckerId, slot);
    if (!s && slot !== 'ext') s = spulen.spuleAmPlatz(db, druckerId, 'ext');
    return s ? {
      id: s.id,
      rest_g: Math.max(0, Number(s.rest_g) || 0),
      netto_g: Number(s.netto_g) > 0 ? Number(s.netto_g) : null,
      material: s.material || null,
      marke: s.marke || null,
      farbe: s.farbe || null,
      farbe_hex: s.farbe_hex || null,
    } : null;
  }

  // Drucker, für die „Zuletzt" gesucht wird (die Abfrage hört auf, wenn alle gefunden sind)
  function druckerIds() {
    if (manager && manager.drucker instanceof Map) return new Set(manager.drucker.keys());
    if (manager && typeof manager.liste === 'function') {
      return new Set(manager.liste().map((e) => e && e.drucker && e.drucker.id).filter(Boolean));
    }
    return new Set(db.prepare('SELECT id FROM drucker WHERE aktiv = 1').all().map((r) => r.id));
  }

  // EINE Abfrage für alle Drucker: je Drucker der zuletzt beendete Druck
  function zuletztLaden() {
    if (!zuletztAbfrage) zuletztAbfrage = db.prepare(ZULETZT_SQL);
    const gesucht = druckerIds();
    const karte = new Map();
    let gefunden = 0;
    let zeilen = 0;
    // keine andere Abfrage innerhalb der Schleife (better-sqlite3: Verbindung ist solange belegt)
    for (const r of zuletztAbfrage.iterate()) {
      zeilen += 1;
      if (!karte.has(r.drucker_id)) {
        const namen = r.teile ? String(r.teile).split('\x1f') : [];
        karte.set(r.drucker_id, {
          teil: teilInfo.teilName(namen, r.druckdatei || null),
          datei: r.datei || null,
          ende: Number(r.ende),
          ergebnis: r.ergebnis,
          bildUrl: r.druckdatei_id != null && r.bild_stand
            ? `/bilder/druckdatei/${encodeURIComponent(r.druckdatei_id)}.png?v=${encodeURIComponent(String(r.bild_stand))}` : null,
        });
        if (gesucht.has(r.drucker_id)) gefunden += 1;
      }
      if ((gesucht.size && gefunden >= gesucht.size) || zeilen >= ZULETZT_MAX_ZEILEN) break;
    }
    return karte;
  }

  function zuletztFuer(d, z, jetzt) {
    if (!db || !d.id) return null;
    const s = zuletztStand;
    const alt = !s || jetzt < s.zeit || jetzt - s.zeit >= ZULETZT_MS;
    const gewechselt = Boolean(s && s.status.has(d.id) && s.status.get(d.id) !== z.status);
    if (alt || gewechselt) {
      let karte = new Map();
      try {
        karte = zuletztLaden();
      } catch (e) {
        warnen(e);
      }
      zuletztStand = { zeit: jetzt, karte, status: new Map() };
    }
    zuletztStand.status.set(d.id, z.status);
    const info = zuletztStand.karte.get(d.id);
    return info ? { ...info } : null;
  }

  // Verteilung der Warteschlange auf alle Drucker – neu nach 10 s oder wenn ein Drucker seinen Status gewechselt hat
  function verteilung(d, z, jetzt) {
    const s = verteilungStand;
    const alt = !s || jetzt < s.zeit || jetzt - s.zeit >= NAECHSTER_MS;
    if (alt || (s.status.has(d.id) && s.status.get(d.id) !== z.status)) {
      let eintraege = [{ drucker: d, zustand: z }];
      let karte = new Map();
      try {
        if (manager && typeof manager.liste === 'function') eintraege = manager.liste();
        karte = warteschlange.verteilen(db, eintraege, { jetzt });
      } catch (e) {
        warnen(e);
      }
      verteilungStand = {
        zeit: jetzt, karte, status: new Map(eintraege.filter((e) => e && e.drucker).map((e) => [e.drucker.id, (e.zustand || {}).status])),
      };
    }
    return verteilungStand.karte;
  }

  // „Als Nächstes" (frei) bzw. „Danach" (abnehmen): Warteschlange zuerst, bei „frei" sonst der letzte Plan-Vorschlag
  function naechsterFuer(d, z, gruppe, jetzt) {
    if (!db || !d.id || !MIT_NAECHSTEM.has(gruppe)) return null;
    const auftrag = verteilung(d, z, jetzt).get(d.id);
    if (auftrag) return { art: 'auftrag', ...auftrag };
    // Vorschläge gibt der Plan nur für „bereit" (nicht für kurz „unbekannt" – sonst rechnete er dauernd neu)
    if (gruppe !== 'frei' || z.status !== 'bereit') return null;
    const plan = ctx.dienste && ctx.dienste.plan;
    const v = plan && typeof plan.vorschlagFuer === 'function' ? plan.vorschlagFuer(d.id, jetzt) : null;
    return v && v.art === 'plan'
      ? { art: 'vorschlag', druckdatei: v.druckdatei, teil: v.teil || null, platten: v.platten, stufeText: v.stufeText || null } : null;
  }

  // „Kühlt ab · kalt ab ca. 14:35" / „Kalt – jetzt abnehmen" (nur ruhige Werte, siehe Kopf)
  function abkuehlenFuer(d, gruppe, jetzt) {
    const abk = ctx.dienste && ctx.dienste.abkuehlen;
    if (gruppe !== 'abnehmen' || !d.id || !abk || typeof abk.stand !== 'function') return null;
    try {
      const s = abk.stand(d.id, jetzt);
      return s ? { kalt: s.kalt, abUm: s.abUm, heizt: s.heizt, grenze: s.grenze } : null;
    } catch (e) {
      warnen(e);
      return null;
    }
  }

  // fällige Aufgaben des Wartungsprogramms (Dienst wartung, 60 s gepuffert) → { faellig: ['Riemen prüfen', …] } | null
  function wartungFuer(d, jetzt) {
    const w = ctx.dienste && ctx.dienste.wartung;
    if (!d.id || !w || typeof w.faelligJe !== 'function') return null;
    try {
      const f = w.faelligJe(d.id, jetzt);
      return f.length ? { faellig: f.map((s) => s.aufgabe.name) } : null;
    } catch (e) {
      warnen(e);
      return null;
    }
  }

  function anreichern(e, jetzt = Date.now()) {
    const d = (e && e.drucker) || {};
    const z = (e && e.zustand) || {};
    const gruppe = gruppeFuer(e);
    const seit = manager && typeof manager.statusSeit === 'function' ? manager.statusSeit(d.id) : null;

    let teil = null;
    if (db && z.datei && MIT_JOB.has(z.status)) {
      teil = gepuffert(teilCache, `${d.id}\n${d.modell || ''}\n${z.datei}`, TEIL_MS, jetzt,
        () => teilInfo.laden(db, { datei: z.datei, modell: d.modell, druckerId: d.id }));
    }
    let rolle = null;
    if (db && d.id) {
      const aktiv = (z.slots || []).find((s) => s && s.aktiv && s.slot);
      const slot = aktiv ? String(aktiv.slot) : 'ext';
      rolle = gepuffert(rolleCache, `${d.id}\n${slot}`, ROLLE_MS, jetzt, () => rolleLaden(d.id, slot));
    }
    let restBedarf = null;
    let druckG = null; // Gramm des ganzen laufenden Drucks
    if (teil && teil.gramm && LAUFEND.has(z.status)) {
      const p = Number.isFinite(z.prozent) ? Math.max(0, Math.min(100, z.prozent)) : 0;
      druckG = teil.gramm;
      restBedarf = Math.round(teil.gramm * (1 - p / 100));
    }
    // restBedarf > 0: bei 100 % (noch 'druckt', z. B. End-G-Code) braucht der Druck nichts mehr
    const knapp = Boolean(rolle && rolle.rest_g > 0 && druckG != null && restBedarf > 0 && rolle.rest_g < druckG);
    let rolleJetzt = null;
    let leerUm = null;
    if (knapp) {
      rolleJetzt = Math.max(0, Math.round(rolle.rest_g - (druckG - restBedarf)));
      const ende = endeZeit(e, jetzt);
      if (ende != null && restBedarf > 0 && z.status !== 'pause') {
        // linear über die Restzeit; Basis wie endeZeit (Restzeit gilt ab der letzten Nachricht)
        const basis = Number.isFinite(z.zeit) && z.zeit > 0 && z.zeit <= jetzt ? z.zeit : jetzt;
        leerUm = basis + Math.min(1, rolleJetzt / restBedarf) * (ende - basis);
      }
    }
    return {
      ...e,
      gruppe,
      seit: Number.isFinite(seit) ? seit : null,
      teil: teil ? { name: teil.name, stueck: teil.stueck, bildUrl: teil.bildUrl, druckdatei_id: teil.druckdatei_id } : null,
      rolle: rolle ? { ...rolle } : null,
      restBedarf_g: restBedarf,
      knapp,
      rolleJetzt_g: rolleJetzt,
      leerUm,
      // nur bei erreichbaren Druckern – bei offline/ohne Live-Daten wäre es nur Rauschen
      rolleLeer: Boolean(rolle && rolle.rest_g <= 0 && z.online && z.status !== 'offline'),
      zuletzt: zuletztFuer(d, z, jetzt),
      naechster: naechsterFuer(d, z, gruppe, jetzt),
      abkuehlen: abkuehlenFuer(d, gruppe, jetzt),
      wartung: wartungFuer(d, jetzt),
    };
  }

  // Puffer leeren (z. B. nach Rollenwechsel, Katalogänderung oder geänderter Warteschlange)
  function leeren() {
    teilCache.clear();
    rolleCache.clear();
    verteilungStand = null;
    zuletztStand = null;
  }

  const instanz = {
    anreichern,
    leeren,
    liste: (jetzt = Date.now()) => (manager ? manager.liste().map((e) => anreichern(e, jetzt)) : []),
  };
  if (manager && typeof manager === 'object') instanzen.set(manager, instanz);
  return instanz;
}

// Instanz zum Manager (von server.js angelegt) – sonst eine neue, z. B. in Tests
function fuer(manager) {
  if (manager && typeof manager === 'object' && instanzen.has(manager)) return instanzen.get(manager);
  return erstellen({ manager });
}

module.exports = { erstellen, fuer, TEIL_MS, ROLLE_MS, ZULETZT_MS, ZULETZT_MAX_ZEILEN };
