// ============================================================
//  Creality-Adapter (Creality OS ohne Root, z. B. Ender-5 Max) über den
//  WebSocket des Druckers:  ws://<host>:9999/
//
//  Nur lesen: Der Drucker schickt nach dem Verbinden von selbst seinen
//  Vollstand (~1,5 KB JSON) und danach nur geänderte Felder (beim Drucken
//  ~3 Nachrichten/s). HEX-FARM sendet nur den Verbindungsaufbau
//  (nurLesen.crealityVerbinden hat keine Sende-Methode).
//
//  Felder laut Mitschnitt Ender-5 Max (DWIN V1.2.0.24, Modell F004):
//    state           0 Leerlauf · 1 Druckauftrag läuft (auch Bett abtasten, Aufheizen)
//                    2 fertig · 4 abgebrochen (bleibt bis zum nächsten Druck stehen)
//                    0 bei deviceState 1: Abbruch läuft – der Drucker tastet noch
//                    fertig ab und meldet erst danach 4 (im Mitschnitt bis 6 min)
//                    3 / 5 nicht beobachtet – angenommen: Fehler / Pause
//    deviceState     0 frei · 1 Druck · 10 beschäftigt (z. B. Filament)
//    printFileName   voller Pfad (/usr/data/printer_data/gcodes/…)
//    printStartTime  Unix-Sekunden, neu je Lauf → Job-Kennung
//    printProgress   0–100 · layer / TotalLayer (0 = noch keine Schicht)
//    printLeftTime   Sekunden · usedMaterialLength mm im laufenden Druck
//    nozzleTemp / bedTemp0 (Text), targetNozzleTemp / targetBedTemp0 (Zahl)
//    err             { errcode, key } – 0 = kein Fehler
//
//  Ablauf:
//   • Verbindung → online, sync=false; erste Nachricht mit „state" → sync=true
//   • Felder flach in den Gesamtstand übernehmen → 'roh' je Nachricht;
//     'zustand' bei Statuswechsel nach sammelMs (fasst zusammengehörige
//     Meldungen zusammen), sonst höchstens einmal je taktMs
//   • Trennung → online=false, Neuverbindung mit Backoff 5 s → 60 s
//   • druckt, aber 60 s keine Nachricht → veraltet: true
//   • 2 min gar keine Nachricht → still neu verbinden (holt den Vollstand);
//     offline erst, wenn das scheitert
// ============================================================
const { EventEmitter } = require('events');
const { leererZustand, nichtEingerichtetText } = require('../normalform');
const { t, T, englisch } = require('../../sprache');
const { crealityVerbinden, CREALITY_PORT } = require('../nurLesen');

const STATUS_AUS_STATE = { 0: 'bereit', 1: 'druckt', 2: 'fertig', 3: 'fehler', 4: 'bereit', 5: 'pause' };
// Klipper-Namen (Creality OS ist Klipper): „cancelled" schließt einen offenen Job als abgebrochen
const ROH_AUS_STATE = { 0: 'standby', 1: 'printing', 2: 'complete', 3: 'error', 4: 'cancelled', 5: 'paused' };
const HINWEIS_ABBRUCH = T('Print is being cancelled – the printer is still finishing the current step');

// Große Listen (Dateien, Historie, Objekte) braucht die Normalform nicht
const NICHT_MERKEN = new Set(['historyList', 'retGcodeFileInfo', 'objects', 'current_object', 'excluded_objects']);
const VERBOTEN = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_FELDER = 500;

const istObjekt = (w) => w !== null && typeof w === 'object' && !Array.isArray(w);
// nur Zahlen und Texte: Number() auf einem fremden Objekt ({ valueOf: 1 }) würde werfen (Nachprüfung 24.11.)
const zahl = (w) => {
  if (typeof w === 'number') return Number.isFinite(w) ? w : null;
  if (typeof w !== 'string' || w.trim() === '' || w.length > 40) return null;
  const n = Number(w);
  return Number.isFinite(n) ? n : null;
};
const positiv = (w) => { const n = zahl(w); return n !== null && n > 0 ? n : null; };

