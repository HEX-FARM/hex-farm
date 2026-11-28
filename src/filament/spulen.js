// ============================================================
//  Spulen: Rest = netto_g + Σ spulenbuchung.gramm (Verbrauch negativ).
//  Nie einen Rest „setzen" – immer die Differenz buchen.
//  Doppelbuchung je Job verhindert UNIQUE(job_id, spule_id) + Vorabprüfung.
// ============================================================

const { einstellung } = require('../db');
const vorgaben = require('../vorgaben');
const { datum, datumJahr, tagSchluessel, zahl } = require('../web/format');
const { t, locale } = require('../sprache');
const bestellungen = require('./bestellungen');

const KLEIN_G = 100; // Warnschwelle je Spule
const TARA_MIN_G = 50; // Leerspule: alles darunter/darüber ist ein Tippfehler (11500 statt 1150)
const TARA_MAX_G = 3000;
const TAG = 86400000;
const VERBRAUCH_FENSTER_TAGE = 14;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const SLOT = /^([A-Z]{1,3}\d{1,2}|ext\d?)$/; // A1…D4, HT1, ext (Normalform)

const REST_SQL = `SELECT s.*, s.netto_g + COALESCE(b.summe, 0) AS rest_g
  FROM spule s LEFT JOIN (SELECT spule_id, SUM(gramm) AS summe FROM spulenbuchung GROUP BY spule_id) b
  ON b.spule_id = s.id`;

