#!/usr/bin/env node
// ============================================================
//  Vor einer Veröffentlichung: Was im Repo dürfte nicht nach außen?
//
//    node tools/veroeffentlichung-pruefen.js                 alle Dateien, die git kennt (ohne ignorierte)
//    node tools/veroeffentlichung-pruefen.js --ordner <dir>  einen Ordner (z. B. ein entpacktes Release)
//    … --sperrliste <datei>   eigene Werte (eine Zeile je Eintrag, # = Kommentar);
//                             Vorgabe: $SPERRLISTE oder ../hex-farm-intern/sperrliste.txt neben dem Repo
//    … --fremdtexte <datei>   fremde Texte als JSON (z. B. Bambus Meldungstabelle hms_texte.json): keine Folge von
//                             6 Wörtern daraus darf im Repo stehen; Vorgabe: $FREMDTEXTE oder daten/hms_texte.json
//                             neben der Sperrliste
//    … --streng               Ausgang 1, sobald etwas gefunden wird (sonst nur Bericht, Ausgang 0)
//
//  Sucht: private IP-Adressen (LAN, Tailscale/CGNAT), Tailnet-Namen (*.ts.net), Seriennummern-Muster,
//  E-Mail-Adressen, Einträge der Sperrliste (auch in Dateinamen), fremde Texte, private Schlüssel (außer test/fixtures/tls*), Pfade vom Mac
//  und zu Plänen, Bambus Meldungstabelle, Geheimnisse (Werte für SESSION_SECRET, VAPID_PRIVAT, LOGIN_HASH,
//  *_CODE; Passwort-Hashes; GitHub-Tokens).
//  Meldet nur Datei:Zeile und die Art – NIE den gefundenen Wert (der Bericht darf in jedes Log).
// ============================================================
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const WURZEL = path.join(__dirname, '..');

// Beispielwerte, die bleiben dürfen (Doku, Tests)
const ERLAUBTE_TAILNETS = new Set(['tail1234', 'test', 'beispiel', 'example', 'andere', 'boese']);
const ERLAUBTE_MAIL_DOMAINS = /(^|\.)(example\.(com|org|net)|test|invalid|users\.noreply\.github\.com)$/i;
// Private Adressen, die überall gleich sind: Docker-Bridge; 100.64.0.x als Beispiel-Tailnet in Doku und Tests
const ERLAUBTE_IPS = (t) => t.join('.') === '172.17.0.1' || (t[0] === 100 && t[1] === 64 && t[2] === 0);

