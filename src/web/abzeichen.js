// ============================================================
//  Abzeichen an der Navigation und Farmstatus in der Seitenleiste – einmal je Seitenaufruf.
//    drucker    Drucker in „Braucht dich"          (Speicher, immer frisch)
//    wartung    was im Wartungs-Tab unter „Jetzt fällig" steht: fällige Aufgaben des Wartungsprogramms
//               (Dienst wartung, 60 s gepuffert) und Erinnerungen der Drucker selbst (Speicher) – je Drucker
//    filament   Nachbestell- und Rollen-Warnungen  (wie /filament, schlank gezählt: spulen.warnungenAnzahl)
//    protokoll  Drucke „bitte prüfen"              (wie Statistik und Protokoll)
//    druckplan  freie Drucker mit Vorschlag        (wie /druckplan)
//  Die drei aus der Datenbank kosten bei großen Beständen spürbar Zeit (Spulenbuchungen, der ganze
//  Plan) – sie werden NIE während einer Anfrage gezählt. Jede Seite zeigt den letzten Stand;
//  gezählt wird im Hintergrund (setImmediate, also nach der Antwort):
//    • nach einem POST nur, was diese Route ändern kann (betroffen(), routen.js) – bis dahin der alte Wert
//    • nach 60 s (PUFFER_MS): die nächste Seite zeigt noch den alten Wert und stößt das Zählen an
//    • ganz am Anfang (noch kein Wert): Abzeichen aus, gezählt wird gleich nach dieser Seite
//  Rechnet eine Seite die Zahl ohnehin (Filament, Statistik, Druckplan), gibt sie sie mit und frischt
//  so den Puffer auf.
//  Selbst gezählt wird nur im laufenden HEX-FARM (ctx.dienste vorhanden): eine Seite allein
//  (Tests, die Abfragen je Seitenaufbau zählen) bleibt ohne zusätzliche Abfragen.
//  Fehler beim Zählen → 0 (Abzeichen aus): die Seite selbst geht immer vor.
// ============================================================
const { zaehlen } = require('./dringlichkeit');
const { gesamtText } = require('./kachel');
const { gesamtAmpel } = require('../drucker/normalform');
const spulen = require('../filament/spulen');
const { t } = require('../sprache');

const PUFFER_MS = 60000;
const ARTEN = ['filament', 'protokoll', 'druckplan'];
// dieselbe Bedingung wie die Statistik (kennzahlen.js) und das Protokoll (Streifen „bitte prüfen", ?pruefen=1)
const PRUEFEN_SQL = "SELECT COUNT(*) AS n FROM job WHERE geprueft = 0 AND ergebnis != 'laeuft'";
// db → { werte: Map(art → { zeit, wert }), alt: Set(art) (nach POST neu zu zählen), offen: Map(art → rechnen), geplant }
const puffer = new WeakMap();

const zahl = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.floor(Number(n)) : 0);
const istDb = (db) => Boolean(db && typeof db === 'object');

function standVon(db) {
  let s = puffer.get(db);
  if (!s) {
    s = { werte: new Map(), alt: new Set(), offen: new Map(), geplant: false };
    puffer.set(db, s);
  }
  return s;
}

// je Drucker: fällige Aufgaben des Programms + Erinnerungen, die er gerade selbst meldet (nur online, je Code eine)
function wartungAnzahl(liste, wartung = null) {
  let n = 0;
  for (const e of liste || []) {
    const d = (e && e.drucker) || {};
    const z = (e && e.zustand) || {};
    if (z.online) n += new Set((z.fehler || []).filter((f) => f && f.art === 'wartung').map((f) => f.code)).size;
    if (wartung && typeof wartung.faelligJe === 'function' && d.id) {
      try {
        n += wartung.faelligJe(d.id).length;
      } catch (err) { /* Zahl ist ein Zusatz */ }
    }
  }
  return n;
}
const vorschlaegeFuerFreie = (erg) => ((erg && erg.freieDrucker) || []).filter((f) => f && f.vorschlag).length;

// Zählen je Art (nur im laufenden HEX-FARM aufgerufen)
function rechner(ctx, db) {
  return {
    filament: () => spulen.warnungenAnzahl(db),
    protokoll: () => db.prepare(PRUEFEN_SQL).get().n,
    druckplan: () => {
      const plan = ctx.dienste && ctx.dienste.plan; // nur den laufenden Dienst fragen, nie einen anlegen
      return plan && typeof plan.berechnen === 'function' ? vorschlaegeFuerFreie(plan.berechnen()) : 0;
    },
  };
}

// im Hintergrund zählen: einmal je Art vormerken, gerechnet wird nach der laufenden Anfrage
function planen(db, art, rechnen) {
  const s = standVon(db);
  s.offen.set(art, rechnen);
  if (s.geplant) return;
  s.geplant = true;
  setImmediate(() => abarbeiten(db));
}

function abarbeiten(db) {
  const s = standVon(db);
  const offen = [...s.offen];
  s.offen.clear();
  s.geplant = false;
  for (const [art, rechnen] of offen) {
    let wert = 0;
    try {
      wert = zahl(rechnen());
    } catch (e) {
      wert = 0; // z. B. Datenbank schon geschlossen – das Abzeichen ist nur Beiwerk
    }
    s.werte.set(art, { zeit: Date.now(), wert });
    s.alt.delete(art);
  }
}

