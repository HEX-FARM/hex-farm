#!/usr/bin/env node
// ============================================================
//  OBERFLÄCHEN-PRÜFUNG – alle Seiten einer laufenden HEX-FARM (am besten die
//  Simulation) auf Handy und Desktop, hell und dunkel. Chrome läuft headless
//  und wird über das DevTools-Protokoll per Pipe gesteuert (keine Zusatzpakete).
//
//  Je Seite und Ansicht:
//   Fehler   – HTTP-Status ≠ 200, Skriptfehler, Fehler im Browser (auch
//              CSP-Verstöße), Ressourcen mit 4xx/5xx, Seite breiter als der
//              Bildschirm, Elemente über den rechten Rand, Bilder laden nicht
//   Hinweise – Tippflächen unter 24 × 24 px am Handy (WCAG 2.5.8),
//              abgeschnittener Text, Bilder ohne alt, Knöpfe/Links ohne Namen
//  Dazu je Ansicht ein Screenshot und bericht.html zum Durchblättern.
//  Nur lesend: lädt Seiten, schickt keine Formulare ab.
//
//  node tools/ui-pruefung.js [--basis http://localhost:3198] [--aus ordner]
//                            [--seiten /,/druckplan] [--chrome /pfad/zu/chrome]
//  Rückgabe: 0 ohne Fehler, 1 mit Fehlern, 2 wenn Chrome/HEX-FARM fehlen.
// ============================================================
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SEITEN = [
  ['/', 'Übersicht'],
  ['/druckplan', 'Druckplan'],
  ['/filament', 'Filament'],
  ['/protokoll', 'Protokoll'],
  ['/protokoll?pruefen=1', 'Protokoll – bitte prüfen'],
  ['/statistik', 'Statistik (30 Tage)'],
  ['/statistik?tage=90', 'Statistik (90 Tage)'],
  ['/drucker/p2s-1', 'Drucker P2S-1'],
  ['/drucker/e5m-1', 'Drucker Ender-5 Max'],
  ['/einstellungen', 'Einstellungen'],
  ['/katalog', 'Katalog'],
  ['/wartung', 'Wartung'],
  ['/wartung/buch/p2s-1', 'Wartungsbuch P2S-1'],
  ['/geraete', 'Geräte & Passkeys'],
  ['/mehr', 'Mehr (Handy)'],
];
const VARIANTEN = [
  { name: 'handy-hell', titel: 'Handy hell', breite: 390, hoehe: 844, faktor: 2, mobil: true, schema: 'light' },
  { name: 'handy-dunkel', titel: 'Handy dunkel', breite: 390, hoehe: 844, faktor: 2, mobil: true, schema: 'dark' },
  { name: 'desktop-hell', titel: 'Desktop hell', breite: 1440, hoehe: 900, faktor: 1, mobil: false, schema: 'light' },
  { name: 'desktop-dunkel', titel: 'Desktop dunkel', breite: 1440, hoehe: 900, faktor: 1, mobil: false, schema: 'dark' },
  // Listenansicht der Drucker-Seite (gemerkte Wahl in localStorage, wie app.js sie setzt)
  {
    name: 'desktop-liste-dunkel', titel: 'Desktop Liste dunkel', breite: 1440, hoehe: 900, faktor: 1, mobil: false, schema: 'dark',
    speicher: { 'hexfarm.ansicht': 'liste' }, nurPfade: ['/'],
  },
  {
    name: 'handy-liste-hell', titel: 'Handy Liste hell', breite: 390, hoehe: 844, faktor: 2, mobil: true, schema: 'light',
    speicher: { 'hexfarm.ansicht': 'liste' }, nurPfade: ['/'],
  },
];
const SPEICHER_SCHLUESSEL = ['hexfarm.ansicht']; // je Variante gesetzt oder entfernt – sonst bliebe „liste" im Profil hängen
const LADEZEIT_MS = 15000;
const RUHE_MS = 1500; // Live-Daten (SSE) und Skripte nachladen lassen
const MAX_HOEHE = 6000;