const leerZuNull = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const zahlOderNull = (v) => {
  if (v == null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};
const ganzeGramm = (g) => Math.round(g).toLocaleString(locale()); // 11500 → „11,500" bzw. „11.500"
const druckerNameVon = (db, id) => (db.prepare('SELECT name FROM drucker WHERE id = ?').get(id) || {}).name || id;

// Leergewicht (Wareneingang, „für alle eintragen/ändern"): ganze Gramm von 50 bis 3.000 g –
// eine leere Spule wiegt nie 0 g und nie mehr als eine Rolle Filament
function taraPruefen(wert) {
  const tara = zahlOderNull(wert);
  if (tara === null || Number.isNaN(tara) || Math.abs(tara) >= 1e6) throw new Error(t('Empty weight (tare) invalid'));
  const g = Math.round(tara) || 0; // -0 → 0
  if (g < TARA_MIN_G || g > TARA_MAX_G) {
    throw new Error(t('The empty weight would be {g} g – please check the weight (allowed {min} to {max} g).', { g: ganzeGramm(g), min: TARA_MIN_G, max: ganzeGramm(TARA_MAX_G) }));
  }
  return g;
}

function spule(db, id) {
  return db.prepare(`${REST_SQL} WHERE s.id = ?`).get(Number(id)) || null;
}

// Läuft auf dem Drucker ein Druck? (Job 'laeuft' – auch in der Pause, z. B. „Rolle leer")
// Dieselbe Frage für wechseln(), wiegen() und die Wechsel-Frage der Seite.
function druckLaeuft(db, druckerId) {
  return Boolean(db.prepare("SELECT 1 FROM job WHERE drucker_id = ? AND ergebnis = 'laeuft' LIMIT 1").get(druckerId));
}

// status: 'aktiv' | 'leer' | 'archiv' | null (= alle)
function liste(db, { status = null } = {}) {
  const sql = `${REST_SQL}${status ? ' WHERE s.status = ?' : ''} ORDER BY s.status, s.material, s.drucker_id IS NULL, s.drucker_id, s.slot, s.id`;
  return (status ? db.prepare(sql).all(status) : db.prepare(sql).all())
    .map((s) => ({ ...s, prozent: s.netto_g > 0 ? Math.max(0, Math.round((s.rest_g / s.netto_g) * 100)) : null }));
}

// Σ Rest aktiver Spulen je Material → { PETG: 12345, … } (nur Materialien mit Spulen)
function materialRest(db) {
  const erg = {};
  for (const s of liste(db, { status: 'aktiv' })) {
    const m = String(s.material).toUpperCase();
    erg[m] = (erg[m] || 0) + Math.max(0, s.rest_g);
  }
  return erg;
}

// Durchschnittlicher Verbrauch je Tag und Material aus den Drucken der letzten
// 14 Tage (Katalog-/Druckergramm). Material aus der Druckdatei, sonst das Standardmaterial (Einstellungen › Betrieb).
// Ergebnis: { PETG: g/Tag } – leer, solange es keine Drucke gibt.
function verbrauchJeTag(db, jetzt = Date.now()) {
  const seit = jetzt - VERBRAUCH_FENSTER_TAGE * TAG;
  const erster = db.prepare('SELECT MIN(ende) AS t FROM job WHERE ende IS NOT NULL AND gramm_ist > 0').get().t;
  if (erster == null) return {};
  const tage = Math.max(1, Math.min(VERBRAUCH_FENSTER_TAGE, (jetzt - erster) / TAG));
  const erg = {};
  for (const r of db.prepare(`SELECT UPPER(COALESCE(f.material, ?)) AS material, SUM(j.gramm_ist) AS g
      FROM job j LEFT JOIN druckdatei f ON f.id = j.druckdatei_id
      WHERE j.ende >= ? AND j.gramm_ist > 0 GROUP BY 1`).all(vorgaben.material(db), seit)) {
    erg[r.material] = r.g / tage;
  }
  return erg;
}

// Lieferzeit + Puffer für die Nachbestell-Warnung (Einstellungen → Betrieb)
function nachbestellTage(db) {
  const zahl = (wert, vorgabe) => { const n = Number(wert); return Number.isFinite(n) && n >= 0 ? n : vorgabe; };
  const lieferzeit = vorgaben.lieferzeitTage(db);
  const puffer = zahl(einstellung(db, 'puffer_tage', '14'), 14);
  return { lieferzeit, puffer, grenze: lieferzeit + puffer };
}

// Materialsummen mit Ampel gegen material.mindest_kg und gegen die Reichweite
function materialSummen(db, jetzt = Date.now()) {
  return summenAus(db, liste(db, { status: 'aktiv' }), jetzt);
}

// dieselben Summen aus einer schon gelesenen Liste aktiver Rollen (mit rest_g) – einmal lesen statt dreimal.
// Offene Bestellungen (bestellungen.js) zählen zur Reichweite: rot erst, wenn Bestand + Bestellt nicht für
// Lieferzeit + Puffer reichen. Kommt die früheste Bestellung erst nach dem Ende des Bestands, ist das eine Lücke
// (luecke_tage ≥ 1 → gelb, warnungen() sagt es einmal auf der Seite – keine tägliche Meldung).
//   reichweite_tage      nur der Bestand · reichweite_mit_tage  mit offenen Bestellungen
//   bestellt_g, lieferung (früheste erwartete, ms) | null, luecke_tage (0 ohne Lücke)
function summenAus(db, aktiv, jetzt = Date.now()) {
  const materialien = db.prepare('SELECT code, mindest_kg FROM material ORDER BY code').all();
  const rest = {};
  const anzahl = {};
  const imDrucker = {};
  for (const s of aktiv) {
    const m = String(s.material).toUpperCase();
    rest[m] = (rest[m] || 0) + Math.max(0, s.rest_g);
    anzahl[m] = (anzahl[m] || 0) + 1;
    if (s.drucker_id) imDrucker[m] = (imDrucker[m] || 0) + 1;
  }
  const verbrauch = verbrauchJeTag(db, jetzt);
  const { grenze } = nachbestellTage(db);
  const bestellt = bestellungen.jeMaterial(db);
  const codes = new Map(materialien.map((m) => [m.code.toUpperCase(), m]));
  for (const m of [...Object.keys(rest), ...Object.keys(bestellt)]) if (!codes.has(m)) codes.set(m, { code: m, mindest_kg: 0 });
  return [...codes.entries()].map(([code, m]) => {
    const restG = rest[code] || 0;
    const mindestG = (m.mindest_kg || 0) * 1000;
    const proTag = verbrauch[code] || null;
    const offen = bestellt[code] || { offen_g: 0, erwartet: null };
    const reichweite = proTag ? restG / proTag : null;
    const reichweiteMit = proTag ? (restG + offen.offen_g) / proTag : null;
    const luecke = reichweite != null && offen.offen_g > 0 && offen.erwartet != null
      ? Math.max(0, (offen.erwartet - jetzt) / TAG - reichweite) : 0;
    let ampel = 'gruen';
    if ((mindestG > 0 && restG < mindestG) || (reichweiteMit != null && reichweiteMit < grenze)) ampel = 'rot';
    else if (luecke >= 1 || (mindestG > 0 && restG < mindestG * 1.5) || (reichweiteMit != null && reichweiteMit < grenze * 1.25)) ampel = 'gelb';
    else if (mindestG === 0 && restG === 0 && !offen.offen_g) ampel = 'grau';
    return {
      code: m.code, mindest_kg: m.mindest_kg || 0, rest_g: restG, spulen: anzahl[code] || 0,
      im_drucker: imDrucker[code] || 0, im_lager: (anzahl[code] || 0) - (imDrucker[code] || 0),
      verbrauch_tag_g: proTag, reichweite_tage: reichweite, reichweite_mit_tage: reichweiteMit,
      bestellt_g: offen.offen_g, lieferung: offen.erwartet, luecke_tage: luecke, ampel,
    };
  });
}

// Tag für Warnungen: „11 Feb" / „11.02." – in einem anderen Jahr mit Jahr
const tagText = (ms, jetzt) => (tagSchluessel(ms).slice(0, 4) === tagSchluessel(jetzt).slice(0, 4) ? datum(ms) : datumJahr(ms));
const lueckeWarnung = (m) => m.ampel !== 'rot' && m.luecke_tage >= 1;
const satzEnde = (s) => (s.endsWith('.') ? s : `${s}.`); // „… kommt ca. 26.11." – kein zweiter Punkt

// Rolle fast leer: Schwelle 5 % der Rolle, mindestens 100 g (5-kg-Rolle → 250 g)
const fastLeer = (s) => s.rest_g < Math.max(KLEIN_G, (s.netto_g || 0) * 0.05);

// Warnungen: Material unter Mindestmenge oder Reichweite (mit Bestellungen) zu kurz, Lücke bis zur Lieferung,
// Spulen fast leer. art 'material' → tägliche Meldung „nachbestellen" (push/melder.js), 'engpass' nur hier
function warnungen(db, jetzt = Date.now()) {
  const erg = [];
  const kg = (g) => zahl(g / 1000, 1);
  const { lieferzeit, grenze } = nachbestellTage(db);
  const aktiv = liste(db, { status: 'aktiv' });
  for (const m of summenAus(db, aktiv, jetzt)) {
    const luecke = m.luecke_tage >= 1
      ? ` ${t('The stock lasts until about {bis}, the order arrives about {lieferung} – about {n} days without {material}.', {
        bis: tagText(jetzt + m.reichweite_tage * TAG, jetzt), lieferung: tagText(m.lieferung, jetzt), n: Math.ceil(m.luecke_tage), material: m.code,
      })}` : '';
    if (lueckeWarnung(m)) {
      erg.push({ art: 'engpass', material: m.code, stufe: 'gelb', text: `${m.code}:${luecke} ${t('Speed up the delivery or bridge the gap.')}` });
      continue;
    }
    if (m.ampel !== 'rot') continue;
    const zuKurz = m.reichweite_mit_tage != null && m.reichweite_mit_tage < grenze;
    // unter der Mindestmenge, aber genug bestellt: sagen, wann es kommt – ohne tägliche Meldung (nachbestellt ist ja)
    if (!zuKurz && m.bestellt_g > 0) {
      erg.push({
        art: 'engpass', material: m.code, stufe: 'rot',
        text: `${m.code}: ${t('only {kg} kg left on spools – below the minimum amount of {mindest} kg.', { kg: kg(m.rest_g), mindest: m.mindest_kg })} `
          + `${t('The order ({kg} kg) arrives about {datum}', { kg: kg(m.bestellt_g), datum: satzEnde(tagText(m.lieferung, jetzt)) })}${luecke}`,
      });
      continue;
    }
    let text;
    if (!m.spulen && !m.bestellt_g) text = `${m.code}: ${t('no spool recorded')}${m.mindest_kg ? ` – ${t('minimum amount {kg} kg', { kg: m.mindest_kg })}` : ''}.`;
    else if (zuKurz) {
      text = m.bestellt_g > 0
        ? `${m.code}: ${t('{kg} kg and {bestellt} kg on order last about {n} more days at the current use ({tag} kg/day) – delivery time {liefer} days. Order more.', {
          kg: kg(m.rest_g), bestellt: kg(m.bestellt_g), tag: kg(m.verbrauch_tag_g), n: Math.floor(m.reichweite_mit_tage), liefer: lieferzeit,
        })}${luecke}`
        : `${m.code}: ${t('{kg} kg last about {n} more days at the current use ({tag} kg/day) – delivery time {liefer} days. Reorder now.', {
          kg: kg(m.rest_g), tag: kg(m.verbrauch_tag_g), n: Math.floor(m.reichweite_tage), liefer: lieferzeit,
        })}`;
    } else text = `${m.code}: ${t('only {kg} kg left on spools – minimum amount {mindest} kg. Reorder.', { kg: kg(m.rest_g), mindest: m.mindest_kg })}`;
    erg.push({ art: 'material', material: m.code, stufe: 'rot', text });
  }
  const druckerName = new Map(db.prepare('SELECT id, name FROM drucker').all().map((d) => [d.id, d.name]));
  for (const s of aktiv) {
    if (fastLeer(s)) {
      erg.push({ art: 'spule', spule_id: s.id, material: s.material, stufe: 'gelb',
        text: `${t('Spool #{id} ({sorte}) has only about {g} g left', { id: s.id, sorte: [s.material, s.marke, s.farbe].filter(Boolean).join(' '), g: Math.max(0, Math.round(s.rest_g)) })}`
          + `${s.drucker_id ? ` – ${t('it is in {name}. Get a new spool ready.', { name: druckerName.get(s.drucker_id) || s.drucker_id })}` : '.'}` });
    }
  }
  return erg;
}

// Nur die Anzahl der Warnungen (Abzeichen FILAMENT) – dieselben Regeln wie warnungen(), aber schlank:
// Rest nur der aktiven Rollen (über den Index spulenbuchung_spule statt aller Buchungen aller Rollen),
// keine Texte, keine Druckernamen
const AKTIV_REST_SQL = `SELECT s.id, s.material, s.netto_g, s.drucker_id,
    s.netto_g + COALESCE((SELECT SUM(b.gramm) FROM spulenbuchung b WHERE b.spule_id = s.id), 0) AS rest_g
  FROM spule s WHERE s.status = 'aktiv' ORDER BY s.material, s.drucker_id IS NULL, s.drucker_id, s.slot, s.id`;

function warnungenAnzahl(db, jetzt = Date.now()) {
  const aktiv = db.prepare(AKTIV_REST_SQL).all();
  return summenAus(db, aktiv, jetzt).filter((m) => m.ampel === 'rot' || lueckeWarnung(m)).length + aktiv.filter(fastLeer).length;
}

// ---- CRUD ----

function anlegen(db, eingabe = {}, jetzt = Date.now()) {
  const material = leerZuNull(eingabe.material);
  if (!material) throw new Error(t('Material missing'));
  const netto = zahlOderNull(eingabe.netto_g);
  const preis = zahlOderNull(eingabe.preis);
  if (netto !== null && !(netto > 0)) throw new Error(t('Net weight must be > 0'));
  const tara = leerZuNull(eingabe.tara_g) === null ? null : taraPruefen(eingabe.tara_g); // leer = ohne Tara
  if (Number.isNaN(preis) || (preis !== null && preis < 0)) throw new Error(t('Price invalid'));
  let hex = leerZuNull(eingabe.farbe_hex);
  if (hex && !hex.startsWith('#')) hex = `#${hex}`;
  if (hex && !HEX.test(hex)) throw new Error(t('Colour (hex) must be #RRGGBB'));
  const rfid = leerZuNull(eingabe.rfid);
  if (rfid && db.prepare('SELECT id FROM spule WHERE rfid = ?').get(rfid)) throw new Error(t('This RFID is already assigned to a spool'));
  const id = Number(db.prepare(`INSERT INTO spule (material, marke, farbe, farbe_hex, netto_g, tara_g, rfid, status, eingang, preis)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'aktiv', ?, ?)`).run(
    material.toUpperCase(), leerZuNull(eingabe.marke), leerZuNull(eingabe.farbe), hex ? hex.toUpperCase() : null,
    netto ?? vorgaben.nettoG(db), tara, rfid, jetzt, preis,
  ).lastInsertRowid);
  if (eingabe.drucker_id && eingabe.slot) zuordnen(db, id, eingabe.drucker_id, eingabe.slot, jetzt);
  return id;
}

// Nächste Lager-Rolle für einen Wechsel: gleiche Sorte (Marke, Farbe, Netto) zuerst, dann
// volle vor angebrochenen, dann die älteste. Seite (Bestätigung) und wechseln() nehmen dieselbe
// Rolle – eine angebrochene oder fremde Rolle wird nie still eingesetzt, solange eine volle
// derselben Sorte da ist. Leerer Platz (ohne netto_g): die häufigste aktive Sorte des Materials
// (ohne Material: das Standardmaterial, Einstellungen › Betrieb).
function naechsteLagerRolle(db, { material = null, marke = null, farbe = null, netto_g = null } = {}) {
  const mat = String(material || vorgaben.material(db)).toUpperCase();
  let sorte = { marke, farbe, netto: netto_g };
  if (netto_g == null) {
    const h = db.prepare(`SELECT marke, farbe, netto_g FROM spule WHERE status = 'aktiv' AND material = ?
      GROUP BY marke, farbe, netto_g ORDER BY COUNT(*) DESC, MIN(eingang) LIMIT 1`).get(mat);
    if (h) sorte = { marke: h.marke, farbe: h.farbe, netto: h.netto_g };
  }
  return db.prepare(`SELECT * FROM (${REST_SQL}) WHERE status = 'aktiv' AND drucker_id IS NULL AND material = @material
    ORDER BY COALESCE(marke IS @marke AND farbe IS @farbe AND netto_g = @netto, 0) DESC, rest_g >= netto_g DESC, eingang, id
    LIMIT 1`).get({ material: mat, ...sorte }) || null;
}

// Rollenwechsel in einem Schritt (5-kg-Betrieb ohne AMS): die nächste Lager-Rolle
// (naechsteLagerRolle) wird eingesetzt, die alte als leer gebucht (grund 'wechsel').
// Läuft gerade ein Druck, bleibt der Rest der alten Rolle stehen – der Job bucht
// beim Abschluss zuerst diesen Rest und nur den Überhang auf die neue Rolle.
// altErwartet (Formular): schützt vor Doppeltippen – stimmt die Rolle im Platz
// nicht mehr, wird abgelehnt (null = Platz war leer).
function wechseln(db, druckerId, slot = 'ext', jetzt = Date.now(), { altErwartet } = {}) {
  return db.transaction(() => {
    const alt = db.prepare("SELECT * FROM spule WHERE drucker_id = ? AND slot = ? AND status = 'aktiv'").get(druckerId, slot);
    if (altErwartet !== undefined && (alt ? alt.id : null) !== altErwartet) {
      throw new Error(t('The spool has been changed in the meantime – please reload the page.'));
    }
    const material = alt ? alt.material : vorgaben.material(db);
    const neu = naechsteLagerRolle(db, alt || { material });
    if (!neu) throw new Error(t('No {material} spool left in storage – please book goods in.', { material }));
    const laeuft = druckLaeuft(db, druckerId);
    if (alt && laeuft) {
      db.prepare("UPDATE spule SET status = 'leer', drucker_id = NULL, slot = NULL WHERE id = ?").run(alt.id);
    } else if (alt) {
      leerMarkieren(db, alt.id, jetzt, 'wechsel');
    }
    zuordnen(db, neu.id, druckerId, slot, jetzt);
    db.prepare('UPDATE spule SET vorgaenger_id = ?, eingesetzt = ? WHERE id = ?').run(alt && laeuft ? alt.id : null, jetzt, neu.id);
    return { alt: alt ? alt.id : null, neu: neu.id, waehrendDruck: Boolean(alt && laeuft) };
  })();
}

// Spule in Drucker/Slot setzen; die bisherige Spule dieses Platzes wird freigegeben.
// Neuer Platz: eingesetzt = jetzt (seit wann sie hier steckt – verbrauchBuchen prüft damit späte
// Gramm) und keine Vorgängerin mehr – die gehört zu einem Wechsel am alten Platz.
function zuordnen(db, spuleId, druckerId, slot, jetzt = Date.now()) {
  const s = spule(db, spuleId);
  if (!s) throw new Error(t('Spool not found'));
  if (s.status !== 'aktiv') throw new Error(t('Only active spools can be assigned'));
  const platz = String(slot || '').trim();
  if (!SLOT.test(platz)) throw new Error(t('Slot must be e.g. A1…D4 or ext'));
  if (!db.prepare('SELECT id FROM drucker WHERE id = ?').get(druckerId)) throw new Error(t('Printer not found'));
  db.transaction(() => {
    db.prepare(`UPDATE spule SET drucker_id = NULL, slot = NULL, vorgaenger_id = NULL
      WHERE drucker_id = ? AND slot = ? AND status = 'aktiv' AND id <> ?`).run(druckerId, platz, s.id);
    if (s.drucker_id !== druckerId || s.slot !== platz) {
      db.prepare('UPDATE spule SET drucker_id = ?, slot = ?, eingesetzt = ?, vorgaenger_id = NULL WHERE id = ?')
        .run(druckerId, platz, jetzt, s.id);
    }
  })();
  return true;
}

// Zurück ins Lager. Die Vorgängerin (Wechsel mitten im Druck) gilt nur an diesem Platz – käme
// die Rolle später in einen anderen Drucker, bekäme dessen Druck sonst die Gramm der alten Rolle.
function freigeben(db, spuleId) {
  return db.prepare('UPDATE spule SET drucker_id = NULL, slot = NULL, vorgaenger_id = NULL WHERE id = ?').run(Number(spuleId)).changes > 0;
}

// Aktive Rollen ohne Leergewicht je Sorte → [{ material, marke, netto_g, anzahl }]
function taraFehlt(db) {
  return db.prepare(`SELECT material, marke, netto_g, COUNT(*) AS anzahl FROM spule
    WHERE status = 'aktiv' AND tara_g IS NULL GROUP BY material, marke, netto_g ORDER BY anzahl DESC, material, marke, netto_g`).all();
}

// Aktive Rollen MIT Leergewicht je Sorte (für „Leergewicht ändern")
// → [{ material, marke, netto_g, anzahl, tara_min, tara_max }]
function sortenMitTara(db) {
  return db.prepare(`SELECT material, marke, netto_g, COUNT(*) AS anzahl, MIN(tara_g) AS tara_min, MAX(tara_g) AS tara_max FROM spule
    WHERE status = 'aktiv' AND tara_g IS NOT NULL GROUP BY material, marke, netto_g ORDER BY anzahl DESC, material, marke, netto_g`).all();
}

// Leergewicht einer Sorte für alle aktiven Rollen ohne Tara nachtragen (eine leere Spule oder
// eine volle Rolle ausgepackt wiegen statt jede Rolle einzeln). Vorhandene Tara bleibt unverändert.
// ueberschreiben: Tippfehler korrigieren bzw. mit der ersten leeren Spule verfeinern. Der Rest
// ändert sich dabei nie (Rest = netto + Buchungen) – schon gewogene Rollen danach neu wiegen.
function taraNachtragen(db, { material, marke = null, netto_g }, taraGramm, { ueberschreiben = false } = {}) {
  const tara = taraPruefen(taraGramm);
  return db.prepare(`UPDATE spule SET tara_g = ? WHERE status = 'aktiv'${ueberschreiben ? '' : ' AND tara_g IS NULL'}
    AND material = ? AND marke IS ? AND netto_g = ?`).run(tara, String(material), marke, Number(netto_g)).changes;
}

// Nachwiegen: Rest soll brutto − tara sein → Differenz buchen. Nicht während eines Drucks: der
// läuft erst am Ende in die Buchung, gewogen fehlt sein Anteil aber schon (zählte doppelt).
// Die Buchung entsteht auch bei 0 g – ihr Zeitpunkt sperrt spät gelieferte Gramm älterer Drucke.
function wiegen(db, spuleId, bruttoGramm, jetzt = Date.now()) {
  const s = spule(db, spuleId);
  if (!s) throw new Error(t('Spool not found'));
  const brutto = zahlOderNull(bruttoGramm);
  if (brutto === null || Number.isNaN(brutto) || brutto < 0) throw new Error(t('Weight invalid'));
  if (s.tara_g == null) throw new Error(t('The empty weight (tare) of the spool is missing – without tare no re-weighing'));
  if (s.drucker_id && druckLaeuft(db, s.drucker_id)) {
    throw new Error(t('{name} is printing right now – please weigh after the print, otherwise the running print counts twice.', { name: druckerNameVon(db, s.drucker_id) }));
  }
  const ziel = Math.max(0, brutto - s.tara_g);
  const differenz = Math.round((ziel - s.rest_g) * 10) / 10 || 0; // -0 → 0
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, ?, 'wiegen')").run(s.id, jetzt, differenz);
  return { alt: s.rest_g, neu: ziel, differenz };
}

