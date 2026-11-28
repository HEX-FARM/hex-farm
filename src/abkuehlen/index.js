// ============================================================
//  Dienst „abkuehlen": wann ist die Platte nach dem Druck kalt genug zum Abnehmen?
//  PETG löst sich von texturiertem PEI am besten bei ≤ 35 °C Bett – heiß abgezogen reißt die
//  Beschichtung aus. Beobachtet wird jeder Drucker, der „Platte abnehmen" zeigt (anzeigeZustand
//  „fertig": auch abgebrochene; nicht PrintFlow, nicht nach „Platte ist leer"), aus den Zuständen
//  des Managers – HEX-FARM hört nur zu, gesteuert wird nichts.
//    stand(druckerId, jetzt) → null | { kalt, grenze, abUm, heizt, meistMin, bett, seit }
//      kalt     Bett ≤ Grenze (einmal erreicht, bleibt es kalt bis zum nächsten Druck)
//      abUm     geschätzter Zeitpunkt (ms) auf 5 min aufgerundet und ruhig: höchstens alle 5 min ein
//               neuer Wert, und nur, wenn die Schätzung das Raster deutlich verlässt – die Karte wird
//               nicht dauernd neu gezeichnet (sonst ginge ein Klick auf „Platte ist leer" verloren).
//               Newton T = U + (T0 − U)·e^(−t/τ) aus den Messpunkten der letzten 10 min; U = Median der
//               Kammer der letzten ~2,5 min (geschlossener Drucker), sonst 22 °C. Hält die Kammer das Bett
//               nahe der Grenze (Grenze − U < 3 °C), ist Newton zu unsicher – dann wie vorher die übliche
//               Dauer dieses Druckers | null (nur „Kühlt ab", ohne Uhrzeit)
//      heizt    das Bett hat noch ein Ziel (wird gehalten) – kein Abkühlen, keine Schätzung
//      meistMin übliche Abkühldauer dieses Druckers bei der aktuellen Grenze (Median der letzten 10) | null
//      bett     letzte Bett-Temperatur (°C, gerundet; null, wenn älter als 2 min) – nur für Meldungen
//    melden(druckerId, endeMs, jetzt) → { senden, bett, kalt }: „Platte abnehmen" erst, wenn
//      das Bett kalt ist oder die Höchstwartezeit um ist; ohne Messung (keine Temperatur) sofort wie bisher.
//      Ob die Platte inzwischen leer ist oder ein neuer Druck lief, prüft die Push selbst
//    einstellungen() → { grenze, maxMin } · einstellungenSpeichern(body) (wirft Error mit Text)
//  Gemessen wird nur ein sauberer Lauf: beobachteter Übergang Druck → fertig (nicht nach einem App-Neustart),
//  Bett beim Druckende über der Grenze, keine Offline-Lücke, Bett nicht nachgeheizt, 2–180 min. Gespeichert
//  als einstellung abkuehlzeiten:<drucker_id> = „35:22,35:24,…" (Grenze:Minuten, die letzten 10).
//  Kommt ein Drucker nach einer Offline-Lücke zurück und hat das Protokoll inzwischen ein neueres
//  Druckende, beginnt die Messung neu (ein ganzer Druck kann in der Lücke gelaufen sein).
// ============================================================
const { einstellung, einstellungSetzen } = require('../db');
const { t } = require('../sprache');

const GRENZE_VORGABE = 35; // °C – Bambu: Raumtemperatur, ≤ 35 °C; Erfahrungswerte 30–40 °C
const MAX_VORGABE = 45; // min – danach meldet die Push trotzdem (mit Hinweis)
const GRENZE_BEREICH = [20, 60];
const MAX_BEREICH = [5, 180];
const UMGEBUNG = 22; // °C, ohne Kammerwert
const ABSTAND_GRENZE = 3; // °C – liegt die Umgebung (Kammer) näher an der Grenze, schätzt Newton nicht
const PUNKT_ABSTAND_MS = 30000;
const FENSTER_MS = 10 * 60000; // Messpunkte für die Schätzung
const KAMMER_PUNKTE = 5; // Kammer-Median über die letzten 5 Messpunkte (~2,5 min) und den neuesten Wert
const MIN_ABFALL = 2; // °C zwischen erstem und letztem Messpunkt, sonst zu ungenau
const RASTER_MS = 5 * 60000; // Uhrzeit auf 5 min, höchstens alle 5 min eine neue
const SPIEL_MS = 2 * 60000; // so weit darf die Schätzung das Raster verlassen, bevor die Uhrzeit springt
const FRISCH_MS = 2 * 60000; // ältere Bett-Werte (offline) stehen in keiner Meldung
const NEUSTART_MAX_MS = 12 * 3600000; // Druckende aus der DB nur, wenn es so jung ist
const NEUER_DRUCK_MS = 2 * 60000; // Druckende so viel später als der Messbeginn → neuer Druck in der Lücke
const DAUER_BEREICH = [2, 180]; // min – nur solche Messungen kommen in den Verlauf
const HISTORIE = 10;
const LAUF = new Set(['vorbereiten', 'druckt', 'pause']);

