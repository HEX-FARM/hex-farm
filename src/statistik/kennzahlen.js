// ============================================================
//  Kennzahlen für die Statistik – nur lesend.
//  Auslastung aus dem Statusverlauf (status 'druckt'), alles andere
//  aus der Job-Tabelle. Tage werden in lokaler Zeit (config.ZEITZONE)
//  gebildet; gespeichert ist alles in UTC-ms.
//  Anteile je Drucker zählen ab seinen ersten Live-Daten (erster Status außer
//  offline/manuell) – sonst teilt die 30-Tage-Ansicht durch Tage, an denen
//  HEX-FARM den Drucker noch gar nicht sah.
// ============================================================
const { tagSchluessel } = require('../web/format');

const STUNDE = 3600000;

// Beginn (ms) des lokalen Kalendertags 'YYYY-MM-DD'
function tagesBeginn(tag) {
  const [j, m, tl] = tag.split('-').map(Number);
  const utc = Date.UTC(j, m - 1, tl);
  // lokale Mitternacht liegt zwischen UTC−14 h und UTC+14 h – in 15-min-Schritten suchen
  for (let ms = utc - 14 * STUNDE; ms <= utc + 14 * STUNDE; ms += 15 * 60000) {
    if (tagSchluessel(ms) === tag) return ms;
  }
  return utc;
}

// Liste der lokalen Tage [von, bis) mit Beginn/Ende
function tageImZeitraum(tage, jetzt = Date.now()) {
  const liste = [];
  const heute = tagSchluessel(jetzt);
  let beginn = tagesBeginn(heute);
  for (let i = 0; i < tage; i += 1) {
    const tag = tagSchluessel(beginn);
    const start = tagesBeginn(tag);
    liste.unshift({ tag, start, ende: i === 0 ? jetzt : null });
    beginn = start - STUNDE; // irgendwo im Vortag
  }
  for (let i = 0; i < liste.length; i += 1) {
    if (liste[i].ende == null) liste[i].ende = liste[i + 1] ? liste[i + 1].start : jetzt;
  }
  return liste;
}

const ueberlappung = (a1, a2, b1, b2) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));

// Druckzeit (ms) je Drucker und Tag aus status_intervall
function druckzeitJeDruckerTag(db, tage, jetzt = Date.now()) {
  const von = tage[0].start;
  const bis = tage[tage.length - 1].ende;
  const zeilen = db.prepare(`SELECT drucker_id, von, COALESCE(bis, ?) AS bis FROM status_intervall
    WHERE status = 'druckt' AND von < ? AND COALESCE(bis, ?) > ?`).all(jetzt, bis, jetzt, von);
  const ergebnis = new Map(); // drucker → Map(tag → ms)
  for (const z of zeilen) {
    const proTag = ergebnis.get(z.drucker_id) || new Map();
    for (const tl of tage) {
      const ms = ueberlappung(z.von, z.bis, tl.start, tl.ende);
      if (ms > 0) proTag.set(tl.tag, (proTag.get(tl.tag) || 0) + ms);
    }
    ergebnis.set(z.drucker_id, proTag);
  }
  return ergebnis;
}

// Erste Live-Daten je Drucker → Map(id → { live: ms | null, bekannt }); bekannt ohne live:
// nur offline/manuell gesehen – keine Live-Daten. Je Drucker über den Index (drucker_id, von),
// damit /api/kachel nicht mit dem ganzen Statusverlauf wächst.
function liveSeitJeDrucker(db, ids) {
  const erste = db.prepare(`SELECT von FROM status_intervall WHERE drucker_id = ? AND status NOT IN ('offline', 'manuell')
    ORDER BY von LIMIT 1`);
  const irgendeins = db.prepare('SELECT 1 FROM status_intervall WHERE drucker_id = ? LIMIT 1');
  return new Map(ids.map((id) => {
    const r = erste.get(id);
    return [id, { live: r ? r.von : null, bekannt: Boolean(r || irgendeins.get(id)) }];
  }));
}

function jobsImZeitraum(db, von, bis) {
  return db.prepare(`SELECT j.*, d.name AS drucker_name, f.name AS datei_name, f.minuten_platte
    FROM job j JOIN drucker d ON d.id = j.drucker_id LEFT JOIN druckdatei f ON f.id = j.druckdatei_id
    WHERE j.ergebnis != 'laeuft' AND j.ende >= ? AND j.ende < ? ORDER BY j.ende`).all(von, bis);
}