// Leer markieren: Rest auf 0 buchen, Platz freigeben. grund 'wechsel' beim Rollenwechsel – so
// bleibt für einen späteren Abgleich sichtbar, wie viel beim Wechsel noch in den Büchern stand.
function leerMarkieren(db, spuleId, jetzt = Date.now(), grund = 'korrektur') {
  const s = spule(db, spuleId);
  if (!s) throw new Error(t('Spool not found'));
  db.transaction(() => {
    if (s.rest_g !== 0) {
      db.prepare('INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, ?, ?)').run(s.id, jetzt, -s.rest_g, grund);
    }
    db.prepare("UPDATE spule SET status = 'leer', drucker_id = NULL, slot = NULL WHERE id = ?").run(s.id);
  })();
  return true;
}

// Aktive Rolle auf einem Platz (Übersicht: „Rolle noch 1,8 kg") → Zeile mit rest_g oder null
function spuleAmPlatz(db, druckerId, slot = 'ext') {
  return db.prepare(`${REST_SQL} WHERE s.drucker_id = ? AND s.slot = ? AND s.status = 'aktiv'`).get(druckerId, slot) || null;
}

// ---- Verbrauch ----

// Slot, aus dem der Job gedruckt hat: aktiver Slot aus slots_json, sonst der einzige
function jobSlot(job) {
  let slots = [];
  try { slots = JSON.parse(job.slots_json || '[]') || []; } catch (e) { slots = []; }
  if (!Array.isArray(slots) || !slots.length) return null;
  return slots.find((s) => s && s.aktiv) || (slots.length === 1 ? slots[0] : null);
}