// Wert klein genug für den Gesamtstand? (iterativ: höchstens MAX_WERT_TIEFE Ebenen, MAX_WERT_TEILE Teile,
// Texte zusammen höchstens MAX_WERT_ZEICHEN) – sonst kann ein Gerät unter der Drucker-Adresse beim späteren
// Speichern (JSON.stringify) einen Stapelüberlauf auslösen oder den Speicher füllen
const MAX_WERT_TIEFE = 8;
const MAX_WERT_TEILE = 2000;
const MAX_WERT_ZEICHEN = 64 * 1024;
function wertHandlich(w) {
  const stapel = [[w, 0]];
  let teile = 0;
  let zeichen = 0;
  while (stapel.length) {
    const [x, tiefe] = stapel.pop();
    teile += 1;
    if (teile > MAX_WERT_TEILE) return false;
    if (typeof x === 'string') {
      zeichen += x.length;
      if (zeichen > MAX_WERT_ZEICHEN) return false;
    } else if (x !== null && typeof x === 'object') {
      if (tiefe >= MAX_WERT_TIEFE) return false;
      for (const k of Object.keys(x)) {
        zeichen += k.length;
        stapel.push([x[k], tiefe + 1]);
      }
    }
  }
  return true;
}

// Felder, aus denen die Normalform entsteht – sie werden immer übernommen (wenn handlich)
const GEBRAUCHT = new Set(['state', 'deviceState', 'layer', 'printProgress', 'printLeftTime', 'TotalLayer', 'printFileName',
  'printStartTime', 'usedMaterialLength', 'nozzleTemp', 'targetNozzleTemp', 'bedTemp0', 'targetBedTemp0', 'err']);
// alle anderen nur zur Ansicht der Rohdaten: klein und gezählt (sonst wächst der Stand über viele Nachrichten auf
// zig MB und neue echte Felder kämen nicht mehr an – Nachprüfung 24.11.)
const MAX_FREMD = 300;
const MAX_FREMD_ZEICHEN = 4096;
const textLaenge = (w) => { try { return JSON.stringify(w).length; } catch (e) { return Infinity; } };

// Nachricht flach in den Gesamtstand übernehmen (neues Objekt). Unbrauchbares → Stand bleibt.
function uebernehmen(stand, nachricht) {
  if (!istObjekt(nachricht)) return stand;
  const neu = { ...stand };
  let fremd = Object.keys(neu).filter((k) => !GEBRAUCHT.has(k)).length;
  let i = 0;
  for (const k of Object.keys(nachricht)) {
    i += 1;
    if (i > MAX_FELDER) break;
    if (VERBOTEN.has(k) || NICHT_MERKEN.has(k) || k.length > 64) continue;
    const w = nachricht[k];
    if (!wertHandlich(w)) continue;
    if (GEBRAUCHT.has(k)) { neu[k] = w; continue; }
    if (textLaenge(w) > MAX_FREMD_ZEICHEN) continue;
    if (!Object.hasOwn(neu, k)) {
      if (fremd >= MAX_FREMD) continue;
      fremd += 1;
    }
    neu[k] = w;
  }
  return neu;
}

// Gesamtstand → Normalform
function crealityNormalisieren(roh, { id = null, online = true, sync = true, zeit = null } = {}) {
  const z = leererZustand(id);
  z.online = Boolean(online);
  z.sync = Boolean(sync);
  z.zeit = zeit;
  const r = istObjekt(roh) ? roh : {};
  const state = zahl(r.state);
  const geraet = zahl(r.deviceState);
  const schicht = positiv(r.layer);
  const prozentRoh = zahl(r.printProgress);

  let status = state === null ? 'unbekannt' : STATUS_AUS_STATE[state] || 'unbekannt';
  if (state === 1 && schicht === null && !(prozentRoh > 0)) status = 'vorbereiten';
  const abbruchLaeuft = state === 0 && geraet === 1;
  if (abbruchLaeuft) status = 'unbekannt';
  z.rohStatus = state === null ? null : abbruchLaeuft ? 'stopping' : ROH_AUS_STATE[state] || `state ${state}`;
  z.status = z.online ? status : 'offline';
  const laeuft = z.status === 'vorbereiten' || z.status === 'druckt' || z.status === 'pause';

  if (z.status === 'fertig') z.prozent = 100;
  else if (laeuft && prozentRoh !== null) z.prozent = Math.max(0, Math.min(100, Math.floor(prozentRoh)));
  const rest = zahl(r.printLeftTime);
  if (z.status === 'fertig') z.restMin = 0;
  else if (laeuft && rest !== null && (rest > 0 || z.status === 'druckt')) z.restMin = Math.max(0, Math.round(rest / 60));

  z.schicht = schicht;
  z.schichtenGesamt = positiv(r.TotalLayer);
  const pfad = typeof r.printFileName === 'string' ? r.printFileName.trim() : '';
  z.datei = pfad ? pfad.split('/').pop() || null : null;
  const start = positiv(r.printStartTime);
  z.jobKennung = { startZeit: start === null ? null : Math.floor(start), taskId: null, moonrakerJobId: null };
  z.filamentMm = zahl(r.usedMaterialLength);
  z.temp = {
    duese: zahl(r.nozzleTemp),
    dueseZiel: zahl(r.targetNozzleTemp),
    bett: zahl(r.bedTemp0),
    bettZiel: zahl(r.targetBedTemp0),
    kammer: null, // boxTemp ist beim Ender-5 Max fest 0
  };
  z.slots = [{ slot: 'ext', material: null, farbe: null, restProzent: null, rfid: null, aktiv: laeuft }];

  const err = istObjekt(r.err) ? r.err : {};
  const code = zahl(err.errcode);
  if (code) {
    const key = zahl(err.key);
    z.fehler.push({ code: `CREALITY_${code}`, text: `${t('Creality reports error {code}', { code })}${key ? ` (key ${key})` : ''}` });
  } else if (z.status === 'fehler') {
    z.fehler.push({ code: 'CREALITY', text: t('Creality reports an error') });
  }
  if (z.online && abbruchLaeuft) z.hinweis = t(HINWEIS_ABBRUCH);
  return z;
}

