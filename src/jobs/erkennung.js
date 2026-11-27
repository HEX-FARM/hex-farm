// ============================================================
//  Job-Erkennung – REINER Zustandsautomat (keine DB, keine Uhr, kein I/O).
//
//  erkennen(offenerJob, drucker, zustand, alterZustand, kontext) → Aktionen[]
//
//  offenerJob: Speicherobjekt des offenen Jobs dieses Druckers (oder null):
//    { id, fingerabdruck, fingerabdruck_art, datei, start, prozent_max,
//      schleifen_erkannt, zuletztGesehen, bereitSeit, letzteSchicht,
//      letzterProzent, letzteGrenze, filamentMmMax, aufwertungGesperrt,
//      abbruchCode }
//  alterZustand: vorheriger Zustand dieses Druckers (vom Manager) – nur um zu
//    erkennen, ob der Drucker ohne Lücke weiterlief (siehe „durchgehend").
//
//  Abbruch (A4): Bambu setzt print_error 0300_400C (neuere Firmware auch
//  0500_400E) beim Abbrechen nur ~2 s lang und meldet FAILED oft erst danach
//  (Code dann wieder 0). Jeder Abbruch-Code, der bei offenem Job auftaucht,
//  wird darum im Job gemerkt (abbruchCode → job.fehlercode) und entscheidet
//  beim Schließen über „abgebrochen" statt „fehlgeschlagen".
//
//  Job-Kennung (A5): task_id vor gcode_start_time (siehe fingerabdruck.js).
//  Eine gcode_start_time, die vor dem Ende des letzten Jobs liegt, stammt vom
//  vorigen Druck (Nachdruck am Display) → wird für neue Läufe ignoriert. Ebenso die
//  Startzeit des jüngsten, schon abgeschlossenen Jobs, wenn der Drucker wieder bei 0–1 %
//  druckt (nach einem früh beendeten Lauf, dessen Ende höchstens 5 min nach ihr liegt).
//  Ein durchgehend laufender Job wird nicht geteilt, nur weil sich der
//  Dateiname ändert (subtask_name kommt manchmal erst nach gcode_file).
//
//  Startfehler (P2S, 10/2026): Beim Druckstart meldet der P2S FINISH/FAILED schon
//  mit der Kennung des NEUEN Drucks. Nachgetragen wird darum nur nach einer
//  Beobachtungslücke (App-Start, Trennung, Funkstille) – siehe nachtragenPruefen.
//  Läuft ein solcher Nachtrag danach doch an, wird er wieder geöffnet und sein
//  Start neu bestimmt. Kommt der Abbruch-Code erst nach FAILED, wird der Job
//  nachträglich von „fehlgeschlagen" auf „abgebrochen" umgestuft.
//  Fehlercode = echter Grund (hms.grundWaehlen: nie Wartung, Hinweis, Pause),
//  sonst der Abbruch-Code.
//
//  Fortsetzung (A1): Nach einem Stromausfall meldet der Drucker den unterbrochenen
//  Druck (Dialog „fortsetzen?", print_error 0300_8007) beim alten Stand mit NEUER oder
//  OHNE Kennung (task_id leer/'0', keine Startzeit). Der Dateiname kann dabei von
//  subtask_name ('X') auf gcode_file ('X.3mf') wechseln – Dateinamen gelten darum ohne Pfad,
//  Endung, Groß/klein und Leerzeichen außen als gleich (gleicheDatei); Trenner und
//  Plattennummer zählen ('X_plate_1' ≠ 'X_plate_2').
//  Nach einer Lücke (oder nach „bereit") und in RUNNING/PAUSE mit gleicher Datei bleibt
//  der offene Job, wenn zwei von drei Belegen passen: Stromausfall-Code, Stand wie zuletzt
//  gesehen (± 3 %), alter Lauf konnte in der Lücke nicht fertig werden (Restzeit). Eine neue
//  Kennung übernimmt er, ohne Kennung behält er seine. Ein schon „unbekannt" geschlossener
//  Job (Drucker stand dazwischen in IDLE) wird wieder geöffnet – siehe unbekanntLaeuftWeiter.
//  Ein bewusster Neustart beginnt mit PREPARE/0 % und bleibt ein neuer Job.
//  kontext:
//    jetzt                               ms
//    bekannterFingerabdruck(fp) → bool   Job mit diesem Fingerabdruck existiert (dieser Drucker)
//    nachgetragenerJob(fp) → { id, ende } | null   nachgetragener Job (ende_quelle 'nachgetragen')
//                                        mit diesem Fingerabdruck auf diesem Drucker
//    letzterZustandLief(fp, datei)       false | { zeit, prozent, restMin } – letzter
//                                        gespeicherter Zustand (vor App-Start) zeigte diesen Job laufend
//    dateiKuerzlich(datei, seitMs) → bool  Job mit gleicher Datei (gleicheDatei) auf diesem Drucker seit seitMs
//    letztesEnde() → ms|null             spätestes Ende abgeschlossener Jobs dieses Druckers
//    letzterAbschluss                    { id, fingerabdruck, fingerabdruck_art, datei, ergebnis,
//                                          abbruchStehend, zeit } | null – abbruchStehend: Abbruch-Code,
//                                        der beim Abschluss „fehlgeschlagen" schon anstand (vom vorigen Druck)
//    letzterJob() → { id, fingerabdruck, fingerabdruck_art, datei, ergebnis, ende, prozent_max,
//                     platten_quelle, gramm_quelle, start_quelle, ende_quelle } | null
//                                        jüngster Job dieses Druckers (höchste id)
//
//  Aktionen:
//    { art:'oeffnen', job:{ fingerabdruck, fingerabdruck_art, datei, start, start_quelle,
//                           prozent_max, …Speicherfelder } }
//    { art:'aktualisieren', jobId, aenderungen:{ … } }
//    { art:'schliessen', jobId, ergebnis, ende, ende_quelle, fehlercode, prozent_max,
//                        schleifen_erkannt, filamentMm, geprueft }
//    { art:'nachtragen', job:{ fingerabdruck, fingerabdruck_art, datei, start, start_quelle,
//                              ende, ende_quelle, ergebnis, fehlercode, prozent_max, geprueft },
//                        filamentMm }
//    { art:'wiederoeffnen', jobId, start, start_quelle, abbruchAltCode }   Start gilt nur für Nachträge
//      (+ grund:'unbekannt', fingerabdruck?, fingerabdruck_art? bei unbekanntLaeuftWeiter)
//    { art:'umstufen', jobId, ergebnis:'abgebrochen', fehlercode }
//    { art:'fortsetzen', jobId, fingerabdruck?, fingerabdruck_art?, grund:'strom'|'fortschritt', prozent, geprueft }
//      (fingerabdruck nur bei neuer Kennung – ohne Kennung behält der Job seine)
// ============================================================
const { fingerabdruck, startZeitMs } = require('./fingerabdruck');
const { grundWaehlen } = require('../drucker/hms');
const { ENDUNGEN } = require('../katalog/zuordnung'); // zuordnung.js lädt nichts – kein require-Kreis