// Spule zum Job: zuerst per RFID aus dem Slot-Stand, sonst die dem Platz zugeordnete.
// Ohne Slot-Stand (z. B. von Hand nachgetragen): die einzige Spule im Drucker.
function spuleFuerJob(db, job) {
  const slot = jobSlot(job);
  if (!slot) {
    const imDrucker = db.prepare("SELECT * FROM spule WHERE drucker_id = ? AND status = 'aktiv'").all(job.drucker_id);
    return imDrucker.length === 1 ? imDrucker[0] : null;
  }
  if (slot.rfid) {
    const perRfid = db.prepare("SELECT * FROM spule WHERE rfid = ? AND status = 'aktiv'").get(slot.rfid);
    if (perRfid) return perRfid;
  }
  return db.prepare("SELECT * FROM spule WHERE drucker_id = ? AND slot = ? AND status = 'aktiv'").get(job.drucker_id, slot.slot) || null;
}

// Verbrauch eines abgeschlossenen Jobs buchen (idempotent).
// → { gebucht: true, spule_id, gramm } | { gebucht: false, grund }
function verbrauchBuchen(db, job, jetzt = Date.now()) {
  if (!job || job.id == null) return { gebucht: false, grund: 'kein Job' };
  const gramm = Number(job.gramm_ist);
  if (!(gramm > 0)) return { gebucht: false, grund: 'kein Verbrauch' };
  if (db.prepare('SELECT 1 FROM spulenbuchung WHERE job_id = ? LIMIT 1').get(job.id)) {
    return { gebucht: false, grund: 'schon gebucht' };
  }
  const s = spuleFuerJob(db, job);
  if (!s) return { gebucht: false, grund: 'keine Spule zugeordnet' };
  const zeit = job.ende || jetzt;
  if (s.eingang != null && zeit < s.eingang) return { gebucht: false, grund: 'Job endete vor Eingang der Spule' };
  // Gramm kommen später (Zuordnen/Korrigieren im Protokoll): nicht buchen, wenn der Druck schon in
  // einem Abschluss steckt. (1) Die Rolle kam erst NACH dem Druckende an den Platz, und dabei wurde
  // die alte an der Karte leer gebucht (wechseln: 'wechsel' im selben Moment wie eingesetzt). Kam die
  // Rolle ohne Abschluss an den Platz („raus" und wieder rein, umgesteckt, leerer Platz) oder beweist
  // die RFID die Rolle, wird wie bisher hier gebucht – sonst fehlten die Gramm ganz (Bestand zu hoch).
  // Bekannte Lücke: „leer" und danach einsetzen bucht doppelt (Bestand eher zu niedrig, nie zu hoch).
  // (2) Die Rolle wurde nach dem Druckende gewogen. Ein Wechsel mitten im Druck ist nicht betroffen.
  const perRfid = Boolean(s.rfid && (jobSlot(job) || {}).rfid === s.rfid);
  if (s.eingesetzt != null && zeit < s.eingesetzt && !perRfid && db.prepare(`SELECT 1 FROM spulenbuchung
      WHERE grund = 'wechsel' AND job_id IS NULL AND zeit = ? LIMIT 1`).get(s.eingesetzt)) {
    return { gebucht: false, grund: 'Job endete vor dem Einsetzen der Rolle' };
  }
  const gewogen = db.prepare("SELECT MAX(zeit) AS t FROM spulenbuchung WHERE spule_id = ? AND grund = 'wiegen'").get(s.id).t;
  if (gewogen != null && zeit < gewogen) return { gebucht: false, grund: 'Rolle wurde nach dem Druck gewogen' };
  const buchen = db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund, job_id) VALUES (?, ?, ?, 'druck', ?)");
  try {
    return db.transaction(() => {
      // Rolle wurde während dieses Drucks gewechselt → zuerst den Rest der Vorgängerin
      const vor = s.vorgaenger_id ? spule(db, s.vorgaenger_id) : null;
      const startVorWechsel = job.start == null || s.eingesetzt == null || job.start < s.eingesetzt;
      if (vor && startVorWechsel) {
        const aufAlt = Math.min(gramm, Math.max(0, vor.rest_g));
        if (aufAlt > 0) buchen.run(vor.id, zeit, -aufAlt, job.id);
        if (gramm - aufAlt > 0) buchen.run(s.id, zeit, -(gramm - aufAlt), job.id);
        const restAlt = spule(db, vor.id).rest_g;
        if (restAlt !== 0) { // die alte Rolle ist physisch leer
          db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, ?, 'wechsel')").run(vor.id, zeit, -restAlt);
        }
        db.prepare('UPDATE spule SET vorgaenger_id = NULL WHERE id = ?').run(s.id);
        return { gebucht: true, spule_id: s.id, vorgaenger_id: vor.id, gramm, aufAlt };
      }
      if (vor) {
        // Wechsel ohne passenden Job: die Vorgängerin nur abschließen, wenn der Job,
        // der beim Wechsel lief, schon gebucht ist oder es keinen gab. Sonst warten –
        // er kann seine Gramm später noch bekommen (Zuordnen/Korrigieren).
        const offenerWechselJob = s.eingesetzt != null && db.prepare(`SELECT 1 FROM job j WHERE j.drucker_id = ?
            AND j.id != ? AND j.start IS NOT NULL AND j.start < ? AND (j.ende IS NULL OR j.ende > ?)
            AND NOT EXISTS (SELECT 1 FROM spulenbuchung b WHERE b.job_id = j.id) LIMIT 1`)
          .get(s.drucker_id, job.id, s.eingesetzt, s.eingesetzt);
        if (!offenerWechselJob) {
          if (vor.rest_g !== 0) db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, ?, 'wechsel')").run(vor.id, zeit, -vor.rest_g);
          db.prepare('UPDATE spule SET vorgaenger_id = NULL WHERE id = ?').run(s.id);
        }
      }
      buchen.run(s.id, zeit, -gramm, job.id);
      return { gebucht: true, spule_id: s.id, gramm };
    })();
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) return { gebucht: false, grund: 'schon gebucht' };
    throw e;
  }
}