const VORGABEN = {
  port: CREALITY_PORT,
  timeoutMs: 5000,
  backoffStartMs: 5000,
  backoffMaxMs: 60000,
  sammelMs: 300,      // Statuswechsel: kurz sammeln (Start kommt in mehreren Meldungen)
  taktMs: 1000,       // sonst höchstens so oft 'zustand'
  pruefMs: 5000,
  veraltetMs: 60000,
  stilleMs: 120000,
};

class CrealityAdapter extends EventEmitter {
  // optionen: nur für Tests (port, timeoutMs, backoff…, sammelMs, taktMs, pruefMs, veraltetMs, stilleMs)
  constructor(drucker, { config = {}, log = console, optionen = {} } = {}) {
    super();
    this.drucker = drucker;
    this.config = config;
    this.log = log;
    this.o = { ...VORGABEN, ...optionen };
    this.id = drucker.id;
    this.host = String(drucker.host || '').trim();
    this.roh = {};
    this.verbindung = null;
    this.online = false;
    this.sync = false;
    this.zeit = null;
    this.letzteNachricht = null;
    this.veraltet = false;
    this.stilleNeu = false;
    this.backoff = this.o.backoffStartMs;
    this.gestoppt = true;
    this.hinweis = null;
    this.letzterFehler = null;
    this.letzterZustand = null;
    this.gesendeterStatus = null;
    this.timerNeu = null;
    this.timerSenden = null;
    this.sendenFaellig = 0;
    this.timerPruef = null;
  }

  start() {
    this.gestoppt = false;
    if (!this.host) {
      this.hinweis = nichtEingerichtetText(t('IP address missing'));
      setImmediate(() => { if (!this.gestoppt) this.zustandSenden(); });
      return;
    }
    this.timerPruef = setInterval(() => {
      try { this.pruefen(); } catch (e) { this.fehlerMelden(new Error(`check failed: ${e.message}`)); }
    }, this.o.pruefMs);
    if (this.timerPruef.unref) this.timerPruef.unref();
    this.verbinden();
  }

  stop() {
    this.gestoppt = true;
    clearTimeout(this.timerNeu);
    clearTimeout(this.timerSenden);
    clearInterval(this.timerPruef);
    this.timerNeu = this.timerSenden = this.timerPruef = null;
    const v = this.verbindung;
    this.verbindung = null;
    if (v) v.schliessen();
  }

  verbinden() {
    if (this.gestoppt) return;
    let v;
    try {
      v = crealityVerbinden(this.host, {
        port: this.o.port,
        timeoutMs: this.o.timeoutMs,
        melden: (e) => this.emit('ausgehend', e),
      });
    } catch (err) { // ungültige Adresse – kein Neuversuch
      this.hinweis = nichtEingerichtetText(err.message);
      this.fehlerMelden(err);
      this.zustandSenden();
      return;
    }
    this.verbindung = v;
    v.on('offen', () => {
      if (this.verbindung !== v) return;
      this.online = true;
      this.sync = false;
      this.roh = {}; // der Drucker schickt nach dem Verbinden einen Vollstand – nichts Fremdes von früher behalten
      this.stilleNeu = false;
      this.hinweis = null;
      this.letzterFehler = null;
      this.backoff = this.o.backoffStartMs;
      this.letzteNachricht = Date.now();
    });
    v.on('nachricht', (text) => { if (this.verbindung === v) this.nachricht(text); });
    v.on('fehler', (err) => { if (this.verbindung === v) this.fehlerMelden(err); });
    // läuft im Ereignis des Sockets – ein Fehler hier darf nie den Dienst beenden
    v.on('zu', () => {
      if (this.verbindung !== v) return;
      try { this.verbindungVerloren(); } catch (e) { this.fehlerMelden(new Error(`disconnect not processed: ${e.message}`)); }
    });
  }

