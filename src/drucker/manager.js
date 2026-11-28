// ============================================================
//  Drucker-Manager: eine Adapter-Instanz je Drucker, letzter Zustand,
//  Statusverlauf, Ereignisse. Verteilt Zustände an Web (SSE) und Jobs.
//  Ereignisse: 'zustand' (drucker, zustand), 'ausgehend' (drucker, eintrag)
// ============================================================
const { EventEmitter } = require('events');
const { leererZustand, ampelFuer, BEKANNT_AUS } = require('./normalform');
const { t } = require('../sprache');
const { fingerabdruck } = require('../jobs/fingerabdruck');
const { einstellung, einstellungSetzen } = require('../db');

// Adapter werden erst bei Bedarf geladen – fehlt einer noch, wird „manuell" genutzt.
function adapterKlasse(name) {
  const pfade = {
    sim: './adapter/sim',
    manuell: './adapter/manuell',
    bambu: './adapter/bambu',
    moonraker: './adapter/moonraker',
    creality: './adapter/creality',
  };
  try {
    return require(pfade[name] || pfade.manuell);
  } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND') throw e;
    return require(pfade.manuell);
  }
}

const RING_AUSGEHEND = 200;
const RING_ROH = 100;
const MAX_ROH_EINTRAG = 64 * 1024; // je gemerkter Originalnachricht
const MAX_ROH_JSON = 512 * 1024; // Gesamtstand in zustand_letzt
const MAX_FEHLER = 50;
// Ereignisse und Statuswechsel je Drucker und Stunde (getrennt gezählt): echte Drucker brauchen < 30; auch eine
// flatternde Verbindung (P1/A1 mit Bambu Studio parallel, ~4 Wechsel je 6 s) bleibt im Statusverlauf vollständig.
// Ein Gerät, das unter der Drucker-Adresse im Sekundentakt wechselt, füllt die Datenbank so nicht unbegrenzt.
const MAX_SCHREIBEN_STUNDE = { ereignis: 600, intervall: 2400 };
const MAX_FEHLER_TEXT = 500;
const MAX_SLOTS = 64; // Rollen je Drucker (4 AMS × 4 + externe)
const STATUS_TEXT = /^[a-z_]{1,30}$/;
const KENNUNG = /^[A-Za-z0-9_.:-]{1,64}$/;

// JSON-Text oder null, wenn zu groß oder nicht darstellbar (z. B. zu tief verschachtelt → RangeError)
function jsonBegrenzt(wert, max) {
  try {
    const tl = JSON.stringify(wert);
    return typeof tl === 'string' && tl.length <= max ? tl : null;
  } catch (e) {
    return null;
  }
}

// Normalform vom Adapter absichern, bevor sie in Datenbank und Seiten geht: Status ein kurzes Wort,
// Fehlerliste begrenzt, Texte gekürzt
function zustandBereinigen(z) {
  const neu = z && typeof z === 'object' ? { ...z } : {};
  if (typeof neu.status !== 'string' || !STATUS_TEXT.test(neu.status)) neu.status = 'unbekannt';
  if (!Array.isArray(neu.fehler)) neu.fehler = [];
  neu.fehler = neu.fehler.slice(0, MAX_FEHLER).filter((f) => f && typeof f === 'object').map((f) => ({
    ...f,
    code: String(f.code ?? '').slice(0, 64),
    text: f.text == null ? f.text : String(f.text).slice(0, MAX_FEHLER_TEXT),
  }));
  if (typeof neu.datei === 'string') neu.datei = neu.datei.slice(0, 500);
  // Job-Kennung geht in Fingerabdruck und Datenbank: nur kurze, einfache Werte (Nachprüfung 24.11.)
  const k = neu.jobKennung && typeof neu.jobKennung === 'object' ? neu.jobKennung : {};
  const kenn = (w) => (w != null && KENNUNG.test(String(w)) ? String(w) : null);
  neu.jobKennung = {
    startZeit: typeof k.startZeit === 'number' && Number.isFinite(k.startZeit) ? k.startZeit : null,
    taskId: kenn(k.taskId),
    moonrakerJobId: kenn(k.moonrakerJobId),
  };
  if (typeof neu.hinweis === 'string') neu.hinweis = neu.hinweis.slice(0, 500);
  if (Array.isArray(neu.slots) && neu.slots.length > MAX_SLOTS) neu.slots = neu.slots.slice(0, MAX_SLOTS);
  return neu;
}
const SPEICHER_INTERVALL_MS = 30000;

