// ============================================================
//  Tiefes Zusammenführen von Bambu-Statusmeldungen.
//  P1/A1 (und vermutlich P2S/A2L) senden nach dem Vollstand (pushall)
//  nur noch geänderte Felder. Dieser Merge baut daraus den Gesamtstand.
//
//  Regeln:
//   • Objekte werden rekursiv zusammengeführt.
//   • print.ams.ams[]          → Zusammenführen je Eintrag über `id`
//   • print.ams.ams[].tray[]   → Zusammenführen je Eintrag über `id`
//   • print.lights_report[]    → Zusammenführen je Eintrag über `node`
//   • print.vir_slot[]         → Zusammenführen je Eintrag über `id` (externe Rolle P2S/A2L/H2)
//   • print.device.extruder.info[] → Zusammenführen je Eintrag über `id` (snow, temp …)
//   • print.hms                → immer komplett ersetzen (aktuelle Liste)
//   • jedes andere Array       → komplett ersetzen
//   • Werte (auch null)        → überschreiben
//   • Listen höchstens LISTEN_MAX bzw. MAX_LISTE Einträge (der Rest wird ignoriert), Schlüssel nur
//     Zahlen oder kurze Texte, Zuordnung über eine Map – sonst legte eine präparierte Meldung mit
//     zehntausenden Einträgen den ganzen Dienst für Sekunden lahm (Endprüfung 26.11.)
//   • tiefer als MAX_TIEFE (32) verschachtelte Teile werden ignoriert
//     (Schutz vor Stapelüberlauf durch präparierte Nachrichten; echte
//     Bambu-Meldungen sind höchstens ~6 Ebenen tief)
//
//  Rein funktional: `alt` und `delta` werden nie verändert. Unveränderte
//  Teilbäume von `alt` werden im Ergebnis mitbenutzt (nicht kopiert) –
//  Aufrufer dürfen das Ergebnis deshalb nicht verändern.
// ============================================================

const LISTEN_SCHLUESSEL = {
  'print.ams.ams': 'id',
  'print.ams.ams[].tray': 'id',
  'print.lights_report': 'node',
  'print.vir_slot': 'id',
  'print.device.extruder.info': 'id',
};
const IMMER_ERSETZEN = new Set(['print.hms']);
const MAX_TIEFE = 32;
// echte Drucker: bis 4 AMS (+ AMS HT) mit je 4 Fächern, 1–2 externe Rollen, 2 Extruder, wenige Lichter und HMS
const LISTEN_MAX = {
  'print.ams.ams': 16,
  'print.ams.ams[].tray': 8,
  'print.lights_report': 16,
  'print.vir_slot': 16,
  'print.device.extruder.info': 16,
  'print.hms': 64,
};
const MAX_LISTE = 1000;
// Schlüssel eines Listeneintrags: nur Zahl oder kurzer Text (ein fremdes Objekt als id warf in String())
const schluesselVon = (e, schluessel) => {
  const v = e !== null && typeof e === 'object' && !Array.isArray(e) ? e[schluessel] : undefined;
  return (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 64) ? String(v) : null;
};

const istObjekt = (w) => w !== null && typeof w === 'object' && !Array.isArray(w);
const zuTief = (w, tiefe) => tiefe > MAX_TIEFE && w !== null && typeof w === 'object';

// Tiefe Kopie; Teile unterhalb von MAX_TIEFE werden weggelassen
function klon(w, tiefe = 0) {
  if (Array.isArray(w)) {
    const erg = [];
    for (const v of w) {
      if (erg.length >= MAX_LISTE) break;
      if (!zuTief(v, tiefe + 1)) erg.push(klon(v, tiefe + 1));
    }
    return erg;
  }
  if (istObjekt(w)) {
    const erg = {};
    for (const [k, v] of Object.entries(w)) if (k !== '__proto__' && !zuTief(v, tiefe + 1)) erg[k] = klon(v, tiefe + 1);
    return erg;
  }
  return w;
}

