// ============================================================
//  Zuordnung Dateiname → Druckdatei (Katalog).
//
//  druckdatei.muster enthält EIN Muster je Zeile (Zeilenumbruch trennt):
//    - normalisierter Dateiname  (exakter Vergleich nach normalisieren())
//    - /regex/ oder /regex/flags  (immer ohne Groß-/Kleinschreibung;
//      geprüft gegen den normalisierten UND den rohen Dateinamen)
//  Nur Druckdateien, deren „modelle" zum Drucker passen (kein Rückfall auf ein
//  fremdes Modell – dann bleibt der Druck nicht zugeordnet). Reihenfolge: exakt
//  vor Regex; dann die spezifischste (wenige Modelle vor „alle"); dann kleinste id.
//  lernen() hängt den normalisierten Namen als neue Zeile an (oder bestätigt ein
//  vorhandenes Muster) – nur für ein passendes Ziel und nur so, dass der Name für
//  die anderen Modelle der Farm, an deren Druckern er schon gedruckt wurde oder bei denen
//  ihn eine /Regex/-Zeile fängt, nicht auf eine andere Druckdatei umgelenkt wird: ein
//  allgemeiner Slicer-Name bleibt geschützt, ein eindeutiger, falsch gelernter Name lässt
//  sich im Protokoll korrigieren.
// ============================================================

const { t } = require('../sprache');

const ENDUNGEN = ['.3mf', '.gcode', '.flow', '.gco', '.bgcode'];
const MAX_LAENGE = 300;

function normalisieren(name) {
  let s = String(name ?? '').trim();
  if (!s) return '';
  s = s.split(/[\\/]/).pop();            // Pfad weg (/sdcard/…)
  s = s.slice(0, MAX_LAENGE).normalize('NFC').toLowerCase();
  s = s.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  s = s.normalize('NFD').replace(/[̀-ͯ]/g, ''); // é → e usw.
  let weiter = true;
  while (weiter) {
    weiter = false;
    for (const e of ENDUNGEN) {
      if (s.endsWith(e)) { s = s.slice(0, -e.length); weiter = true; }
    }
  }
  s = s.replace(/(^|[\s_-])plate[\s_-]*\d+(?=$|[\s_-])/g, ' '); // _plate_3
  return s.replace(/[\s_-]+/g, ' ').trim();
}

function musterListe(muster) {
  return String(muster ?? '').split(/\r?\n/).map((m) => m.trim()).filter(Boolean);
}

function istRegex(m) {
  return typeof m === 'string' && m.length > 2 && m[0] === '/' && m.lastIndexOf('/') > 0;
}

// Schutz vor katastrophalem Backtracking (ReDoS): Ein Muster wie /(a+)+$/
// könnte die ganze App für Sekunden einfrieren (Drucker, Kameras, Live-Ansicht).
// Abgelehnt werden (S3):
//   • JEDE Wiederholung direkt hinter einer Gruppe: (…)+ (…)* (…)? (…){n}
//     – auch verschachtelt wie /((a+))+$/
//   • mehr als 3 Wiederholungszeichen (* + ? {) je Muster, z. B. \w*\w*\w*\w*
//   • mehr als 2 offene Wiederholungen (* + {n,} oder {n,m} mit m > 3): /.*.*.*x/ braucht auf 160 Zeichen
//     schon ~100 ms je Prüfung (n⁴), zwei bleiben bei wenigen ms (Sicherheitsprüfung 18.11.2026)
//     – ein überflüssiges .* am Anfang oder Ende (/^.*teil.*$/) zählt nicht und fällt weg
//   • Rückverweise, Lookarounds/benannte Gruppen, Überlängen
// Zeichen in [Klassen] und mit \ maskierte Zeichen zählen nicht.
// Für einfache Fälle reichen Muster ohne Regex (exakter Name) bzw. /teil.*name/.
const MAX_MUSTER = 200;
const MAX_NAME = 160;
const MAX_WIEDERHOLUNGEN = 3;
const MAX_OFFEN = 2;
const MAX_GRENZE = 3; // {n,m} mit m ≤ 3 gilt als begrenzt (größere Spannen kosten wie eine offene)
// Gruppen mit Alternativen ( a|b ) vervielfachen die Wege: (a|a)(a|a)…b braucht 2^n Schritte, ganz ohne
// Wiederholungszeichen (Nachprüfung 24.11.) – höchstens 3 solche Gruppen, keine leeren Alternativen
const MAX_ALT_GRUPPEN = 3;

