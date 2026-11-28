// ============================================================
//  Dienst „push": Web-Push-Meldungen an die eigenen Geräte (Mac/Chrome,
//  später iPhone). Hört auf Manager 'zustand', Jobs 'abgeschlossen' und
//  prüft Filament-Warnungen; die Regeln stehen in melder.js, die Texte in texte.js.
//
//  erstellen(ctx, { anfrage?, warte?, uhr?, taktMs? }) →  (anfrage auch über config.PUSH_ANFRAGE, nur Tests)
//    { bereit, grund, oeffentlicherSchluessel, melden(ev), test(), takt(),
//      abos(), aboSpeichern(), aboLoeschen(), einstellungen(),
//      einstellungenSpeichern(), meldungen(), stop() }
//  bereit = false (mit grund), solange Schlüssel oder Kontakt fehlen. Den Schlüssel erzeugt starten() selbst, wenn
//  VAPID_PRIVAT in der .env fehlt; Kontakt = PUSH_KONTAKT, sonst die https-Adresse aus PUBLIC_URL.
//
//  Schutz gegen Meldungsflut: gleicher Drucker+Anlass höchstens alle 10 min
//  (offline 60 min, Filament 24 h; Job-Enden je Job), insgesamt höchstens 30 je Stunde.
//  Kategorien abschaltbar (standardAus erst nach Einschalten), Ruhezeit optional
//  (Dringendes wahlweise trotzdem).
//
//  Job-Enden: erst nach der Gegenprobe (melder.BESTAETIGEN_MS, im Takt) – Job-Zeile neu
//  lesen, zurückgenommen oder derselbe Druck läuft wieder → nichts; sonst nach dem
//  aktuellen Ergebnis melden. Teil aus der Druckdatei des Jobs, Laufzeit nur bei
//  beobachtetem Start, Grund aus dem Fehlercode oder den Fehlermeldungen kurz vor dem Ende.
//  Ein Neustart in diesen 75–105 s verliert die Meldung (nur Push, das Protokoll stimmt).
//  „Platte abnehmen" (fertig, ohne PrintFlow) wartet zusätzlich aufs Abkühlen (Dienst abkuehlen: Bett ≤
//  Grenze, höchstens bis zur Höchstwartezeit, ohne Temperatur nicht). Ist die Platte inzwischen leer oder
//  läuft schon der nächste Druck, entfällt sie. Ein Neustart beim Warten verliert sie ebenso.
// ============================================================
const webpush = require('./webpush');
const { zugang } = require('../config');
const melder = require('./melder');
const texte = require('./texte');
const hms = require('../drucker/hms');
const teilInfo = require('../katalog/teilInfo');
const spulen = require('../filament/spulen');
const warteschlange = require('../plan/warteschlange');
const { einstellung, einstellungSetzen } = require('../db');
const { t, T } = require('../sprache');

const GRENZE_STUNDE = 30;
const MELDUNGEN_MAX = 500;
const ABOS_MAX = 20;
const FEHLER_BIS_AUS = 3;
const TAKT_MS = 30000;
const FILAMENT_MS = 10 * 60000;
const GRUND_VORHER_MS = 10 * 60000; // Fehlermeldungen so lange vor dem Job-Ende zählen als Grund …
const GRUND_NACHHER_MS = 30000;     // … und so lange danach (print_error kommt oft Sekunden nach FAILED)
const START_BEOBACHTET = new Set(['beobachtet', 'drucker']); // nur dann stimmt die Laufzeit

const namensListe = (db, schluessel) => new Set(String(einstellung(db, schluessel, '') || '').split(',').filter(Boolean));