class Manager extends EventEmitter {
  constructor({ db, config, log = console }) {
    super();
    this.db = db;
    this.config = config;
    this.log = log;
    this.drucker = new Map(); // id → Zeile
    this.adapter = new Map(); // id → Adapter
    this.zustaende = new Map(); // id → Normalform
    this.gespeichert = new Map(); // id → Zeit der letzten Speicherung
    this.ausgehend = []; // Log aller Nachrichten AN Drucker
    this.roh = new Map(); // id → letzte Originalnachrichten
    this.seit = new Map(); // id → { status, seit } – seit wann der aktuelle Status gilt (Übersicht: „wartet seit …")
    this.st = {
      intervallOffen: db.prepare('SELECT id, status, von FROM status_intervall WHERE drucker_id = ? AND bis IS NULL ORDER BY von DESC LIMIT 1'),
      intervallSchliessen: db.prepare('UPDATE status_intervall SET bis = ? WHERE id = ?'),
      intervallNeu: db.prepare('INSERT INTO status_intervall (drucker_id, status, von) VALUES (?, ?, ?)'),
      ereignis: db.prepare('INSERT INTO ereignis (drucker_id, zeit, art, code, text) VALUES (?, ?, ?, ?, ?)'),
      zustandSpeichern: db.prepare(`INSERT INTO zustand_letzt (drucker_id, roh_json, norm_json, zeit) VALUES (?, ?, ?, ?)
        ON CONFLICT(drucker_id) DO UPDATE SET roh_json = COALESCE(excluded.roh_json, roh_json), norm_json = excluded.norm_json, zeit = excluded.zeit`),
      zustandLaden: db.prepare('SELECT norm_json FROM zustand_letzt WHERE drucker_id = ?'),
      letzterJob: db.prepare(`SELECT ergebnis FROM job WHERE drucker_id = ? AND ergebnis != 'laeuft'
        ORDER BY COALESCE(ende, start, 0) DESC, id DESC LIMIT 1`),
      letzterJobId: db.prepare(`SELECT id FROM job WHERE drucker_id = ? AND ergebnis != 'laeuft'
        ORDER BY COALESCE(ende, start, 0) DESC, id DESC LIMIT 1`),
    };
  }

  druckerLaden() {
    return this.db.prepare('SELECT * FROM drucker WHERE aktiv = 1 ORDER BY sortierung, id').all();
  }

  start() {
    for (const d of this.druckerLaden()) this.starteDrucker(d);
  }

  stop() {
    for (const a of this.adapter.values()) a.stop();
    this.adapter.clear();
  }

  // nach Änderungen in den Einstellungen
  neuLaden() {
    this.stop();
    this.drucker.clear();
    this.start();
  }

  starteDrucker(d) {
    this.drucker.set(d.id, d);
    // letzter bekannter Zustand bis zur ersten Nachricht – aber offline
    let z = leererZustand(d.id);
    const alt = this.st.zustandLaden.get(d.id);
    if (alt && alt.norm_json) {
      try { z = { ...JSON.parse(alt.norm_json), online: false, sync: false, status: 'offline' }; } catch (e) { /* leer */ }
    }
    this.zustaende.set(d.id, z);
    // „seit" aus dem offenen Statusintervall übernehmen (überlebt Neustarts)
    const offen = this.st.intervallOffen.get(d.id);
    if (offen) this.seit.set(d.id, { status: offen.status, seit: offen.von });

    const name = this.config.SIM_ALLE ? 'sim' : d.adapter;
    const Klasse = adapterKlasse(name);
    const adapter = new Klasse(d, { config: this.config, code: this.config.codeFuer(d.id), log: this.log });
    // Daten vom Drucker sind fremde Eingaben: ein Fehler bei ihrer Verarbeitung darf nie den ganzen Dienst
    // beenden (die Adapter rufen das aus Timern auf) – melden, weitermachen
    const sicher = (fn) => (...a) => {
      try { fn(...a); } catch (e) { this.verarbeitungsFehler(d.id, e); }
    };
    adapter.on('zustand', sicher((neu) => this.zustandEmpfangen(d.id, neu)));
    adapter.on('ausgehend', sicher((e) => this.ausgehendMerken(d.id, e)));
    adapter.on('roh', sicher((nachricht) => this.rohMerken(d.id, nachricht)));
    adapter.on('fehler', (err) => this.log.warn(`[${d.id}] ${err && err.message}`));
    this.adapter.set(d.id, adapter);
    try {
      adapter.start();
    } catch (e) {
      this.log.error(`[${d.id}] adapter start failed: ${e.message}`);
    }
  }