// Nach Neustart: abgeschlossene Jobs mit Verbrauch, aber ohne Spulenbuchung nachbuchen
function nachholen(db, jetzt = Date.now()) {
  const jobs = db.prepare(`SELECT j.* FROM job j
    WHERE j.ergebnis <> 'laeuft' AND j.gramm_ist > 0
      AND NOT EXISTS (SELECT 1 FROM spulenbuchung b WHERE b.job_id = j.id)
    ORDER BY j.ende, j.id`).all();
  let gebucht = 0;
  for (const j of jobs) if (verbrauchBuchen(db, j, jetzt).gebucht) gebucht += 1;
  return gebucht;
}

// Wieder geöffneter Job: seine Spulenbuchungen entfernen (falls der Jobs-Dienst es nicht tat)
function jobBuchungenEntfernen(db, jobId) {
  return db.prepare('DELETE FROM spulenbuchung WHERE job_id = ?').run(jobId).changes;
}

// ---- RFID-Abgleich ----
// Meldet ein Slot eine RFID, die zu einer bekannten Spule gehört, wird diese
// Spule dort eingetragen (bisheriger Inhaber des Platzes wird freigegeben).
// Meldet der Slot eine ANDERE RFID als die eingetragene Spule hat, ist diese
// Spule nachweislich nicht mehr dort → freigeben.
function rfidAbgleich(db, druckerId, slots) {
  const aenderungen = [];
  for (const sl of slots || []) {
    if (!sl || !sl.slot || !SLOT.test(sl.slot)) continue;
    const inhaber = db.prepare("SELECT * FROM spule WHERE drucker_id = ? AND slot = ? AND status = 'aktiv'").get(druckerId, sl.slot);
    if (!sl.rfid) continue;
    const treffer = db.prepare("SELECT * FROM spule WHERE rfid = ? AND status = 'aktiv'").get(sl.rfid);
    if (treffer) {
      if (treffer.drucker_id !== druckerId || treffer.slot !== sl.slot) {
        zuordnen(db, treffer.id, druckerId, sl.slot);
        aenderungen.push({ spule_id: treffer.id, drucker_id: druckerId, slot: sl.slot, art: 'zugeordnet' });
      }
    } else if (inhaber && inhaber.rfid && inhaber.rfid !== sl.rfid) {
      freigeben(db, inhaber.id);
      aenderungen.push({ spule_id: inhaber.id, drucker_id: druckerId, slot: sl.slot, art: 'freigegeben' });
    }
  }
  return aenderungen;
}

module.exports = {
  wechseln,
  verbrauchJeTag, nachbestellTage,
  KLEIN_G, TARA_MIN_G, TARA_MAX_G, spule, druckLaeuft, liste, materialRest, materialSummen, warnungen, warnungenAnzahl,
  anlegen, naechsteLagerRolle, zuordnen, freigeben, taraPruefen, taraFehlt, sortenMitTara, taraNachtragen, wiegen,
  leerMarkieren, spuleAmPlatz,
  jobSlot, spuleFuerJob, verbrauchBuchen, nachholen, jobBuchungenEntfernen, rfidAbgleich,
};