// push_kategorien_aus: abgeschaltete Anlässe; push_kategorien_an: eingeschaltete mit standardAus
function einstellungenLesen(db) {
  const aus = namensListe(db, 'push_kategorien_aus');
  const an = namensListe(db, 'push_kategorien_an');
  return {
    kategorien: Object.fromEntries(melder.KATEGORIEN.map((k) => [k.name, k.standardAus ? an.has(k.name) : !aus.has(k.name)])),
    // Anlässe vor 0.4.0 abgewählt und seitdem nicht gespeichert: die Aufteilung ist neu → Hinweis
    neuAufgeteilt: einstellung(db, 'push_kategorien_an', null) === null && aus.size > 0,
    ruhe: {
      an: einstellung(db, 'push_ruhe_an', '0') === '1',
      von: einstellung(db, 'push_ruhe_von', '22:00'),
      bis: einstellung(db, 'push_ruhe_bis', '07:00'),
      dringendTrotzdem: einstellung(db, 'push_ruhe_dringend', '1') === '1',
    },
  };
}

// Formular → Einstellungen (wirft Error mit Text für die Oberfläche)
function einstellungenSpeichern(db, b = {}) {
  const von = String(b.ruhe_von || '22:00').trim();
  const bis = String(b.ruhe_bis || '07:00').trim();
  if (melder.zeitMinuten(von) === null || melder.zeitMinuten(bis) === null) throw new Error('Ruhezeit bitte als HH:MM angeben, z. B. 22:00.');
  const gehakt = (k) => Boolean(b[`kat_${k.name}`]);
  const aus = melder.KATEGORIEN.filter((k) => !k.standardAus && !gehakt(k)).map((k) => k.name);
  const an = melder.KATEGORIEN.filter((k) => k.standardAus && gehakt(k)).map((k) => k.name);
  db.transaction(() => {
    einstellungSetzen(db, 'push_kategorien_aus', aus.join(','));
    einstellungSetzen(db, 'push_kategorien_an', an.join(','));
    einstellungSetzen(db, 'push_ruhe_an', b.ruhe_an ? '1' : '0');
    einstellungSetzen(db, 'push_ruhe_von', von);
    einstellungSetzen(db, 'push_ruhe_bis', bis);
    einstellungSetzen(db, 'push_ruhe_dringend', b.ruhe_dringend ? '1' : '0');
  })();
}

