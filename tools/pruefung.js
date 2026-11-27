// ============================================================
//  Prüfung der Betriebsdaten – öffnet die Datenbank NUR LESEND.
//  Protokoll, Prüfungen (u. a. Startfehler-Muster, Fehlergründe, Nachträge),
//  Statistik (dieselbe Rechnung wie die Seite), Lager, Filament, Katalog, Ereignisse.
//  Liest keine .env, schreibt nichts, spricht keinen Drucker und keinen Dienst an.
//
//  Aufruf (Pi):  cd ~/hex-farm && node tools/pruefung.js [--tage 14 | --seit TT.MM.JJJJ] [--db <datei>]
//  --seit: alle Prüfungen nur mit Jobs, die danach beginnen oder enden (z. B. ab einem Update);
//          TT.MM.JJJJ / JJJJ-MM-TT = Mitternacht, JJJJ-MM-TTTHH:MM = Uhrzeit (Zeitzone TZ), mit Z/±HH:MM absolut
//  Vom Mac:      ssh <pi> 'cd ~/hex-farm && node tools/pruefung.js'
//  Ohne --db:    ~/hex-farm-daten/hexfarm.db, sonst ./data/hexfarm.db
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const WURZEL = path.join(__dirname, '..');
const TZ = process.env.TZ || 'Europe/Berlin';
const HILFE = 'Aufruf: node tools/pruefung.js [--tage <1–365> | --seit <TT.MM.JJJJ | JJJJ-MM-TT[THH:MM]>] [--db <hexfarm.db>]';
const TAG = 86400000;

// Versatz der Zeitzone TZ zum Zeitpunkt ms (Wandzeit − UTC) – wie tzVersatz in src/web/seiten/protokoll.js
function tzVersatz(ms) {
  const t = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return Date.UTC(Number(t.year), Number(t.month) - 1, Number(t.day), Number(t.hour) % 24, Number(t.minute), Number(t.second)) - Math.floor(ms / 1000) * 1000;
}

// --seit: 'TT.MM.JJJJ' | 'JJJJ-MM-TT' (Mitternacht in TZ) | 'JJJJ-MM-TTTHH:MM[:SS]' (Wandzeit in TZ) | dazu 'Z' / '±HH:MM' → ms oder null.
// Kein Date.parse: das macht aus dem 30.02. still den 02.03. Zeitumstellung wie lokalZuMs: die doppelte Stunde
// gilt als die spätere (Winterzeit), die fehlende 02:xx wird zu 03:xx
function seitLesen(text) {
  const s = String(text ?? '').trim();
  const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  const iso = de ? null : /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/.exec(s);
  if (!de && !iso) return null;
  const [j, mo, t] = de ? [de[3], de[2], de[1]].map(Number) : [iso[1], iso[2], iso[3]].map(Number);
  const [h, mi, se] = iso ? [iso[4], iso[5], iso[6]].map((x) => Number(x || 0)) : [0, 0, 0];
  const wand = Date.UTC(j, mo - 1, t, h, mi, se);
  const d = new Date(wand);
  if (d.getUTCFullYear() !== j || d.getUTCMonth() !== mo - 1 || d.getUTCDate() !== t || d.getUTCHours() !== h || d.getUTCMinutes() !== mi) return null;
  const zone = iso && iso[7];
  if (zone === 'Z') return wand;
  if (zone) return wand - (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6))) * 60000;
  return wand - tzVersatz(wand - tzVersatz(wand));
}

function argumente(liste) {
  const a = { tage: 14, db: null, seit: null };
  let seitText;
  let mitTage = false;
  for (let i = 0; i < liste.length; i += 1) {
    if (liste[i] === '--tage') { a.tage = Number(liste[++i]); mitTage = true; }
    else if (liste[i] === '--seit') seitText = liste[++i] ?? '';
    else if (liste[i] === '--db') a.db = liste[++i];
    else if (liste[i] === '--hilfe' || liste[i] === '-h') a.hilfe = true;
    else throw new Error(`Unbekannte Option: ${liste[i]}`);
  }
  if (!Number.isInteger(a.tage) || a.tage < 1 || a.tage > 365) throw new Error('--tage braucht eine Zahl von 1 bis 365');
  if (seitText !== undefined) {
    if (mitTage) throw new Error('--tage und --seit nicht zusammen angeben');
    a.seit = seitLesen(seitText);
    if (a.seit == null) throw new Error('--seit braucht ein Datum: TT.MM.JJJJ, JJJJ-MM-TT oder JJJJ-MM-TTTHH:MM');
    if (a.seit > Date.now()) throw new Error('--seit liegt in der Zukunft');
    if (Date.now() - a.seit > 365 * TAG) throw new Error('--seit höchstens 365 Tage zurück');
  }
  return a;
}

let opt;
try {
  opt = argumente(process.argv.slice(2));
} catch (e) {
  console.error(`${e.message}\n${HILFE}`);
  process.exit(2);
}
if (opt.hilfe) {
  console.log(HILFE);
  process.exit(0);
}

