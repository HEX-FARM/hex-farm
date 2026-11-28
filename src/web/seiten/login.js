// ============================================================
//  Login-Seite (ohne Tabs) und Anmelde-Routen.
//  • Gibt es einen Passkey: „Mit Passkey anmelden" (Touch ID). Ohne Passkey am
//    Gerät nur mit Notfall-Code (node tools/zugang-notfall.js auf dem HEX-FARM-Rechner),
//    mit LOGIN_HASH zusätzlich mit dem Passwort.
//  • Noch kein Passkey: einmal mit dem Einrichtungscode (von hex-farm access bzw. tools/zugang-notfall.js) –
//    oder, wenn LOGIN_HASH gesetzt ist, mit dem Passwort – anmelden → Einrichtungs-
//    Sitzung (15 min), in der nur ein Passkey angelegt werden kann (/geraete).
//    Mit Notfall-Code: Sitzungsart „notfall", sonst gleich.
//  Die Passkey-API selbst liegt in seiten/geraete.js.
//  Aussehen: eine Karte in der Mitte (400 px), oben das dunkle Band mit Sechseck und goldener
//  Wortmarke wie in der Seitenleiste; folgt der gewählten Darstellung (thema.js), Symbol-Links im
//  <head> (sonst fragt der Browser /favicon.ico ab).
// ============================================================
const { esc, CSS, STAND, LOGO, jsonFuerScript } = require('../rahmen');
const auth = require('../auth');
const passkey = require('../passkey');
const { zugang } = require('../../config');
const { t, tx, th, aktuell, clientTexte } = require('../../sprache');

// Befehl für einen neuen Code (Notfall- oder Einrichtungscode, je nachdem ob es Passkeys gibt)
const CODE_BEFEHL = () => th('{befehl} (or in the HEX-FARM folder {werkzeug})', { befehl: `<span class="mono">${esc(auth.ZUGANG_BEFEHL)}</span>`, werkzeug: '<span class="mono">node tools/zugang-notfall.js</span>' });

// Deutsch: Texte für passkey.js (wie rahmen.js)
const texteSkript = () => {
  const texte = clientTexte();
  return texte && Object.keys(texte).length ? `\n<script type="application/json" id="texte">${jsonFuerScript(texte)}</script>` : '';
};