const zahl = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const ganzzahl = (v) => (/^\d{1,4}$/.test(String(v ?? '').trim()) ? Number(String(v).trim()) : null);

function einstellungenLesen(db) {
  const lesen = (schluessel, vorgabe, [min, max]) => {
    const n = ganzzahl(einstellung(db, schluessel, null));
    return n != null && n >= min && n <= max ? n : vorgabe;
  };
  return { grenze: lesen('abnehmen_bett_c', GRENZE_VORGABE, GRENZE_BEREICH), maxMin: lesen('abnehmen_max_min', MAX_VORGABE, MAX_BEREICH) };
}

// Formular → Einstellungen (wirft Error mit Text für die Oberfläche)
function einstellungenSpeichern(db, b = {}) {
  const grenze = ganzzahl(b.abnehmen_bett_c);
  const max = ganzzahl(b.abnehmen_max_min);
  if (grenze == null || grenze < GRENZE_BEREICH[0] || grenze > GRENZE_BEREICH[1]) {
    throw new Error(t('Clear from: bed temperature as a whole number from {von} to {bis} °C.', { von: GRENZE_BEREICH[0], bis: GRENZE_BEREICH[1] }));
  }
  if (max == null || max < MAX_BEREICH[0] || max > MAX_BEREICH[1]) {
    throw new Error(t('Wait at most: whole minutes from {von} to {bis}.', { von: MAX_BEREICH[0], bis: MAX_BEREICH[1] }));
  }
  db.transaction(() => {
    einstellungSetzen(db, 'abnehmen_bett_c', String(grenze));
    einstellungSetzen(db, 'abnehmen_max_min', String(max));
  })();
  return { grenze, maxMin: max };
}

// Newton aus zwei Messpunkten { t, bett }: Zeitpunkt (ms), an dem das Bett die Grenze erreicht | null
function schaetzen(p1, p2, umgebung, grenze) {
  if (!p1 || !p2 || p2.t - p1.t < 60000) return null;
  const a = p1.bett - umgebung;
  const b = p2.bett - umgebung;
  if (!(a > 0 && b > 0) || p1.bett - p2.bett < MIN_ABFALL || grenze - umgebung < 0.5) return null;
  if (p2.bett <= grenze) return p2.t;
  const tau = (p2.t - p1.t) / Math.log(a / b);
  return Math.round(p2.t + tau * Math.log(b / (grenze - umgebung)));
}