  nachricht(text) {
    try {
      const n = JSON.parse(text);
      if (!istObjekt(n)) return;
      this.emit('roh', n);
      this.roh = uebernehmen(this.roh, n);
      this.letzteNachricht = Date.now();
      this.zeit = this.letzteNachricht;
      if (!this.sync && 'state' in this.roh) this.sync = true;
      const warVeraltet = this.veraltet;
      this.veraltet = false;
      const status = this.normalform().status;
      this.planeSenden(warVeraltet || status !== this.gesendeterStatus);
    } catch (err) {
      this.fehlerMelden(new Error(`unreadable message (${err.message})`));
    }
  }

  // dringend: Statuswechsel → nach sammelMs, sonst nach taktMs (nie später als schon geplant)
  planeSenden(dringend) {
    const ms = dringend ? this.o.sammelMs : this.o.taktMs;
    const faellig = Date.now() + ms;
    if (this.timerSenden && this.sendenFaellig <= faellig) return;
    clearTimeout(this.timerSenden);
    this.sendenFaellig = faellig;
    this.timerSenden = setTimeout(() => {
      this.timerSenden = null;
      try { this.zustandSenden(); } catch (e) { this.fehlerMelden(new Error(`state not sent: ${e.message}`)); }
    }, ms);
    if (this.timerSenden.unref) this.timerSenden.unref();
  }

  verbindungVerloren() {
    this.verbindung = null;
    if (this.gestoppt) return;
    if (this.stilleNeu) { // eigene Trennung wegen Funkstille → sofort neu, noch nicht offline
      this.stilleNeu = false;
      this.verbinden();
      return;
    }
    const warOnline = this.online;
    this.online = false;
    this.sync = false;
    this.veraltet = false;
    const hinweis = t('Printer not reachable – reconnecting …');
    if (warOnline || !this.letzterZustand || hinweis !== this.hinweis) {
      this.hinweis = hinweis;
      this.zustandSenden();
    }
    const warten = this.backoff;
    this.backoff = Math.min(this.backoff * 2, this.o.backoffMaxMs);
    clearTimeout(this.timerNeu);
    this.timerNeu = setTimeout(() => { this.timerNeu = null; this.verbinden(); }, warten);
    if (this.timerNeu.unref) this.timerNeu.unref();
  }

  // periodisch: „veraltet" beim Drucken und Funkstille-Wächter
  pruefen() {
    if (this.gestoppt || !this.online || !this.verbindung || this.letzteNachricht == null) return;
    const still = Date.now() - this.letzteNachricht;
    if (still > this.o.stilleMs) {
      this.stilleNeu = true;
      const v = this.verbindung;
      v.schliessen(); // → 'zu' → verbindungVerloren → sofort neu
      return;
    }
    const z = this.letzterZustand;
    const druckt = z && (z.status === 'druckt' || z.status === 'vorbereiten');
    if (!this.veraltet && druckt && still > this.o.veraltetMs) {
      this.veraltet = true;
      this.zustandSenden();
    }
  }

  fehlerMelden(err) {
    const text = englisch((err && err.message) || String(err)); // Log englisch
    if (text === this.letzterFehler) return;
    this.letzterFehler = text;
    this.emit('fehler', new Error(`Creality ${this.id}: ${text}`));
  }

  normalform() {
    try {
      return crealityNormalisieren(this.roh, { id: this.id, online: this.online, sync: this.sync, zeit: this.zeit });
    } catch (e) { // unbrauchbarer Stand: verwerfen statt immer wieder daran scheitern
      this.fehlerMelden(new Error(`state not readable – discarded (${e.message})`));
      this.roh = {};
      return crealityNormalisieren({}, { id: this.id, online: this.online, sync: false, zeit: this.zeit });
    }
  }

  zustandSenden() {
    clearTimeout(this.timerSenden);
    this.timerSenden = null;
    const z = this.online || this.letzterZustand ? this.normalform() : leererZustand(this.id);
    if (!this.online) { z.online = false; z.sync = false; z.status = 'offline'; delete z.hinweis; }
    if (this.hinweis) z.hinweis = this.hinweis;
    if (this.veraltet) {
      z.veraltet = true;
      z.hinweis = z.hinweis || t('No data from the printer for over {n} s', { n: Math.round(this.o.veraltetMs / 1000) });
    }
    this.gesendeterStatus = z.status;
    this.letzterZustand = z;
    this.emit('zustand', z);
  }
}

module.exports = CrealityAdapter;
module.exports.crealityNormalisieren = crealityNormalisieren;
module.exports.uebernehmen = uebernehmen;
module.exports.wertHandlich = wertHandlich;
