// ============================================================
//  GERÄTE & PASSKEYS (/geraete) und die Passkey-API.
//
//  API (JSON, POST, nur von HEX-FARM selbst – herkunftPruefen):
//    /api/passkey/anmelden/start|ende       offen (Login), Bremse je IP
//    /api/passkey/registrieren/start|ende   angemeldet oder Einrichtungs-Sitzung;
//                                           mit vorhandenem Passkey nur nach Bestätigung
//    /api/passkey/bestaetigen/start|ende    Step-up → Cookie hexfarm_uv (5 min)
//  Seite: Liste, hinzufügen, umbenennen, entfernen (mit Bestätigung; der
//  letzte Passkey nur mit ausdrücklichem Häkchen). Zwei Karten: Passkeys (#geraete,
//  trägt data-origin/-stufe/-einrichtung für public/passkey.js) und Notfall.
// ============================================================
const crypto = require('crypto');
const { rahmen, esc } = require('../rahmen');
const { datumZeit } = require('../format');
const {
  seitenKopf, abschnitt, mikroLabel, leer,
} = require('../muster');
const { symbol } = require('../symbole');
const { leiste } = require('../abzeichen');
const auth = require('../auth');
const passkey = require('../passkey');
const { zugang } = require('../../config');
const { t, tx, th } = require('../../sprache');

const sitzungsBindung = (req, config) => {
  const c = auth.sitzungsCookie(req, config);
  return c ? crypto.createHash('sha256').update(c).digest('base64url') : 'ohne';
};