const median = (liste) => {
  if (!liste.length) return null;
  const s = [...liste].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

function erstellen(ctx) {
  const { db } = ctx;
  const manager = ctx.manager || null;
  const log = ctx.log || console;
  const uhr = typeof ctx.uhr === 'function' ? ctx.uhr : Date.now;
  const laeufe = new Map(); // drucker_id → Lauf (siehe neuerLauf)
  const verlauf = new Map(); // drucker_id → [{ grenze, min }] (Puffer der einstellung)
  let einst = einstellungenLesen(db);
  const letztesEnde = db.prepare('SELECT MAX(ende) AS e FROM job WHERE drucker_id = ? AND ende IS NOT NULL');

  function verlaufVon(id) {
    if (!verlauf.has(id)) {
      const roh = String(einstellung(db, `abkuehlzeiten:${id}`, '') || '');
      verlauf.set(id, roh.split(',').map((x) => /^(\d{1,2}):(\d{1,3})$/.exec(x.trim())).filter(Boolean)
        .map((m) => ({ grenze: Number(m[1]), min: Number(m[2]) })));
    }
    return verlauf.get(id);
  }
  const meistVon = (id) => median(verlaufVon(id).filter((v) => v.grenze === einst.grenze).map((v) => v.min));

  function dauerMerken(id, minuten) {
    const liste = [...verlaufVon(id), { grenze: einst.grenze, min: minuten }].slice(-HISTORIE);
    verlauf.set(id, liste);
    try {
      einstellungSetzen(db, `abkuehlzeiten:${id}`, liste.map((v) => `${v.grenze}:${v.min}`).join(','));
    } catch (e) {
      log.warn(`[cool-down] ${id}: ${e.message}`);
    }
  }

  // Zustand wie auf der Karte: „fertig" nur mit voller Platte (anzeigeZustand kennt Abbruch, PrintFlow, „Platte ist leer")
  function anzeige(drucker, neu) {
    if (neu.status !== 'fertig' && neu.status !== 'fehler') return neu;
    return manager && typeof manager.anzeigeZustand === 'function' ? (manager.anzeigeZustand(drucker.id) || neu) : neu;
  }

  function neuerLauf(id, beobachtet, jetzt) {
    let seit = jetzt;
    if (!beobachtet) {
      const e = zahl((letztesEnde.get(id) || {}).e);
      if (e != null && e <= jetzt && jetzt - e < NEUSTART_MAX_MS) seit = e;
    }
    // luecke: nach einem Neustart oder einer Offline-Phase prüfen, bis ein vollständiger Zustand (sync) da war –
    // Bambu meldet nach dem Wiederverbinden erst den alten Stand, den neuen Job trägt der Jobs-Dienst danach nach
    const l = {
      seit, beobachtet, unterbrochen: !beobachtet, luecke: !beobachtet, startBett: null, punkte: [], zuletzt: null,
      bett: null, bettZeit: null, kammer: null, heizt: false, kaltUm: null, abUm: null, abUmGesetzt: null,
    };
    laeufe.set(id, l);
    return l;
  }

  function beobachten(drucker, neu, alt, jetzt = uhr()) {
    if (!drucker || !drucker.id || !neu) return;
    const id = drucker.id;
    const z = anzeige(drucker, neu);
    const abgebrochen = /^Abgebrochen/.test((z && z.hinweis) || '');
    if (!z || z.status !== 'fertig' || z.online === false || (drucker.printflow && !abgebrochen)) {
      const l = laeufe.get(id);
      if (z && z.status === 'offline') { if (l) { l.unterbrochen = true; l.luecke = true; } } // Messung ruht
      else laeufe.delete(id); // Platte leer, neuer Druck, Störung …
      return;
    }
    let l = laeufe.get(id);
    // nach einer Lücke: ein neueres Druckende im Protokoll heißt, dazwischen lief ein ganzer Druck
    if (l && (l.luecke || (alt && (alt.online === false || alt.status === 'offline')))) {
      const e = zahl((letztesEnde.get(id) || {}).e);
      if (e != null && e > l.seit + NEUER_DRUCK_MS) l = null;
      else if (neu.sync === true) l.luecke = false;
    }
    if (!l) l = neuerLauf(id, Boolean(alt && LAUF.has(alt.status)), jetzt);
    const temp = z.temp || {};
    const bett = zahl(temp.bett);
    const kammer = zahl(temp.kammer);
    if (bett == null) return;
    l.bett = bett;
    l.bettZeit = jetzt;
    if (l.startBett == null) l.startBett = bett;
    // heizt das Bett noch (Ziel gesetzt), kühlt nichts ab – und die Dauer zählt nicht
    l.heizt = zahl(temp.bettZiel) > 0;
    if (l.heizt) {
      l.punkte = []; l.zuletzt = null; l.abUm = null; l.unterbrochen = true;
      return;
    }
    l.zuletzt = { t: jetzt, bett, kammer };
    const letzter = l.punkte[l.punkte.length - 1];
    if (!letzter || jetzt - letzter.t >= PUNKT_ABSTAND_MS) {
      l.punkte.push({ t: jetzt, bett, kammer });
      while (l.punkte.length > 2 && jetzt - l.punkte[0].t > FENSTER_MS) l.punkte.shift();
    }
    // Kammer geglättet über die letzten ~2,5 min (ganzzahlige Werte pendeln, die Kammer kühlt mit)
    const kammern = [...l.punkte.slice(-KAMMER_PUNKTE), l.zuletzt].map((p) => p.kammer).filter((k) => k != null);
    l.kammer = kammern.length ? median(kammern) : null;
    if (l.kaltUm == null && bett <= einst.grenze) {
      l.kaltUm = jetzt;
      const minuten = Math.round((jetzt - l.seit) / 60000);
      const sauber = l.beobachtet && !l.unterbrochen && l.startBett > einst.grenze;
      if (sauber && minuten >= DAUER_BEREICH[0] && minuten <= DAUER_BEREICH[1]) dauerMerken(id, minuten);
    }
  }

  function stand(druckerId, jetzt = uhr()) {
    const l = laeufe.get(druckerId);
    if (!l) return null;
    const grenze = einst.grenze;
    const meistMin = meistVon(druckerId);
    const kalt = l.kaltUm != null;
    if (!kalt && !l.heizt) {
      // Newton nur, wenn die Umgebung deutlich unter der Grenze liegt – sonst die übliche Dauer
      const umgebung = l.kammer != null ? l.kammer : UMGEBUNG;
      let roh = grenze - umgebung >= ABSTAND_GRENZE ? schaetzen(l.punkte[0], l.zuletzt, umgebung, grenze) : null;
      if (roh == null && meistMin != null) roh = l.seit + meistMin * 60000;
      // ohne neue Schätzung bleibt die bisherige Uhrzeit stehen – kein Hin und Her mit „bis 35 °C"
      if (roh != null) {
        const ruhig = l.abUm != null && roh > l.abUm - RASTER_MS - SPIEL_MS && roh <= l.abUm + SPIEL_MS;
        const darf = l.abUm == null || l.abUmGesetzt == null || jetzt - l.abUmGesetzt >= RASTER_MS;
        if (!ruhig && darf) {
          l.abUm = Math.ceil(roh / RASTER_MS) * RASTER_MS;
          l.abUmGesetzt = jetzt;
        }
      }
    }
    const frisch = l.bettZeit != null && jetzt - l.bettZeit <= FRISCH_MS;
    return {
      kalt, grenze, heizt: !kalt && l.heizt, meistMin, seit: l.seit,
      abUm: kalt || l.heizt ? null : l.abUm,
      bett: l.bett == null || !frisch ? null : Math.round(l.bett),
    };
  }

  function melden(druckerId, endeMs, jetzt = uhr()) {
    const l = laeufe.get(druckerId);
    if (!l || l.bett == null) return { senden: true, bett: null, kalt: null };
    const s = stand(druckerId, jetzt);
    if (s.kalt) return { senden: true, bett: s.bett, kalt: true };
    const seit = Math.min(l.seit, endeMs ?? l.seit);
    if (jetzt - seit >= einst.maxMin * 60000) return { senden: true, bett: s.bett, kalt: false };
    return { senden: false, bett: s.bett, kalt: false };
  }

  // übliche Abkühldauer je Drucker (Einstellungen)
  function meistJeDrucker(ids) {
    return Object.fromEntries(ids.map((id) => [id, {
      meistMin: meistVon(id), anzahl: verlaufVon(id).filter((v) => v.grenze === einst.grenze).length,
    }]));
  }

  const hoerer = (drucker, neu, alt) => {
    try {
      beobachten(drucker, neu, alt);
    } catch (e) {
      log.error(`[cool-down] ${e.message}`);
    }
  };
  if (manager && typeof manager.on === 'function') manager.on('zustand', hoerer);

  return {
    stand, melden, beobachten, meistJeDrucker,
    einstellungen: () => ({ ...einst }),
    einstellungenSpeichern(b) {
      einst = einstellungenSpeichern(db, b);
      for (const l of laeufe.values()) { l.abUm = null; l.abUmGesetzt = null; } // neue Grenze → neu schätzen
      return { ...einst };
    },
    stop() {
      if (manager && typeof manager.removeListener === 'function') manager.removeListener('zustand', hoerer);
      laeufe.clear();
    },
  };
}

module.exports = { erstellen, schaetzen, einstellungenLesen, einstellungenSpeichern, median, GRENZE_VORGABE, MAX_VORGABE };