// ISO-Kalenderwoche (lokal) als 'KW 39'
function kalenderwoche(ms) {
  const [j, m, tl] = tagSchluessel(ms).split('-').map(Number);
  const d = new Date(Date.UTC(j, m - 1, tl));
  const wt = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - wt);
  const jahresBeginn = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const kw = Math.ceil(((d - jahresBeginn) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-KW${String(kw).padStart(2, '0')}`;
}

// ohneLive: IDs von Druckern ohne Live-Anbindung (z. B. Ender ohne Root). Haben sie im
// Zeitraum keine Druckzeit, gelten sie als „ohne Live-Daten" und zählen nicht in die
// Ø-Auslastung (sonst wirkt die Farm schlechter ausgelastet). Mit Druckzeit (z. B. früher
// angebunden) zählen sie normal – so stimmen Diagramm, Tabelle und Kennzahlen überein.
// Ebenso „ohne Live-Daten": Drucker, die bisher nur offline (oder manuell) waren.
// Ein Drucker ganz ohne Statusverlauf (frisch angelegt) zählt über den ganzen Zeitraum.
function berechnen(db, { tage: anzahlTage = 30, jetzt = Date.now(), betriebsstunden = 20, ohneLive = [] } = {}) {
  const tage = tageImZeitraum(anzahlTage, jetzt);
  const von = tage[0].start;
  const bis = jetzt;
  const ohne = new Set(ohneLive);
  const drucker = db.prepare('SELECT id, name, modell FROM drucker WHERE aktiv = 1 ORDER BY sortierung, id').all();
  const druckzeit = druckzeitJeDruckerTag(db, tage, jetzt);
  const liveSeit = liveSeitJeDrucker(db, drucker.map((d) => d.id));

  // Auslastung je Drucker – ab seinen ersten Live-Daten (seit)
  const auslastung = drucker.map((d) => {
    const proTag = druckzeit.get(d.id) || new Map();
    const ms = [...proTag.values()].reduce((a, b) => a + b, 0);
    const stunden = ms / STUNDE;
    const l = liveSeit.get(d.id);
    const nurOffline = l.bekannt && l.live == null;
    const seit = l.live != null ? Math.min(bis, Math.max(von, l.live)) : von;
    const zeitraumStunden = (bis - seit) / STUNDE;
    return {
      id: d.id, name: d.name, modell: d.modell, stunden, live: !nurOffline && !(ohne.has(d.id) && ms === 0), seit, zeitraumStunden,
      anteil24: zeitraumStunden ? stunden / zeitraumStunden : 0,
      anteilSoll: zeitraumStunden ? stunden / (zeitraumStunden * betriebsstunden / 24) : 0,
    };
  });

  // Druckstunden je Tag (alle Drucker)
  const stundenJeTag = tage.map((tl) => {
    let ms = 0;
    for (const proTag of druckzeit.values()) ms += proTag.get(tl.tag) || 0;
    return { tag: tl.tag, stunden: ms / STUNDE };
  });

  // Jobs
  const jobs = jobsImZeitraum(db, von, bis);
  const ergebnisse = { fertig: 0, fehlgeschlagen: 0, abgebrochen: 0, unbekannt: 0 };
  for (const j of jobs) ergebnisse[j.ergebnis] = (ergebnisse[j.ergebnis] || 0) + 1;
  const bewertet = ergebnisse.fertig + ergebnisse.fehlgeschlagen;
  const erfolgsquote = bewertet ? ergebnisse.fertig / bewertet : null;

  // Teile (aus fertigen Jobs × Stückliste der Druckdatei – unabhängig von der Lagerquelle)
  const teileJeTeil = db.prepare(`SELECT tl.name AS teil, SUM(j.platten_ist * dt.stueck_platte) AS stueck
    FROM job j JOIN druckdatei_teil dt ON dt.druckdatei_id = j.druckdatei_id JOIN teil tl ON tl.id = dt.teil_id
    WHERE j.ergebnis = 'fertig' AND j.ende >= ? AND j.ende < ? AND j.platten_ist > 0
    GROUP BY tl.id ORDER BY stueck DESC`).all(von, bis);
  const teileGesamt = teileJeTeil.reduce((a, tl) => a + (tl.stueck || 0), 0);

  // Filament je Woche
  const wochen = new Map();
  let grammGesamt = 0;
  for (const j of jobs) {
    if (!j.gramm_ist) continue;
    grammGesamt += j.gramm_ist;
    const kw = kalenderwoche(j.ende);
    wochen.set(kw, (wochen.get(kw) || 0) + j.gramm_ist);
  }
  const filamentJeWoche = [...wochen.entries()].sort().map(([woche, gramm]) => ({ woche, gramm }));

  // Katalog-Abweichung: echte Minuten je Platte vs. Katalog
  const abw = new Map();
  for (const j of jobs) {
    if (j.ergebnis !== 'fertig' || !j.druckdatei_id || !j.platten_ist || !j.start || !j.ende) continue;
    if (!['drucker', 'beobachtet'].includes(j.start_quelle)) continue;
    const e = abw.get(j.druckdatei_id) || { name: j.datei_name, soll: j.minuten_platte, summe: 0, n: 0 };
    e.summe += (j.ende - j.start) / 60000 / j.platten_ist;
    e.n += 1;
    abw.set(j.druckdatei_id, e);
  }
  const abweichung = [...abw.values()].map((e) => ({
    name: e.name, soll: e.soll, ist: e.summe / e.n, n: e.n,
    prozent: e.soll ? (e.summe / e.n - e.soll) / e.soll : null,
  })).sort((a, b) => Math.abs(b.prozent || 0) - Math.abs(a.prozent || 0));

  const druckstunden = auslastung.reduce((a, d) => a + d.stunden, 0);
  const mitLive = auslastung.filter((d) => d.live);
  const sollStunden = mitLive.reduce((a, d) => a + d.zeitraumStunden * betriebsstunden / 24, 0);
  const pruefen = db.prepare("SELECT COUNT(*) AS n FROM job WHERE geprueft = 0 AND ergebnis != 'laeuft'").get().n;

  return {
    zeitraum: { tage: anzahlTage, von, bis },
    // frühester Beginn der Live-Daten im Zeitraum (= von, wenn es schon vorher Daten gab)
    datenSeit: mitLive.length ? Math.min(...mitLive.map((d) => d.seit)) : von,
    betriebsstunden,
    druckstunden,
    auslastungGesamt: mitLive.length && sollStunden
      ? mitLive.reduce((a, d) => a + d.stunden, 0) / sollStunden : null,
    druckerMitLive: mitLive.length,
    auslastung,
    stundenJeTag,
    ergebnisse,
    erfolgsquote,
    jobsAnzahl: jobs.length,
    teileJeTeil,
    teileGesamt,
    grammGesamt,
    filamentJeWoche,
    abweichung,
    pruefen,
  };
}

module.exports = {
  berechnen, tageImZeitraum, tagesBeginn, druckzeitJeDruckerTag, kalenderwoche, liveSeitJeDrucker,
};
