#!/usr/bin/env node
// ============================================================
//  SCREENSHOTS für README und Anleitung – immer aus der Simulation mit erfundenen Daten.
//
//  Startet HEX-FARM im selben Prozess (nur 127.0.0.1, eigener tmp-Datenordner, alle Drucker
//  simuliert, ohne Login), legt Demo-Daten an (tools/demo-daten.js), setzt die fünf Demo-Drucker
//  auf feste Zustände und fotografiert die Seiten mit Chrome headless – im dunklen Design am
//  Desktop und am Handy. Chrome läuft mit einem eigenen, leeren Profil (danach gelöscht) und
//  wird über das DevTools-Protokoll per Pipe gesteuert (tools/ui-pruefung.js, keine Zusatzpakete).
//
//  npm run screenshots   bzw.   node tools/screenshots.js [--sprache en|de] [--aus <ordner>] [--chrome /pfad/zu/chrome]
//  Englisch (Vorgabe) nach docs/bilder/, Deutsch nach docs/bilder/de/.
// ============================================================
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../src/db');
const { demoDatenAnlegen } = require('./demo-daten');
const sprache = require('../src/sprache');
const { Cdp, chromeFinden, warte } = require('./ui-pruefung');

const WURZEL = path.join(__dirname, '..');
const MAX_HOEHE = 3200;
const QUALITAET = 90;

// [Pfad, Dateiname, nur oberer Teil?]
const SEITEN_DESKTOP = [
  ['/', 'uebersicht'], ['/drucker/p2s-1', 'drucker'], ['/druckplan', 'druckplan'], ['/filament', 'filament'],
  ['/katalog', 'katalog'], ['/wartung', 'wartung'], ['/protokoll', 'protokoll'], ['/statistik', 'statistik'],
  ['/einstellungen', 'einstellungen', true],
];
const SEITEN_HANDY = [['/', 'uebersicht'], ['/drucker/p2s-1', 'drucker'], ['/druckplan', 'druckplan'], ['/filament', 'filament']];
const ANSICHTEN = {
  desktop: { breite: 1440, hoehe: 900, faktor: 1, mobil: false },
  handy: { breite: 390, hoehe: 844, faktor: 2, mobil: true },
};

// feste Zustände der Demo-Drucker (SIM_VORGABE, src/drucker/adapter/sim.js): druckt, Platte abnehmen,
// PrintFlow druckt, Pause, frei – eingefroren, jedes Bild gleich
// Dateinamen passen zu den Mustern des Beispiel-Katalogs der Sprache (tools/demo-daten.js)
const DATEIEN = {
  en: { halter: 'Tool_holder.gcode.3mf', box: 'Shelf_box_L.gcode.3mf', clip: 'Cable_clips.gcode.3mf' },
  de: { halter: 'Werkzeughalter.gcode.3mf', box: 'Regalbox_L.gcode.3mf', clip: 'Kabelclip.gcode.3mf' },
};
const zustaende = (s = 'de') => {
  const f = DATEIEN[s] || DATEIEN.en;
  return [
    ['p2s-1', { phase: 'druckt', datei: f.halter, minuten: 300, anteil: 0.64 }],
    ['p2s-2', { phase: 'fertig', datei: f.box, minuten: 540, anteil: 1 }],
    ['a1-1', { phase: 'druckt', datei: f.clip, minuten: 75, anteil: 0.35 }],
    ['a2l-1', { phase: 'pause', datei: f.halter, minuten: 300, anteil: 0.22 }],
    ['e5m-1', { phase: 'bereit' }],
  ];
};
const ZUSTAENDE = zustaende('de');

function argumente(argv) {
  const wert = (name, vorgabe) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : vorgabe; };
  const s = sprache.lesen(wert('--sprache', 'en'));
  if (!s) throw new Error('--sprache: en or de');
  const vorgabe = s === 'en' ? path.join(WURZEL, 'docs', 'bilder') : path.join(WURZEL, 'docs', 'bilder', s);
  return { sprache: s, aus: path.resolve(wert('--aus', vorgabe)), chrome: wert('--chrome', process.env.CHROME) };
}

// Hinweise, die es nur in der Simulation gibt, gehören nicht ins Bild
function simHinweiseWeg() {
  document.querySelectorAll('.info, .warn').forEach((e) => {
    if (/^\s*(Simulation|SIM_ALL|PUBLIC_URL)/.test(e.textContent)) e.remove();
  });
}