const MINUTE = 60000;
const LAUFEND = new Set(['vorbereiten', 'druckt', 'pause']);
const BEENDET = new Set(['fertig', 'fehler']);
const BEREIT_HALTEN_MS = 2 * MINUTE;         // „bereit" so lange ohne FINISH → unbekannt
const RUECKNAHME_MS = 60 * 1000;             // gleicher Job läuft wieder → Abschluss zurücknehmen
const NACHTRAG_RUECKNAHME_MS = 60 * MINUTE;  // nachgetragener Job läuft an → wieder öffnen
const ABBRUCH_NACHLAUF_MS = 60 * 1000;       // Abbruch-Code nach FAILED → „fehlgeschlagen" umstufen
const GRUND_MERKEN_MS = 10 * MINUTE;         // roter Grund aus dem Lauf zählt so lange für FAILED
const MAX_ALTER_START_MS = 7 * 24 * 60 * MINUTE;
const ZUKUNFT_TOLERANZ_MS = 5 * MINUTE;      // Uhrabweichung Drucker ↔ Server
const VERALTET_TOLERANZ_MS = 5 * MINUTE;
const SCHWACH_FENSTER_MS = 6 * 60 * MINUTE;  // schwacher Fingerabdruck: gleiche Datei in 6 h → nicht nachtragen
const SCHLEIFE_ABSTAND_MS = 5 * MINUTE;      // zwei Grenzen näher beieinander zählen einmal
const SCHLEIFE_SCHICHT_HOCH = 10;
const FORTSETZUNG_TOLERANZ = 3;              // Prozentpunkte: „gleicher Stand" nach einer Lücke
const FORTSETZUNG_MS = 12 * 60 * MINUTE;     // „unbekannt" geschlossener Job läuft so lange danach weiter
// Bambu print_error = vom Nutzer abgebrochen: 0x0300400C, neuere Firmware 0x0500400E
const ABBRUCH_CODES = ['0300400C', '0500400E'];
// Bambu print_error 0x03008007: Druck beim Stromausfall nicht beendet (Fortsetzen möglich)
const STROM_CODE = '03008007';

const zahl = (w) => {
  if (w == null || w === '') return null;
  const n = Number(w);
  return Number.isFinite(n) ? n : null;
};

