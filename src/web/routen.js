// ============================================================
//  Routen. Feature-Seiten liegen in src/web/seiten/<name>.js und
//  exportieren routen(app, ctx). Fehlt eine, startet HEX-FARM nicht.
//  ctx = { db, manager, sse, config, log, dienste }
// ============================================================
const crypto = require('crypto');
const express = require('express');
const path = require('path');
const auth = require('./auth');
const { anmeldeRouten } = require('./seiten/login');
const { seiteUebersicht } = require('./seiten/uebersicht');
const { ampelFuer } = require('../drucker/normalform');
const abzeichen = require('./abzeichen');
const { t } = require('../sprache');

// kamera: /kamera/:id/bild.jpg, /live, /freigeben · push: Abos und /sw.js · geraete: Passkeys
// wartung: Wartungsprogramm nach Druckstunden · mehr: am Handy alles, was unten keinen Platz hat
const SEITEN = ['drucker', 'kamera', 'druckplan', 'filament', 'protokoll', 'statistik', 'katalog', 'wartung', 'push', 'geraete',
  'einstellungen', 'mehr'].map((name) => require(`./seiten/${name}`));

function sicherheitsKoepfe(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    // same-origin statt no-referrer: sonst senden Browser bei Formularen über HTTP „Origin: null"
    // und die Herkunftsprüfung lehnt jeden POST ab (auch den Login)
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
      + "script-src 'self'; connect-src 'self'; frame-ancestors 'self'; form-action 'self'; base-uri 'none'",
    // Inhalte nur für HEX-FARM selbst (kein Einbinden von anderen Seiten, auch nicht von Nachbarn im Tailnet)
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()',
  });
  // Seiten und Daten nie zwischenspeichern (geteiltes Gerät, Zurück-Taste nach dem Abmelden); statische Dateien
  // und Bilder dürfen (Kamera und Bilder setzen ihre Köpfe selbst)
  if (!req.path.startsWith('/static/') && !req.path.startsWith('/bilder')) res.set('Cache-Control', 'no-store');
  // über https (tailscale serve; X-Forwarded-Proto zählt nur von vertrauten Proxys): künftig nur noch https
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  next();
}

const { vomRechnerSelbst } = auth;

// GET/HEAD von fremden Seiten (Sec-Fetch-Site cross-site oder same-site, z. B. ein anderer Rechner im selben Tailnet)
// nur als normaler Seitenaufruf (Link angeklickt) – nicht als eingebettetes Bild, Skript oder Live-Stream, sonst
// könnten sie Live-Plätze belegen oder abfragen, welche Drucker es gibt. Ohne Kopf (curl, alte Browser): erlaubt.
function fremdeEinbettungAblehnen(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const site = req.get('sec-fetch-site');
  if (!site || site === 'same-origin' || site === 'none') return next();
  // Kamera und Daten nie auf Veranlassung einer fremden Seite – auch nicht per Link/window.open (Live-Plätze)
  if (req.path.startsWith('/kamera/') || req.path.startsWith('/api/')) return res.status(403).send(t('Refused: only from HEX-FARM itself.'));
  if (req.get('sec-fetch-mode') === 'navigate' && (req.get('sec-fetch-dest') || 'document') === 'document') return next();
  return res.status(403).send(t('Refused: embedding from another page.'));
}