const IP = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b(?!\/\d)/g; // ohne CIDR-Netze wie 172.16.0.0/12
function privateIp(a, b) {
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}
const TS_NET = /\b([a-z0-9-]+)\.ts\.net\b/gi;
const MAIL = /\b[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g;
// Seriennummern (Bambu u. a.): 15 Zeichen aus Ziffern und Großbuchstaben, mit beidem, beginnt mit 2 Ziffern
const SERIE = /\b\d{2}[0-9A-Z]{13}\b/g;
const SCHLUESSEL = /-{5}BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-{5}/; // auch PGP
const MAC_PFAD = /\/Users\/|\/private\/tmp\/|\/var\/folders\//;
const PLAN_PFAD = /\.claude\/(plans|projects)\b|~\/\.claude\b/;
// Geheimnisse mit Wert: am Zeilenanfang wie in einer .env (NAME=wert) oder mit Text in Anführungszeichen
// (NAME = 'wert'); Platzhalter wie <…>, …, $VAR, Verweise auf andere Variablen und Testwerte zählen nicht
// englische Namen seit 0.11.0, die früheren gelten weiter (src/config.js) – beide zählen
const GEHEIM_NAME = '(SESSION_SECRET|VAPID_PRIVATE?|LOGIN_HASH|(?:PRINTER|DRUCKER)_[A-Z0-9_]+_CODE|HEXFARM_CODE)';
// (auch JSON „"NAME": "wert"" und YAML „NAME: wert"; Nachprüfung 24.11.)
const ENV_GEHEIM = new RegExp(`(?:^\\s*(?:export\\s+)?["']?${GEHEIM_NAME}["']?\\s*[=:]\\s*['"]?|\\b${GEHEIM_NAME}["']?\\s*[=:]\\s*['"])([A-Za-z0-9+/_:.=-]{8,})(?![A-Za-z0-9_]*\\()`, 'g');
// Testwerte gelten nur unter test/ als harmlos – woanders kann „geheim123" ein echtes Passwort sein
const TESTWERT = /geheim|test|beispiel|example|fake|falsch|muster|platzhalter/i;
const TOKEN = /\b(tskey-[a-z]+-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/;
const GEHEIM_DATEI = /(^|\/)(drucker-codes\.json|sitzung\.schluessel|vapid\.privat|\.npmrc|id_(rsa|ed25519|ecdsa)(\.pub)?)$|(^|\/)geheim\//;
const PASSWORT_HASH = /\bscrypt:\d{3,}:[0-9a-f]{16,}:[0-9a-f]{32,}/;
const GITHUB_TOKEN = /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/;
const SCHLUESSEL_ERLAUBT = /^test\/fixtures\/tls(-[a-z]+)?\//; // selbst erzeugte Test-Zertifikate (CN = …NUR-TEST)

// Eine Datei → [{ zeile, art }]
// Fremde Texte: Wortfolgen ab FREMD_WORTE Wörtern (kürzere sind zu allgemein, z. B. „AMS A Slot 2 Filament“)
const FREMD_WORTE = 6;
const worte = (t) => String(t).normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
function fremdtexteLesen(json) {
  const folgen = new Set();
  (function sammeln(x) {
    if (typeof x === 'string') {
      const w = worte(x);
      for (let i = 0; i + FREMD_WORTE <= w.length; i += 1) folgen.add(w.slice(i, i + FREMD_WORTE).join(' '));
    } else if (x && typeof x === 'object') Object.values(x).forEach(sammeln);
  }(json && typeof json === 'object' ? { ...json, quelle: '', stand: '' } : {}));
  return folgen;
}

function dateiPruefen(rel, text, sperrliste = [], fremd = null) {
  const funde = [];
  const fund = (zeile, art) => funde.push({ zeile, art });
  for (const s of sperrliste) if (s.muster.test(rel)) fund(0, `block list line ${s.zeile} (file name)`);
  if (/(^|\/)hms_texte\.json$/.test(rel)) fund(0, 'Bambu-Meldungstabelle (fremde Texte)');
  if (GEHEIM_DATEI.test(rel)) fund(0, 'Datei mit Geheimnissen (Zugangscodes, Schlüssel)');
  const zeilen = text.split(/\r?\n/);
  zeilen.forEach((z, i) => {
    const nr = i + 1;
    for (const m of z.matchAll(IP)) {
      const t = m.slice(1, 5).map(Number);
      if (t.every((n) => n <= 255) && privateIp(t[0], t[1]) && !ERLAUBTE_IPS(t)) fund(nr, 'private IP address');
    }
    for (const m of z.matchAll(TS_NET)) {
      const label = m[1].toLowerCase().split('-')[0];
      if (!ERLAUBTE_TAILNETS.has(m[1].toLowerCase()) && !ERLAUBTE_TAILNETS.has(label)) fund(nr, 'tailnet name (*.ts.net)');
    }
    for (const m of z.matchAll(MAIL)) {
      const davor = z.slice(0, m.index);
      const inUrl = /[:/]$/.test(davor) && !/mailto:$/i.test(davor); // https://nutzer:pw@host – Zugangsdaten einer URL
      if (!inUrl && !ERLAUBTE_MAIL_DOMAINS.test(m[1])) fund(nr, 'email address');
    }
    for (const m of z.matchAll(SERIE)) if (/[A-Z]/.test(m[0]) && !/^[0-9A-F]+$/.test(m[0])) fund(nr, 'serial number?');
    if (SCHLUESSEL.test(z) && !SCHLUESSEL_ERLAUBT.test(rel)) fund(nr, 'private key');
    for (const m of z.matchAll(ENV_GEHEIM)) if (!(rel.startsWith('test/') && TESTWERT.test(m[3]))) fund(nr, `secret with value (${m[1] || m[2]})`);
    if (TOKEN.test(z)) fund(nr, 'access token (Tailscale, npm, Slack, AWS …)');
    if (PASSWORT_HASH.test(z)) fund(nr, 'password hash (LOGIN_HASH)');
    if (GITHUB_TOKEN.test(z)) fund(nr, 'GitHub token');
    if (MAC_PFAD.test(z)) fund(nr, 'path from the Mac');
    if (PLAN_PFAD.test(z)) fund(nr, 'path to plans/notes');
    for (const s of sperrliste) if (s.muster.test(z)) fund(nr, `block list line ${s.zeile}`);
    if (fremd && fremd.size) {
      const w = worte(z);
      for (let k = 0; k + FREMD_WORTE <= w.length; k += 1) {
        if (fremd.has(w.slice(k, k + FREMD_WORTE).join(' '))) { fund(nr, 'third-party text (message table)'); break; }
      }
    }
  });
  // je Zeile und Art nur einmal
  const gesehen = new Set();
  return funde.filter((f) => !gesehen.has(`${f.zeile}|${f.art}`) && gesehen.add(`${f.zeile}|${f.art}`));
}

// sperrliste.txt → [{ zeile, muster }]: Groß/klein egal; Wörter nur als ganzes Wort
function sperrlisteLesen(text) {
  const liste = [];
  String(text || '').split(/\r?\n/).forEach((roh, i) => {
    const t = roh.trim();
    if (!t || t.startsWith('#')) return;
    const quote = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const vorn = /^\w/.test(t) ? '\\b' : '';
    const hinten = /\w$/.test(t) ? '\\b' : '';
    liste.push({ zeile: i + 1, muster: new RegExp(`${vorn}${quote}${hinten}`, 'i') });
  });
  return liste;
}

function istBinaer(puffer) {
  return puffer.subarray(0, 8000).includes(0);
}

// Dateien (relativ zu basis) → [{ datei, zeile, art }]
function pruefen({ basis, dateien, sperrliste = [], fremd = null }) {
  const erg = [];
  for (const rel of dateien) {
    if (rel.split('/').includes('node_modules')) continue;
    const voll = path.join(basis, rel);
    let puffer;
    try {
      if (!fs.statSync(voll).isFile()) continue;
      puffer = fs.readFileSync(voll);
    } catch {
      continue; // gelöscht, aber noch im Index
    }
    const text = istBinaer(puffer) ? '' : puffer.toString('utf8');
    for (const f of dateiPruefen(rel, text, sperrliste, fremd)) erg.push({ datei: rel, ...f });
  }
  return erg;
}

function gitDateien(basis) {
  const aus = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: basis });
  return [...new Set(aus.toString('utf8').split('\0').filter(Boolean))].sort();
}

