// ============================================================
//  Dienst „packstation": holt alle PACKSTATION_MIN Minuten den Stand der
//  Bedarfsquelle (nur GET /api/druckliste.json über lesen.js), speichert den
//  letzten gültigen Stand in der DB und bucht Einlagerungen als Abgang.
//  Verkaufszahlen ohne Stand (die Quelle hat gerade keine) ersetzen die
//  letzten bekannten nicht – sie tragen den Bestseller-Vorrat im Druckplan (plan/verkauf.js).
//  Vertrag: docs/de/bedarfsquelle.md
//
//  Teile-Lager = „gedruckt, noch nicht versandfertig":
//    + fertiger Druck (Jobs-Dienst, wie bisher)
//    − Einlagerung in der Bedarfsquelle: Differenz des Zählers je SKU seit
//      dem letzten Abruf, über die Stückliste der SKU in Teile aufgelöst
//      (lagerbuchung.grund = 'abgang'). Der erste Abruf einer SKU setzt nur den
//      Ausgangswert; ändert sich einlagerung.seit (Zähler neu angelegt), wird
//      neu angefangen – nachgebucht wird nie.
//
//  erstellen(ctx, { anfrage?, uhr? }) → { aktiv, grund, abrufen(), status(), stop() }
// ============================================================
const lesen = require('./lesen');
const { name: quelleName } = require('./name');
const { t, T } = require('../sprache');
const { einstellung, einstellungSetzen } = require('../db');

const ERSTER_ABRUF_MS = 3000;

// ---- gespeicherter Stand ----

function standSpeichern(db, daten, jetzt) {
  db.prepare(`INSERT INTO packstation_stand (id, zeit, json) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET zeit = excluded.zeit, json = excluded.json`).run(jetzt, JSON.stringify(daten));
}

// → { zeit, daten } oder null (noch nie abgerufen / Tabelle fehlt)
function standLesen(db) {
  let z;
  try { z = db.prepare('SELECT zeit, json FROM packstation_stand WHERE id = 1').get(); } catch (e) { return null; }
  if (!z) return null;
  try { return { zeit: z.zeit, daten: JSON.parse(z.json) }; } catch (e) { return null; }
}

// Teile einer SKU: Stückliste (ohne Rücksicht auf Groß-/Kleinschreibung), sonst Teil mit dieser Lager-SKU
function teileDerSku(db, sku) {
  const bom = db.prepare(`SELECT at.teil_id, at.menge FROM artikel_teil at JOIN artikel a ON a.sku = at.sku
    WHERE UPPER(TRIM(a.sku)) = ? AND a.aktiv = 1`).all(sku);
  if (bom.length) return bom;
  const teil = db.prepare("SELECT id FROM teil WHERE UPPER(TRIM(COALESCE(lager_sku, ''))) = ? AND aktiv = 1").get(sku);
  return teil ? [{ teil_id: teil.id, menge: 1 }] : [];
}

// Einlagerungen seit dem letzten Abruf als Abgang buchen
// → { gebucht: [{ sku, delta }], ohneTeile: [sku], neuBasis: bool }
function abgangBuchen(db, daten, jetzt) {
  const e = (daten && daten.einlagerung) || { seit: null, je_sku: [] };
  const seit = e.seit || '';
  const ergebnis = { gebucht: [], ohneTeile: [], neuBasis: false };
  const st = {
    alt: db.prepare('SELECT gesamt FROM packstation_zaehler WHERE sku = ?'),
    setzen: db.prepare(`INSERT INTO packstation_zaehler (sku, gesamt, zeit) VALUES (?, ?, ?)
      ON CONFLICT(sku) DO UPDATE SET gesamt = excluded.gesamt, zeit = excluded.zeit`),
    buchen: db.prepare("INSERT INTO lagerbuchung (teil_id, zeit, menge, grund, notiz) VALUES (?, ?, ?, 'abgang', ?)"),
  };
  db.transaction(() => {
    const altSeit = einstellung(db, 'packstation_zaehler_seit');
    if (altSeit !== seit) {
      // neuer Zähler (oder erster Abruf überhaupt): nur Ausgangswerte merken
      db.prepare('DELETE FROM packstation_zaehler').run();
      einstellungSetzen(db, 'packstation_zaehler_seit', seit);
      ergebnis.neuBasis = true;
    }
    for (const { sku, gesamt } of e.je_sku || []) {
      const alt = ergebnis.neuBasis ? null : st.alt.get(sku);
      st.setzen.run(sku, gesamt, jetzt);
      if (!alt) continue; // erster Wert dieser SKU = Ausgangswert
      const delta = gesamt - alt.gesamt;
      if (!delta) continue;
      const teile = teileDerSku(db, sku);
      if (!teile.length) { ergebnis.ohneTeile.push(sku); continue; }
      const notiz = t('{quelle}: {menge}× {sku} put into stock', { quelle: quelleName(), menge: delta > 0 ? delta : t('{n} (correction)', { n: delta }), sku });
      for (const tl of teile) st.buchen.run(tl.teil_id, jetzt, -delta * tl.menge, notiz);
      ergebnis.gebucht.push({ sku, delta });
    }
  })();
  return ergebnis;
}

