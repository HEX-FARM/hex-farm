// ============================================================
//  Login-Seite (ohne Tabs) und Anmelde-Routen.
//  • Gibt es einen Passkey: „Mit Passkey anmelden" (Touch ID). Ohne Passkey am
//    Gerät nur mit Notfall-Code (node tools/zugang-notfall.js auf dem HEX-FARM-Rechner),
//    mit LOGIN_HASH zusätzlich mit dem Passwort.
//  • Noch kein Passkey: einmal mit dem Einrichtungscode (von hex-farm zugang bzw. tools/zugang-notfall.js) –
//    oder, wenn LOGIN_HASH gesetzt ist, mit dem Passwort – anmelden → Einrichtungs-
//    Sitzung (15 min), in der nur ein Passkey angelegt werden kann (/geraete).
//    Mit Notfall-Code: Sitzungsart „notfall", sonst gleich.
//  Die Passkey-API selbst liegt in seiten/geraete.js.
//  Aussehen: eine Karte in der Mitte (400 px), oben das dunkle Band mit Sechseck und goldener
//  Wortmarke wie in der Seitenleiste; folgt der gewählten Darstellung (thema.js), Symbol-Links im
//  <head> (sonst fragt der Browser /favicon.ico ab).
// ============================================================
const { esc, CSS, STAND, LOGO } = require('../rahmen');
const auth = require('../auth');
const passkey = require('../passkey');
const { zugang } = require('../../config');

// Befehl für einen neuen Code (Notfall- oder Einrichtungscode, je nachdem ob es Passkeys gibt)
const CODE_BEFEHL = '<span class="mono">hex-farm zugang</span> (bzw. im HEX-FARM-Ordner <span class="mono">node tools/zugang-notfall.js</span>)';