// Wert für eine Art: Mitgegebenes gilt (und frischt den Puffer auf); sonst der letzte Stand – ist er alt
// (nach POST oder 60 s) oder fehlt er, wird im Hintergrund gezählt. selbst: darf zählen (laufendes HEX-FARM)
function wert(db, art, bekannt, rechnen, { selbst, jetzt }) {
  if (bekannt != null && Number.isFinite(Number(bekannt))) {
    const w = zahl(bekannt);
    if (selbst && istDb(db)) {
      const s = standVon(db);
      s.werte.set(art, { zeit: jetzt, wert: w });
      s.alt.delete(art);
      s.offen.delete(art);
    }
    return w;
  }
  if (!selbst || !istDb(db)) return 0;
  const s = standVon(db);
  const letzter = s.werte.get(art);
  const frisch = letzter && !s.alt.has(art) && jetzt >= letzter.zeit && jetzt - letzter.zeit < PUFFER_MS;
  if (!frisch) planen(db, art, rechnen);
  return letzter ? letzter.wert : 0;
}

// Nach einer Änderung (POST, routen.js): diese Arten im Hintergrund neu zählen – bis dahin gilt der alte Wert
function auffrischen(ctx, arten = ARTEN) {
  const c = ctx || {};
  const db = c.db || (c.manager && c.manager.db) || null;
  if (!c.dienste || !istDb(db)) return;
  const r = rechner(c, db);
  const s = standVon(db);
  for (const art of arten) {
    if (!r[art]) continue;
    s.alt.add(art);
    planen(db, art, r[art]);
  }
}

// Welche Abzeichen kann ein POST ändern? Nur die zählt routen.js danach neu.
//   /protokoll/:id/bestaetigen               protokoll
//   /protokoll/… (korrigieren, zuordnen, nachtragen)  protokoll – dazu werden Lager und Filament neu gebucht:
//                                            filament, druckplan
//   /filament/…                              filament, druckplan (der Plan prüft Material und Rest der Rollen)
//   /katalog/…                               druckplan, filament (Material der Druckdateien zählt beim Verbrauch)
//   /druckplan/…, /drucker/:id/platte-leer   druckplan (Aufträge, Bedarf; ein Drucker wird frei)
//   /einstellungen/drucker, …/betrieb        alle (Drucker, Lieferzeit und Puffer, Soll-Stunden)
//   sonst (Push, Passkeys, Kamera, Anmelden)  keine
function betroffen(pfad) {
  const p = String(pfad || '');
  if (/^\/protokoll\/\d+\/bestaetigen\/?$/.test(p)) return ['protokoll'];
  if (/^\/protokoll\//.test(p)) return ['protokoll', 'filament', 'druckplan'];
  if (/^\/filament\//.test(p)) return ['filament', 'druckplan'];
  if (/^\/katalog\//.test(p)) return ['druckplan', 'filament'];
  if (/^\/druckplan\//.test(p) || /^\/drucker\/[^/]+\/platte-leer\/?$/.test(p)) return ['druckplan'];
  if (/^\/einstellungen\/(drucker|betrieb)\/?$/.test(p)) return [...ARTEN];
  return [];
}

// ctx: { db, manager, dienste } – alles optional (Tests, Seiten ohne Datenbank)
// bekannt: { liste, filament, protokoll, druckplan } – was die Seite schon hat
// optionen.jetzt: Uhr (Tests)
// → { gesamt: { ampel, text }, abzeichen: { drucker, filament, protokoll, druckplan, wartung } }
function leiste(ctx = {}, bekannt = {}, { jetzt = Date.now() } = {}) {
  const c = ctx || {};
  const manager = c.manager || null;
  const db = c.db || (manager && manager.db) || null;
  let liste = Array.isArray(bekannt.liste) ? bekannt.liste : null;
  if (!liste) {
    try {
      liste = manager && typeof manager.liste === 'function' ? manager.liste() : [];
    } catch (e) {
      liste = [];
    }
  }
  const o = { selbst: Boolean(c.dienste), jetzt };
  const r = o.selbst && istDb(db) ? rechner(c, db) : {};
  const abzeichen = {
    drucker: zaehlen(liste).dich,
    filament: wert(db, 'filament', bekannt.filament, r.filament, o),
    protokoll: wert(db, 'protokoll', bekannt.protokoll, r.protokoll, o),
    druckplan: wert(db, 'druckplan', bekannt.druckplan, r.druckplan, o),
    wartung: wartungAnzahl(liste, c.dienste && c.dienste.wartung),
  };
  const gesamt = liste.length
    ? { ampel: gesamtAmpel(liste.map((e) => e.ampel)), text: gesamtText(liste) }
    : { ampel: 'grau', text: t('No printers yet') };
  return { gesamt, abzeichen };
}

module.exports = { leiste, auffrischen, betroffen, wartungAnzahl, vorschlaegeFuerFreie, PUFFER_MS, ARTEN };