const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[&<>"']/g, (z) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[z]));

function argumente(argv) {
  const a = {
    basis: 'http://localhost:3198',
    aus: path.join(os.tmpdir(), `hexfarm-ui-pruefung-${new Date().toISOString().slice(0, 10)}`),
    seiten: null,
    chrome: process.env.CHROME || null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const wert = argv[i + 1];
    const schalter = argv[i];
    if (schalter === '--basis') a.basis = wert.replace(/\/+$/, '');
    else if (schalter === '--aus') a.aus = wert;
    else if (schalter === '--seiten') a.seiten = wert.split(',');
    else if (schalter === '--chrome') a.chrome = wert;
    else {
      console.log('node tools/ui-pruefung.js [--basis http://localhost:3198] [--aus ordner] [--seiten /,/druckplan] [--chrome pfad]');
      process.exit(schalter === '--hilfe' || schalter === '-h' ? 0 : 2);
    }
    i += 1;
  }
  return a;
}

function chromeFinden(wunsch) {
  return [wunsch,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ].filter(Boolean).find((k) => fs.existsSync(k)) || null;
}

// Kleiner CDP-Client über --remote-debugging-pipe: JSON-Nachrichten, durch \0 getrennt
class Cdp {
  constructor(schreiben, lesen) {
    this.schreiben = schreiben;
    this.n = 0;
    this.offen = new Map();
    this.hoerer = new Set();
    let rest = '';
    lesen.setEncoding('utf8');
    lesen.on('data', (teil) => {
      rest += teil;
      for (let i = rest.indexOf('\0'); i >= 0; i = rest.indexOf('\0')) {
        const nachricht = JSON.parse(rest.slice(0, i));
        rest = rest.slice(i + 1);
        const wartend = nachricht.id && this.offen.get(nachricht.id);
        if (wartend) {
          this.offen.delete(nachricht.id);
          if (nachricht.error) wartend.nein(new Error(nachricht.error.message));
          else wartend.ok(nachricht.result);
        } else if (nachricht.method) {
          for (const h of this.hoerer) h(nachricht);
        }
      }
    });
    lesen.on('close', () => {
      for (const { nein } of this.offen.values()) nein(new Error('Chrome beendet'));
      this.offen.clear();
    });
  }

  senden(method, params = {}, sessionId = undefined) {
    this.n += 1;
    const id = this.n;
    return new Promise((ok, nein) => {
      this.offen.set(id, { ok, nein });
      this.schreiben.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  auf(fn) {
    this.hoerer.add(fn);
    return () => this.hoerer.delete(fn);
  }
}

// Läuft IM Browser (wird als Text übergeben) → { fehler: [], hinweise: [] }
function imBrowser() {
  const vw = document.documentElement.clientWidth;
  const mobil = vw < 700;
  const fehler = [];
  const hinweise = [];
  // sichtbar = hat Größe und wird gezeichnet (Inhalt zugeklappter <details> zählt nicht)
  const sichtbar = (el) => {
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    return el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : getComputedStyle(el).visibility !== 'hidden';
  };
  const name = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    else if (el.classList.length) s += `.${[...el.classList].slice(0, 2).join('.')}`;
    if (el.tagName === 'INPUT') s += `[${el.type}]`;
    const t = String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return t ? `${s} „${t}“` : s;
  };

  const sw = document.documentElement.scrollWidth;
  if (sw > vw + 1) fehler.push(`Seite ist ${sw - vw} px breiter als der Bildschirm`);

  // über den rechten Rand – außer in waagerecht scrollbaren oder abschneidenden Behältern
  const imBehaelter = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== 'visible') return true;
    }
    return false;
  };
  const raus = [];
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width && r.height && r.right > vw + 1 && getComputedStyle(el).position !== 'fixed' && !imBehaelter(el)) {
      raus.push(`${name(el)} (+${Math.round(r.right - vw)} px)`);
      if (raus.length >= 5) break;
    }
  }
  if (raus.length) fehler.push(`Über den rechten Rand: ${raus.join(', ')}`);

  // Tippflächen am Handy (WCAG 2.5.8: mindestens 24 × 24 px)
  if (mobil) {
    const klein = new Map();
    for (const el of document.querySelectorAll('button, select, textarea, summary, input:not([type=hidden]), a.knopf, label.datei-knopf')) {
      if (!sichtbar(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.height < 24) klein.set(`${name(el)} ${Math.round(r.width)}×${Math.round(r.height)}`, true);
    }
    if (klein.size) hinweise.push(`${klein.size} Tippfläche(n) unter 24 × 24 px: ${[...klein.keys()].slice(0, 6).join(', ')}${klein.size > 6 ? ' …' : ''}`);
  }

  // abgeschnittener Text (Element schneidet ab, ohne „…“ und ohne Tooltip). Text nur für Screenreader
  // (Muster „vh“: 1 × 1 px, weggeschnitten) ist absichtlich unsichtbar und zählt nicht.
  const nurScreenreader = (el, s) => (s.position === 'absolute' && el.offsetWidth <= 1 && el.offsetHeight <= 1)
    || /^rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)$/.test(s.clip) || s.clipPath === 'inset(50%)';
  const ab = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el.children.length || !sichtbar(el)) continue;
    const s = getComputedStyle(el);
    if (s.overflowX === 'visible' || !String(el.innerText || '').trim() || nurScreenreader(el, s)) continue;
    if (el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== 'ellipsis' && !el.title) ab.push(name(el));
  }
  if (ab.length) hinweise.push(`Text abgeschnitten: ${ab.slice(0, 5).join(', ')}${ab.length > 5 ? ' …' : ''}`);

  for (const img of document.images) {
    if (!sichtbar(img)) continue;
    if (img.complete && img.naturalWidth === 0) fehler.push(`Bild lädt nicht: ${img.getAttribute('src')}`);
    if (!img.hasAttribute('alt')) hinweise.push(`Bild ohne alt-Text: ${img.getAttribute('src')}`);
  }

  const ohneName = [];
  for (const el of document.querySelectorAll('button, a[href]')) {
    if (!sichtbar(el) || el.closest('[aria-hidden="true"]')) continue; // bewusst versteckte Doppel-Links
    if (!String(el.innerText || '').trim() && !el.getAttribute('aria-label') && !el.title) ohneName.push(name(el));
  }
  if (ohneName.length) hinweise.push(`Knöpfe/Links ohne Text oder aria-label: ${ohneName.slice(0, 5).join(', ')}`);

  return { fehler, hinweise };
}