  // gleiche Meldung je Drucker höchstens einmal je Minute im Log
  verarbeitungsFehler(id, e) {
    const text = `[${id}] data from the printer not processed: ${String((e && e.message) || e).slice(0, 300)}`;
    const jetzt = Date.now();
    this.fehlerZuletzt = this.fehlerZuletzt || new Map();
    const z = this.fehlerZuletzt.get(id);
    if (z && z.text === text && jetzt - z.zeit < 60000) return;
    this.fehlerZuletzt.set(id, { text, zeit: jetzt });
    this.log.error(text);
  }

  // true = darf noch schreiben; art 'ereignis' (online/offline/Fehler) oder 'intervall' (Statusverlauf)
  schreibenErlaubt(id, jetzt, art = 'ereignis') {
    this.schreibZaehler = this.schreibZaehler || new Map();
    const stunde = Math.floor(jetzt / 3600000);
    const schluessel = `${id}|${art}`;
    const max = MAX_SCHREIBEN_STUNDE[art];
    const z = this.schreibZaehler.get(schluessel);
    if (!z || z.stunde !== stunde) {
      this.schreibZaehler.set(schluessel, { stunde, n: 1 });
      return true;
    }
    z.n += 1;
    if (z.n === max + 1) {
      this.log.warn(`[${id}] over ${max} ${art === 'intervall' ? 'status changes' : 'events'} in this hour – not saved until the next hour.`);
    }
    return z.n <= max;
  }

  zustandEmpfangen(id, neuRoh) {
    const d = this.drucker.get(id);
    if (!d) return;
    const neu = zustandBereinigen(neuRoh);
    const alt = this.zustaende.get(id) || leererZustand(id);
    // Ereignisse/Intervalle mit echter Empfangszeit; neu.zeit = letzte Nachricht (Anzeige)
    const jetzt = Date.now();
    this.zustaende.set(id, neu);

    // Online/Offline-Ereignisse
    if (alt.online !== neu.online) {
      if (this.schreibenErlaubt(id, jetzt)) this.st.ereignis.run(id, jetzt, neu.online ? 'online' : 'offline', null, null);
      // „Bewusst ausgeschaltet" (Knopf auf der Karte) endet, sobald er wieder da ist – sonst blieben Störungen gedämpft
      if (neu.online && d.bekannt_hinweis === BEKANNT_AUS) {
        this.db.prepare('UPDATE drucker SET bekannt_hinweis = NULL WHERE id = ? AND bekannt_hinweis = ?').run(id, BEKANNT_AUS);
        d.bekannt_hinweis = null;
      }
    }
    // neue Fehlercodes
    const alteCodes = new Set((alt.fehler || []).map((f) => f.code));
    for (const f of neu.fehler || []) {
      if (!alteCodes.has(f.code) && this.schreibenErlaubt(id, jetzt)) this.st.ereignis.run(id, jetzt, 'fehler', f.code, f.text || null);
    }
    // Statusverlauf
    const offen = this.st.intervallOffen.get(id);
    if ((!offen || offen.status !== neu.status) && (!offen || this.schreibenErlaubt(id, jetzt, 'intervall'))) {
      this.db.transaction(() => {
        if (offen) this.st.intervallSchliessen.run(jetzt, offen.id);
        this.st.intervallNeu.run(id, neu.status, jetzt);
      })();
    }
    const bisher = this.seit.get(id);
    if (!bisher || bisher.status !== neu.status) this.seit.set(id, { status: neu.status, seit: jetzt });
    // letzter Zustand (gedrosselt, bei Statuswechsel sofort)
    const zuletzt = this.gespeichert.get(id) || 0;
    if (alt.status !== neu.status || jetzt - zuletzt > SPEICHER_INTERVALL_MS) {
      const adapter = this.adapter.get(id);
      const roh = adapter && adapter.roh ? jsonBegrenzt(adapter.roh, MAX_ROH_JSON) : null;
      this.st.zustandSpeichern.run(id, roh, jsonBegrenzt(neu, MAX_ROH_JSON) || '{}', jetzt);
      this.gespeichert.set(id, jetzt);
    }
    this.emit('zustand', d, neu, alt);
  }

  ausgehendMerken(id, eintrag) {
    this.ausgehend.unshift({ drucker: id, zeit: eintrag.zeit || Date.now(), ziel: eintrag.ziel, inhalt: eintrag.inhalt });
    if (this.ausgehend.length > RING_AUSGEHEND) this.ausgehend.length = RING_AUSGEHEND;
    this.emit('ausgehend', this.drucker.get(id), eintrag);
  }