// Meldungen in der Adresse (?m= / ?f=) zeigt HEX-FARM nur an, wenn es sie selbst gesetzt hat: Weiterleitungen
// bekommen eine Signatur (ms), fremde Links mit erfundenen „Hinweisen" bleiben stumm (kein Phishing auf der echten Seite)
function meldungenSignieren(schluessel, { uhr = Date.now } = {}) {
  // signiert werden Seite, Meldung, Fehler und Zeitpunkt – eindeutig getrennt (JSON); gültig eine Stunde, nur auf
  // genau dieser Seite (Nachprüfung 24.11.)
  const GUELTIG_S = 3600;
  const sig = (pfad, m, f, tl) => crypto.createHmac('sha256', schluessel)
    .update(JSON.stringify(['hexfarm-meldung', pfad, m, f, tl])).digest('base64url').slice(0, 22);
  // die Adresse bleibt, wie sie ist – nur „&ms=…" kommt vor den Anker
  const ziel = (url) => {
    if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return url;
    const i = url.indexOf('#');
    const vorn = i < 0 ? url : url.slice(0, i);
    if (!/\?(?:.*&)?[mf]=/.test(vorn)) return url;
    const u = new URL(vorn, 'http://x');
    const tl = Math.floor(uhr() / 1000).toString(36);
    const s = sig(u.pathname, u.searchParams.get('m') || '', u.searchParams.get('f') || '', tl);
    return `${vorn}&ms=${tl}.${s}${i < 0 ? '' : url.slice(i)}`;
  };
  const pruefen = (req) => {
    const { m = '', f = '', ms = '' } = req.query;
    // Listen oder Objekte (?m=a&m=b, m[]=…) nie anzeigen
    if (typeof m !== 'string' || typeof f !== 'string' || typeof ms !== 'string') return false;
    const teile = /^([0-9a-z]{1,10})\.([A-Za-z0-9_-]{22})$/.exec(ms);
    if (!teile) return false;
    const tl = parseInt(teile[1], 36);
    const jetzt = Math.floor(uhr() / 1000);
    if (!(tl <= jetzt + 60 && jetzt - tl <= GUELTIG_S)) return false;
    const soll = sig(req.path, m, f, teile[1]);
    return crypto.timingSafeEqual(Buffer.from(teile[2]), Buffer.from(soll));
  };
  const middleware = (req, res, next) => {
    const weiterleiten = res.redirect.bind(res);
    res.redirect = (...args) => {
      args[args.length - 1] = ziel(args[args.length - 1]);
      return weiterleiten(...args);
    };
    if (req.query && (req.query.m !== undefined || req.query.f !== undefined) && !pruefen(req)) {
      delete req.query.m;
      delete req.query.f;
    }
    next();
  };
  return { middleware, ziel };
}