// config.js würde die .env laden – für die Statistik reicht die Zeitzone
try {
  const cfgPfad = fs.realpathSync(path.join(WURZEL, 'src', 'config.js'));
  require.cache[cfgPfad] = { id: cfgPfad, filename: cfgPfad, loaded: true, exports: { ZEITZONE: TZ }, children: [], paths: [] };
} catch (e) { /* ohne App-Code: Statistik-Teil entfällt */ }
const hms = require(path.join(WURZEL, 'src', 'drucker', 'hms'));
// Spur der Erkennung: Arten und Gründe vom Schreiber selbst (lädt weder config noch .env, öffnet keine Datenbank)
const { SPUREN } = require(path.join(WURZEL, 'src', 'jobs', 'protokoll'));

const kandidaten = opt.db ? [path.resolve(opt.db)] : [path.join(os.homedir(), 'hex-farm-daten', 'hexfarm.db'), path.join(WURZEL, 'data', 'hexfarm.db')];
const datei = kandidaten.find((f) => fs.existsSync(f));
if (!datei) {
  console.error(`Keine Datenbank gefunden. Gesucht: ${kandidaten.join(' | ')}`);
  process.exit(1);
}
const db = new Database(datei, { readonly: true, fileMustExist: true });
const TAGE = opt.tage;
const jetzt = Date.now();
const seit = opt.seit ?? jetzt - TAGE * TAG;
const H = 3600000;
let version = '?';
try { version = JSON.parse(fs.readFileSync(path.join(WURZEL, 'package.json'), 'utf8')).version; } catch (e) { /* ohne package.json */ }

const fmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const zeit = (ms) => (ms ? fmt.format(new Date(ms)).replace(',', '') : '–');
const min = (a, b) => (a && b ? Math.round((b - a) / 60000) : null);
const dauer = (m) => (m == null ? '–' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`);
const kurz = (s, n) => { const t = String(s ?? '–').replace(/\s+/g, ' '); return t.length > n ? `${t.slice(0, n - 1)}…` : t.padEnd(n); };
const g1 = (x) => (x == null ? '–' : (Math.round(x * 10) / 10).toLocaleString('de-DE'));
const abschnitt = (t) => console.log(`\n==== ${t} ====`);
const ZEITRAUM = opt.seit != null ? `ab ${zeit(seit)}` : `letzte ${TAGE} Tage`;
let auffaellig = 0;
function pruefung(titel, liste, zeile, max = 12) {
  if (!liste.length) { console.log(`  ok  ${titel}`); return; }
  auffaellig += 1;
  console.log(`  !!  ${titel}: ${liste.length}`);
  for (const x of liste.slice(0, max)) console.log(`        ${zeile(x)}`);
  if (liste.length > max) console.log(`        … und ${liste.length - max} weitere`);
}

console.log(`HEX-FARM-Prüfung · Version ${version} · DB ${datei} · Schema ${db.pragma('user_version', { simple: true })} · Zeitraum ${opt.seit != null ? `ab ${zeit(seit)}` : `${TAGE} Tage`} · Stand ${zeit(jetzt)}`);

// ---------- Drucker ----------
abschnitt('Drucker');
const drucker = db.prepare('SELECT * FROM drucker ORDER BY sortierung, id').all();
const dName = Object.fromEntries(drucker.map((d) => [d.id, d.name]));
const dModell = Object.fromEntries(drucker.map((d) => [d.id, d.modell]));
const zustand = Object.fromEntries(db.prepare('SELECT drucker_id, norm_json, zeit FROM zustand_letzt').all().map((z) => {
  let s = {};
  try { s = JSON.parse(z.norm_json || '{}'); } catch (e) { /* leer */ }
  return [z.drucker_id, { status: s.status, online: s.online, zeit: z.zeit }];
}));
const offen = db.prepare('SELECT drucker_id, status, von FROM status_intervall WHERE bis IS NULL').all();
for (const d of drucker) {
  const z = zustand[d.id] || {};
  const o = offen.filter((x) => x.drucker_id === d.id);
  console.log(`  ${kurz(d.id, 10)} ${kurz(d.name, 16)} ${kurz(d.modell, 9)} ${kurz(d.adapter, 9)} ${d.aktiv ? 'aktiv' : 'AUS  '}  Zustand ${kurz(z.status, 11)} ${z.online === false ? 'offline' : '       '} zuletzt ${zeit(z.zeit)}  Intervall ${o.map((x) => `${x.status} seit ${zeit(x.von)}`).join(', ') || '–'}`);
}

// ---------- Protokoll ----------
abschnitt(`Protokoll (${ZEITRAUM}, laufende zuerst, dann neueste)`);
const jobs = db.prepare(`SELECT j.*, f.name AS ddname, f.platten AS dd_platten, f.modelle AS dd_modelle
  FROM job j LEFT JOIN druckdatei f ON f.id = j.druckdatei_id
  WHERE COALESCE(j.ende, 0) >= @seit OR COALESCE(j.start, 0) >= @seit OR j.ergebnis = 'laeuft'
  ORDER BY (j.ergebnis = 'laeuft') DESC, COALESCE(j.start, j.ende) DESC, j.id DESC`).all({ seit });
const zaehl = {};
for (const j of jobs) zaehl[j.ergebnis] = (zaehl[j.ergebnis] || 0) + 1;
console.log(`  Drucke: ${jobs.length} · ${Object.entries(zaehl).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
console.log(`  ${kurz('#', 5)} ${kurz('Start', 12)} ${kurz('Drucker', 16)} ${kurz('Datei', 32)} ${kurz('Ergebnis', 19)} ${kurz('Dauer', 9)} ${kurz('Druckdatei', 24)} ${kurz('Pl', 3)} ${kurz('Gramm', 9)} Quelle`);
for (const j of jobs.slice(0, 90)) {
  const erg = j.ergebnis + (j.ergebnis !== 'fertig' && j.prozent_max != null ? ` ${j.prozent_max}%` : '');
  console.log(`  ${kurz(j.id, 5)} ${kurz(zeit(j.start), 12)} ${kurz(dName[j.drucker_id] || j.drucker_id, 16)} ${kurz(j.datei, 32)} ${kurz(erg, 19)} ${kurz(dauer(min(j.start, j.ende)), 9)} ${kurz(j.ddname || '— keine', 24)} ${kurz(j.platten_ist ?? '–', 3)} ${kurz(g1(j.gramm_ist) + (j.gramm_quelle ? ` ${j.gramm_quelle[0]}` : ''), 9)} ${j.start_quelle || '–'}/${j.ende_quelle || '–'}${j.geprueft ? '' : ' ?BESTÄTIGEN'}${j.fehlercode ? ` · Code ${j.fehlercode}` : ''}${j.notiz ? ` · ${kurz(j.notiz, 30).trim()}` : ''}`);
}
if (jobs.length > 90) console.log(`  … ${jobs.length - 90} ältere nicht gezeigt`);

// ---------- Prüfungen ----------
abschnitt('Prüfungen');
const fertige = jobs.filter((j) => j.ergebnis === 'fertig');
const LAUFEND = ['vorbereiten', 'druckt', 'pause'];
pruefung('Laufende Jobs, deren Drucker nicht druckt oder die älter als 30 h sind',
  jobs.filter((j) => j.ergebnis === 'laeuft' && (!LAUFEND.includes((zustand[j.drucker_id] || {}).status) || (j.start && jetzt - j.start > 30 * H))),
  (j) => `#${j.id} ${dName[j.drucker_id]} ${j.datei} seit ${zeit(j.start)} · Zustand ${(zustand[j.drucker_id] || {}).status}`);
const mitJob = new Set(jobs.filter((j) => j.ergebnis === 'laeuft').map((j) => j.drucker_id));
pruefung('Drucker druckt, aber ohne laufenden Job (Druck wird nicht erfasst)',
  offen.filter((x) => LAUFEND.includes(x.status) && !mitJob.has(x.drucker_id)),
  (x) => `${dName[x.drucker_id] || x.drucker_id}: ${x.status} seit ${zeit(x.von)}`);
pruefung('Ende vor Start', jobs.filter((j) => j.start && j.ende && j.ende < j.start), (j) => `#${j.id} ${dName[j.drucker_id]} ${zeit(j.start)} → ${zeit(j.ende)}`);
pruefung('Druckdauer über 48 h', jobs.filter((j) => min(j.start, j.ende) > 48 * 60), (j) => `#${j.id} ${dName[j.drucker_id]} ${j.datei} ${dauer(min(j.start, j.ende))}`);
pruefung('„fertig" in unter 3 min (gemessene Zeiten)', fertige.filter((j) => ['drucker', 'beobachtet'].includes(j.start_quelle) && min(j.start, j.ende) != null && min(j.start, j.ende) < 3),
  (j) => `#${j.id} ${dName[j.drucker_id]} ${j.datei} ${dauer(min(j.start, j.ende))}`);
// je Drucker nach Start: gegen das bisher späteste Ende (nicht nur den Vorgänger) – so fällt auch ein Druck
// auf, der ganz in einem langen liegt; laufende Jobs zählen bis jetzt. Alle Paare, Anzahl je Drucker im Titel
const endeOderJetzt = (j) => j.ende ?? jetzt;
const bis = (j) => (j.ende ? zeit(j.ende) : 'läuft');
const ueber = [];
const nachDrucker = {};
for (const j of jobs.filter((x) => x.start && (x.ende || x.ergebnis === 'laeuft'))) (nachDrucker[j.drucker_id] = nachDrucker[j.drucker_id] || []).push(j);
for (const liste of drucker.map((d) => nachDrucker[d.id]).filter(Boolean)) { // Reihenfolge wie im Abschnitt Drucker
  liste.sort((a, b) => a.start - b.start || a.id - b.id);
  let spaetestes = liste[0];
  for (const j of liste.slice(1)) {
    if (j.start < endeOderJetzt(spaetestes) - 60000) ueber.push([spaetestes, j]);
    if (endeOderJetzt(j) > endeOderJetzt(spaetestes)) spaetestes = j;
  }
}
const jeDrucker = (l) => drucker.map((d) => [d.name, l.filter((x) => x.drucker_id === d.id).length]).filter(([, k]) => k).map(([name, k]) => `${name} ${k}`).join(' · ');
pruefung(`Überlappende Drucke auf demselben Drucker${ueber.length ? ` (${jeDrucker(ueber.map(([a]) => a))})` : ''}`, ueber,
  ([a, b]) => `${dName[a.drucker_id]}: #${a.id} ${zeit(a.start)}–${bis(a)} und #${b.id} ${zeit(b.start)}–${bis(b)}`, Infinity);

// Startfehler P2S (bis 0.3.0): Nachtrag mit Start = Ende − Katalogzeit, danach wieder geöffnet
pruefung('Start geschätzt, Ende beobachtet (vor 0.3.0 meist der Startfehler; danach nur, wenn ein Druck erst mittendrin gesehen wurde)',
  jobs.filter((j) => j.start_quelle === 'geschaetzt' && j.ende_quelle === 'beobachtet'),
  (j) => `#${j.id} ${dName[j.drucker_id]} ${kurz(j.ddname || j.datei, 24).trim()} ${zeit(j.start)}–${zeit(j.ende)} ${dauer(min(j.start, j.ende))}`, 20);
const verbindungVor = db.prepare("SELECT MAX(zeit) AS z FROM ereignis WHERE drucker_id = ? AND art = 'online' AND zeit BETWEEN ? AND ?");
const nachtraege = jobs.filter((j) => j.ende_quelle === 'nachgetragen' && j.ende);
// Startzeit vom Drucker: protokoll.auswerten kürzt das Ende auf Start + Katalogdauer. Erkannt wurde der
// Nachtrag erst später, spätestens vor dem nächsten Start dieses Druckers (+5 min Uhrabweichung)
const naechsterStart = db.prepare('SELECT MIN(start) AS s FROM job WHERE drucker_id = ? AND id != ? AND start >= ?');
const nachtragBis = (j) => (j.start_quelle === 'drucker' && j.ergebnis === 'fertig'
  ? (naechsterStart.get(j.drucker_id, j.id, j.ende).s ?? jetzt) + 5 * 60000
  : j.ende + 5000);
pruefung('Nachtrag ohne Verbindungsereignis in den 10 min davor (ab 0.3.0 nur nach App-Start oder Funkstille erwartet)',
  nachtraege.filter((j) => !verbindungVor.get(j.drucker_id, j.ende - 10 * 60000, nachtragBis(j)).z),
  (j) => `#${j.id} ${dName[j.drucker_id]} ${j.datei} ${j.ergebnis} Ende ${zeit(j.ende)}${j.geprueft ? '' : ' ?BESTÄTIGEN'}`);
console.log(`  i   Nachträge gesamt: ${nachtraege.length}${nachtraege.length ? ` (${nachtraege.map((j) => `#${j.id}`).join(', ')})` : ''}`);
// Spur der Erkennung (ab 0.5.0): ereignis mit job_id, Grund in code; Arten und Gründe aus SPUREN (src/jobs/protokoll.js).
// Je Art: Anzahl je Drucker, je Grund (in der Reihenfolge von SPUREN, Fremdes dahinter) und die Jobs
const SPUR_TITEL = { nachtrag: 'Nachträge', wiedergeoeffnet: 'Wieder geöffnet', fortgesetzt: 'Fortgesetzt' };
const spurArten = Object.keys(SPUREN);
const spuren = db.prepare(`SELECT e.drucker_id, e.zeit, e.art, e.code, e.job_id, j.id AS vorhanden FROM ereignis e LEFT JOIN job j ON j.id = e.job_id
  WHERE e.art IN (${spurArten.map(() => '?').join(', ')}) AND e.zeit >= ? ORDER BY e.zeit, e.id`).all(...spurArten, seit);
for (const [art, gruende] of Object.entries(SPUREN)) {
  const l = spuren.filter((x) => x.art === art);
  const jeGrund = [...new Set([...gruende, ...l.map((x) => x.code || '–')])].map((c) => [c, l.filter((x) => (x.code || '–') === c).length])
    .filter(([, k]) => k).map(([c, k]) => `${c} ${k}`).join(' · ');
  const angaben = [jeDrucker(l), jeGrund, `Jobs ${[...new Set(l.map((x) => (x.job_id == null ? '–' : `#${x.job_id}`)))].join(', ')}`];
  console.log(`  i   Erkennung – ${SPUR_TITEL[art] || art}: ${l.length}${l.length ? ` (${angaben.filter(Boolean).join('; ')})` : ''}`);
}
pruefung('Spur der Erkennung ohne Job (job_id fehlt oder Job gelöscht)', spuren.filter((x) => x.vorhanden == null),
  (x) => `${zeit(x.zeit)} ${dName[x.drucker_id] || x.drucker_id} ${x.art} Job ${x.job_id ?? '–'}`);
const istAbbruchCode = (c) => hms.ABBRUCH_CODES.includes(String(c).toUpperCase());
const keinGrund = (c) => {
  const e = hms.eintragAusCode(c);
  return Boolean(e) && !hms.kommtInFrage(e) && !istAbbruchCode(c);
};
pruefung('Fehlercode ist kein Grund (Wartung, Hinweis, intern – vor 0.3.0 möglich; Lade-Dialog – vor 0.5.0)', jobs.filter((j) => j.fehlercode && keinGrund(j.fehlercode)),
  (j) => `#${j.id} ${dName[j.drucker_id]} ${j.ergebnis} Code ${j.fehlercode} ${kurz(hms.eintragAusCode(j.fehlercode).text || '', 50).trim()}`);
const abbruchDanach = db.prepare(`SELECT MIN(zeit) AS z FROM ereignis WHERE drucker_id = ? AND art = 'fehler'
  AND UPPER(code) IN ('0300_400C', '0500_400E') AND zeit BETWEEN ? AND ?`);
pruefung('„fehlgeschlagen", aber Abbruch-Code ≤ 60 s nach dem Ende (eigentlich abgebrochen)',
  jobs.filter((j) => j.ergebnis === 'fehlgeschlagen' && j.ende && abbruchDanach.get(j.drucker_id, j.ende, j.ende + 60000).z),
  (j) => `#${j.id} ${dName[j.drucker_id]} ${j.datei} Ende ${zeit(j.ende)} · Abbruch-Code ${zeit(abbruchDanach.get(j.drucker_id, j.ende, j.ende + 60000).z)}`);

const ohneDd = {};
for (const j of fertige.filter((x) => !x.druckdatei_id)) {
  const k = `${dName[j.drucker_id] || j.drucker_id} · ${j.datei || '(ohne Namen)'}`;
  ohneDd[k] = (ohneDd[k] || 0) + 1;
}
pruefung('Fertige Drucke ohne Druckdatei (zählen nicht ins Lager)', Object.entries(ohneDd).sort((a, b) => b[1] - a[1]), ([k, n]) => `${String(n).padStart(3)}× ${k}`, 25);
const modellListe = (s) => String(s || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
pruefung('Druckdatei passt nicht zum Druckermodell', fertige.filter((j) => j.druckdatei_id && modellListe(j.dd_modelle).length && !modellListe(j.dd_modelle).includes(String(dModell[j.drucker_id]).toUpperCase())),
  (j) => `#${j.id} ${dName[j.drucker_id]} (${dModell[j.drucker_id]}) → ${j.ddname} [${j.dd_modelle}]`);
pruefung('Fertig mit Druckdatei, aber Platten fehlen oder weichen ab', fertige.filter((j) => j.druckdatei_id && (!(j.platten_ist > 0) || (j.platten_quelle !== 'manuell' && j.platten_ist !== Math.max(1, j.dd_platten || 1)))),
  (j) => `#${j.id} ${dName[j.drucker_id]} ${j.ddname}: Platten ${j.platten_ist ?? '–'} (${j.platten_quelle || '–'}), Datei ${j.dd_platten}`);
pruefung('Fertig mit Druckdatei, aber ohne Grammzahl', fertige.filter((j) => j.druckdatei_id && j.gramm_ist == null), (j) => `#${j.id} ${dName[j.drucker_id]} ${j.datei} · Druckdatei ${j.ddname}`);
pruefung('Noch zu bestätigen (Protokoll „?")', jobs.filter((j) => !j.geprueft && j.ergebnis !== 'laeuft'), (j) => `#${j.id} ${dName[j.drucker_id]} ${j.datei} ${j.ergebnis} ${j.prozent_max ?? ''}%`);

// Lager-Abgleich: gebucht = Stück je Platte × Platten (außer eine spätere Zählung hat das Teil eingefroren –
// wie Protokoll.lagerNeuBuchen: gezählt nach dem früheren von Buchungszeit und Druckende, Zeiten von Hand)
const lagerquelle = (db.prepare("SELECT wert FROM einstellung WHERE schluessel = 'lagerquelle'").get() || {}).wert || 'lokal';
const teileDerDatei = db.prepare('SELECT teil_id, stueck_platte FROM druckdatei_teil WHERE druckdatei_id = ?');
const gebucht = db.prepare("SELECT teil_id, SUM(menge) AS m, MIN(zeit) AS zeit FROM lagerbuchung WHERE job_id = ? AND grund = 'druck' GROUP BY teil_id");
const spaetereZaehlung = db.prepare("SELECT 1 FROM lagerbuchung WHERE teil_id = ? AND grund IN ('inventur','korrektur') AND zeit >= ? LIMIT 1");
const teilName = Object.fromEntries(db.prepare('SELECT id, name FROM teil').all().map((t) => [t.id, t.name]));
const lagerFehler = [];
for (const j of jobs.filter((x) => x.ergebnis !== 'laeuft')) {
  const soll = new Map();
  if (lagerquelle === 'lokal' && j.ergebnis === 'fertig' && j.druckdatei_id && j.platten_ist > 0) {
    for (const t of teileDerDatei.all(j.druckdatei_id)) soll.set(t.teil_id, t.stueck_platte * j.platten_ist);
  }
  const buchungen = gebucht.all(j.id);
  const ist = new Map(buchungen.map((b) => [b.teil_id, b.m]));
  const gebuchtUm = new Map(buchungen.map((b) => [b.teil_id, b.zeit]));
  for (const tid of new Set([...soll.keys(), ...ist.keys()])) {
    const s = soll.get(tid) || 0;
    const i = ist.get(tid) || 0;
    const ab = Math.min(j.ende || j.start || 0, gebuchtUm.get(tid) ?? Infinity);
    if (s !== i) lagerFehler.push({ j, tid, s, i, frei: Boolean(spaetereZaehlung.get(tid, ab)) });
  }
}
pruefung(`Lagerbuchung passt nicht zum Druck (Lagerquelle ${lagerquelle})`, lagerFehler,
  (x) => `#${x.j.id} ${dName[x.j.drucker_id]} ${x.j.ddname || x.j.datei} ${x.j.ergebnis}: ${teilName[x.tid]} soll ${x.s}, gebucht ${x.i}${x.frei ? ' (später gezählt – Absicht)' : ''}`, 20);
pruefung('Lagerbuchungen zu gelöschten Jobs', db.prepare('SELECT l.* FROM lagerbuchung l LEFT JOIN job j ON j.id = l.job_id WHERE l.job_id IS NOT NULL AND j.id IS NULL').all(),
  (b) => `Buchung #${b.id} ${teilName[b.teil_id]} ${b.menge} (Job ${b.job_id})`);

// Filament
const spulen = db.prepare(`SELECT s.*, s.netto_g + COALESCE((SELECT SUM(gramm) FROM spulenbuchung b WHERE b.spule_id = s.id), 0) AS rest
  FROM spule s ORDER BY s.status, s.drucker_id, s.slot`).all();
pruefung('Rolle mit negativem Rest oder mehr Rest als netto', spulen.filter((s) => s.rest < -0.5 || s.rest > s.netto_g + 0.5),
  (s) => `Rolle #${s.id} ${s.material} ${s.farbe || ''} ${s.status} ${dName[s.drucker_id] || 'Lager'}: Rest ${g1(s.rest)} g von ${g1(s.netto_g)} g`);
const mehrfach = {};
for (const s of spulen.filter((x) => x.status === 'aktiv' && x.drucker_id)) mehrfach[s.drucker_id] = (mehrfach[s.drucker_id] || 0) + 1;
pruefung('Drucker mit mehr als einer eingesetzten Rolle', Object.entries(mehrfach).filter(([, n]) => n > 1), ([d, n]) => `${dName[d]}: ${n} Rollen`);
// fest (wie Protokoll.spulenAnpassen): Rolle nach der Buchung (bzw. nach dem früheren Druckende) gewogen oder leer –
// die App passt sie absichtlich nicht an
const spulenJob = db.prepare(`SELECT SUM(b.gramm) AS g, COUNT(*) AS n,
    MAX(s.status = 'leer' OR EXISTS (SELECT 1 FROM spulenbuchung w WHERE w.spule_id = b.spule_id
      AND w.grund = 'wiegen' AND w.zeit >= MIN(b.zeit, COALESCE(@ende, b.zeit)))) AS fest
  FROM spulenbuchung b LEFT JOIN spule s ON s.id = b.spule_id WHERE b.job_id = @id AND b.grund = 'druck'`);
const filFehler = [];
const filOhne = {};
for (const j of jobs.filter((x) => x.ergebnis !== 'laeuft' && x.gramm_ist > 0)) {
  const b = spulenJob.get({ id: j.id, ende: j.ende ?? null });
  if (!b.n) { filOhne[dName[j.drucker_id]] = (filOhne[dName[j.drucker_id]] || 0) + 1; continue; }
  if (Math.abs(-b.g - j.gramm_ist) > 1) filFehler.push({ j, g: -b.g, frei: Boolean(b.fest) });
}
pruefung('Filament auf der Rolle ≠ Gramm im Protokoll', filFehler,
  (x) => `#${x.j.id} ${dName[x.j.drucker_id]} ${x.j.datei}: Protokoll ${g1(x.j.gramm_ist)} g, Rolle ${g1(x.g)} g${x.frei ? ' (Rolle danach gewogen oder leer – Absicht)' : ''}`);
console.log(`  i   Drucke mit Gramm, aber ohne Rollenbuchung: ${Object.entries(filOhne).map(([d, n]) => `${d} ${n}`).join(' · ') || 'keine'}`);

// Statusverlauf
const intervalle = db.prepare('SELECT * FROM status_intervall WHERE COALESCE(bis, ?) >= ? ORDER BY drucker_id, von').all(jetzt, seit);
const offenMehr = Object.entries(offen.reduce((a, x) => ({ ...a, [x.drucker_id]: (a[x.drucker_id] || 0) + 1 }), {})).filter(([, n]) => n > 1);
pruefung('Mehr als ein offenes Status-Intervall je Drucker', offenMehr, ([d, n]) => `${dName[d]}: ${n}`);
const ivFehler = [];
for (let i = 0; i < intervalle.length; i += 1) {
  const a = intervalle[i];
  if (a.bis != null && a.bis < a.von) ivFehler.push(`${dName[a.drucker_id]} #${a.id} ${a.status}: bis vor von`);
  const b = intervalle[i + 1];
  if (b && b.drucker_id === a.drucker_id && (a.bis == null || b.von < a.bis - 1000)) ivFehler.push(`${dName[a.drucker_id]} #${a.id} ${a.status} ${zeit(a.von)}–${zeit(a.bis)} überlappt #${b.id} ${b.status} ab ${zeit(b.von)}`);
}
pruefung('Status-Intervalle unstimmig', ivFehler, (x) => x);

// ---------- Statistik ----------
abschnitt('Statistik (dieselbe Rechnung wie die Seite)');
let berechnen = null;
try { ({ berechnen } = require(path.join(WURZEL, 'src', 'statistik', 'kennzahlen'))); } catch (e) { console.log('  App-Code nicht ladbar:', e.message); }
const betriebsstunden = Number((db.prepare("SELECT wert FROM einstellung WHERE schluessel = 'betriebsstunden'").get() || {}).wert || 20) || 20;
const ohneLive = db.prepare("SELECT id FROM drucker WHERE aktiv = 1 AND adapter = 'manuell'").all().map((r) => r.id);
const pz = (x) => (x == null ? '–' : `${Math.round(x * 100)} %`);
if (berechnen) {
  for (const tage of [7, 30]) {
    const s = berechnen(db, { tage, jetzt, betriebsstunden, ohneLive });
    console.log(`  -- ${tage} Tage (Soll ${betriebsstunden} h/Tag) --`);
    console.log(`  Druckstunden ${g1(s.druckstunden)} · Ø Auslastung ${pz(s.auslastungGesamt)} (${s.druckerMitLive} Drucker live) · Jobs ${s.jobsAnzahl} · Erfolgsquote ${pz(s.erfolgsquote)} · ${Object.entries(s.ergebnisse).map(([k, v]) => `${k} ${v}`).join(' ')}`);
    console.log(`  Teile ${s.teileGesamt} · Filament ${g1(s.grammGesamt / 1000)} kg · zu bestätigen ${s.pruefen}`);
    console.log(`  Auslastung: ${s.auslastung.map((d) => `${d.name} ${g1(d.stunden)} h/${pz(d.anteilSoll)}${d.live ? '' : ' (ohne Live)'}`).join(' · ')}`);
    if (tage === 7) {
      console.log(`  Stunden je Tag: ${s.stundenJeTag.map((t) => `${t.tag.slice(5)} ${g1(t.stunden)}`).join(' · ')}`);
      console.log(`  Teile: ${s.teileJeTeil.map((t) => `${t.teil} ${t.stueck}`).join(' · ') || '–'}`);
      console.log(`  Filament je Woche: ${s.filamentJeWoche.map((w) => `${w.woche} ${g1(w.gramm / 1000)} kg`).join(' · ') || '–'}`);
      console.log(`  Katalog-Abweichung: ${s.abweichung.slice(0, 8).map((a) => `${a.name}: Soll ${a.soll ?? '–'} / Ist ${Math.round(a.ist)} min/Platte (${a.n}×${a.prozent == null ? '' : `, ${a.prozent > 0 ? '+' : ''}${Math.round(a.prozent * 100)} %`})`).join(' · ') || '–'}`);
    }
  }
}
// Gegenprobe: „druckt"-Stunden aus dem Statusverlauf vs. Dauer der Jobs, je Drucker, letzte 7 Tage
const von7 = Math.max(jetzt - 7 * TAG, seit); // --seit / --tage < 7: nie vor dem Zeitraum
const SIEBEN = von7 > jetzt - 7 * TAG ? `ab ${zeit(von7)}` : '7 Tage';
console.log(`  -- Gegenprobe ${SIEBEN}: Status „druckt" vs. Summe der Job-Dauern --`);
const clip = (a, b) => Math.max(0, Math.min(b, jetzt) - Math.max(a, von7));
for (const d of drucker.filter((x) => x.aktiv)) {
  const st = intervalle.filter((x) => x.drucker_id === d.id && x.status === 'druckt').reduce((a, x) => a + clip(x.von, x.bis ?? jetzt), 0) / H;
  const jb = jobs.filter((x) => x.drucker_id === d.id && x.start).reduce((a, x) => a + clip(x.start, x.ende ?? jetzt), 0) / H;
  const warn = Math.abs(st - jb) > Math.max(2, 0.15 * Math.max(st, jb)) ? '  <-- weicht ab' : '';
  console.log(`  ${kurz(d.name, 16)} Status ${kurz(`${g1(st)} h`, 9)} Jobs ${kurz(`${g1(jb)} h`, 9)}${warn}`);
}

// ---------- Lager ----------
abschnitt('Lager je Teil (Summe der Buchungen)');
const sum = db.prepare('SELECT grund, SUM(menge) AS s FROM lagerbuchung WHERE teil_id = ? GROUP BY grund');
console.log(`  ${kurz('Teil', 32)} ${kurz('Bestand', 8)} ${kurz('Mindest', 8)} druck / korrektur / inventur / abgang`);
for (const t of db.prepare('SELECT id, name, mindestbestand, aktiv FROM teil ORDER BY name').all()) {
  const g = Object.fromEntries(sum.all(t.id).map((r) => [r.grund, r.s]));
  const best = Object.values(g).reduce((a, b) => a + b, 0);
  console.log(`  ${kurz(t.name + (t.aktiv ? '' : ' (aus)'), 32)} ${kurz(best, 8)} ${kurz(t.mindestbestand, 8)} ${g.druck ?? 0} / ${g.korrektur ?? 0} / ${g.inventur ?? 0} / ${g.abgang ?? 0}${best < 0 ? '  <-- NEGATIV' : ''}`);
}
console.log('  -- letzte 15 Buchungen --');
for (const b of db.prepare('SELECT l.*, t.name FROM lagerbuchung l JOIN teil t ON t.id = l.teil_id ORDER BY l.zeit DESC, l.id DESC LIMIT 15').all()) {
  console.log(`  ${kurz(zeit(b.zeit), 12)} ${kurz(b.name, 30)} ${String(b.menge > 0 ? `+${b.menge}` : b.menge).padStart(5)} ${kurz(b.grund, 9)} ${b.job_id ? `Job ${b.job_id}` : ''}${b.notiz ? ` · ${kurz(b.notiz, 40).trim()}` : ''}`);
}

// ---------- Katalog ----------
abschnitt('Katalog (Druckdateien)');
const ddTeile = db.prepare('SELECT t.name, dt.stueck_platte FROM druckdatei_teil dt JOIN teil t ON t.id = dt.teil_id WHERE dt.druckdatei_id = ?');
const ddNutzung = db.prepare("SELECT COUNT(*) AS n FROM job WHERE druckdatei_id = ? AND ergebnis = 'fertig'");
for (const f of db.prepare('SELECT * FROM druckdatei ORDER BY aktiv DESC, name').all()) {
  const teile = ddTeile.all(f.id);
  const fehlt = [!teile.length && 'Teile', f.minuten_platte == null && 'Minuten', f.gramm_platte == null && 'Gramm'].filter(Boolean);
  console.log(`  #${kurz(f.id, 3)} ${kurz(f.name, 34)} ${f.aktiv ? '' : '(aus) '}Muster ${kurz(String(f.muster || '').replace(/\s*\n\s*/g, ' | '), 30)} Modelle ${kurz(f.modelle || 'alle', 14)} ${f.platten} Pl · ${f.minuten_platte ?? '–'} min · ${g1(f.gramm_platte)} g · ${teile.map((t) => `${t.stueck_platte}× ${t.name}`).join(', ') || '–'} · ${ddNutzung.get(f.id).n} Drucke${fehlt.length ? `  <-- fehlt: ${fehlt.join(', ')}` : ''}`);
}

// ---------- Ereignisse ----------
abschnitt(`Ereignisse (${SIEBEN})`);
const ev = db.prepare('SELECT drucker_id, art, COUNT(*) AS n FROM ereignis WHERE zeit >= ? GROUP BY drucker_id, art').all(von7);
const evD = {};
for (const e of ev) (evD[e.drucker_id || '–'] = evD[e.drucker_id || '–'] || []).push(`${e.art} ${e.n}`);
for (const [d, l] of Object.entries(evD)) console.log(`  ${kurz(dName[d] || d, 16)} ${l.join(' · ')}`);
console.log('  -- letzte 12 Fehler --');
for (const e of db.prepare("SELECT * FROM ereignis WHERE art = 'fehler' AND zeit >= ? ORDER BY zeit DESC LIMIT 12").all(opt.seit ?? 0)) {
  console.log(`  ${kurz(zeit(e.zeit), 12)} ${kurz(dName[e.drucker_id] || e.drucker_id, 16)} ${kurz(e.code, 18)} ${kurz(e.text, 70)}`);
}

// ---------- Bedarfsquelle & Sicherung ----------
abschnitt('Bedarfsquelle-Abruf und Backups');
const ps = db.prepare('SELECT zeit FROM packstation_stand WHERE id = 1').get();
console.log(`  Letzter Abruf der Druckliste: ${ps ? `${zeit(ps.zeit)} (vor ${dauer(min(ps.zeit, jetzt))})` : 'nie'} · SKUs mit Zähler: ${db.prepare('SELECT COUNT(*) AS n FROM packstation_zaehler').get().n}`);
const abg = db.prepare("SELECT t.name, SUM(l.menge) AS m FROM lagerbuchung l JOIN teil t ON t.id = l.teil_id WHERE l.grund = 'abgang' AND l.zeit >= ? GROUP BY t.id").all(von7);
console.log(`  Abgang ${SIEBEN}: ${abg.map((a) => `${a.name} ${a.m}`).join(' · ') || 'keiner'}`);
try {
  const ord = path.join(path.dirname(datei), 'backup');
  const b = fs.readdirSync(ord).filter((f) => /^hexfarm-.*\.db$/.test(f)).sort();
  console.log(`  Backups: ${b.length} · neuestes ${b[b.length - 1] || '–'} (${b.length ? `${Math.round(fs.statSync(path.join(ord, b[b.length - 1])).size / 1024)} KB` : '–'}) · DB ${Math.round(fs.statSync(datei).size / 1024)} KB`);
} catch (e) { console.log('  Backups: nicht lesbar –', e.message); }
try {
  const ablage = path.join(os.homedir(), 'hex-farm-sicherung');
  const s = fs.readdirSync(ablage).filter((f) => /^20\d{6}-\d{6}/.test(f)).sort();
  console.log(`  Update-Sicherungen (sichern.sh): ${s.length ? s.join(', ') : 'keine'}`);
} catch (e) { console.log('  Update-Sicherungen (sichern.sh): keine'); }

console.log(`\n== Ende · ${auffaellig} Prüfung(en) mit Auffälligkeiten ==`);
db.close();