// ---- Dienst ----

function erstellen(ctx, optionen = {}) {
  const { db } = ctx;
  const config = ctx.config || {};
  const log = ctx.log || console;
  const uhr = optionen.uhr || ctx.uhr || Date.now;
  const basis = config.PACKSTATION_URL;
  const status = { url: null, letzterVersuch: null, letzterErfolg: null, fehler: null, ohneTeile: [] };

  const aus = (grund) => ({
    aktiv: false, grund, abrufen: async () => ({ ok: false, fehler: grund }), status: () => ({ ...status, grund }), stop() {},
  });
  if (!basis) return aus(T('DEMAND_SOURCE_URL is not set.'));
  try {
    status.url = lesen.packstationUrl(basis).href;
  } catch (e) {
    log.warn(`[demand source] off: ${e.message}`);
    return aus(e.message);
  }

  let laeuft = null; // laufender Abruf – nie zwei gleichzeitig
  async function abrufen() {
    if (laeuft) return laeuft;
    laeuft = (async () => {
      status.letzterVersuch = uhr();
      try {
        const daten = await lesen.druckliste(basis, { anfrage: optionen.anfrage });
        const jetzt = uhr();
        // Hat die Quelle gerade keine Verkaufszahlen, kommt „stand": null; scheitert ihr eigener Abruf,
        // kommt die Zeit des Versuchs mit Fehler, aber ohne Zeilen.
        // In beiden Fällen gelten die letzten bekannten weiter (Bestseller-Vorrat), statt still zu verschwinden.
        const alt = standLesen(db);
        const ohneZahlen = !daten.verkauf.stand || (daten.verkauf.fehler && !daten.verkauf.je_sku.length);
        if (ohneZahlen && alt && alt.daten && alt.daten.verkauf && alt.daten.verkauf.stand) daten.verkauf = alt.daten.verkauf;
        standSpeichern(db, daten, jetzt);
        const abgang = abgangBuchen(db, daten, jetzt);
        status.letzterErfolg = jetzt;
        status.fehler = null;
        status.ohneTeile = abgang.ohneTeile;
        if (abgang.gebucht.length) log.log(`[packstation] Abgang gebucht: ${abgang.gebucht.map((g) => `${g.delta}× ${g.sku}`).join(', ')}`);
        return { ok: true, abgang };
      } catch (e) {
        if (status.fehler !== e.message) log.warn(`[packstation] ${e.message}`);
        status.fehler = e.message;
        return { ok: false, fehler: e.message };
      } finally {
        laeuft = null;
      }
    })();
    return laeuft;
  }

  const minuten = Math.max(1, Number(config.PACKSTATION_MIN) || 5);
  const erster = setTimeout(abrufen, optionen.ersterAbrufMs ?? ERSTER_ABRUF_MS);
  const timer = optionen.taktMs === 0 ? null : setInterval(abrufen, optionen.taktMs || minuten * 60000);
  if (erster.unref) erster.unref();
  if (timer && timer.unref) timer.unref();

  return {
    aktiv: true,
    grund: null,
    abrufen,
    status: () => ({ ...status, minuten }),
    stop() {
      clearTimeout(erster);
      if (timer) clearInterval(timer);
    },
  };
}

module.exports = { erstellen, standSpeichern, standLesen, abgangBuchen, teileDerSku };