function routenAnlegen(app, ctx) {
  const { config, manager } = ctx;
  app.disable('x-powered-by');
  app.use(sicherheitsKoepfe);
  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use(express.json({ limit: '200kb' }));
  app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));
  app.use(fremdeEinbettungAblehnen);
  app.use(auth.herkunftPruefen); // POST nur von der eigenen Seite (auch /login)
  const meldungen = meldungenSignieren(config.SESSION_SECRET || crypto.randomBytes(32).toString('hex'));
  app.use(meldungen.middleware);
  ctx.meldungsZiel = meldungen.ziel; // für Ziele in JSON-Antworten (z. B. nach dem Anlegen eines Passkeys)

  // ---- offen ----
  // Von außen (auch über tailscale serve: req.ip ist dann das Gerät) nur „lebt“ – Version und Drucker-Zahlen
  // nur für Abfragen vom Rechner selbst (installieren.sh, Überwachung per curl auf 127.0.0.1).
  app.get('/gesundheit', (req, res) => {
    if (!vomRechnerSelbst(req.ip)) return res.json({ ok: true });
    const liste = manager.liste();
    res.json({
      ok: true,
      version: require('../../package.json').version,
      drucker: liste.length,
      online: liste.filter((e) => e.zustand.online).length,
      sim: config.SIM_ALLE,
      zeit: new Date().toISOString(),
    });
  });

  // Login/Logout: Passkey, Passwort nur bis zum ersten Passkey bzw. mit Notfall-Code
  anmeldeRouten(app, ctx);

  const sitzungLesen = auth.sitzungPruefen(config, ctx.db);
  ctx.sitzungGueltig = (req) => {
    if (config.LOGIN_AUS) return true;
    const sitzung = sitzungLesen(req);
    return Boolean(sitzung && sitzung.art === 'voll');
  };

  // ---- ab hier nur angemeldet ----
  app.use(auth.middleware(config, ctx.db)); // volle Sitzung nur mit existierendem Passkey
  // Abzeichen der Navigation sind gepuffert (abzeichen.js): nach einer Änderung nur die neu zählen, die
  // diese Route ändern kann – im Hintergrund, nach der Antwort; die nächste Seite rechnet nichts davon selbst.
  // Erst hinter der Anmeldung und nur bei Erfolg: ein POST ohne Sitzung (→ /login) stößt kein Zählen an
  app.use((req, res, next) => {
    if (req.method === 'POST') {
      const arten = abzeichen.betroffen(req.path);
      if (arten.length) res.on('finish', () => { if (res.statusCode < 400) abzeichen.auffrischen(ctx, arten); });
      // Warteschlange geändert → „Als Nächstes" auf den Karten gleich neu (Puffer leeren, offene Seiten per SSE)
      if (req.path.startsWith('/druckplan/')) {
        res.on('finish', () => {
          if (res.statusCode >= 400) return;
          if (ctx.kachelDaten && typeof ctx.kachelDaten.leeren === 'function') ctx.kachelDaten.leeren();
          if (ctx.sse && typeof ctx.sse.aktualisieren === 'function') ctx.sse.aktualisieren();
        });
      }
      // Drucker geändert (Name, Modell, aktiv) → das Wartungsprogramm rechnet gleich neu statt nach bis zu 60 s
      if (/^\/einstellungen\/drucker\/?$/.test(req.path)) {
        res.on('finish', () => {
          const w = ctx.dienste && ctx.dienste.wartung;
          if (res.statusCode < 400 && w && typeof w.leeren === 'function') w.leeren();
        });
      }
    }
    next();
  });

  app.get('/', (req, res) => res.send(seiteUebersicht(manager, {
    meldung: typeof req.query.m === 'string' ? req.query.m.slice(0, 200) : '',
    simHinweis: config.SIM_ALLE,
    filter: typeof req.query.filter === 'string' ? req.query.filter : '', // Positivliste in der Seite
    ctx,
  })));
  // Live-Verbindungen prüfen die Sitzung regelmäßig nach: wird ein Passkey
  // entfernt oder abgemeldet, endet auch ein schon offener Stream (SSE, Kamera).
  app.get('/api/ereignisse', (req, res) => ctx.sse.verbinden(req, res, { pruefen: () => ctx.sitzungGueltig(req) }));
  app.get('/api/drucker.json', (req, res) => {
    res.json(manager.liste().map(({ drucker: d, zustand, ampel }) => ({
      id: d.id, name: d.name, modell: d.modell, ampel, bekannt_hinweis: d.bekannt_hinweis || null, zustand,
    })));
  });
  app.get('/api/drucker/:id.json', (req, res) => {
    const e = manager.eintrag(req.params.id);
    if (!e) return res.status(404).json({ ok: false });
    const d = e.drucker; // nur ausgewählte Felder (kamera_url kann Zugangsdaten enthalten)
    return res.json({
      id: d.id, name: d.name, modell: d.modell, printflow: Boolean(d.printflow),
      bekannt_hinweis: d.bekannt_hinweis || null, ampel: ampelFuer(d, e.zustand), zustand: e.zustand,
    });
  });

  for (const seite of SEITEN) seite.routen(app, ctx);

  app.use((req, res) => res.status(404).send(t('Not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    // Fehler des Absenders (kaputtes JSON, zu groß) sind kein Serverfehler – kurz antworten, nicht loggen
    const status = Number(err.status || err.statusCode);
    if (status >= 400 && status < 500) return res.status(status).send(status === 413 ? t('Request too large') : t('Invalid request'));
    ctx.log.error(err);
    return res.status(500).send(t('Internal error – see the log.'));
  });
}

module.exports = { routenAnlegen, vomRechnerSelbst };
