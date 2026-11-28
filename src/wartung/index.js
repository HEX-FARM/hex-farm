// ============================================================
//  Dienst „wartung": Wartungsprogramm nach Druckstunden (Rechnung in programm.js, Tabellen: Migration 010).
//    stand(jetzt) → { zeit, start, aufgaben, liste: [Drucker-Stand], je: Map(id → Drucker-Stand) }
//      60 s gepuffert, nach jeder Änderung neu. Gerechnet wird in der Datenbank über den Teilindex
//      status_intervall_druckt (nur Druckzeiten): je Drucker eine Summe über alles, je Beginn eine Summe ab dort
//      plus der eine Druck, der davor anfing – nie der ganze Statusverlauf als Zeilen (SQL unten, Tests prüfen den Plan).
//      Drucker: alle aktiven aus der Datenbank (stunden_vorher steht nur dort, nicht im Manager)
//    faelligJe(id, jetzt) → [Stand] der fälligen Aufgaben dieses Druckers (Karte, Abzeichen)
//    erledigt({ druckerId, aufgabeId, zeit, notiz }, jetzt) → { id, drucker, aufgabe, zeit } (Namen für die Meldung)
//    alleFaelligen(druckerId, jetzt) → { drucker, namen } – alle gerade fälligen eines Druckers auf einmal
//    aufgabeUeberall(aufgabeId, jetzt) → { aufgabe, drucker: [Namen] } – eine Aufgabe an allen, an denen sie fällig ist
//    zuruecknehmen(id) → { drucker_id, drucker, aufgabe_id, name } | null (löscht den Eintrag)
//    verlauf(druckerId, n) → die zuletzt eingetragenen Wartungen dieses Druckers
//    buch(druckerId) → { drucker, eintraege } – Wartungsbuch: alle Einträge mit Notiz und Druckstunden-Stand
//    aufgabeSpeichern(body) → Zeile
//    stundenLautDisplay(druckerId, text, jetzt) → { drucker, stunden, vorher, gezaehlt, weniger } – Gesamtzahl vom
//      Display; HEX-FARM rechnet seine eigenen Stunden heraus (Bambu schickt die Zahl im LAN nicht mit)
//  Falsche Eingaben: Error mit einem Satz für die Seite.
// ============================================================
const { einstellung, einstellungSetzen } = require('../db');
const { liveSeitJeDrucker } = require('../statistik/kennzahlen');
const programm = require('./programm');
const { zahlLesen } = require('../util/zahl');
const { t } = require('../sprache');

const PUFFER_MS = 60000;
const NAME_MAX = 60;
const ANLEITUNG_MAX = 300;
const NOTIZ_MAX = 200;
const STUNDEN_MAX = 100000;
const TAGE_MAX = 3650;
const FRUEHESTENS = Date.UTC(2015, 0, 1); // ältere Daten sind Tippfehler
const ZUKUNFT_MS = 5 * 60000; // Uhren von Handy und Pi gehen nicht genau gleich

// Druckzeiten – alle über den Teilindex status_intervall_druckt (drucker_id, von, bis) WHERE status = 'druckt'
const SQL = {
  // je Drucker alles bis jetzt (ein laufender Druck zählt bis jetzt)
  gesamt: `SELECT drucker_id, SUM(MAX(0, MIN(COALESCE(bis, @jetzt), @jetzt) - von)) AS ms FROM status_intervall
    WHERE status = 'druckt' AND von < @jetzt GROUP BY drucker_id`,
  // ein Drucker allein (Druckstunden laut Display)
  gesamtEiner: `SELECT COALESCE(SUM(MAX(0, MIN(COALESCE(bis, @jetzt), @jetzt) - von)), 0) AS ms FROM status_intervall
    WHERE status = 'druckt' AND drucker_id = @id AND von < @jetzt`,
  // Drucke, die ab @ab anfingen …
  abVon: `SELECT COALESCE(SUM(MAX(0, MIN(COALESCE(bis, @jetzt), @jetzt) - von)), 0) AS ms FROM status_intervall
    WHERE status = 'druckt' AND drucker_id = @id AND von >= @ab AND von < @jetzt`,
  // … und der eine davor, der über @ab hinaus lief (Intervalle eines Druckers überlappen nicht)
  davor: `SELECT von, bis FROM status_intervall WHERE status = 'druckt' AND drucker_id = @id AND von < @ab
    ORDER BY von DESC LIMIT 1`,
  // erste Zeile überhaupt – für Drucker ohne Live-Daten (Beginn des Kalenders)
  erster: 'SELECT MIN(von) AS von FROM status_intervall WHERE drucker_id = ?',
};