function seiteGeraete(ctx, req, { meldung = '', fehler = '' } = {}) {
  const { db, config } = ctx;
  const z = zugang(config);
  const s = req.sitzung || {};
  const liste = passkey.liste(db);
  const einrichtung = auth.nurEinrichten(s.art);
  const stufeNoetig = !config.LOGIN_AUS && !einrichtung && liste.length > 0;
  const zeile = (p) => {
    const letzter = liste.length === 1;
    const transports = (() => { try { return JSON.parse(p.transports || '[]'); } catch (e) { return []; } })();
    // Spalten am Handy als Karte beschriftet (data-label); der Name steht oben
    const angaben = `<td class="l" data-label="${esc(t('created'))}">${esc(datumZeit(p.created))}</td>
      <td class="l" data-label="${esc(t('last used'))}">${p.last_used ? esc(datumZeit(p.last_used)) : '–'}</td>
      <td class="l klein" data-label="${esc(t('Type'))}">${esc(transports.join(', ') || '–')}</td>`;
    if (einrichtung) return `<tr><td>${esc(p.name)}</td>${angaben}<td class="leer-zelle"></td></tr>`;
    return `<tr>
      <td><form method="post" action="/geraete/${p.id}/umbenennen" class="inline">
        <input name="name" value="${esc(p.name)}" maxlength="40" aria-label="${esc(t('Name'))}" required>
        <button class="klein zweit" type="submit">${tx('Rename')}</button></form>
        ${s.passkey === p.id ? `<span class="klein">· ${tx('this session')}</span>` : ''}</td>
      ${angaben}
      <td class="l aktionen-zelle"><form method="post" action="/geraete/${p.id}/entfernen"${stufeNoetig ? ' data-stufe="1"' : ''}
          data-bestaetigen="${esc(letzter ? t('This is the LAST passkey. After that, signing in works once again with {weg}. Really remove it?', { weg: auth.mitPasswort(ctx.config) ? t('the password') : t('a setup code ({befehl})', { befehl: auth.ZUGANG_BEFEHL }) }) : t('Remove passkey “{name}”?', { name: p.name }))}">
        ${letzter ? `<label class="haken klein"><input type="checkbox" name="letzten" value="ja" required> ${tx('remove the last passkey')}</label>` : ''}
        <button class="klein aus" type="submit">${tx('Remove')}</button></form></td>
    </tr>`;
  };

  const inhalt = `
<style>
  #geraete form.inline { display:flex; gap:6px; align-items:center; }
  #geraete form.inline input { min-width:0; flex:1; }
  #geraete [hidden] { display:none !important; }
  #geraete td { vertical-align:middle; }
  #passkey-neu { display:flex; flex-wrap:wrap; gap:8px; align-items:end; margin-top:4px; }
  #passkey-neu label { display:flex; flex-direction:column; gap:4px; font-size:13px; color:var(--leise); }
  #passkey-neu input { width:260px; max-width:100%; }
  .geraete-tabelle .haken { display:inline-flex; align-items:center; gap:6px; margin-right:8px; }
  @media (max-width:760px) {
    #passkey-neu label, #passkey-neu input, #passkey-neu button { width:100%; }
  }
</style>
${abschnitt({
    titel: t('Passkeys'), anzahl: liste.length, id: 'geraete',
    attribute: { 'data-origin': z.origin, 'data-stufe': stufeNoetig ? '1' : '0', 'data-einrichtung': einrichtung ? '1' : '0' },
    inhalt: `
  ${einrichtung ? `<div class="info"><b>${tx('Create a passkey now.')}</b> ${tx('Only then can HEX-FARM be used – from then on you sign in with Touch ID.')}
    ${s.art === 'notfall' ? tx('This emergency session is valid for {n} minutes.', { n: auth.EINRICHTUNG_MIN }) : tx('This setup session is valid for {n} minutes.', { n: auth.EINRICHTUNG_MIN })}
    ${s.art === 'notfall' ? tx('You can remove lost devices here afterwards.') : ''}</div>` : ''}
  ${config.LOGIN_AUS ? `<div class="info">${tx('LOGIN_OFF=1 (development): sign-in and confirmations are off. You can still create and try passkeys.')}</div>` : ''}
  ${z.fehler ? `<div class="warn">${esc(z.fehler)}</div>` : ''}
  <div class="warn" id="passkey-unsicher" hidden>${th('Passkeys need a secure connection and the right address: {adresse}. It does not work via {beispiel} or another address.', { adresse: `<a class="mono" href="${esc(z.origin)}/geraete">${esc(z.origin)}</a>`, beispiel: '<span class="mono">http://100.x…</span>' })}</div>
  <p class="klein">${tx('Sign in only with a passkey (Touch ID/Face ID). Each passkey belongs to a device or keychain (iCloud, Google). If a passkey is removed, every session signed in with it ends too.')}
    ${th('Address: {adresse} · passkey domain (rpId): {rpid}', { adresse: `<span class="mono">${esc(z.origin)}</span>`, rpid: `<span class="mono">${esc(z.rpId)}</span>` })}</p>
  ${liste.length ? `<div class="breit"><table class="tabelle karten-handy geraete-tabelle"><thead><tr><th>${tx('Name')}</th><th class="l">${tx('created')}</th><th class="l">${tx('last used')}</th>
    <th class="l">${tx('Type')}</th><th class="l"><span class="vh">${tx('Action')}</span></th></tr></thead><tbody>${liste.map(zeile).join('')}</tbody></table></div>`
    : leer({ symbol: 'schluessel', text: t('No passkey created yet.') })}
  ${mikroLabel(t('New passkey'), { ebene: 3 })}
  <form id="passkey-neu">
    <label>${tx('Name of the device')}<input name="name" value="Mac · Chrome" maxlength="40" required></label>
    <button class="gold" type="submit">${tx('Add passkey (Touch ID)')}</button>
  </form>
  <p id="passkey-meldung" class="klein" role="status" aria-live="polite"></p>
  ${stufeNoetig ? `<p class="klein">${tx('Adding and removing need a fresh confirmation with an existing passkey (valid for 5 minutes).')}</p>` : ''}`,
  })}
${einrichtung ? '' : abschnitt({
    titel: t('Emergency'), id: 'notfall',
    inhalt: `<p class="klein">${th('No device with a passkey at hand (e.g. a new Mac)? On the HEX-FARM computer run {befehl} (or in the HEX-FARM folder {werkzeug}).', { befehl: `<span class="mono">${esc(auth.ZUGANG_BEFEHL)}</span>`, werkzeug: '<span class="mono">node tools/zugang-notfall.js</span>' })} ${auth.mitPasswort(ctx.config) ? tx('The code is valid for 15 minutes and once, together with the password.') : tx('The code is valid for 15 minutes and once.')} ${tx('Then create a passkey on the new device and remove old, lost passkeys here.')}</p>
  <p><a class="knopf klein zweit" href="/einstellungen">${symbol('zurueck')}${tx('Settings')}</a></p>`,
  })}`;
  return rahmen('geraete', inhalt, {
    titel: `HEX-FARM · ${t('Devices & passkeys')}`, meldung, fehler, skripte: ['passkey.js'], ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'schluessel', titel: t('Devices & passkeys'), zurueck: { href: '/einstellungen', text: t('Settings') },
      unterzeile: t('Sign in with Touch ID or Face ID – one passkey per device or keychain'),
    }),
  });
}