function seiteLogin({
  weiter = '/', fehler = '', meldung = '', nichtEingerichtet = false, passkeys = 0, origin = '', loginAus = false, mitPasswort = false,
} = {}) {
  // art: 'passwort' (erster Passkey per Passwort) · 'einrichtung' (erster Passkey per Einrichtungscode) · 'notfall'
  const formular = (art) => {
    const mitCode = art !== 'passwort';
    const pw = art === 'passwort' || (art === 'notfall' && mitPasswort);
    const knopf = { passwort: 'Weiter – Passkey einrichten', einrichtung: 'Weiter – Passkey einrichten', notfall: 'Mit Notfall-Code anmelden' }[art];
    return `
    <form method="post" action="/login" class="${art === 'notfall' ? 'notfall' : ''}">
      <input type="hidden" name="weiter" value="${esc(weiter)}">
      ${mitCode ? `<label for="code">${art === 'notfall' ? 'Notfall-Code' : 'Einrichtungscode'}</label>
      <input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" required${art === 'einrichtung' ? ' autofocus' : ''}>` : ''}
      ${pw ? `<label for="pw">Passwort</label>
      <input id="pw" name="passwort" type="password" autocomplete="current-password" ${art === 'passwort' ? 'autofocus' : ''} required>` : ''}
      <button class="${art === 'notfall' ? 'haupt' : 'gold'}" type="submit">${knopf}</button>
    </form>`;
  };

  let inhalt;
  if (nichtEingerichtet) {
    inhalt = `<div class="warn">Die Anmeldung ist nicht bereit: HEX-FARM konnte keinen Sitzungsschlüssel anlegen (Datenordner nicht
       beschreibbar?). Bitte das Log von HEX-FARM ansehen – oder <span class="mono">SESSION_SECRET</span> in der <span class="mono">.env</span>
       setzen – und HEX-FARM neu starten.</div>`;
  } else if (passkeys > 0) {
    inhalt = `
    <button id="passkey-anmelden" class="gold gross" type="button" data-weiter="${esc(weiter)}">Mit Passkey anmelden (Touch ID)</button>
    <p id="passkey-meldung" class="klein" role="status" aria-live="polite"></p>
    <details class="notfall-box"${fehler ? ' open' : ''}>
      <summary>Kein Passkey auf diesem Gerät? Notfall-Anmeldung</summary>
      <p class="klein">Auf dem HEX-FARM-Rechner ausführen: ${CODE_BEFEHL}.
      Der Code gilt 15 Minuten und nur einmal. Danach legst du auf diesem Gerät einen neuen Passkey an.</p>
      ${formular('notfall')}
    </details>`;
  } else if (mitPasswort) {
    inhalt = `
    <div class="info">Noch kein Passkey angelegt. Melde dich <b>einmal</b> mit dem Passwort an und lege dann sofort
      einen Passkey (Touch ID) an. Danach ist die Anmeldung mit Passwort aus.</div>
    ${formular('passwort')}`;
  } else {
    inhalt = `
    <div class="info">Willkommen! Noch kein Passkey angelegt. Gib den <b>Einrichtungscode</b> ein und lege dann sofort einen
      Passkey (Touch ID) an. Den Code erzeugst du auf dem HEX-FARM-Rechner mit ${CODE_BEFEHL}; er gilt 60 Minuten und nur einmal.</div>
    ${formular('einrichtung')}`;
  }

  return `<!doctype html>
<html lang="de"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#1c1c1c">
<link rel="manifest" href="/static/manifest.webmanifest">
<link rel="icon" href="/static/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<title>HEX-FARM · Anmelden</title>
<script src="/static/thema.js?v=${STAND}"></script>
<style>${CSS}
  .login { max-width:432px; margin:0 auto; padding:max(9vh, 24px) 16px 32px; }
  .login-karte { margin:0; padding:0; overflow:hidden; }
  .login-kopf { display:flex; align-items:center; justify-content:center; gap:12px; padding:22px 20px; background:var(--leiste);
                color:var(--gold); border-bottom:1px solid var(--leiste-linie); } /* Linie: im Dunkeln ist die Karte fast so dunkel */
  .login-kopf .logo { width:48px; height:48px; flex:none; }
  .login-wort { font-size:26px; font-weight:900; letter-spacing:1px; }
  .login-inhalt { padding:20px 22px 22px; }
  .login h1 { margin:0 0 14px; font-size:20px; font-weight:800; }
  .login .meldung, .login .fehlerbox, .login .info, .login .warn { margin:0 0 14px; }
  .login label { display:block; font-size:14px; font-weight:700; }
  .login input { width:100%; margin:6px 0 14px; }
  .login button { width:100%; }
  .login button.gross { padding:14px; font-size:17px; }
  .login details.notfall-box { margin-top:18px; border-top:1px solid var(--linie); padding-top:12px; }
  .login details.notfall-box summary { cursor:pointer; min-height:24px; font-weight:700; color:var(--leise); }
  .login details.notfall-box summary:hover { color:var(--text); }
  .login [hidden] { display:none !important; }
  @media (max-width:760px) { .login { padding:max(4vh, 16px) max(12px, env(safe-area-inset-right)) 24px max(12px, env(safe-area-inset-left)); } }
</style></head>
<body>
<main class="login" data-origin="${esc(origin)}">
  <section class="login-karte" aria-labelledby="login-titel">
    <div class="login-kopf">${LOGO}<span class="login-wort">HEX-FARM</span></div>
    <div class="login-inhalt">
    <h1 id="login-titel">Anmelden</h1>
    ${loginAus ? '<div class="info">LOGIN_AUS=1 (Entwicklung): Die Anmeldung ist abgeschaltet.</div>' : ''}
    ${meldung ? `<div class="meldung">${esc(meldung)}</div>` : ''}
    ${fehler ? `<div class="fehlerbox">${esc(fehler)}</div>` : ''}
    <div class="warn" id="passkey-unsicher" hidden>Passkeys brauchen eine sichere Verbindung. Öffne HEX-FARM über
      <a class="mono" href="${esc(origin)}/login">${esc(origin)}</a> (https über Tailscale oder http://localhost am Mac).</div>
    ${inhalt}
    </div>
  </section>
</main>
<script src="/static/passkey.js" defer></script>
</body></html>`;
}

// Anmelde-Routen (vor der Login-Pflicht registriert, siehe routen.js)
function anmeldeRouten(app, ctx) {
  const { config, db } = ctx;
  const seite = (req, extra = {}) => seiteLogin({
    weiter: auth.sichererPfad(req.body && req.body.weiter !== undefined ? req.body.weiter : req.query.weiter),
    nichtEingerichtet: !config.LOGIN_AUS && !auth.eingerichtet(config),
    passkeys: passkey.anzahl(db),
    mitPasswort: auth.mitPasswort(config),
    origin: zugang(config).origin,
    loginAus: Boolean(config.LOGIN_AUS),
    meldung: typeof req.query.m === 'string' ? req.query.m.slice(0, 200) : '',
    ...extra,
  });

  app.get('/login', (req, res) => res.send(seite(req)));

  app.post('/login', (req, res) => {
    const ip = req.ip;
    if (!auth.eingerichtet(config)) return res.redirect('/login');
    if (auth.gebremstGeheim(ip)) {
      return res.status(429).send(seite(req, { fehler: 'Zu viele Fehlversuche. Bitte 10 Minuten warten.' }));
    }
    const mitPasswort = auth.mitPasswort(config);
    // ohne LOGIN_HASH gibt es kein Passwort – ein mitgeschicktes zählt nicht
    const passwortOk = mitPasswort && auth.passwortPruefen(String(req.body.passwort || ''), config.LOGIN_HASH);
    const code = String(req.body.code || '');
    if (passkey.anzahl(db) > 0) {
      // Passwort-Anmeldung ist aus – nur mit gültigem Notfall-Code (mit LOGIN_HASH: Code und Passwort müssen stimmen)
      if (!code) {
        return res.status(403).send(seite(req, { fehler: 'Seit es einen Passkey gibt, geht die Anmeldung nur mit Passkey – oder mit einem Notfall-Code.' }));
      }
      const codeOk = passkey.notfallCodeGueltig(db, code);
      if ((mitPasswort && !passwortOk) || !codeOk || !passkey.notfallCodeEinloesen(db, code)) {
        auth.fehlversuchGeheim(ip);
        return res.status(401).send(seite(req, { fehler: mitPasswort
          ? 'Notfall-Code oder Passwort falsch (oder der Code ist abgelaufen/benutzt).'
          : 'Notfall-Code falsch, abgelaufen oder schon benutzt.' }));
      }
      ctx.log.warn(`[zugang] Notfall-Anmeldung von ${ip} – jetzt einen neuen Passkey anlegen.`);
    } else if (mitPasswort) {
      if (!passwortOk) {
        auth.fehlversuchGeheim(ip);
        return res.status(401).send(seite(req, { fehler: 'Passwort falsch.' }));
      }
    } else if (!passkey.zugangsCodeGueltig(db, code, 'einrichtung') || !passkey.zugangsCodeEinloesen(db, code, 'einrichtung')) {
      auth.fehlversuchGeheim(ip);
      return res.status(401).send(seite(req, { fehler: 'Einrichtungscode falsch, abgelaufen oder schon benutzt. Einen neuen gibt es auf dem HEX-FARM-Rechner mit: hex-farm zugang' }));
    } else {
      ctx.log.log(`[zugang] Einrichtungscode eingelöst von ${ip} – jetzt den ersten Passkey anlegen.`);
    }
    // neuer Zufallswert: nur diese Einrichtungs-/Notfall-Sitzung gilt, bis damit ein Passkey angelegt ist
    auth.sitzungSetzen(res, config, { art: passkey.anzahl(db) > 0 ? 'notfall' : 'einrichtung', nonce: auth.zugangSitzungNeu(db) });
    return res.redirect('/geraete?einrichten=1');
  });

  app.post('/logout', (req, res) => {
    // serverseitig abmelden: neuer Zufallswert für diesen Passkey → auch
    // kopierte Cookies dieses Passkeys sind sofort ungültig
    const s = auth.sitzungLesen(config.SESSION_SECRET, auth.sitzungsCookie(req, config));
    if (s && s.art === 'voll' && s.passkey > 0 && passkey.sitzungNonce(db, s.passkey) === s.nonce) passkey.nonceErneuern(db, s.passkey);
    if (s && auth.nurEinrichten(s.art)) auth.zugangSitzungBeenden(db); // Einrichtungs-/Notfall-Sitzung endet sofort
    // offene Live-Verbindungen und Kamera-Streams dieser Sitzung sofort beenden
    if (s && ctx.sse && typeof ctx.sse.sitzungenPruefen === 'function') ctx.sse.sitzungenPruefen();
    if (s && typeof ctx.kameraSitzungenPruefen === 'function') ctx.kameraSitzungenPruefen();
    auth.cookieLoeschen(res, config);
    res.redirect('/login');
  });
}

module.exports = { seiteLogin, anmeldeRouten };