async function pruefen(cdp, basis, aus, [pfad, titel], v) {
  const { targetId } = await cdp.senden('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.senden('Target.attachToTarget', { targetId, flatten: true });
  const s = (method, params) => cdp.senden(method, params, sessionId);
  const fehler = [];
  let status = null;
  const weg = cdp.auf((e) => {
    if (e.sessionId !== sessionId) return;
    const p = e.params;
    if (e.method === 'Runtime.exceptionThrown') {
      fehler.push(`Skriptfehler: ${(p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text}`);
    } else if (e.method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) {
      fehler.push(`Konsole: ${p.args.map((x) => (x.value !== undefined ? x.value : x.description || '')).join(' ')}`);
    } else if (e.method === 'Log.entryAdded' && p.entry.level === 'error') {
      fehler.push(`Browser: ${p.entry.text}`);
    } else if (e.method === 'Network.responseReceived') {
      if (p.type === 'Document' && status === null) status = p.response.status;
      else if (p.response.status >= 400) fehler.push(`HTTP ${p.response.status}: ${p.response.url}`);
    } else if (e.method === 'Network.loadingFailed' && !p.canceled) {
      fehler.push(`Laden fehlgeschlagen (${p.errorText}): ${p.type}`);
    }
  });
  try {
    await Promise.all(['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable'].map((m) => s(m)));
    await s('Emulation.setDeviceMetricsOverride', { width: v.breite, height: v.hoehe, deviceScaleFactor: v.faktor, mobile: v.mobil });
    await s('Emulation.setTouchEmulationEnabled', { enabled: v.mobil, maxTouchPoints: v.mobil ? 5 : 1 });
    await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: v.schema }] });
    const speicher = v.speicher || {};
    const setzen = SPEICHER_SCHLUESSEL.map((k) => (speicher[k] != null
      ? `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(speicher[k])})` : `localStorage.removeItem(${JSON.stringify(k)})`));
    await s('Page.addScriptToEvaluateOnNewDocument', { source: `try { ${setzen.join('; ')}; } catch (e) {}` });
    const geladen = new Promise((ok) => {
      const zeit = setTimeout(() => { abmelden(); ok(false); }, LADEZEIT_MS);
      const abmelden = cdp.auf((e) => {
        if (e.sessionId === sessionId && e.method === 'Page.loadEventFired') { clearTimeout(zeit); abmelden(); ok(true); }
      });
    });
    await s('Page.navigate', { url: `${basis}${pfad}` });
    if (!(await geladen)) fehler.push(`Seite lädt nicht in ${LADEZEIT_MS / 1000} s`);
    await warte(RUHE_MS);
    const r = await s('Runtime.evaluate', { expression: `(${imBrowser.toString()})()`, returnByValue: true });
    const befund = (r.result && r.result.value) || { fehler: ['Prüfung im Browser fehlgeschlagen'], hinweise: [] };

    // ganze Seite fotografieren: Fenster auf volle Höhe, damit feste Leisten unten bleiben
    const m = await s('Page.getLayoutMetrics');
    const hoehe = Math.min(MAX_HOEHE, Math.ceil((m.cssContentSize || m.contentSize).height));
    await s('Emulation.setDeviceMetricsOverride', { width: v.breite, height: Math.max(v.hoehe, hoehe), deviceScaleFactor: v.faktor, mobile: v.mobil });
    await warte(300);
    const bild = await s('Page.captureScreenshot', { format: 'jpeg', quality: 72 });
    const datei = `${(pfad.replace(/^\//, '') || 'uebersicht').replace(/[^a-z0-9]+/gi, '-').replace(/-+$/, '')}-${v.name}.jpg`;
    fs.writeFileSync(path.join(aus, datei), Buffer.from(bild.data, 'base64'));
    if (status !== 200) fehler.unshift(`HTTP-Status ${status}`);
    return { pfad, titel, variante: v.name, varianteTitel: v.titel, status, datei, fehler: [...fehler, ...befund.fehler], hinweise: befund.hinweise };
  } finally {
    weg();
    await cdp.senden('Target.closeTarget', { targetId }).catch(() => {});
  }
}