async function foto(cdp, basis, aus, [pfad, name, nurOben], ansicht, v) {
  const { targetId } = await cdp.senden('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.senden('Target.attachToTarget', { targetId, flatten: true });
  const s = (method, params) => cdp.senden(method, params, sessionId);
  try {
    await s('Page.enable');
    await s('Emulation.setDeviceMetricsOverride', { width: v.breite, height: v.hoehe, deviceScaleFactor: v.faktor, mobile: v.mobil });
    await s('Emulation.setTouchEmulationEnabled', { enabled: v.mobil, maxTouchPoints: v.mobil ? 5 : 1 });
    await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    const geladen = new Promise((ok) => {
      const zeit = setTimeout(() => { weg(); ok(false); }, 15000);
      const weg = cdp.auf((e) => {
        if (e.sessionId === sessionId && e.method === 'Page.loadEventFired') { clearTimeout(zeit); weg(); ok(true); }
      });
    });
    await s('Page.navigate', { url: `${basis}${pfad}` });
    if (!(await geladen)) throw new Error(`${pfad} does not load`);
    await warte(1500); // Live-Daten (SSE) und Kamerabilder
    await s('Runtime.evaluate', { expression: `(${simHinweiseWeg.toString()})()` });
    await warte(200);
    if (!nurOben) {
      const m = await s('Page.getLayoutMetrics');
      const hoehe = Math.min(MAX_HOEHE, Math.ceil((m.cssContentSize || m.contentSize).height));
      await s('Emulation.setDeviceMetricsOverride', { width: v.breite, height: Math.max(v.hoehe, hoehe), deviceScaleFactor: v.faktor, mobile: v.mobil });
      await warte(300);
    }
    const bild = await s('Page.captureScreenshot', { format: 'webp', quality: QUALITAET });
    const datei = path.join(aus, `${name}-${ansicht}.webp`);
    fs.writeFileSync(datei, Buffer.from(bild.data, 'base64'));
    return datei;
  } finally {
    await cdp.senden('Target.closeTarget', { targetId }).catch(() => {});
  }
}

async function main() {
  const a = argumente(process.argv.slice(2));
  const chrome = chromeFinden(a.chrome);
  if (!chrome) {
    console.error('Chrome not found – give it with CHROME=/path/to/chrome or --chrome.');
    process.exit(2);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-bilder-'));
  const dbDatei = path.join(tmp, 'hexfarm.db');
  const d = db.oeffnen(dbDatei);
  const daten = demoDatenAnlegen(d, { sprache: a.sprache });
  d.close();
  console.log(`Demo data (${a.sprache}): ${daten.drucker} printers, ${daten.jobs} prints, ${daten.rollen} spools`);

  // Demo-Zugangscodes nur in diesem Prozess (die Simulation verbindet sich nirgends): Einstellungen zeigt „in der .env“
  for (const id of ['p2s-1', 'p2s-2', 'a1-1', 'a2l-1']) process.env[`PRINTER_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_CODE`] = 'demo'.repeat(2);
  const still = { log() {}, warn() {}, error: (...x) => console.error(...x) };
  const { starten } = require('../src/server');
  const laufend = starten({
    PORT: 0, HOST: '127.0.0.1', DATEN_DIR: tmp, DB_DATEI: dbDatei, DRUCKER_DATEI: '',
    UI_LANGUAGE: a.sprache, SIM_ALLE: true, SIM_VORGABE: Object.fromEntries(zustaende(a.sprache)), LOGIN_AUS: true, PUBLIC_URL: '', PACKSTATION_URL: '', HMS_TEXTE: '',
    log: still,
  });
  await new Promise((ok) => (laufend.server.listening ? ok() : laufend.server.once('listening', ok)));
  const basis = `http://127.0.0.1:${laufend.server.address().port}`;
  await warte(2000);

  fs.mkdirSync(a.aus, { recursive: true });
  const profil = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-chrome-'));
  const kind = spawn(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--no-pings', `--user-data-dir=${profil}`, '--remote-debugging-pipe'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const cdp = new Cdp(kind.stdio[3], kind.stdio[4]);
  try {
    for (const [ansicht, seiten] of [['desktop', SEITEN_DESKTOP], ['handy', SEITEN_HANDY]]) {
      for (const seite of seiten) {
        const datei = await foto(cdp, basis, a.aus, seite, ansicht, ANSICHTEN[ansicht]);
        console.log(`${path.relative(WURZEL, datei)}  ${Math.round(fs.statSync(datei).size / 1024)} KB`);
      }
    }
  } finally {
    const beendet = new Promise((ok) => {
      if (kind.exitCode !== null || kind.signalCode !== null) { ok(); return; }
      kind.once('exit', ok);
      setTimeout(() => { kind.kill('SIGKILL'); ok(); }, 5000).unref();
    });
    await cdp.senden('Browser.close').catch(() => {});
    await beendet;
    fs.rmSync(profil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await laufend.stoppen();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { ZUSTAENDE, zustaende, SEITEN_DESKTOP, SEITEN_HANDY };