// Für test() gleichwertig und schneller: führendes ^.* bzw. .* und abschließendes .* bzw. .*$ weglassen
// (Dateinamen haben keinen Zeilenumbruch); nicht, wenn davor ein \ steht (\.* ist ein Punkt-Zeichen)
function vereinfachen(quelle) {
  let q = String(quelle);
  q = q.replace(/^\^?\.\*(?![*+?{])/, '');
  if (/\.\*\$?$/.test(q)) {
    const ohne = q.replace(/\.\*\$?$/, '');
    if (!ohne.endsWith('\\')) q = ohne;
  }
  return q;
}

function regexSicher(quelle) {
  if (typeof quelle !== 'string' || !quelle || quelle.length > MAX_MUSTER) return false;
  if (/\\[1-9k]/.test(quelle)) return false; // Rückverweise
  if (/\(\?[=!<]/.test(quelle)) return false; // Lookarounds, benannte Gruppen
  const q = vereinfachen(quelle);
  let wiederholungen = 0;
  let offen = 0;
  let klasse = false;
  const gruppen = []; // je offener Gruppe: enthält sie ein | ?
  let altGruppen = 0;
  for (let i = 0; i < q.length; i += 1) {
    const c = q[i];
    if (c === '\\') { i += 1; continue; } // maskiertes Zeichen überspringen
    if (klasse) { if (c === ']') klasse = false; continue; }
    if (c === '[') { klasse = true; continue; }
    if (c === '|') {
      const vor = q[i - 1];
      const nach = q[i + 1];
      if (i === 0 || nach === undefined || vor === '(' || vor === '|' || nach === ')' || nach === '|' || (vor === ':' && q[i - 2] === '?' && q[i - 3] === '(')) {
        return false; // leere Alternative
      }
      if (gruppen.length) gruppen[gruppen.length - 1] = true;
      continue;
    }
    if (c === '(') { gruppen.push(false); continue; }
    if (c === ')') {
      if (gruppen.pop()) {
        altGruppen += 1;
        if (altGruppen > MAX_ALT_GRUPPEN) return false;
      }
    }
    if (c === ')' && /[*+?{]/.test(q[i + 1] || '')) return false; // Wiederholung einer Gruppe
    if (c === '?' && q[i - 1] === '(') continue; // (?: … ) ist keine Wiederholung
    if (c === '?' && /[*+?}]/.test(q[i - 1] || '')) return false; // faul (*?, +?) oder doppelt – nicht nötig
    if (c === '*' || c === '+' || c === '?' || c === '{') {
      wiederholungen += 1;
      if (wiederholungen > MAX_WIEDERHOLUNGEN) return false;
      if (c === '*' || c === '+') offen += 1;
      if (c === '{') {
        const m = /^\{(\d{1,3})(,(\d{0,3}))?\}/.exec(q.slice(i));
        if (!m) return false; // { ohne gültige Grenze
        if (m[2] && (m[3] === '' || Number(m[3]) > MAX_GRENZE)) offen += 1;
        i += m[0].length - 1;
      }
      if (offen > MAX_OFFEN) return false;
    }
  }
  if (klasse) return false; // offene Klasse – ungültig
  return true;
}

// '/abc/i' → RegExp (immer mit i, ohne g/y) oder null bei ungültigem/unsicherem Muster
const regexCache = new Map();
function regexAus(m) {
  if (regexCache.has(m)) return regexCache.get(m);
  let re = null;
  const ende = m.lastIndexOf('/');
  const quelle = m.slice(1, ende);
  const flags = m.slice(ende + 1);
  if (quelle && regexSicher(quelle) && /^[gimsuy]*$/.test(flags)) {
    const f = [...new Set(`${flags.replace(/[gym]/g, '')}i`)].join('');
    const q = vereinfachen(quelle);
    try { re = new RegExp(q || '(?:)', f); } catch (e) { re = null; }
  }
  if (regexCache.size > 500) regexCache.clear();
  regexCache.set(m, re);
  return re;
}

function passtExakt(muster, norm) {
  return musterListe(muster).some((m) => !istRegex(m) && normalisieren(m) === norm);
}

// Ergebnisse merken: die Protokoll-Seite fragt denselben Namen für jedes Modell und jeden Druck erneut
const trefferCache = new Map();
function passtRegex(muster, norm, roh) {
  const n = String(norm).slice(0, MAX_NAME);
  const r = String(roh || '').slice(0, MAX_NAME);
  return musterListe(muster).some((m) => {
    if (!istRegex(m)) return false;
    const schluessel = `${m}\u0000${n}\u0000${r}`;
    if (trefferCache.has(schluessel)) return trefferCache.get(schluessel);
    const re = regexAus(m);
    const ja = Boolean(re && (re.test(n) || (r !== n && re.test(r))));
    if (trefferCache.size > 5000) trefferCache.clear();
    trefferCache.set(schluessel, ja);
    return ja;
  });
}

// „modelle" als Liste (groß, ohne Leerzeichen); leer = alle Modelle
function modellListe(druckdatei) {
  return String((druckdatei && druckdatei.modelle) || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
}

function passtModell(druckdatei, modell) {
  if (!modell) return true;
  const liste = modellListe(druckdatei);
  return liste.length === 0 || liste.includes(String(modell).trim().toUpperCase());
}

// Modelle von a sind eine Teilmenge der Modelle von b („alle" umfasst jede Liste)
function teilmenge(a, b) {
  if (!b.length) return true;
  if (!a.length) return false;
  return a.every((m) => b.includes(m));
}

// Reine Variante über eine Liste von Druckdateien (für Tests, den Hinweis auf der Protokoll-Seite
// und die Probe in lernen); ohne Modell zählt die Spezifität nicht (nur exakt vor Regex, dann id)
function findenIn(liste, dateiname, { modell = null } = {}) {
  const norm = normalisieren(dateiname);
  if (!norm) return null;
  const roh = String(dateiname).slice(0, MAX_LAENGE);
  const breite = (d) => (modell ? modellListe(d).length || Number.MAX_SAFE_INTEGER : 0);
  const passende = liste.filter((d) => d && d.aktiv !== 0 && passtModell(d, modell))
    .sort((a, b) => breite(a) - breite(b) || a.id - b.id);
  return passende.find((d) => passtExakt(d.muster, norm)) || passende.find((d) => passtRegex(d.muster, norm, roh)) || null;
}

function finden(db, dateiname, optionen = {}) {
  if (!normalisieren(dateiname)) return null;
  const liste = db.prepare('SELECT * FROM druckdatei WHERE aktiv = 1 ORDER BY id').all();
  return findenIn(liste, dateiname, optionen);
}

// Dateiname gehört zu druckdateiId → Muster lernen (modell: Modell des Druckers).
//  - Ziel passt nicht zum Modell oder ist abgeschaltet → nichts lernen
//  - denselben exakten Namen bei einer anderen Druckdatei nur herausnehmen, wenn sie
//    zum Modell passt und ihre Modelle eine Teilmenge der Ziel-Modelle sind
//  - Probe im Speicher, geschrieben wird nur, wenn sie besteht: findenIn liefert für
//    das Modell das Ziel, und für die anderen Modelle der Farm führt der Name danach
//    zur selben Druckdatei wie vorher – erlaubt sind nur: bisher keine → Ziel, und
//    → Ziel für Modelle, die das Ziel in „modelle" ausdrücklich nennt (stehen in auch)
//  - geprüft werden dabei nur Modelle, an deren Druckern schon ein Job mit diesem Namen
//    lief (job.datei nach normalisieren()), und Modelle, bei denen der Name bisher nur über
//    eine /Regex/-Zeile zu seiner Druckdatei führt – sie fängt eine ganze Namensfamilie
//    (z. B. alle nicht umbenannten Platten), von der die anderen Modelle oft nur andere
//    Namen gedruckt haben; für die übrigen darf der Name still mitwandern. So ist ein
//    eindeutiger Name, versehentlich exakt auf eine „alle"-Druckdatei gelernt, vom Protokoll
//    aus korrigierbar; der Standardname des Slicers bleibt geschützt, weil andere Modelle
//    ihn drucken oder eine Regex ihn für sie fängt.
// Ergebnis: { gelernt, bestaetigt, muster, konflikt, auch: [modell…] }
//   konflikt: null | { grund: 'modell', modell } | { grund: 'inaktiv' }
//           | { grund: 'vorrang', modell, druckdatei: { id, name } | null }
//           | { grund: 'andere', modelle: [{ modell, id, name }] }   (modell: groß geschrieben)
function lernen(db, dateiname, druckdateiId, { modell = null } = {}) {
  const norm = normalisieren(dateiname);
  if (!norm) return { gelernt: false, bestaetigt: false, muster: '', konflikt: null, auch: [] };
  const ziel = db.prepare('SELECT * FROM druckdatei WHERE id = ?').get(druckdateiId);
  if (!ziel) throw new Error(t('Print file not found'));
  const ergebnis = (gelernt, bestaetigt, konflikt = null, auch = []) => ({ gelernt, bestaetigt, muster: norm, konflikt, auch });
  const eigenes = modell ? String(modell).trim().toUpperCase() : null;
  const lauf = db.transaction(() => {
    const liste = db.prepare('SELECT * FROM druckdatei ORDER BY id').all();
    const treffer = findenIn(liste, dateiname, { modell });
    if (treffer && treffer.id === ziel.id) return ergebnis(false, true);
    if (!passtModell(ziel, modell)) return ergebnis(false, false, { grund: 'modell', modell: eigenes });
    if (ziel.aktiv === 0) return ergebnis(false, false, { grund: 'inaktiv' });
    const zielModelle = modellListe(ziel);
    const neu = new Map(); // id → Musterzeilen nach dem Lernen
    for (const d of liste) {
      const zeilen = musterListe(d.muster);
      if (d.id === ziel.id) {
        if (!zeilen.some((m) => !istRegex(m) && normalisieren(m) === norm)) neu.set(d.id, [...zeilen, norm]);
      } else if (passtModell(d, modell) && teilmenge(modellListe(d), zielModelle)) {
        const rest = zeilen.filter((m) => istRegex(m) || normalisieren(m) !== norm);
        if (rest.length !== zeilen.length) neu.set(d.id, rest);
      }
    }
    const probe = liste.map((d) => (neu.has(d.id) ? { ...d, muster: neu.get(d.id).join('\n') } : d));
    const danach = findenIn(probe, dateiname, { modell });
    if (!danach || danach.id !== ziel.id) {
      return ergebnis(false, false, { grund: 'vorrang', modell: eigenes, druckdatei: danach ? { id: danach.id, name: danach.name } : null });
    }
    const auch = [];
    if (eigenes) {
      // Modelle, an deren Druckern der Name schon gedruckt wurde (erst bei Bedarf, einmal gelesen)
      let gedruckt = null;
      const hatGedruckt = (m) => {
        if (!gedruckt) {
          gedruckt = new Set(db.prepare(`SELECT DISTINCT UPPER(TRIM(d.modell)) AS m, j.datei FROM job j
            JOIN drucker d ON d.id = j.drucker_id WHERE j.datei IS NOT NULL`).all()
            .filter((r) => normalisieren(r.datei) === norm).map((r) => r.m));
        }
        return gedruckt.has(m);
      };
      const umgelenkt = [];
      for (const { m } of db.prepare("SELECT DISTINCT UPPER(TRIM(modell)) AS m FROM drucker WHERE TRIM(COALESCE(modell, '')) != '' ORDER BY m").all()) {
        if (m === eigenes) continue;
        const vorher = findenIn(liste, dateiname, { modell: m });
        const nachher = findenIn(probe, dateiname, { modell: m });
        if (!vorher || (nachher && nachher.id === vorher.id)) continue;
        if (nachher && nachher.id === ziel.id && zielModelle.includes(m)) auch.push(m);
        else if (hatGedruckt(m) || !passtExakt(vorher.muster, norm)) umgelenkt.push({ modell: m, id: vorher.id, name: vorher.name });
      }
      if (umgelenkt.length) return ergebnis(false, false, { grund: 'andere', modelle: umgelenkt });
    }
    const setzen = db.prepare('UPDATE druckdatei SET muster = ? WHERE id = ?');
    for (const [id, zeilen] of neu) setzen.run(zeilen.join('\n'), id);
    return ergebnis(true, false, null, auch);
  });
  return lauf();
}

module.exports = {
  regexSicher, normalisieren, musterListe, istRegex, regexAus, findenIn, finden, lernen, passtModell, modellListe, teilmenge, ENDUNGEN };