function berichtHtml(ergebnisse, { basis, zeit, gesundheit }) {
  const seiten = [...new Map(ergebnisse.map((e) => [e.pfad, e.titel])).entries()];
  const fehlerGesamt = ergebnisse.reduce((n, e) => n + e.fehler.length, 0);
  const hinweiseGesamt = ergebnisse.reduce((n, e) => n + e.hinweise.length, 0);
  const marke = (e) => (e.fehler.length ? `<span class="rot">${e.fehler.length} Fehler</span>`
    : e.hinweise.length ? `<span class="gelb">${e.hinweise.length} Hinweis${e.hinweise.length === 1 ? '' : 'e'}</span>` : '<span class="gruen">✓</span>');
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>HEX-FARM Oberflächen-Prüfung</title>
<style>
  :root { --grund:#f4f2ec; --karte:#fff; --text:#1c1c1c; --leise:#6f6e6a; --rand:#e2dfd6; --rot:#c62828; --gelb:#8a5a00; --gruen:#2e7d32; }
  @media (prefers-color-scheme: dark) { :root { --grund:#141414; --karte:#1f1f1f; --text:#ececec; --leise:#a09f9a; --rand:#333; --rot:#ef5350; --gelb:#f0b429; --gruen:#66bb6a; } }
  body { margin:0; background:var(--grund); color:var(--text); font:15px/1.45 -apple-system, system-ui, sans-serif; }
  header, section { max-width:1500px; margin:0 auto; padding:16px; }
  h1 { font-size:22px; margin:0 0 4px; } h2 { font-size:18px; margin:0 0 10px; } code { font-size:13px; color:var(--leise); }
  .leise { color:var(--leise); } .rot { color:var(--rot); font-weight:600; } .gelb { color:var(--gelb); font-weight:600; } .gruen { color:var(--gruen); font-weight:600; }
  nav { display:flex; flex-wrap:wrap; gap:6px 14px; margin-top:10px; } nav a { color:inherit; }
  section { border-top:1px solid var(--rand); }
  .reihe { display:flex; gap:14px; overflow-x:auto; padding-bottom:6px; align-items:flex-start; }
  figure { margin:0; flex:none; } figcaption { font-size:13px; margin-bottom:4px; }
  figure img { display:block; border:1px solid var(--rand); border-radius:6px; background:var(--karte); max-height:560px; object-fit:cover; object-position:top; }
  .handy img { width:180px; } .desktop img { width:420px; }
  ul { margin:8px 0 0; padding-left:20px; } li { margin:2px 0; overflow-wrap:anywhere; }
</style></head><body>
<header>
  <h1>HEX-FARM · Oberflächen-Prüfung</h1>
  <div class="leise">${esc(zeit)} · ${esc(basis)} · HEX-FARM ${esc(gesundheit.version || '?')}${gesundheit.sim ? ' (Simulation)' : ''} ·
    ${seiten.length} Seiten × ${VARIANTEN.length} Ansichten</div>
  <p>${fehlerGesamt ? `<span class="rot">${fehlerGesamt} Fehler</span>` : '<span class="gruen">Keine Fehler</span>'} ·
    ${hinweiseGesamt ? `<span class="gelb">${hinweiseGesamt} Hinweise</span>` : 'keine Hinweise'} – Bild anklicken für volle Größe.</p>
  <nav>${seiten.map(([pfad, titel]) => `<a href="#${esc(encodeURIComponent(pfad))}">${esc(titel)}</a>`).join('')}</nav>
</header>
${seiten.map(([pfad, titel]) => {
    const zeilen = ergebnisse.filter((e) => e.pfad === pfad);
    const befunde = zeilen.flatMap((e) => [
      ...e.fehler.map((f) => `<li><span class="rot">Fehler</span> · ${esc(e.varianteTitel)}: ${esc(f)}</li>`),
      ...e.hinweise.map((h) => `<li><span class="gelb">Hinweis</span> · ${esc(e.varianteTitel)}: ${esc(h)}</li>`),
    ]);
    return `<section id="${esc(encodeURIComponent(pfad))}"><h2>${esc(titel)} <code>${esc(pfad)}</code></h2>
  <div class="reihe">${zeilen.map((e) => `<figure class="${e.variante.startsWith('handy') ? 'handy' : 'desktop'}">
    <figcaption>${esc(e.varianteTitel)} · ${marke(e)}</figcaption>
    <a href="${esc(e.datei)}"><img src="${esc(e.datei)}" alt="${esc(`${titel}, ${e.varianteTitel}`)}" loading="lazy"></a></figure>`).join('')}</div>
  ${befunde.length ? `<ul>${befunde.join('')}</ul>` : ''}
</section>`;
  }).join('\n')}
</body></html>
`;
}

async function main() {
  const a = argumente(process.argv.slice(2));
  const chrome = chromeFinden(a.chrome);
  if (!chrome) {
    console.error('Chrome nicht gefunden – mit CHROME=/pfad/zu/chrome oder --chrome angeben.');
    process.exit(2);
  }
  let gesundheit;
  try {
    gesundheit = await (await fetch(`${a.basis}/gesundheit`)).json();
  } catch (e) {
    console.error(`HEX-FARM ist unter ${a.basis} nicht erreichbar (${e.message}).`);
    process.exit(2);
  }
  const seiten = a.seiten ? a.seiten.map((p) => SEITEN.find(([s]) => s === p) || [p, p]) : SEITEN;
  fs.mkdirSync(a.aus, { recursive: true });
  const profil = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-chrome-'));
  const kind = spawn(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', `--user-data-dir=${profil}`, '--remote-debugging-pipe'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const cdp = new Cdp(kind.stdio[3], kind.stdio[4]);
  const ergebnisse = [];
  try {
    for (const seite of seiten) {
      const zeile = [];
      for (const v of VARIANTEN) {
        if (v.nurPfade && !v.nurPfade.includes(seite[0])) continue;
        const e = await pruefen(cdp, a.basis, a.aus, seite, v);
        ergebnisse.push(e);
        zeile.push(`${v.name} ${e.fehler.length ? `${e.fehler.length} Fehler` : e.hinweise.length ? `${e.hinweise.length} Hinw.` : '✓'}`);
      }
      console.log(`${seite[1].padEnd(26)} ${zeile.join(' · ')}`);
    }
  } finally {
    // Chrome sauber schließen und abwarten – erst dann das Wegwerf-Profil löschen
    const beendet = new Promise((ok) => {
      if (kind.exitCode !== null || kind.signalCode !== null) { ok(); return; }
      kind.once('exit', ok);
      setTimeout(() => { kind.kill('SIGKILL'); ok(); }, 5000).unref();
    });
    await cdp.senden('Browser.close').catch(() => {});
    await beendet;
    fs.rmSync(profil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  const zeit = new Date().toLocaleString('de-DE');
  fs.writeFileSync(path.join(a.aus, 'bericht.json'), JSON.stringify({ zeit, basis: a.basis, gesundheit, ergebnisse }, null, 2));
  fs.writeFileSync(path.join(a.aus, 'bericht.html'), berichtHtml(ergebnisse, { basis: a.basis, zeit, gesundheit }));
  const fehler = ergebnisse.reduce((n, e) => n + e.fehler.length, 0);
  const hinweise = ergebnisse.reduce((n, e) => n + e.hinweise.length, 0);
  console.log(`\n${fehler} Fehler, ${hinweise} Hinweise · Bericht: ${path.join(a.aus, 'bericht.html')}`);
  process.exit(fehler ? 1 : 0);
}

// tools/screenshots.js nutzt Chrome-Suche und CDP-Client mit
if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(2);
  });
}

module.exports = { Cdp, chromeFinden, warte };