function routen(app, ctx) {
  const { db, config } = ctx;
  const log = ctx.log || console;
  const challenges = new passkey.Herausforderungen();
  const z = zugang(config);
  if (z.fehler) log.warn(`[access] ${z.fehler}`);
  if (!config.LOGIN_AUS && z.origin.startsWith('http:') && !['localhost', '127.0.0.1', '[::1]'].includes(z.rpId)) {
    log.warn(`[access] PUBLIC_URL is ${z.origin} – passkeys need https (tailscale serve) or localhost.`);
  }

  const antwortFehler = (res, e, status = 400) => {
    if (!(e instanceof passkey.PasskeyFehler)) {
      log.error(`[passkey] ${e && e.stack ? e.stack : e}`);
      return res.status(500).json({ ok: false, meldung: t('Internal error – see the log.') });
    }
    return res.status(status).json({ ok: false, meldung: e.message });
  };
  const optionenBasis = () => ({ origin: zugang(config).origin, rpId: zugang(config).rpId });

  // ---- Anmelden (offen) ----
  // Eigene Bremse für das Anfordern von Challenges (30 je IP und 10 min) – offen
  // erreichbar, darf aber weder den Speicher fluten noch den Besitzer aussperren.
  const startAnfragen = new Map();
  const startGebremst = (ip, jetzt = Date.now()) => {
    const liste = (startAnfragen.get(ip) || []).filter((z) => jetzt - z < 600000);
    if (liste.length >= 30) { startAnfragen.set(ip, liste); return true; }
    liste.push(jetzt);
    startAnfragen.set(ip, liste);
    if (startAnfragen.size > 1000) startAnfragen.clear(); // Speicher begrenzen
    return false;
  };
  app.post('/api/passkey/anmelden/start', (req, res) => {
    if (!config.LOGIN_AUS && !auth.eingerichtet(config)) return res.status(503).json({ ok: false, meldung: t('Sign-in not ready (no session key – see the log).') });
    if (auth.gebremst(req.ip)) return res.status(429).json({ ok: false, meldung: t('Too many failed attempts. Please wait 10 minutes.') });
    if (startGebremst(req.ip)) return res.status(429).json({ ok: false, meldung: t('Too many sign-in attempts. Please wait a moment.') });
    if (!passkey.anzahl(db)) return res.status(409).json({ ok: false, meldung: auth.mitPasswort(config) ? t('No passkey created yet – first sign in once with the password.') : t('No passkey created yet – first sign in with the setup code.') });
    const challenge = challenges.neu('anmelden');
    return res.json({ ok: true, optionen: passkey.anmeldeOptionen({ rpId: optionenBasis().rpId, challenge }) });
  });

  app.post('/api/passkey/anmelden/ende', (req, res) => {
    const ip = req.ip;
    if (auth.gebremst(ip)) return res.status(429).json({ ok: false, meldung: t('Too many failed attempts. Please wait 10 minutes.') });
    try {
      const erg = passkey.anmeldungPruefen(req.body, {
        db, ...optionenBasis(), challengeEinloesen: (c) => challenges.einloesen(c, 'anmelden'),
      });
      passkey.benutzt(db, erg.passkey.id, erg.signCount);
      if (auth.eingerichtet(config)) auth.sitzungSetzen(res, config, { art: 'voll', passkey: erg.passkey.id, nonce: passkey.sitzungNonce(db, erg.passkey.id) });
      return res.json({ ok: true, weiter: auth.sichererPfad(req.body && req.body.weiter) });
    } catch (e) {
      // Eine abgelaufene/fremde Challenge ist kein Rateversuch – nicht als Fehlversuch zählen
      if (e instanceof passkey.PasskeyFehler && e.code !== 'challenge') auth.fehlversuch(ip);
      return antwortFehler(res, e, 401);
    }
  });

  // ---- Registrieren ----
  const registrierenErlaubt = (req) => {
    const s = req.sitzung || {};
    if (config.LOGIN_AUS || auth.nurEinrichten(s.art)) return null;
    if (s.art !== 'voll') return t('Not signed in');
    if (passkey.anzahl(db) > 0 && !auth.stufeGueltig(req, config)) return 'stufe';
    return null;
  };

  app.post('/api/passkey/registrieren/start', (req, res) => {
    const nein = registrierenErlaubt(req);
    if (nein === 'stufe') return res.status(403).json({ ok: false, stufe: true, meldung: t('Please confirm with Touch ID first.') });
    if (nein) return res.status(401).json({ ok: false, meldung: nein });
    const challenge = challenges.neu('registrieren', { sitzung: sitzungsBindung(req, config) });
    return res.json({ ok: true, optionen: passkey.registrierungsOptionen(db, { rpId: optionenBasis().rpId, challenge }) });
  });

  app.post('/api/passkey/registrieren/ende', (req, res) => {
    const s = req.sitzung || {};
    try {
      const erg = passkey.registrierungPruefen(req.body, {
        ...optionenBasis(), challengeEinloesen: (c) => challenges.einloesen(c, 'registrieren', { sitzung: sitzungsBindung(req, config) }),
      });
      const id = passkey.speichern(db, { ...erg, name: req.body && req.body.name });
      log.log(`[access] Passkey #${id} created.`);
      // Einrichtung abgeschlossen → volle Sitzung, gebunden an den neuen Passkey
      const einrichtung = auth.nurEinrichten(s.art);
      if (einrichtung) auth.zugangSitzungBeenden(db); // die Einrichtungs-/Notfall-Sitzung gilt nur für diesen einen Passkey
      if (einrichtung && auth.eingerichtet(config)) auth.sitzungSetzen(res, config, { art: 'voll', passkey: id, nonce: passkey.sitzungNonce(db, id) });
      const weiter = einrichtung ? `/?m=${encodeURIComponent(t('Passkey created – welcome!'))}` : `/geraete?m=${encodeURIComponent(t('Passkey created.'))}`;
      return res.json({ ok: true, id, weiter: typeof ctx.meldungsZiel === 'function' ? ctx.meldungsZiel(weiter) : weiter });
    } catch (e) {
      return antwortFehler(res, e);
    }
  });

  // ---- Bestätigen (Step-up) ----
  app.post('/api/passkey/bestaetigen/start', (req, res) => {
    const s = req.sitzung || {};
    if (config.LOGIN_AUS) return res.json({ ok: true, frisch: true });
    if (s.art !== 'voll') return res.status(401).json({ ok: false, meldung: t('Not signed in') });
    if (auth.stufeGueltig(req, config)) return res.json({ ok: true, frisch: true });
    if (auth.gebremst(req.ip)) return res.status(429).json({ ok: false, meldung: t('Too many failed attempts. Please wait 10 minutes.') });
    const challenge = challenges.neu('bestaetigen', { sitzung: sitzungsBindung(req, config) });
    return res.json({ ok: true, optionen: passkey.bestaetigungsOptionen(db, { rpId: optionenBasis().rpId, challenge }) });
  });

  app.post('/api/passkey/bestaetigen/ende', (req, res) => {
    const s = req.sitzung || {};
    if (config.LOGIN_AUS) return res.json({ ok: true });
    if (s.art !== 'voll') return res.status(401).json({ ok: false, meldung: t('Not signed in') });
    try {
      const erg = passkey.anmeldungPruefen(req.body, {
        db, ...optionenBasis(), challengeEinloesen: (c) => challenges.einloesen(c, 'bestaetigen', { sitzung: sitzungsBindung(req, config) }),
      });
      passkey.benutzt(db, erg.passkey.id, erg.signCount);
      auth.stufeSetzen(req, res, config);
      return res.json({ ok: true });
    } catch (e) {
      if (e instanceof passkey.PasskeyFehler) auth.fehlversuch(req.ip);
      return antwortFehler(res, e, 401);
    }
  });

  // ---- Seite ----
  const zurueck = (res, m, f) => res.redirect(`/geraete?${m ? `m=${encodeURIComponent(m)}` : `f=${encodeURIComponent(f)}`}`);

  app.get('/geraete', (req, res) => res.send(seiteGeraete(ctx, req, {
    meldung: typeof req.query.m === 'string' ? req.query.m.slice(0, 200) : '',
    fehler: typeof req.query.f === 'string' ? req.query.f.slice(0, 200) : '',
  })));

  app.post('/geraete/:id/umbenennen', (req, res) => {
    const ok = passkey.umbenennen(db, Number(req.params.id), req.body.name);
    return ok ? zurueck(res, t('Renamed.')) : zurueck(res, null, t('Passkey not found.'));
  });

  app.post('/geraete/:id/entfernen', (req, res) => {
    const id = Number(req.params.id);
    if (!auth.stufeGueltig(req, config)) return zurueck(res, null, t('Removing needs a fresh confirmation with Touch ID – please tap again.'));
    const pk = passkey.holen(db, id);
    if (!pk) return zurueck(res, null, t('Passkey not found.'));
    const anzahl = passkey.anzahl(db);
    if (anzahl <= 1 && req.body.letzten !== 'ja') {
      return zurueck(res, null, t('This is the last passkey. To remove it, tick “remove the last passkey”.'));
    }
    passkey.entfernen(db, id);
    db.prepare('DELETE FROM push_abo WHERE passkey_id = ?').run(id); // Push an dieses Gerät beenden
    if (ctx.sse && typeof ctx.sse.sitzungenPruefen === 'function') ctx.sse.sitzungenPruefen(); // offene Live-Verbindungen
    if (typeof ctx.kameraSitzungenPruefen === 'function') ctx.kameraSitzungenPruefen(); // und Kamera-Streams
    log.warn(`[access] Passkey #${id} removed.`);
    const s = req.sitzung || {};
    if (!config.LOGIN_AUS && s.passkey === id) {
      auth.cookieLoeschen(res, config);
      return res.redirect(`/login?m=${encodeURIComponent(t('Passkey removed – this session has ended.'))}`);
    }
    return zurueck(res, anzahl <= 1 ? t('Last passkey removed. Signing in now works once again with {weg} – create a new passkey right away.', { weg: auth.mitPasswort(config) ? t('the password') : t('a setup code ({befehl})', { befehl: auth.ZUGANG_BEFEHL }) }) : t('Passkey removed.'));
  });
}

module.exports = { routen, seiteGeraete };