function mergeWert(alt, neu, pfad, tiefe) {
  if (neu === undefined) return alt;
  if (zuTief(neu, tiefe)) return alt; // zu tief verschachtelt → ignorieren
  if (Array.isArray(neu)) {
    const max = LISTEN_MAX[pfad] || MAX_LISTE;
    const liste = neu.length > max ? neu.slice(0, max) : neu;
    const schluessel = LISTEN_SCHLUESSEL[pfad];
    if (schluessel && !IMMER_ERSETZEN.has(pfad) && Array.isArray(alt)) return mergeListe(alt, liste, pfad, schluessel, tiefe, max);
    return klon(liste, tiefe);
  }
  if (istObjekt(neu)) return mergeObjekt(istObjekt(alt) ? alt : {}, neu, pfad, tiefe);
  return neu;
}

function mergeObjekt(alt, neu, pfad, tiefe) {
  const erg = { ...alt };
  for (const [k, v] of Object.entries(neu)) {
    if (k === '__proto__') continue; // JSON.parse legt „__proto__" als eigenes Feld an – nie übernehmen
    const w = mergeWert(alt[k], v, pfad ? `${pfad}.${k}` : k, tiefe + 1);
    if (w !== undefined) erg[k] = w;
  }
  return erg;
}

function mergeListe(alt, neu, pfad, schluessel, tiefe, max) {
  // Einträge ohne (brauchbaren) Schlüssel → keine sichere Zuordnung möglich, ganze Liste ersetzen
  if (!neu.every((e) => schluesselVon(e, schluessel) !== null)) return klon(neu, tiefe);
  const erg = alt.slice(0, max);
  const index = new Map(); // Schlüssel → erste Stelle in erg (wie früher findIndex)
  erg.forEach((x, i) => {
    const k = schluesselVon(x, schluessel);
    if (k !== null && !index.has(k)) index.set(k, i);
  });
  const elementPfad = `${pfad}[]`;
  for (const e of neu) {
    const k = schluesselVon(e, schluessel);
    const i = index.has(k) ? index.get(k) : -1;
    const w = mergeWert(i >= 0 ? erg[i] : undefined, e, elementPfad, tiefe + 1);
    if (w === undefined) continue;
    if (i >= 0) erg[i] = w;
    else if (erg.length < max) {
      index.set(k, erg.length);
      erg.push(w);
    }
  }
  return erg;
}

// Führt `delta` in `alt` ein und gibt einen neuen Gesamtstand zurück.
function tiefMerge(alt, delta) {
  if (!istObjekt(delta)) return istObjekt(alt) ? alt : {};
  return mergeObjekt(istObjekt(alt) ? alt : {}, delta, '', 0);
}

// Gesamtstand noch in vernünftiger Größe? (iterativ; echte Bambu-Stände: ~1–3 Tausend Teile, < 100 KB Text)
// Schutz gegen ein Gerät, das mit jeder Nachricht neue Felder schickt und so den Speicher füllt
const MAX_TEILE = 50000;
const MAX_ZEICHEN = 4 * 1024 * 1024;
function umfangOk(w, { maxTeile = MAX_TEILE, maxZeichen = MAX_ZEICHEN } = {}) {
  const stapel = [w];
  let teile = 0;
  let zeichen = 0;
  while (stapel.length) {
    const x = stapel.pop();
    teile += 1;
    if (teile > maxTeile) return false;
    if (typeof x === 'string') {
      zeichen += x.length;
    } else if (x !== null && typeof x === 'object') {
      for (const k of Object.keys(x)) {
        zeichen += k.length;
        stapel.push(x[k]);
      }
    }
    if (zeichen > maxZeichen) return false;
  }
  return true;
}

module.exports = { tiefMerge, klon, umfangOk, LISTEN_SCHLUESSEL, LISTEN_MAX, MAX_LISTE, MAX_TIEFE };