// Fehlercode vereinheitlichen: '0300_400C' | 'HMS_0300_400C_…' | 50348044 → '0300400C…'
function codeNormal(code) {
  if (code == null) return '';
  if (typeof code === 'number' || /^[1-9]\d{6,}$/.test(String(code).trim())) {
    const n = Number(code);
    if (Number.isFinite(n) && n > 0 && n <= 0xffffffff) return (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
  }
  return String(code).toUpperCase().replace(/^HMS[_-]?/, '').replace(/^0X/, '').replace(/[^0-9A-F]/g, '');
}

const istAbbruchCode = (code) => {
  const n = codeNormal(code);
  return ABBRUCH_CODES.some((c) => n.startsWith(c));
};

// Abbruch-Code im Zustand (Originalschreibweise, z. B. '0300_400C') oder null
function abbruchCodeIn(zustand) {
  const f = ((zustand && zustand.fehler) || []).find((x) => x && istAbbruchCode(x.code));
  return f && f.code != null ? String(f.code) : null;
}

function istAbbruch(zustand) {
  if (String((zustand && zustand.rohStatus) || '').toLowerCase() === 'cancelled') return true;
  return abbruchCodeIn(zustand) != null;
}

// Stromausfall-Code im Zustand (nur der print_error selbst, nicht HMS-Codes, die so beginnen)
const stromCodeIn = (zustand) => ((zustand && zustand.fehler) || []).some((f) => f && codeNormal(f.code) === STROM_CODE);

// Echter Grund im Zustand (nie Wartung, Hinweis, Pause- oder Abbruch-Code) oder null
function grundIn(zustand) {
  return grundWaehlen(((zustand && zustand.fehler) || []).filter((f) => f && !istAbbruchCode(f.code)));
}
const rot = (g) => Boolean(g) && g.stufe !== 'normal';

// Fehlercode: roter Grund > im Lauf gemerkter Grund > Abbruch-Code > gelber Grund
function fehlercodeWaehlen(zustand, abbruch = null, gemerkt = null) {
  const g = grundIn(zustand);
  if (rot(g)) return String(g.code);
  return gemerkt || abbruch || (g ? String(g.code) : null);
}

function ersterFehlercode(zustand) {
  return fehlercodeWaehlen(zustand, abbruchCodeIn(zustand));
}

const ohneLuecke = (alt) => Boolean(alt && alt.online && alt.sync === true && !alt.veraltet);

// Startzeit stammt vom vorigen Druck (liegt vor dem Ende des letzten Jobs)?
function startVeraltet(zustand, letztesEnde) {
  const s = startZeitMs(zustand);
  return s != null && letztesEnde != null && s < letztesEnde - VERALTET_TOLERANZ_MS;
}

// Zustand ohne (veraltete) Startzeit
const ohneStartZeit = (zustand) => ({ ...zustand, jobKennung: { ...(zustand.jobKennung || {}), startZeit: null } });

const dateiNorm = (d) => String(d || '').trim();

// Dateiname ohne Pfad und bekannte Endungen (auch mehrfach, '.gcode.3mf'), klein, Leerzeichen außen weg;
// Umlaute in einer Schreibweise (NFC) – Dateinamen vom Mac kommen oft zerlegt (NFD)
function dateiKern(d) {
  let s = dateiNorm(d).split(/[\\/]/).pop().normalize('NFC').toLowerCase();
  for (let weiter = true; weiter;) {
    weiter = false;
    for (const e of ENDUNGEN) {
      if (s.endsWith(e)) { s = s.slice(0, -e.length); weiter = true; }
    }
  }
  return s.trim();
}

// Gleiche Datei – derselbe Druck (Fortsetzung, „unbekannt" läuft weiter, Schutz vor einem zweiten Nachtrag):
// beide nicht leer und gleich ohne Pfad, Endung, Groß/klein und Leerzeichen außen. Nach einem Stromausfall
// kann der Drucker gcode_file 'X.3mf' statt subtask_name 'X' melden. Anders als im Katalog (normalisieren)
// zählen Trenner und Plattennummer: 'Teil Z' ≠ 'Teil_Z', 'X_plate_1' ≠ 'X_plate_2' (eigener Druck).
function gleicheDatei(a, b) {
  const x = dateiKern(a);
  return x !== '' && x === dateiKern(b);
}

// Start eines neu gesehenen Jobs bestimmen
function startBestimmen(zustand, jetzt, letztesEnde = null) {
  const s = startZeitMs(zustand);
  const veraltet = s != null && letztesEnde != null && s < letztesEnde - VERALTET_TOLERANZ_MS;
  if (s != null && s <= jetzt + ZUKUNFT_TOLERANZ_MS && jetzt - s < MAX_ALTER_START_MS && !veraltet) {
    return { start: Math.min(s, jetzt), start_quelle: 'drucker' };
  }
  const p = zahl(zustand && zustand.prozent);
  const rest = zahl(zustand && zustand.restMin);
  if (p != null && p > 2 && p < 100 && rest != null && rest >= 0) {
    const gesamt = rest / (1 - p / 100);
    return { start: Math.round(jetzt - (gesamt - rest) * MINUTE), start_quelle: 'geschaetzt' };
  }
  return { start: jetzt, start_quelle: 'beobachtet' };
}

// Gehört der Zustand zum offenen Job?
//  durchgehend: der Drucker lief seit der letzten Meldung ohne Lücke weiter
//  (kein FINISH/IDLE/offline dazwischen) → ein neuer Dateiname allein teilt den Job nicht.
function gleicherJob(offen, zustand, fp, { durchgehend = false } = {}) {
  if (fp && offen.fingerabdruck === fp.wert) return true;
  const dateiGleich = dateiNorm(offen.datei) === dateiNorm(zustand && zustand.datei);
  if (!fp) return dateiGleich || durchgehend; // keine Kennung → Datei entscheidet
  // schwach → stark aufwerten; zwei verschiedene starke Kennungen = zwei Jobs
  return offen.fingerabdruck_art === 'schwach' && (dateiGleich || durchgehend);
}

// Lief der Drucker seit der vorigen Meldung ohne Unterbrechung weiter?
function durchgehendGelaufen(offen, alterZustand) {
  return Boolean(offen && offen.bereitSeit == null && alterZustand
    && alterZustand.online && alterZustand.sync === true && LAUFEND.has(alterZustand.status));
}

function prozentJetzt(zustand) {
  if (!zustand || (zustand.status !== 'druckt' && zustand.status !== 'pause')) return null;
  const p = zahl(zustand.prozent);
  return p == null ? null : Math.max(0, Math.min(100, Math.round(p)));
}

const maxWert = (...werte) => {
  const z = werte.filter((w) => w != null && Number.isFinite(w));
  return z.length ? Math.max(...z) : null;
};

function schliessenUnbekannt(offen, kontext) {
  const gesehen = offen.zuletztGesehen != null;
  const ende = Math.max(offen.start || 0, gesehen ? offen.zuletztGesehen : kontext.jetzt);
  return {
    art: 'schliessen', jobId: offen.id, ergebnis: 'unbekannt', ende,
    ende_quelle: gesehen ? 'zuletzt_gesehen' : 'geschaetzt', fehlercode: null,
    prozent_max: offen.prozent_max ?? null, schleifen_erkannt: offen.schleifen_erkannt || 0,
    filamentMm: offen.filamentMmMax ?? null, geprueft: 0,
  };
}

function ruecknahmeMoeglich(zustand, fp, kontext) {
  const la = kontext.letzterAbschluss;
  if (!la || zustand.status === 'vorbereiten') return false; // nur echtes RUNNING/PAUSE
  if (kontext.jetzt - la.zeit > RUECKNAHME_MS) return false;
  if (fp) return la.fingerabdruck === fp.wert;
  return la.fingerabdruck_art === 'schwach' && dateiNorm(la.datei) === dateiNorm(zustand.datei);
}

// Wieder öffnen; war der Abschluss ein Nachtrag, gilt der hier bestimmte Start. Ein jetzt
// anstehender Abbruch-Code stammt nicht von diesem Lauf (wie beim Öffnen: abbruchAltCode).
function wiederoeffnen(jobId, zustand, kontext, endeBisher) {
  const { start, start_quelle } = startBestimmen(zustand, kontext.jetzt, endeBisher);
  return { art: 'wiederoeffnen', jobId, start, start_quelle, abbruchAltCode: abbruchCodeIn(zustand) };
}

// Nachtrag direkt nach einer Beobachtungslücke, und jetzt druckt genau dieser Job
// (z. B. P2S: neue Kennung in FINISH während der Lücke, danach PREPARE/RUNNING)
function nachtragLaeuftAn(zustand, fp, kontext) {
  if (!fp || (zustand.status !== 'druckt' && zustand.status !== 'pause')) return null;
  const n = kontext.nachgetragenerJob(fp.wert);
  if (!n || n.ende == null || kontext.jetzt - n.ende > NACHTRAG_RUECKNAHME_MS) return null;
  return wiederoeffnen(n.id, zustand, kontext, n.ende);
}

// Stand wie zuletzt gesehen (nur RUNNING/PAUSE ab 1 %; 0 % ist der Anfang eines Neustarts)
const standGleich = (p, prozentMax) => p != null && p >= 1 && prozentMax != null
  && Math.abs(p - prozentMax) <= FORTSETZUNG_TOLERANZ;

// Offener Job läuft nach einer Lücke (oder nach „bereit") mit neuer oder ohne Kennung weiter – siehe Kopf.
// Zwei von drei Belegen; ohne Stromausfall-Code wird der Job zum Prüfen markiert. Ohne Kennung (fp null)
// trägt die Aktion keinen Fingerabdruck – der Job behält seinen.
function fortsetzungPruefen(offen, drucker, zustand, fp, kontext, alterZustand) {
  if ((fp && fp.wert === offen.fingerabdruck) || offen.fingerabdruck_art === 'schwach') return null;
  if (ohneLuecke(alterZustand) && offen.bereitSeit == null) return null; // lief lückenlos → anderer Job
  const p = prozentJetzt(zustand);
  if (p == null || p < 1) return null;
  if (!gleicheDatei(zustand.datei, offen.datei)) return null;
  if (fp && kontext.bekannterFingerabdruck(fp.wert)) return null;
  const strom = stromCodeIn(zustand);
  // PrintFlow: Stand der aktuellen Platte (prozent_max gilt für alle Platten)
  const flow = Boolean(drucker && drucker.printflow) && offen.letzterProzent != null;
  const stand = standGleich(p, flow ? offen.letzterProzent : offen.prozent_max);
  const seit = offen.zuletztGesehen ?? offen.start;
  const nichtFertig = offen.letzteRestMin != null && seit != null && kontext.jetzt - seit < offen.letzteRestMin * MINUTE;
  if ([strom, stand, nichtFertig].filter(Boolean).length < 2) return null;
  const kennung = fp ? { fingerabdruck: fp.wert, fingerabdruck_art: fp.art } : {};
  return {
    art: 'fortsetzen', jobId: offen.id, ...kennung,
    grund: strom ? 'strom' : 'fortschritt', prozent: p, geprueft: strom ? 1 : 0,
  };
}

// „unbekannt" geschlossener Job läuft weiter (Drucker stand nach dem Stromausfall in IDLE):
// jüngster Job dieses Druckers, nicht von Hand korrigiert, höchstens 12 h nach „zuletzt gesehen".
// Gleiche task_id bzw. Moonraker-Job genügt; sonst gleiche Datei (gleicheDatei) und zwei von drei
// Belegen: gleiche Kennung (Startzeit), Stromausfall-Code, gleicher Stand – ohne Kennung also Code
// UND Stand. Mit der Original-Kennung prüfen – die Startzeit gilt nach dem Abschluss schon als „veraltet".
// Gleiche Startzeit ohne Code: ein Nachdruck am Display meldet sie auch und beginnt bei 0–1 % – „gleicher
// Stand" zählt dann erst, wenn der Job über den Anfangsbereich (> 4 %) gekommen war.
function unbekanntLaeuftWeiter(zustand, fp, kontext) {
  if (zustand.status !== 'druckt' && zustand.status !== 'pause') return null;
  const j = kontext.letzterJob();
  if (!j || j.ergebnis !== 'unbekannt' || j.ende == null) return null;
  // Platten, Gramm oder Zeiten von Hand korrigiert → Korrektur bleibt (nie automatisch wieder öffnen)
  if ([j.platten_quelle, j.gramm_quelle, j.start_quelle, j.ende_quelle].includes('manuell')) return null;
  if (kontext.jetzt - j.ende > FORTSETZUNG_MS) return null;
  const gleicheKennung = Boolean(fp) && fp.wert === j.fingerabdruck;
  if (!gleicheKennung || fp.quelle === 'start') {
    if (!gleicheDatei(zustand.datei, j.datei)) return null;
    if (fp && !gleicheKennung && kontext.bekannterFingerabdruck(fp.wert)) return null;
    const strom = stromCodeIn(zustand);
    const stand = standGleich(prozentJetzt(zustand), j.prozent_max)
      && (strom || !gleicheKennung || j.prozent_max > FORTSETZUNG_TOLERANZ + 1);
    const belege = [gleicheKennung, strom, stand];
    if (belege.filter(Boolean).length < 2) return null;
  }
  const kennung = fp && !gleicheKennung ? { fingerabdruck: fp.wert, fingerabdruck_art: fp.art } : {};
  return { ...wiederoeffnen(j.id, zustand, kontext, j.ende), grund: 'unbekannt', ...kennung };
}

// ---- laufend (vorbereiten / druckt / pause) ----

function aktualisierung(offen, drucker, zustand, fp, kontext) {
  const jetzt = kontext.jetzt;
  const a = { zuletztGesehen: jetzt };
  if (offen.bereitSeit != null) a.bereitSeit = null;
  // Abbruch-Code nur ~2 s sichtbar → sofort merken. Ein Code, der schon beim
  // Öffnen des Jobs anstand (vom vorigen, abgebrochenen Druck), zählt nicht –
  // erst wenn er einmal zurückgesetzt war oder ein anderer Code erscheint.
  const abbruch = abbruchCodeIn(zustand);
  if (!abbruch && offen.abbruchAltCode) a.abbruchAltCode = null;
  else if (abbruch && !offen.abbruchCode && abbruch !== offen.abbruchAltCode) a.abbruchCode = abbruch;
  // Dateiname kam nach (subtask_name nach gcode_file) → übernehmen
  const datei = dateiNorm(zustand.datei);
  if (datei && datei !== dateiNorm(offen.datei)) a.datei = datei;
  const p = prozentJetzt(zustand);
  if (p != null && (offen.prozent_max == null || p > offen.prozent_max)) a.prozent_max = p;
  // Restzeit (nur im Speicher) – für die Fortsetzung nach einer Lücke
  const rest = p == null ? null : zahl(zustand.restMin);
  if (rest != null) a.letzteRestMin = rest;
  // roter Grund im Lauf (z. B. „Fremdkörper" in der Pause) – zählt, falls FAILED ohne Grund folgt
  const g = zustand.status === 'vorbereiten' ? null : grundIn(zustand);
  if (rot(g)) a.letzterGrund = { code: String(g.code), zeit: jetzt };
  const mm = zahl(zustand.filamentMm);
  if (mm != null && (offen.filamentMmMax == null || mm > offen.filamentMmMax)) a.filamentMmMax = mm;

  // PrintFlow: Grenzen zwischen Platten innerhalb eines RUNNING zählen (nur Hinweis)
  if (drucker && drucker.printflow && zustand.status === 'druckt') {
    const s = zahl(zustand.schicht);
    const pr = zahl(zustand.prozent);
    const schichtFaellt = s != null && offen.letzteSchicht != null && offen.letzteSchicht >= SCHLEIFE_SCHICHT_HOCH && s <= 2;
    const prozentFaellt = pr != null && offen.letzterProzent != null && offen.letzterProzent >= 90 && pr <= 10;
    if ((schichtFaellt || prozentFaellt)
      && (offen.letzteGrenze == null || jetzt - offen.letzteGrenze >= SCHLEIFE_ABSTAND_MS)) {
      a.schleifen_erkannt = (offen.schleifen_erkannt || 0) + 1;
      a.letzteGrenze = jetzt;
    }
    if (s != null) a.letzteSchicht = s;
    if (pr != null) a.letzterProzent = pr;
  }

  // schwacher Fingerabdruck → starker, sobald der Drucker eine Kennung liefert
  if (fp && fp.wert !== offen.fingerabdruck && offen.fingerabdruck_art === 'schwach' && !offen.aufwertungGesperrt) {
    a.fingerabdruck = fp.wert;
    a.fingerabdruck_art = fp.art;
  }
  return { art: 'aktualisieren', jobId: offen.id, aenderungen: a };
}

function neuBeginnen(drucker, zustand, fp, kontext, { nachSchliessen = false } = {}) {
  const jetzt = kontext.jetzt;
  const la = kontext.letzterAbschluss;
  if (ruecknahmeMoeglich(zustand, fp, kontext)) return [wiederoeffnen(la.id, zustand, kontext, la.zeit)];
  const nachtrag = nachtragLaeuftAn(zustand, fp, kontext);
  if (nachtrag) return [nachtrag];
  // bekannter Job (z. B. veraltete Kennung während PREPARE) → nicht doppelt öffnen
  if (fp && kontext.bekannterFingerabdruck(fp.wert)) return [];
  const letztesEnde = nachSchliessen ? null : kontext.letztesEnde();
  const s = startZeitMs(zustand);
  if (zustand.status === 'vorbereiten' && s != null && letztesEnde != null && s < letztesEnde - VERALTET_TOLERANZ_MS) {
    return []; // Startzeit stammt noch vom vorigen Job → auf frische Kennung warten
  }
  const { start, start_quelle } = startBestimmen(zustand, jetzt, letztesEnde);
  const id = fp || fingerabdruck(drucker, zustand, Math.floor(start / MINUTE));
  if (!fp && kontext.bekannterFingerabdruck(id.wert)) return [];
  const druckt = zustand.status === 'druckt';
  const prozent = prozentJetzt(zustand);
  return [{
    art: 'oeffnen',
    job: {
      fingerabdruck: id.wert,
      fingerabdruck_art: id.art,
      datei: dateiNorm(zustand.datei) || null,
      start,
      start_quelle,
      prozent_max: prozent,
      schleifen_erkannt: 0,
      zuletztGesehen: jetzt,
      bereitSeit: null,
      letzteSchicht: druckt ? zahl(zustand.schicht) : null,
      letzterProzent: druckt ? zahl(zustand.prozent) : null,
      letzteGrenze: null,
      filamentMmMax: zahl(zustand.filamentMm),
      letzteRestMin: prozent == null ? null : zahl(zustand.restMin),
      abbruchCode: null, // nie beim Öffnen übernehmen (kann vom vorigen Druck stammen)
      abbruchAltCode: abbruchCodeIn(zustand),
    },
  }];
}

// Startzeit des jüngsten, schon abgeschlossenen Jobs (nicht nachgetragen), und der Drucker druckt wieder bei 0–1 %:
// Nachdruck am Display nach einem früh beendeten Lauf – startVeraltet greift dann nicht (Ende ≤ 5 min nach der
// Startzeit). Rücknahme und „unbekannt" läuft weiter sind vorher geprüft; ein stehender alter Lauf (z. B. 96 %)
// bleibt bekannt, ein Nachtrag läuft über nachtragLaeuftAn wieder an.
function alterLaufVonVorn(zustand, fp, kontext) {
  const p = prozentJetzt(zustand);
  if (p == null || p > 1) return false;
  const j = kontext.letzterJob();
  return Boolean(j && j.fingerabdruck === fp.wert && j.ergebnis !== 'laeuft' && j.ende_quelle !== 'nachgetragen');
}

function laufend(offen, drucker, zustand, fp, kontext, alterZustand) {
  // Rücknahme (gleicher Job läuft kurz nach dem Abschluss wieder) mit der Original-Kennung prüfen
  if (!offen && ruecknahmeMoeglich(zustand, fp, kontext)) {
    return [wiederoeffnen(kontext.letzterAbschluss.id, zustand, kontext, kontext.letzterAbschluss.zeit)];
  }
  const weiter = offen ? null : unbekanntLaeuftWeiter(zustand, fp, kontext);
  if (weiter) return [weiter];
  // Startzeit vom vorigen Druck (Nachdruck am Display: vor dem letzten Ende oder die des eben beendeten Laufs,
  // siehe alterLaufVonVorn) → nicht als Kennung benutzen.
  // In PREPARE bleibt sie stehen: neuBeginnen wartet dann auf RUNNING bzw. eine frische Zeit.
  let z = zustand;
  let f = fp;
  if (zustand.status !== 'vorbereiten' && f && f.quelle === 'start' && (!offen || offen.fingerabdruck !== f.wert)
    && (startVeraltet(zustand, kontext.letztesEnde()) || (!offen && alterLaufVonVorn(zustand, f, kontext)))) {
    z = ohneStartZeit(zustand);
    f = fingerabdruck(drucker, z);
  }
  if (!offen) return neuBeginnen(drucker, z, f, kontext);
  const durchgehend = durchgehendGelaufen(offen, alterZustand);
  if (gleicherJob(offen, z, f, { durchgehend })) return [aktualisierung(offen, drucker, z, f, kontext)];
  // gleicher Druck nach einer Lücke (Stromausfall) mit neuer oder ohne Kennung → Job behalten (neue Kennung übernehmen)
  const fortsetzung = fortsetzungPruefen(offen, drucker, z, f, kontext, alterZustand);
  if (fortsetzung) return [fortsetzung, aktualisierung(offen, drucker, z, f, kontext)];
  // anderer Job läuft → alten als „unbekannt" schließen, neuen öffnen
  return [schliessenUnbekannt(offen, kontext), ...neuBeginnen(drucker, z, f, kontext, { nachSchliessen: true })];
}

// ---- beendet (fertig / fehler) ----

// Abbruch-Code, der JETZT ansteht und nicht schon beim Öffnen des Jobs da war
function neuerAbbruchCode(zustand, offen) {
  const c = abbruchCodeIn(zustand);
  return c && !(offen && offen.abbruchAltCode === c) ? c : null;
}

function ergebnisAus(zustand, offen = null) {
  if (zustand.status === 'fertig') return 'fertig';
  return neuerAbbruchCode(zustand, offen) || (offen && offen.abbruchCode) ? 'abgebrochen' : 'fehlgeschlagen';
}

// Fehlercode beim Schließen: echter Grund (jetzt oder ≤ 10 min vorher im Lauf), sonst Abbruch-Code
function fehlercodeAus(zustand, offen = null, jetzt = null) {
  const lg = offen && offen.letzterGrund;
  const gemerkt = lg && jetzt != null && jetzt - lg.zeit <= GRUND_MERKEN_MS ? lg.code : null;
  return fehlercodeWaehlen(zustand, neuerAbbruchCode(zustand, offen) || (offen && offen.abbruchCode) || null, gemerkt);
}

// Abbruch-Code erst NACH FAILED (Bambu: 3–21 s später) → der Job war ein Abbruch
function spaeterAbbruch(zustand, fp, kontext) {
  const la = kontext.letzterAbschluss;
  if (!la || la.ergebnis !== 'fehlgeschlagen' || zustand.status !== 'fehler') return null;
  if (kontext.jetzt - la.zeit > ABBRUCH_NACHLAUF_MS) return null;
  const code = abbruchCodeIn(zustand);
  // stand der Code schon beim Abschluss an, ist er vom vorigen Druck übrig – kein neuer Abbruch
  if (!code || (la.abbruchStehend && codeNormal(la.abbruchStehend) === codeNormal(code))) return null;
  const gleich = fp ? la.fingerabdruck === fp.wert : dateiNorm(la.datei) === dateiNorm(zustand.datei);
  return gleich ? { art: 'umstufen', jobId: la.id, ergebnis: 'abgebrochen', fehlercode: code } : null;
}

function nachtragenPruefen(drucker, zustand, fp, kontext, alterZustand = null) {
  const jetzt = kontext.jetzt;
  // Ganz verpasst werden kann ein Druck nur während einer Beobachtungslücke (App-Start, Trennung,
  // Funkstille). Lief die Sitzung lückenlos, ist FINISH/FAILED mit unbekannter Kennung der Start
  // des nächsten Drucks (der P2S meldet die neue Kennung vor PREPARE) → nichts nachtragen.
  if (ohneLuecke(alterZustand)) return [];
  if (fp && kontext.bekannterFingerabdruck(fp.wert)) return []; // z. B. Neustart nach FINISH
  if (!fp) {
    if (!zustand.datei) return [];
    // dieses stehende Ende wurde schon erfasst (Drucker steht seitdem in FINISH)
    if (typeof kontext.endeBehandelt === 'function' && kontext.endeBehandelt(zustand.datei)) return [];
    if (kontext.dateiKuerzlich(zustand.datei, jetzt - SCHWACH_FENSTER_MS)) return [];
  }
  // Startzeit liegt vor dem Ende des letzten bekannten Jobs → derselbe, schon erfasste Lauf
  const s = startZeitMs(zustand);
  const letztesEnde = kontext.letztesEnde();
  if (s != null && letztesEnde != null && s < letztesEnde - VERALTET_TOLERANZ_MS) return [];

  const ergebnis = ergebnisAus(zustand);
  const pZustand = zahl(zustand.prozent);
  const prozent_max = ergebnis === 'fertig' ? 100 : (pZustand == null ? null : Math.max(0, Math.min(100, Math.round(pZustand))));
  const lief = kontext.letzterZustandLief(fp ? fp.wert : null, zustand.datei || null);
  let start;
  let start_quelle;
  let ende;
  let ende_quelle;
  let geprueft;
  if (lief) {
    // vor dem App-Neustart lief genau dieser Job → Ende aus letzter Restzeit schätzen
    const basis = { ...zustand, prozent: lief.prozent, restMin: lief.restMin };
    ({ start, start_quelle } = startBestimmen(basis, lief.zeit, letztesEnde));
    if (start_quelle === 'beobachtet') start_quelle = 'geschaetzt';
    const rest = zahl(lief.restMin);
    ende = rest != null ? Math.max(lief.zeit, Math.min(jetzt, lief.zeit + rest * MINUTE)) : lief.zeit;
    ende_quelle = 'geschaetzt';
    geprueft = 1;
  } else {
    // nie gesehen (App war während des ganzen Drucks aus)
    const st = startBestimmen({ jobKennung: zustand.jobKennung }, jetzt, letztesEnde);
    start = st.start_quelle === 'drucker' ? st.start : null;
    start_quelle = st.start_quelle === 'drucker' ? 'drucker' : 'nachgetragen';
    ende = jetzt;
    ende_quelle = 'nachgetragen';
    geprueft = 0;
  }
  const id = fp || fingerabdruck(drucker, zustand, Math.floor((start ?? jetzt) / MINUTE));
  if (!fp && kontext.bekannterFingerabdruck(id.wert)) return [];
  return [{
    art: 'nachtragen',
    job: {
      fingerabdruck: id.wert, fingerabdruck_art: id.art, datei: zustand.datei || null,
      start, start_quelle, ende, ende_quelle, ergebnis,
      fehlercode: ergebnis === 'fertig' ? null : ersterFehlercode(zustand),
      prozent_max, geprueft,
    },
    filamentMm: zahl(zustand.filamentMm),
  }];
}

function beendet(offen, drucker, zustand, fp, kontext, alterZustand) {
  // FINISH/FAILED direkt nach durchgehendem Lauf gehört zum offenen Job, auch wenn
  // sich der Dateiname in derselben Meldung noch ändert
  const durchgehend = durchgehendGelaufen(offen, alterZustand);
  if (offen && gleicherJob(offen, zustand, fp, { durchgehend })) {
    const ergebnis = ergebnisAus(zustand, offen);
    const pZ = zahl(zustand.prozent);
    const prozent_max = ergebnis === 'fertig'
      ? 100
      : maxWert(offen.prozent_max, pZ == null ? null : Math.max(0, Math.min(100, Math.round(pZ))));
    return [{
      art: 'schliessen', jobId: offen.id, ergebnis, ende: Math.max(offen.start || 0, kontext.jetzt),
      ende_quelle: 'beobachtet', fehlercode: ergebnis === 'fertig' ? null : fehlercodeAus(zustand, offen, kontext.jetzt),
      prozent_max, schleifen_erkannt: offen.schleifen_erkannt || 0,
      filamentMm: maxWert(offen.filamentMmMax, zahl(zustand.filamentMm)), geprueft: 1,
    }];
  }
  if (!offen) {
    const umstufen = spaeterAbbruch(zustand, fp, kontext);
    if (umstufen) return [umstufen];
  }
  const aktionen = offen ? [schliessenUnbekannt(offen, kontext)] : [];
  return aktionen.concat(nachtragenPruefen(drucker, zustand, fp, kontext, alterZustand));
}

// ---- bereit ----

function leerlauf(offen, zustand, fp, kontext) {
  if (!offen) return [];
  // Moonraker meldet einen Abbruch als standby/„cancelled" (Creality: state 4) → sofort abgebrochen;
  // Bambu: Abbruch-Code war während des Laufs zu sehen, danach direkt IDLE
  const moonrakerAbbruch = String(zustand.rohStatus || '').toLowerCase() === 'cancelled' && gleicherJob(offen, zustand, fp);
  if (moonrakerAbbruch || offen.abbruchCode) {
    return [{
      art: 'schliessen', jobId: offen.id, ergebnis: 'abgebrochen', ende: Math.max(offen.start || 0, kontext.jetzt),
      ende_quelle: 'beobachtet', fehlercode: offen.abbruchCode || null, prozent_max: offen.prozent_max ?? null,
      schleifen_erkannt: offen.schleifen_erkannt || 0,
      filamentMm: maxWert(offen.filamentMmMax, zahl(zustand.filamentMm)), geprueft: 1,
    }];
  }
  if (offen.bereitSeit == null) {
    return [{ art: 'aktualisieren', jobId: offen.id, aenderungen: { bereitSeit: kontext.jetzt } }];
  }
  if (kontext.jetzt - offen.bereitSeit >= BEREIT_HALTEN_MS) {
    const a = schliessenUnbekannt({ ...offen, zuletztGesehen: offen.zuletztGesehen ?? offen.bereitSeit }, kontext);
    return [a];
  }
  return [];
}

const KONTEXT_VORGABE = {
  bekannterFingerabdruck: () => false,
  nachgetragenerJob: () => null,
  letzterZustandLief: () => false,
  dateiKuerzlich: () => false,
  letztesEnde: () => null,
  letzterAbschluss: null,
  letzterJob: () => null,
};

function erkennen(offenerJob, drucker, zustand, alterZustand, kontext = {}) {
  // Entscheidungen hängen am vollständigen aktuellen Stand; alterZustand dient nur
  // der Frage „lief der Drucker ohne Lücke weiter?"
  if (!zustand || !zustand.online || zustand.sync !== true) return []; // offline schließt nie
  const k = { ...KONTEXT_VORGABE, ...kontext };
  if (!Number.isFinite(k.jetzt)) k.jetzt = Number(zustand.zeit) || 0;
  const fp = fingerabdruck(drucker, zustand);
  if (LAUFEND.has(zustand.status)) return laufend(offenerJob, drucker, zustand, fp, k, alterZustand);
  if (BEENDET.has(zustand.status)) return beendet(offenerJob, drucker, zustand, fp, k, alterZustand);
  if (zustand.status === 'bereit') return leerlauf(offenerJob, zustand, fp, k);
  return []; // unbekannt / manuell / offline
}

module.exports = {
  erkennen, istAbbruch, istAbbruchCode, abbruchCodeIn, codeNormal, startBestimmen, gleicherJob, gleicheDatei, startVeraltet,
  ABBRUCH_CODES, LAUFEND, BEENDET, BEREIT_HALTEN_MS, RUECKNAHME_MS, SCHWACH_FENSTER_MS, SCHLEIFE_ABSTAND_MS,
  NACHTRAG_RUECKNAHME_MS, ABBRUCH_NACHLAUF_MS, GRUND_MERKEN_MS, FORTSETZUNG_TOLERANZ, FORTSETZUNG_MS, STROM_CODE,
};