const anKreuz = (v) => v === '1' || v === 'on' || v === 1 || v === true;

// '' → null, Ganzzahl im Bereich → Zahl, sonst undefined (Fehler)
function ganzzahlFeld(v, max) {
  const tl = String(v ?? '').trim();
  if (!tl) return null;
  if (!/^\d{1,6}$/.test(tl)) return undefined;
  const n = Number(tl);
  return n >= 1 && n <= max ? n : undefined;
}

function erstellen(ctx) {
  const { db } = ctx;
  const log = ctx.log || console;
  const uhr = typeof ctx.uhr === 'function' ? ctx.uhr : Date.now;
  let puffer = null;
  let letzteWarnung = 0;

  const q = {
    aufgaben: db.prepare('SELECT * FROM wartung_aufgabe ORDER BY sortierung, id'),
    aufgabe: db.prepare('SELECT * FROM wartung_aufgabe WHERE id = ?'),
    drucker: db.prepare('SELECT id, name, modell, stunden_vorher FROM drucker WHERE aktiv = 1 ORDER BY sortierung, id'),
    einDrucker: db.prepare('SELECT id, name FROM drucker WHERE id = ?'),
    erledigt: db.prepare('SELECT id, drucker_id, aufgabe_id, zeit FROM wartung_erledigt ORDER BY zeit, id'),
    gesamt: db.prepare(SQL.gesamt),
    gesamtEiner: db.prepare(SQL.gesamtEiner),
    abVon: db.prepare(SQL.abVon),
    davor: db.prepare(SQL.davor),
    erster: db.prepare(SQL.erster),
    eintragen: db.prepare(`INSERT INTO wartung_erledigt (drucker_id, aufgabe_id, zeit, eingetragen, notiz)
      VALUES (?, ?, ?, ?, ?)`),
    eintrag: db.prepare(`SELECT w.*, a.name, d.name AS drucker_name FROM wartung_erledigt w
      JOIN wartung_aufgabe a ON a.id = w.aufgabe_id JOIN drucker d ON d.id = w.drucker_id WHERE w.id = ?`),
    loeschen: db.prepare('DELETE FROM wartung_erledigt WHERE id = ?'),
    verlauf: db.prepare(`SELECT w.*, a.name FROM wartung_erledigt w JOIN wartung_aufgabe a ON a.id = w.aufgabe_id
      WHERE w.drucker_id = ? ORDER BY w.eingetragen DESC, w.id DESC LIMIT ?`),
    buch: db.prepare(`SELECT w.*, a.name FROM wartung_erledigt w JOIN wartung_aufgabe a ON a.id = w.aufgabe_id
      WHERE w.drucker_id = ? ORDER BY w.zeit DESC, w.id DESC`),
    sortierungMax: db.prepare('SELECT COALESCE(MAX(sortierung), 0) AS s FROM wartung_aufgabe'),
    vorher: db.prepare('UPDATE drucker SET stunden_vorher = ? WHERE id = ?'),
  };

  function startLesen(jetzt) {
    const n = Number(einstellung(db, 'wartung_start', null));
    if (Number.isFinite(n) && n > 0) return n;
    einstellungSetzen(db, 'wartung_start', jetzt); // fehlt nur, wenn jemand die Zeile gelöscht hat
    return jetzt;
  }

  // Druckstunden eines Druckers zwischen ab und jetzt: Drucke ab dort + der Teil des einen davor
  function stundenSeit(id, ab, jetzt) {
    if (!(ab < jetzt)) return 0;
    const ms = Number(q.abVon.get({ id, ab, jetzt }).ms) || 0;
    const v = q.davor.get({ id, ab });
    const ueber = v ? Math.max(0, Math.min(v.bis == null ? jetzt : v.bis, jetzt) - ab) : 0;
    return (ms + ueber) / programm.STUNDE;
  }

  function rechnen(jetzt) {
    const aufgaben = q.aufgaben.all();
    const drucker = q.drucker.all();
    const letzte = new Map();
    for (const z of q.erledigt.all()) letzte.set(`${z.drucker_id}|${z.aufgabe_id}`, z); // nach Zeit: der jüngste bleibt
    const gesamt = new Map(q.gesamt.all({ jetzt }).map((z) => [z.drucker_id, (Number(z.ms) || 0) / programm.STUNDE]));
    const gemerkt = new Map(); // viele Aufgaben teilen sich denselben Beginn (Programmstart, Schnitt-Fenster)
    const stunden = {
      gesamt: (id) => gesamt.get(id) || 0,
      seit(id, ab) {
        const k = `${id}|${ab}`;
        if (!gemerkt.has(k)) gemerkt.set(k, stundenSeit(id, ab, jetzt));
        return gemerkt.get(k);
      },
    };
    const live = liveSeitJeDrucker(db, drucker.map((d) => d.id));
    const beginn = new Map(drucker.map((d) => [d.id, {
      live: (live.get(d.id) || {}).live ?? null, erster: q.erster.get(d.id).von ?? null,
    }]));
    const start = startLesen(jetzt);
    const liste = programm.berechnen({ drucker, aufgaben, letzte, stunden, beginn, start, jetzt });
    return { zeit: jetzt, start, aufgaben, liste, je: new Map(liste.map((s) => [s.drucker.id, s])) };
  }

  function stand(jetzt = uhr()) {
    if (puffer && jetzt >= puffer.zeit && jetzt - puffer.zeit < PUFFER_MS) return puffer;
    try {
      puffer = rechnen(jetzt);
    } catch (e) {
      // Karte und Abzeichen laufen weiter – höchstens eine Warnung je Minute
      if (jetzt - letzteWarnung >= PUFFER_MS) {
        log.warn(`[wartung] ${e.message}`);
        letzteWarnung = jetzt;
      }
      puffer = { zeit: jetzt, start: null, aufgaben: [], liste: [], je: new Map(), fehler: e.message };
    }
    return puffer;
  }

  const leeren = () => { puffer = null; };

  function faelligJe(id, jetzt = uhr()) {
    const s = stand(jetzt).je.get(id);
    return s ? s.aufgaben.filter((a) => a.zustand === 'faellig') : [];
  }

  function druckerPruefen(id) {
    const d = q.einDrucker.get(String(id || ''));
    if (!d) throw new Error(t('Unknown printer.'));
    return d;
  }

  function aufgabePruefen(id) {
    const a = /^\d{1,9}$/.test(String(id ?? '').trim()) ? q.aufgabe.get(Number(String(id).trim())) : null;
    if (!a) throw new Error('Unbekannte Aufgabe.');
    return a;
  }

  // → { id, drucker: Name, aufgabe: Name, zeit }
  function erledigt({ druckerId, aufgabeId, zeit = null, notiz = null } = {}, jetzt = uhr()) {
    const d = druckerPruefen(druckerId);
    const a = aufgabePruefen(aufgabeId);
    const wann = zeit == null ? jetzt : Math.round(Number(zeit));
    if (!Number.isFinite(wann) || wann < FRUEHESTENS) throw new Error(t('The date is not valid.'));
    if (wann > jetzt + ZUKUNFT_MS) throw new Error(t('The date is in the future.'));
    const text = String(notiz ?? '').trim().slice(0, NOTIZ_MAX) || null;
    const id = Number(q.eintragen.run(d.id, a.id, wann, jetzt, text).lastInsertRowid);
    leeren();
    return { id, drucker: d.name, aufgabe: a.name, zeit: wann };
  }

  // alle gerade fälligen Aufgaben eines Druckers auf einmal (ein Gang zum Drucker) → { drucker: Name, namen }
  function alleFaelligen(druckerId, jetzt = uhr()) {
    const d = druckerPruefen(druckerId);
    leeren();
    const faellig = faelligJe(d.id, jetzt);
    db.transaction(() => {
      for (const s of faellig) q.eintragen.run(d.id, s.aufgabe.id, jetzt, jetzt, null);
    })();
    leeren();
    return { drucker: d.name, namen: faellig.map((s) => s.aufgabe.name) };
  }

  // eine Aufgabe an allen Druckern, an denen sie gerade fällig ist (eine Runde durch die Farm) → { aufgabe, drucker: [Namen] }
  function aufgabeUeberall(aufgabeId, jetzt = uhr()) {
    const a = aufgabePruefen(aufgabeId);
    leeren();
    const ziele = stand(jetzt).liste.filter((s) => s.aufgaben.some((x) => x.aufgabe.id === a.id && x.zustand === 'faellig'));
    db.transaction(() => {
      for (const s of ziele) q.eintragen.run(s.drucker.id, a.id, jetzt, jetzt, null);
    })();
    leeren();
    return { aufgabe: a.name, drucker: ziele.map((s) => s.drucker.name) };
  }

  function zuruecknehmen(id) {
    const z = /^\d{1,12}$/.test(String(id ?? '')) ? q.eintrag.get(Number(id)) : null;
    if (!z) return null;
    q.loeschen.run(z.id);
    leeren();
    return { drucker_id: z.drucker_id, drucker: z.drucker_name, aufgabe_id: z.aufgabe_id, name: z.name };
  }

  const verlauf = (druckerId, n = 5) => q.verlauf.all(String(druckerId || ''), Math.max(1, Math.min(50, n)));

  // Wartungsbuch: alle Einträge eines Druckers, die jüngste Wartung zuerst, mit dem Stand der Druckstunden an dem Tag
  // (Stunden vor HEX-FARM + was HEX-FARM bis dahin gezählt hat) → { drucker, eintraege: [{ …, stunden }] } | null
  function buch(druckerId) {
    const d = q.einDrucker.get(String(druckerId || ''));
    if (!d) return null;
    const vorher = Number((db.prepare('SELECT stunden_vorher FROM drucker WHERE id = ?').get(d.id) || {}).stunden_vorher) || 0;
    const eintraege = q.buch.all(d.id).map((z) => {
      const gezaehlt = (Number(q.gesamtEiner.get({ id: d.id, jetzt: z.zeit }).ms) || 0) / programm.STUNDE;
      // vor dem ersten gezählten Druck: der Stand ist höchstens die Stunden vor HEX-FARM (genauer weiß es keiner)
      return { ...z, stunden: vorher + gezaehlt, vorHexfarm: gezaehlt === 0 && vorher > 0 };
    });
    return { drucker: d, eintraege };
  }

  function aufgabeSpeichern(body = {}) {
    const name = String(body.name ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > NAME_MAX) throw new Error(t('Name of the task: 1 to {max} characters.', { max: NAME_MAX }));
    const modelle = String(body.modelle ?? '').split(',').map((m) => m.trim().toUpperCase()).filter(Boolean);
    if (modelle.some((m) => !/^[A-Z0-9_-]{1,20}$/.test(m))) throw new Error(t('Models: comma-separated, e.g. “P2S, A1” – empty means all.'));
    const h = ganzzahlFeld(body.intervall_h, STUNDEN_MAX);
    const tl = ganzzahlFeld(body.intervall_t, TAGE_MAX);
    if (h === undefined) throw new Error(t('Print hours: a whole number from 1 to {max} – or empty.', { max: STUNDEN_MAX }));
    if (tl === undefined) throw new Error(t('Days: a whole number from 1 to {max} – or empty.', { max: TAGE_MAX }));
    // beide leer: nur Verlauf (Reparatur, Tausch außer der Reihe) – wird nie fällig
    const anleitung = String(body.anleitung ?? '').trim().replace(/\s+/g, ' ');
    if (anleitung.length > ANLEITUNG_MAX) throw new Error(t('Instructions: at most {max} characters.', { max: ANLEITUNG_MAX }));
    const werte = {
      name, modelle: [...new Set(modelle)].join(','), intervall_h: h, intervall_t: tl,
      verschleiss: anKreuz(body.verschleiss) ? 1 : 0, anleitung: anleitung || null, aktiv: anKreuz(body.aktiv) ? 1 : 0,
    };
    let id;
    if (String(body.id ?? '').trim()) {
      const alt = /^\d{1,9}$/.test(String(body.id).trim()) ? q.aufgabe.get(Number(body.id)) : null;
      if (!alt) throw new Error('Unbekannte Aufgabe.');
      db.prepare(`UPDATE wartung_aufgabe SET name=@name, modelle=@modelle, intervall_h=@intervall_h, intervall_t=@intervall_t,
        verschleiss=@verschleiss, anleitung=@anleitung, aktiv=@aktiv WHERE id=@id`).run({ ...werte, id: alt.id });
      id = alt.id;
    } else {
      id = Number(db.prepare(`INSERT INTO wartung_aufgabe (name, modelle, intervall_h, intervall_t, verschleiss, anleitung, aktiv, sortierung)
        VALUES (@name, @modelle, @intervall_h, @intervall_t, @verschleiss, @anleitung, @aktiv, @sortierung)`)
        .run({ ...werte, sortierung: q.sortierungMax.get().s + 10 }).lastInsertRowid);
    }
    leeren();
    return q.aufgabe.get(id);
  }

  // Druckstunden laut Display (gesamt, wie der Drucker sie anzeigt): HEX-FARM zieht ab, was es selbst schon gezählt
  // hat – der Rest sind die Stunden vor HEX-FARM (drucker.stunden_vorher, nie negativ). Leer = nichts davor.
  // → { drucker: Name, stunden (laut Display), vorher, gezaehlt (HEX-FARM bis jetzt), weniger (Display < gezählt) }
  function stundenLautDisplay(druckerId, text, jetzt = uhr()) {
    const d = druckerPruefen(druckerId);
    const z = zahlLesen(text);
    if (z != null && !(z >= 0 && z <= STUNDEN_MAX)) throw new Error(t('Print hours on the display: a number from 0 to {max}.', { max: STUNDEN_MAX }));
    const gezaehlt = (Number(q.gesamtEiner.get({ id: d.id, jetzt }).ms) || 0) / programm.STUNDE;
    const vorher = z == null ? 0 : Math.max(0, Math.round((z - gezaehlt) * 10) / 10);
    q.vorher.run(vorher, d.id);
    leeren();
    return { drucker: d.name, stunden: z ?? 0, vorher, gezaehlt, weniger: z != null && z < gezaehlt };
  }

  return {
    stand, leeren, faelligJe, erledigt, alleFaelligen, aufgabeUeberall, zuruecknehmen, verlauf, aufgabeSpeichern,
    stundenLautDisplay, buch, stop() {},
  };
}

module.exports = { erstellen, zahlLesen, PUFFER_MS, SQL };