function ordnerDateien(basis) {
  const liste = [];
  (function lauf(o) {
    for (const e of fs.readdirSync(path.join(basis, o), { withFileTypes: true })) {
      const rel = o ? `${o}/${e.name}` : e.name;
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') lauf(rel); } else if (e.isFile()) liste.push(rel);
    }
  }(''));
  return liste.sort();
}

function bericht(funde) {
  if (!funde.length) return 'Nothing found.';
  const nachArt = new Map();
  const gruppe = (art) => (art.startsWith('block list') ? `block list${art.endsWith('(file name)') ? ' (file name)' : ''}` : art);
  for (const f of funde) nachArt.set(gruppe(f.art), (nachArt.get(gruppe(f.art)) || 0) + 1);
  return [
    ...funde.map((f) => `${f.datei}${f.zeile ? `:${f.zeile}` : ''}  ${f.art}`),
    '',
    `${funde.length} findings in ${new Set(funde.map((f) => f.datei)).size} files:`,
    ...[...nachArt].sort((a, b) => b[1] - a[1]).map(([art, n]) => `  ${String(n).padStart(4)}  ${art}`),
  ].join('\n');
}

function main(argv = process.argv.slice(2)) {
  const wert = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const ordner = wert('--ordner');
  const basis = ordner ? path.resolve(ordner) : WURZEL;
  const sperrDatei = wert('--sperrliste') || process.env.SPERRLISTE || path.join(WURZEL, '..', 'hex-farm-intern', 'sperrliste.txt');
  let sperrliste = [];
  if (fs.existsSync(sperrDatei)) sperrliste = sperrlisteLesen(fs.readFileSync(sperrDatei, 'utf8'));
  else console.log(`Note: no block list (${path.basename(sperrDatei)}) – only the general patterns.\n`);
  const fremdDatei = wert('--fremdtexte') || process.env.FREMDTEXTE || path.join(path.dirname(sperrDatei), 'daten', 'hms_texte.json');
  let fremd = null;
  if (fs.existsSync(fremdDatei)) {
    try { fremd = fremdtexteLesen(JSON.parse(fs.readFileSync(fremdDatei, 'utf8'))); } catch {
      console.log(`Note: ${path.basename(fremdDatei)} not readable – without the third-party text check.\n`);
    }
  }
  const dateien = ordner ? ordnerDateien(basis) : gitDateien(basis);
  const funde = pruefen({ basis, dateien, sperrliste, fremd });
  console.log(`${dateien.length} files checked${sperrliste.length ? `, block list with ${sperrliste.length} entries` : ''}`
    + `${fremd ? `, ${fremd.size} third-party word sequences` : ''}.\n`);
  console.log(bericht(funde));
  return argv.includes('--streng') && funde.length ? 1 : 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { dateiPruefen, sperrlisteLesen, fremdtexteLesen, pruefen, bericht, gitDateien, ordnerDateien, main };