  rohMerken(id, nachricht) {
    const liste = this.roh.get(id) || [];
    // Ring nach Anzahl UND Größe begrenzt: große Nachrichten nur als Größenangabe
    const json = jsonBegrenzt(nachricht, MAX_ROH_EINTRAG);
    liste.push({ zeit: Date.now(), nachricht: json ? nachricht : { hexfarm: 'message too large or too deep – not kept' } });
    if (liste.length > RING_ROH) liste.shift();
    this.roh.set(id, liste);
  }

  // ---- Anzeige ----

  // „Platte leer" antippen: FINISH wird bis zum nächsten Job als „bereit" gezeigt
  // Letzter Job dieses Druckers wurde abgebrochen und es liegt kein ernster Fehler an
  abgebrochen(id, z) {
    const schwer = (z.fehler || []).some((f) => f.stufe !== 'info' && f.stufe !== 'normal');
    if (schwer) return false;
    try {
      const j = this.st.letzterJob.get(id);
      return Boolean(j && j.ergebnis === 'abgebrochen');
    } catch (e) {
      return false; // z. B. Test-DB ohne job-Tabelle
    }
  }

  platteLeer(id) {
    const d = this.drucker.get(id);
    const z = this.zustaende.get(id);
    if (!d || !z) return false;
    const kennung = this.platteKennung(d, z);
    einstellungSetzen(this.db, `platte_leer:${id}`, kennung || `zeit:${Date.now()}`);
    this.emit('zustand', d, z, z);
    return true;
  }

  // „Bekannter Hinweis" setzen (null = entfernen) – nur Anzeige: kein neuLaden(), also keine
  // Neuverbindung der Drucker. Zeile in der DB und im Speicher, dann neu zeichnen (SSE).
  bekanntSetzen(id, text) {
    const d = this.drucker.get(id);
    if (!d) return false;
    const hinweis = String(text == null ? '' : text).trim().slice(0, 120) || null;
    this.db.prepare('UPDATE drucker SET bekannt_hinweis = ? WHERE id = ?').run(hinweis, id);
    d.bekannt_hinweis = hinweis;
    const z = this.zustaende.get(id);
    if (z) this.emit('zustand', d, z, z);
    return true;
  }

  // Seit wann gilt der aktuelle Status (ms) – null, solange unbekannt
  // (z. B. direkt nach dem Start, bevor der Drucker sich gemeldet hat)
  statusSeit(id) {
    const s = this.seit.get(id);
    const z = this.zustaende.get(id);
    if (!s || !z || s.status !== z.status) return null;
    return s.seit;
  }

  anzeigeZustand(id) {
    const d = this.drucker.get(id);
    let z = this.zustaende.get(id);
    if (!d || !z) return z;
    // Vom Nutzer abgebrochener Druck: der Drucker bleibt auf FAILED stehen, der
    // Abbruch-Code ist nach 2 s wieder weg. Das ist keine Störung, sondern eine
    // halbe Platte → wie „fertig" behandeln (orange, „Platte ist leer"-Knopf).
    // Gilt auch für PrintFlow: nach einem Abbruch wechselt der Plattenwechsler nicht.
    let abgebrochen = false;
    if (z.status === 'fehler' && this.abgebrochen(id, z)) {
      z = { ...z, status: 'fertig', hinweis: t('Cancelled – clear the plate') };
      abgebrochen = true;
    }
    if (z.status !== 'fertig') return z;
    if (d.printflow && !abgebrochen) return { ...z, status: 'bereit', hinweis: t('PrintFlow: the plate is changed automatically') };
    const leer = einstellung(this.db, `platte_leer:${id}`);
    if (leer && leer === this.platteKennung(d, z)) return { ...z, status: 'bereit' };
    return z;
  }

  // Kennung des Druckendes, an die „Platte ist leer" gebunden wird: Fingerabdruck,
  // sonst der zuletzt abgeschlossene Job (P2S/A2L ohne task_id und Startzeit)
  platteKennung(d, z) {
    const fp = fingerabdruck(d, z);
    if (fp) return fp.wert;
    try {
      const j = this.st.letzterJobId.get(d.id);
      return j ? `job:${j.id}` : null;
    } catch (e) {
      return null;
    }
  }


  liste() {
    return [...this.drucker.values()].map((d) => {
      const zustand = this.anzeigeZustand(d.id);
      return { drucker: d, zustand, ampel: ampelFuer(d, zustand) };
    });
  }

  eintrag(id) {
    const d = this.drucker.get(id);
    if (!d) return null;
    const zustand = this.anzeigeZustand(id);
    return { drucker: d, zustand, ampel: ampelFuer(d, zustand) };
  }
}

module.exports = { Manager, adapterKlasse, zustandBereinigen, jsonBegrenzt };