function seiteLogin({
  weiter = '/', fehler = '', meldung = '', nichtEingerichtet = false, passkeys = 0, origin = '', loginAus = false, mitPasswort = false,
} = {}) {
  // art: 'passwort' (erster Passkey per Passwort) · 'einrichtung' (erster Passkey per Einrichtungscode) · 'notfall'
  const formular = (art) => {
    const mitCode = art !== 'passwort';
    const pw = art === 'passwort' || (art === 'notfall' && mitPasswort);
    const knopf = { passwort: tx('Continue – set up a passkey'), einrichtung: tx('Continue – set up a passkey'), notfall: tx('Sign in with an emergency code') }[art];
    return `
    <form method="post" action="/login" class="${art === 'notfall' ? 'notfall' : ''}">
      <input type="hidden" name="weiter" value="${esc(weiter)}">
      ${mitCode ? `<label for="code">${art === 'notfall' ? tx('Emergency code') : tx('Setup code')}</label>
      <input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" required${art === 'einrichtung' ? ' autofocus' : ''}>` : ''}
      ${pw ? `<label for="pw">${tx('Password')}</label>
      <input id="pw" name="passwort" type="password" autocomplete="current-password" ${art === 'passwort' ? 'autofocus' : ''} required>` : ''}
      <button class="${art === 'notfall' ? 'haupt' : 'gold'}" type="submit">${knopf}</button>
    </form>`;
  };

  let inhalt;
  if (nichtEingerichtet) {
    inhalt = `<div class="warn">${th('Sign-in is not ready: HEX-FARM could not create a session key (data folder not writable?). Please look at the HEX-FARM log – or set {secret} in the {env} – and restart HEX-FARM.', { secret: '<span class="mono">SESSION_SECRET</span>', env: '<span class="mono">.env</span>' })}</div>`;
  } else if (passkeys > 0) {
    inhalt = `
    <button id="passkey-anmelden" class="gold gross" type="button" data-weiter="${esc(weiter)}">${tx('Sign in with a passkey (Touch ID)')}</button>
    <p id="passkey-meldung" class="klein" role="status" aria-live="polite"></p>
    <details class="notfall-box"${fehler ? ' open' : ''}>
      <summary>${tx('No passkey on this device? Emergency sign-in')}</summary>
      <p class="klein">${th('Run on the HEX-FARM computer: {befehl}.', { befehl: CODE_BEFEHL() })}
      ${tx('The code is valid for 15 minutes and only once. Then you create a new passkey on this device.')}</p>
      ${formular('notfall')}
    </details>`;
  } else if (mitPasswort) {
    inhalt = `
    <div class="info">${th('No passkey created yet. Sign in {b}once{b_end} with the password and then create a passkey (Touch ID) right away. After that, signing in with the password is off.', { b: '<b>', b_end: '</b>' })}</div>
    ${formular('passwort')}`;
  } else {
    inhalt = `
    <div class="info">${th('Welcome! No passkey created yet. Enter the {b}setup code{b_end} and then create a passkey (Touch ID) right away. You create the code on the HEX-FARM computer with {befehl}; it is valid for 60 minutes and only once.', { b: '<b>', b_end: '</b>', befehl: CODE_BEFEHL() })}</div>
    ${formular('einrichtung')}`;
  }

  return `<!doctype html>
<html lang="${aktuell()}"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#1c1c1c">
<link rel="manifest" href="/static/manifest.webmanifest">
<link rel="icon" href="/static/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<title>HEX-FARM · ${tx('Sign in')}</title>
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
    <h1 id="login-titel">${tx('Sign in')}</h1>
    ${loginAus ? `<div class="info">${tx('LOGIN_OFF=1 (development): sign-in is switched off.')}</div>` : ''}
    ${meldung ? `<div class="meldung">${esc(meldung)}</div>` : ''}
    ${fehler ? `<div class="fehlerbox">${esc(fehler)}</div>` : ''}
    <div class="warn" id="passkey-unsicher" hidden>${th('Passkeys need a secure connection. Open HEX-FARM via {adresse} (https over Tailscale or http://localhost on the Mac).', { adresse: `<a class="mono" href="${esc(origin)}/login">${esc(origin)}</a>` })}</div>
    ${inhalt}
    </div>
  </section>
</main>${texteSkript()}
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
      return res.status(429).send(seite(req, { fehler: t('Too many failed attempts. Please wait 10 minutes.') }));
    }
    const mitPasswort = auth.mitPasswort(config);
    // ohne LOGIN_HASH gibt es kein Passwort – ein mitgeschicktes zählt nicht
    const passwortOk = mitPasswort && auth.passwortPruefen(String(req.body.passwort || ''), config.LOGIN_HASH);
    const code = String(req.body.code || '');
    if (passkey.anzahl(db) > 0) {
      // Passwort-Anmeldung ist aus – nur mit gültigem Notfall-Code (mit LOGIN_HASH: Code und Passwort müssen stimmen)
      if (!code) {
        return res.status(403).send(seite(req, { fehler: t('Since there is a passkey, signing in only works with a passkey – or with an emergency code.') }));
      }
      const codeOk = passkey.notfallCodeGueltig(db, code);
      if ((mitPasswort && !passwortOk) || !codeOk || !passkey.notfallCodeEinloesen(db, code)) {
        auth.fehlversuchGeheim(ip);
        return res.status(401).send(seite(req, { fehler: mitPasswort
          ? t('Emergency code or password wrong (or the code has expired/been used).')
          : t('Emergency code wrong, expired or already used.') }));
      }
      ctx.log.warn(`[access] Emergency sign-in from ${ip} – create a new passkey now.`);
    } else if (mitPasswort) {
      if (!passwortOk) {
        auth.fehlversuchGeheim(ip);
        return res.status(401).send(seite(req, { fehler: t('Password wrong.') }));
      }
    } else if (!passkey.zugangsCodeGueltig(db, code, 'einrichtung') || !passkey.zugangsCodeEinloesen(db, code, 'einrichtung')) {
      auth.fehlversuchGeheim(ip);
      return res.status(401).send(seite(req, { fehler: t('Setup code wrong, expired or already used. You get a new one on the HEX-FARM computer with: {befehl}', { befehl: auth.ZUGANG_BEFEHL }) }));
    } else {
      ctx.log.log(`[access] Setup code redeemed from ${ip} – now create the first passkey.`);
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