const geraetSaeubern = (g) => String(g ?? '').replace(/[\u0000-\u001f\u007f-\u009f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || t('Device');

function erstellen(ctx, optionen = {}) {
  const { db } = ctx;
  const config = ctx.config || {};
  const log = ctx.log || console;
  const uhr = optionen.uhr || ctx.uhr || Date.now;
  // Tests: Versand-Funktion austauschbar (kein Netz). Kommt nie aus der .env (Funktion).
  const anfrage = optionen.anfrage || (typeof config.PUSH_ANFRAGE === 'function' ? config.PUSH_ANFRAGE : undefined);

  let schluessel = null;
  let grund = null;
  // Kontakt für die Push-Dienste (VAPID „sub"): PUSH_KONTAKT, sonst die eigene https-Adresse
  let kontakt = config.PUSH_KONTAKT || '';
  if (!kontakt && config.PUBLIC_URL) {
    const z = zugang(config);
    if (z.secure && !z.fehler) kontakt = z.origin;
  }
  // grund: englischer Text (Log), die Seite zeigt ihn mit t() in der Sprache der Oberfläche
  if (!config.VAPID_PRIVAT) grund = T('No push key (the data folder is not writable – see the log – or set VAPID_PRIVATE in the .env).');
  else if (!kontakt) grund = T('No contact for the push services: PUBLIC_URL with https (tailscale serve) or PUSH_CONTACT=mailto:… in the .env.');
  else if (!webpush.kontaktPruefen(kontakt)) grund = T('PUSH_CONTACT must be mailto:… or https://….');
  else {
    try { schluessel = webpush.vapidSchluessel(config.VAPID_PRIVAT); } catch (e) { grund = t('VAPID_PRIVATE invalid: {fehler}', { fehler: e.message }); }
  }
  const bereit = Boolean(schluessel);
  if (!bereit && config.VAPID_PRIVAT) log.warn(`[push] off: ${grund}`);

  const st = {
    // Zugestellt wird an ALLE aktiven Abos – auch wenn die Sitzung, in der eins angelegt wurde, inzwischen beendet ist
    // (Mac und iPhone teilen sich oft einen Passkey: ein Abmelden am Mac darf Störungsmeldungen aufs Handy nie still
    // abschalten; Nachprüfung 24.11.). Solche Abos zeigt die Liste markiert, damit ein fremdes auffällt.
    aktive: db.prepare('SELECT * FROM push_abo WHERE aktiv = 1 ORDER BY id'),
    alle: db.prepare(`SELECT a.id, a.endpoint, a.geraet, a.vapid_k, a.erstellt, a.zuletzt_ok, a.letzter_fehler, a.fehler_anzahl, a.aktiv,
      CASE WHEN a.passkey_id IS NOT NULL AND a.sitzung_nonce IS NOT NULL
        AND a.sitzung_nonce IS NOT (SELECT p.sitzung_nonce FROM passkey p WHERE p.id = a.passkey_id) THEN 1 ELSE 0 END AS sitzung_beendet
      FROM push_abo a ORDER BY a.id`),
    anzahl: db.prepare('SELECT COUNT(*) AS n FROM push_abo'),
    ok: db.prepare('UPDATE push_abo SET zuletzt_ok = ?, fehler_anzahl = 0, letzter_fehler = NULL WHERE id = ?'),
    aus: db.prepare('UPDATE push_abo SET aktiv = 0, letzter_fehler = ? WHERE id = ?'),
    fehler: db.prepare(`UPDATE push_abo SET fehler_anzahl = fehler_anzahl + 1, letzter_fehler = ?,
      aktiv = CASE WHEN fehler_anzahl + 1 >= ${FEHLER_BIS_AUS} THEN 0 ELSE aktiv END WHERE id = ?`),
    hinweis: db.prepare('UPDATE push_abo SET letzter_fehler = ? WHERE id = ?'),
    gesendetHolen: db.prepare('SELECT zeit FROM push_gesendet WHERE schluessel = ?'),
    gesendetSetzen: db.prepare('INSERT INTO push_gesendet (schluessel, zeit) VALUES (?, ?) ON CONFLICT(schluessel) DO UPDATE SET zeit = excluded.zeit'),
    gesendetAufraeumen: db.prepare('DELETE FROM push_gesendet WHERE zeit < ?'),
    stunde: db.prepare("SELECT COUNT(*) AS n FROM push_meldung WHERE zeit > ? AND status IN ('gesendet', 'fehler', 'test')"),
    meldung: db.prepare(`INSERT INTO push_meldung (zeit, kategorie, drucker_id, titel, text, dringend, status, empfaenger)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    kuerzen: db.prepare(`DELETE FROM push_meldung WHERE id <= (SELECT id FROM push_meldung ORDER BY id DESC LIMIT 1 OFFSET ${MELDUNGEN_MAX})`),
    meldungen: db.prepare('SELECT * FROM push_meldung ORDER BY id DESC LIMIT ?'),
    job: db.prepare('SELECT * FROM job WHERE id = ?'),
    // ein späterer Druck desselben Druckers (lief schon oder läuft) – die Platte ist also längst leer
    neuererJob: db.prepare('SELECT 1 FROM job WHERE drucker_id = ? AND id != ? AND COALESCE(start, ende) > ? LIMIT 1'),
    offeneEnden: db.prepare(`SELECT j.* FROM job j JOIN drucker d ON d.id = j.drucker_id WHERE j.ergebnis = 'fertig'
      AND j.ende_quelle = 'beobachtet' AND j.ende >= ? AND d.printflow = 0 ORDER BY j.ende`),
    fehlerMeldungen: db.prepare(`SELECT code, text FROM ereignis WHERE drucker_id = ? AND art = 'fehler'
      AND code IS NOT NULL AND zeit >= ? AND zeit <= ? ORDER BY zeit, id`),
  };

  const merker = melder.neuerMerker();
  const sperren = new Map(); // Host → Zeit (429 Retry-After)
  const zustaende = new Map(); // drucker_id → letzter Rohzustand (für die Gegenprobe)
  const ausstehend = new Map(); // job_id → { job, zeit } – Job-Enden bis zur Gegenprobe

  // ---- Inhalt aus Katalog und Protokoll (nur, wenn wirklich gemeldet wird) ----
  function teilZu(drucker, datei) {
    if (!datei) return {};
    try {
      const tl = teilInfo.laden(db, { datei, modell: drucker.modell, druckerId: drucker.id });
      return tl ? { teil: tl.name, stueck: tl.stueck } : {};
    } catch (e) {
      log.warn(`[push] part: ${e.message}`);
      return {};
    }
  }

  // Rolle am Platz (aktiver Slot, sonst ext) – für „Rolle leer: PETG Schwarz einlegen"
  function rolleZu(drucker, z) {
    try {
      const aktiv = (z.slots || []).find((s) => s && s.aktiv && s.slot);
      const slot = aktiv ? String(aktiv.slot) : 'ext';
      const s = spulen.spuleAmPlatz(db, drucker.id, slot) || (slot !== 'ext' ? spulen.spuleAmPlatz(db, drucker.id, 'ext') : null);
      return s ? { material: s.material, farbe: s.farbe } : null;
    } catch (e) {
      log.warn(`[push] spool: ${e.message}`);
      return null;
    }
  }

  const zustandInfo = (drucker, z) => ({ ...teilZu(drucker, z.datei), rolle: rolleZu(drucker, z) });

  // Grund eines Fehlschlags: gespeicherter Fehlercode (wie im Protokoll), sonst die
  // Fehlermeldungen kurz vor (und nach) dem Ende – nie Wartung, Hinweise oder Abbruch-Codes
  function grundZu(zeile, drucker, start) {
    const modell = drucker.modell || null;
    const g = zeile.fehlercode ? hms.eintragAusCode(zeile.fehlercode, modell) : null;
    if (g && hms.kommtInFrage(g)) return g;
    if (zeile.ende == null) return null;
    const von = Math.max(zeile.ende - GRUND_VORHER_MS, start != null ? start : 0);
    const kandidaten = st.fehlerMeldungen.all(zeile.drucker_id, von, zeile.ende + GRUND_NACHHER_MS).map((e) => {
      const x = hms.eintragAusCode(e.code, modell);
      return x && { ...x, text: x.text || e.text || null };
    }).filter(Boolean);
    return hms.grundWaehlen(kandidaten);
  }

  function jobInfo(zeile, drucker) {
    let tl = null;
    try {
      tl = zeile.druckdatei_id != null ? teilInfo.laden(db, { druckdateiId: zeile.druckdatei_id }) : null;
    } catch (e) {
      log.warn(`[push] part: ${e.message}`);
    }
    const platten = Number(zeile.platten_ist) > 0 ? Number(zeile.platten_ist) : (tl ? tl.platten : 1);
    const beobachtet = zeile.start != null && zeile.ende != null && START_BEOBACHTET.has(zeile.start_quelle);
    return {
      teil: tl ? tl.name : null,
      stueck: tl && tl.stueckPlatte ? tl.stueckPlatte * platten : null,
      laufzeitMin: beobachtet ? Math.max(0, zeile.ende - zeile.start) / 60000 : null,
      referenzMin: tl && tl.minutenPlatte ? tl.minutenPlatte * platten : null,
      grund: zeile.ergebnis === 'fehlgeschlagen' ? grundZu(zeile, drucker, beobachtet ? zeile.start : null) : null,
      danach: zeile.ergebnis === 'fertig' ? danachZu(drucker) : null,
    };
  }

  // Auftrag der Warteschlange, den dieser Drucker als Nächstes bekommt – verteilt wie auf den Karten
  // (freie Drucker zuerst) → { teil, rest } | null
  function danachZu(drucker) {
    try {
      const m = ctx.manager;
      const eintraege = m && typeof m.liste === 'function' ? m.liste()
        : [{ drucker, zustand: (m && m.zustaende && m.zustaende.get(drucker.id)) || { online: true, status: 'fertig' } }];
      const n = warteschlange.verteilen(db, eintraege, { jetzt: uhr() }).get(drucker.id);
      return n ? { teil: n.teil || n.druckdatei, rest: n.rest } : null;
    } catch (e) {
      log.warn(`[push] Warteschlange: ${e.message}`);
      return null;
    }
  }

  function protokollieren(ev, status, empfaenger = 0) {
    try {
      st.meldung.run(uhr(), ev.kategorie, ev.drucker_id || null, ev.titel, ev.text || null, ev.dringend ? 1 : 0, status, empfaenger);
      st.kuerzen.run();
    } catch (e) {
      log.error(`[push] Protokoll: ${e.message}`);
    }
  }

  // An alle aktiven Abos senden → { ok, fehler, abos }
  async function anAlle(ev) {
    const jetzt = uhr();
    const abos = st.aktive.all();
    let ok = 0;
    let fehler = 0;
    for (const abo of abos) {
      if (abo.vapid_k && abo.vapid_k !== schluessel.oeffentlichB64) {
        st.aus.run(t('Different VAPID key – switch push on again on this device.'), abo.id);
        fehler += 1;
        continue;
      }
      let host = '';
      try { host = new URL(abo.endpoint).host; } catch (e) { host = ''; }
      if ((sperren.get(host) || 0) > jetzt) {
        fehler += 1;
        continue;
      }
      let erg;
      try {
        erg = await webpush.senden(abo, melder.nutzlast(ev, jetzt), {
          schluessel, kontakt, ttl: ev.ttl, dringlichkeit: ev.dringend ? 'high' : 'normal',
          thema: melder.thema(ev.tag), anfrage, warte: optionen.warte, jetzt,
        });
      } catch (e) {
        erg = { ergebnis: 'ungueltig', fehler: e.message };
      }
      switch (erg.ergebnis) {
        case 'ok': st.ok.run(jetzt, abo.id); ok += 1; break;
        case 'abgelaufen': st.aus.run(t('HTTP {status}: subscription expired – switch push on again on the device.', { status: erg.status }), abo.id); fehler += 1; break;
        case 'ungueltig': st.aus.run(t('Subscription invalid: {fehler}', { fehler: String(erg.fehler).slice(0, 120) }), abo.id); fehler += 1; break;
        case 'fehler': st.fehler.run(`HTTP ${erg.status} vom Push-Dienst`, abo.id); fehler += 1; break;
        case 'warten':
          sperren.set(host, erg.bis);
          st.hinweis.run(t('HTTP 429: the push service throttles until {zeit} UTC', { zeit: new Date(erg.bis).toISOString().slice(11, 16) }), abo.id);
          fehler += 1;
          break;
        default: // server (nach 1 Wiederholung) oder netz
          st.hinweis.run(erg.ergebnis === 'server' ? `HTTP ${erg.status} vom Push-Dienst (Wiederholung erfolglos)` : `Netzfehler: ${erg.fehler}`, abo.id);
          fehler += 1;
      }
    }
    return { ok, fehler, abos: abos.length };
  }

  // Ereignis aus melder.js → Regeln anwenden → senden. Nie werfen.
  async function melden(ev) {
    if (!bereit || !ev) return { status: 'aus' };
    const jetzt = uhr();
    const e = einstellungenLesen(db);
    const leise = !ev.drucker_id; // Filament-Anlässe werden bei jeder Prüfung neu erzeugt → Unterdrückung nicht protokollieren
    if (e.kategorien[ev.kategorie] === false) {
      if (!leise) protokollieren(ev, 'aus');
      return { status: 'aus' };
    }
    if (e.ruhe.an && melder.inRuhezeit(jetzt, e.ruhe.von, e.ruhe.bis, config.ZEITZONE || 'Europe/Berlin')
      && !(ev.dringend && e.ruhe.dringendTrotzdem)) {
      if (!leise) protokollieren(ev, 'ruhezeit');
      return { status: 'ruhezeit' };
    }
    const g = st.gesendetHolen.get(ev.schluessel);
    if (g && jetzt - g.zeit < ev.fenster) return { status: 'doppelt' };
    if (st.stunde.get(jetzt - 3600000).n >= GRENZE_STUNDE) {
      protokollieren(ev, 'grenze');
      return { status: 'grenze' };
    }
    st.gesendetSetzen.run(ev.schluessel, jetzt); // vor dem ersten await: keine Doppelten bei gleichzeitigen Ereignissen
    if (!st.aktive.all().length) {
      protokollieren(ev, 'keine_abos');
      return { status: 'keine_abos' };
    }
    const erg = await anAlle(ev);
    protokollieren(ev, erg.ok ? 'gesendet' : 'fehler', erg.ok);
    return { status: erg.ok ? 'gesendet' : 'fehler', ...erg };
  }

  const ausloesen = (ev) => melden(ev).catch((e) => log.error(`[push] sending failed: ${e.message}`));

  async function test() {
    if (!bereit) return { ok: false, meldung: grund };
    const jetzt = uhr();
    if (st.stunde.get(jetzt - 3600000).n >= GRENZE_STUNDE) return { ok: false, meldung: 'Obergrenze (30 Meldungen je Stunde) erreicht.' };
    const ev = melder.ereignis({ kategorie: 'test', ...texte.testText(), url: '/einstellungen#push', ttl: 600 });
    const abos = st.aktive.all().length;
    if (!abos) return { ok: false, meldung: t('No device signed up yet – first “switch on push”.') };
    const erg = await anAlle(ev);
    protokollieren(ev, 'test', erg.ok);
    return { ok: erg.ok > 0, gesendet: erg.ok, fehler: erg.fehler, meldung: t('{ok} of {n} device(s) accepted.', { ok: erg.ok, n: abos }) };
  }

  function filamentPruefen() {
    const f = ctx.dienste && ctx.dienste.filament;
    if (!f || typeof f.warnungen !== 'function') return;
    let w = [];
    try { w = f.warnungen(); } catch (e) { log.error(`[push] Filament-Warnungen: ${e.message}`); return; }
    for (const ev of melder.filamentEreignisse(w)) ausloesen(ev);
  }

  // „Platte abnehmen" wartet aufs Abkühlen: → { warten } | { verwerfen } | { gewartet, bett: { grad, kalt } | null }
  // Verworfen, wenn die Karte nicht mehr „abnehmen" zeigt („Platte ist leer", am Drucker bestätigt) oder
  // schon ein neuerer Druck lief. „Ende prüfen" ist ein Alarm und wartet nie. Nach einem Neustart vorgemerkt:
  // nur, solange die Karte wirklich „abnehmen" zeigt – offline oder unklar wird höchstens bis maxMin gewartet.
  const LAUF = new Set(['vorbereiten', 'druckt', 'pause']);
  function abkuehlenPruefen(zeile, drucker, e, a, jetzt) {
    const abk = ctx.dienste && ctx.dienste.abkuehlen;
    if (!abk || !zeile || zeile.ergebnis !== 'fertig' || drucker.printflow || a.endeAlarm) return { bett: null };
    const roh = zustaende.get(drucker.id);
    const anzeige = e && e.zustand ? e.zustand.status : null;
    if (anzeige === 'bereit' || (roh && LAUF.has(roh.status)) || st.neuererJob.get(zeile.drucker_id, zeile.id, zeile.ende ?? 0)) {
      return { verwerfen: true };
    }
    if (a.nachgefuellt && anzeige !== 'fertig') {
      return jetzt - a.zeit >= abk.einstellungen().maxMin * 60000 ? { verwerfen: true } : { warten: true };
    }
    const k = abk.melden(drucker.id, a.zeit, jetzt);
    if (!k.senden) return { warten: true };
    return { gewartet: jetzt - a.zeit > melder.BESTAETIGEN_MS + 60000, bett: k.bett == null ? null : { grad: k.bett, kalt: k.kalt } };
  }

  // Job-Enden nach der Gegenprobe melden
  function jobsMelden(jetzt) {
    for (const [id, a] of ausstehend) {
      if (jetzt - a.zeit < melder.BESTAETIGEN_MS) continue;
      try {
        const zeile = st.job.get(id);
        const e = zeile && ctx.manager && typeof ctx.manager.eintrag === 'function' ? ctx.manager.eintrag(zeile.drucker_id) : null;
        const drucker = (e && e.drucker) || { id: a.job.drucker_id, name: a.job.drucker_id };
        // „Ende prüfen" einmal bestimmen (Katalogzeit, Laufzeit) – nicht in jedem Takt alles neu laden
        if (a.endeAlarm === undefined) a.endeAlarm = Boolean(zeile) && texte.endePruefen(jobInfo(zeile, drucker));
        const kuehl = abkuehlenPruefen(zeile, drucker, e, a, jetzt);
        if (kuehl.warten) continue;
        ausstehend.delete(id);
        // entschieden (gemeldet, unterdrückt oder verworfen) – nach einem Neustart nicht noch einmal
        st.gesendetSetzen.run(`erledigt:${a.job.drucker_id}:job:${id}`, jetzt);
        if (kuehl.verwerfen || !melder.nochMelden(zeile, drucker, zustaende.get(drucker.id) || null)) continue;
        const ev = melder.jobEreignis(zeile, { grund: 'erkennung' }, drucker, { ...jobInfo(zeile, drucker), bett: kuehl.bett });
        // nach dem Abkühlen gemeldet: Zeitpunkt jetzt, nicht das Druckende (sonst gälte die Meldung als verspätet zugestellt)
        if (ev && kuehl.gewartet) ev.zeit = jetzt;
        if (ev) ausloesen(ev);
      } catch (err) {
        ausstehend.delete(id);
        log.error(`[push] Job ${id}: ${err.message}`);
      }
    }
  }

  // Nach einem Neustart: Druckenden, die noch aufs Abkühlen warten könnten, wieder vormerken – beobachtet beendet,
  // jünger als die Höchstwartezeit, noch nicht entschieden. jobsMelden prüft wie immer, ob es noch passt.
  function ausstehendNachfuellen(jetzt) {
    const abk = ctx.dienste && ctx.dienste.abkuehlen;
    if (!abk || typeof abk.einstellungen !== 'function') return;
    const { maxMin } = abk.einstellungen();
    for (const job of st.offeneEnden.all(jetzt - maxMin * 60000)) {
      const schluessel = `${job.drucker_id}:job:${job.id}`;
      if (ausstehend.has(job.id) || st.gesendetHolen.get(schluessel) || st.gesendetHolen.get(`erledigt:${schluessel}`)) continue;
      ausstehend.set(job.id, { job, zeit: job.ende, nachgefuellt: true });
    }
  }

  let letzteFilamentPruefung = 0;
  function takt() {
    const jetzt = uhr();
    for (const ev of melder.offlinePruefen(merker, jetzt, (d, z) => teilZu(d, z.datei))) ausloesen(ev);
    jobsMelden(jetzt);
    if (jetzt - letzteFilamentPruefung >= FILAMENT_MS) {
      letzteFilamentPruefung = jetzt;
      filamentPruefen();
      try { st.gesendetAufraeumen.run(jetzt - 2 * 86400000); } catch (e) { /* egal */ }
    }
  }

  // ---- Zuhörer ----
  const hoerer = [];
  const sicher = (name, fn) => (...args) => {
    try { fn(...args); } catch (e) { log.error(`[push] ${name}: ${e.message}`); }
  };
  let timer = null;
  if (bereit) {
    const manager = ctx.manager;
    if (manager && typeof manager.on === 'function') {
      const z = sicher('zustand', (drucker, neu) => {
        if (drucker && neu) zustaende.set(drucker.id, neu);
        for (const ev of melder.zustandPruefen(merker, drucker, neu, uhr(), zustandInfo)) ausloesen(ev);
      });
      manager.on('zustand', z);
      hoerer.push([manager, 'zustand', z]);
    }
    const jobs = ctx.dienste && ctx.dienste.jobs;
    if (jobs && typeof jobs.on === 'function') {
      const j = sicher('job', (job, info) => {
        if (!info || info.grund !== 'erkennung') return; // Korrektur, Nachtrag, Zuordnung: kein Push
        if (job && job.id != null) ausstehend.set(job.id, { job, zeit: uhr() }); // erneut abgeschlossen → neu warten
        setImmediate(filamentPruefen); // Verbrauch ist dann gebucht
      });
      jobs.on('abgeschlossen', j);
      hoerer.push([jobs, 'abgeschlossen', j]);
    }
    sicher('nachfüllen', ausstehendNachfuellen)(uhr());
    if (optionen.taktMs !== 0) {
      timer = setInterval(sicher('takt', takt), optionen.taktMs || TAKT_MS);
      if (timer.unref) timer.unref();
    }
  }

  // ---- Abos ----
  // passkeyId: Passkey der Sitzung – wird der Passkey entfernt, fallen seine Abos weg; sitzungNonce: dessen Sitzung –
  // meldet sie sich ab, ruht das Abo (bis das Gerät nach neuer Anmeldung Push wieder einschaltet)
  function aboSpeichern(eingabe = {}, { passkeyId = null, sitzungNonce = null } = {}) {
    if (!bereit) throw new Error(t('Push is not set up: {grund}', { grund: t(grund) }));
    const abo = webpush.aboPruefen(eingabe);
    const vorhanden = db.prepare('SELECT id FROM push_abo WHERE endpoint = ?').get(abo.endpoint);
    if (!vorhanden && st.anzahl.get().n >= ABOS_MAX) throw new Error(t('At most {n} devices – please remove old ones.', { n: ABOS_MAX }));
    const geraet = geraetSaeubern(eingabe.geraet);
    if (vorhanden) {
      db.prepare(`UPDATE push_abo SET p256dh = ?, auth = ?, geraet = ?, vapid_k = ?, aktiv = 1, fehler_anzahl = 0, letzter_fehler = NULL,
        passkey_id = ?, sitzung_nonce = ? WHERE id = ?`).run(abo.p256dh, abo.auth, geraet, schluessel.oeffentlichB64, passkeyId || null,
        passkeyId ? sitzungNonce || null : null, vorhanden.id);
      return vorhanden.id;
    }
    return Number(db.prepare(`INSERT INTO push_abo (endpoint, p256dh, auth, geraet, vapid_k, erstellt, passkey_id, sitzung_nonce)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(abo.endpoint, abo.p256dh, abo.auth, geraet, schluessel.oeffentlichB64, uhr(), passkeyId || null,
      passkeyId ? sitzungNonce || null : null).lastInsertRowid);
  }

  function aboLoeschen({ id = null, endpoint = null } = {}) {
    if (id != null) return db.prepare('DELETE FROM push_abo WHERE id = ?').run(Number(id)).changes === 1;
    if (typeof endpoint === 'string' && endpoint.length <= 2048) return db.prepare('DELETE FROM push_abo WHERE endpoint = ?').run(endpoint).changes === 1;
    return false;
  }

  return {
    bereit,
    grund,
    oeffentlicherSchluessel: schluessel ? schluessel.oeffentlichB64 : null,
    melden,
    test,
    takt,
    filamentPruefen,
    merker,
    ausstehend: () => [...ausstehend.keys()],
    abos: () => st.alle.all(),
    aboSpeichern,
    aboLoeschen,
    einstellungen: () => einstellungenLesen(db),
    einstellungenSpeichern: (b) => einstellungenSpeichern(db, b),
    meldungen: (n = 20) => st.meldungen.all(Math.max(1, Math.min(200, n))),
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      ausstehend.clear();
      for (const [quelle, name, fn] of hoerer) quelle.removeListener(name, fn);
      hoerer.length = 0;
    },
  };
}

module.exports = { erstellen, einstellungenLesen, GRENZE_STUNDE };
