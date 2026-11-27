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
    const angaben = `<td class="l" data-label="angelegt">${esc(datumZeit(p.created))}</td>
      <td class="l" data-label="zuletzt benutzt">${p.last_used ? esc(datumZeit(p.last_used)) : '–'}</td>
      <td class="l klein" data-label="Art">${esc(transports.join(', ') || '–')}</td>`;
    if (einrichtung) return `<tr><td>${esc(p.name)}</td>${angaben}<td class="leer-zelle"></td></tr>`;
    return `<tr>
      <td><form method="post" action="/geraete/${p.id}/umbenennen" class="inline">
        <input name="name" value="${esc(p.name)}" maxlength="40" aria-label="Name" required>
        <button class="klein zweit" type="submit">Umbenennen</button></form>
        ${s.passkey === p.id ? '<span class="klein">· diese Sitzung</span>' : ''}</td>
      ${angaben}
      <td class="l aktionen-zelle"><form method="post" action="/geraete/${p.id}/entfernen"${stufeNoetig ? ' data-stufe="1"' : ''}
          data-bestaetigen="${esc(letzter ? `Das ist der LETZTE Passkey. Danach geht die Anmeldung wieder einmalig mit ${auth.mitPasswort(ctx.config) ? 'Passwort' : 'Einrichtungscode (hex-farm zugang)'}. Wirklich entfernen?` : `Passkey „${p.name}" entfernen?`)}">
        ${letzter ? '<label class="haken klein"><input type="checkbox" name="letzten" value="ja" required> letzten Passkey entfernen</label>' : ''}
        <button class="klein aus" type="submit">Entfernen</button></form></td>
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
    titel: 'Passkeys', anzahl: liste.length, id: 'geraete',
    attribute: { 'data-origin': z.origin, 'data-stufe': stufeNoetig ? '1' : '0', 'data-einrichtung': einrichtung ? '1' : '0' },
    inhalt: `
  ${einrichtung ? `<div class="info"><b>Jetzt einen Passkey anlegen.</b> Erst danach ist HEX-FARM nutzbar – die Anmeldung
    läuft ab dann mit Touch ID. Diese ${s.art === 'notfall' ? 'Notfall-' : 'Einrichtungs-'}Sitzung gilt ${auth.EINRICHTUNG_MIN} Minuten.
    ${s.art === 'notfall' ? 'Verlorene Geräte kannst du danach hier entfernen.' : ''}</div>` : ''}
  ${config.LOGIN_AUS ? '<div class="info">LOGIN_AUS=1 (Entwicklung): Anmeldung und Bestätigungen sind aus. Passkeys lassen sich trotzdem anlegen und ausprobieren.</div>' : ''}
  ${z.fehler ? `<div class="warn">${esc(z.fehler)}</div>` : ''}
  <div class="warn" id="passkey-unsicher" hidden>Passkeys brauchen eine sichere Verbindung und die richtige Adresse:
    <a class="mono" href="${esc(z.origin)}/geraete">${esc(z.origin)}</a>. Über <span class="mono">http://100.x…</span> oder eine andere Adresse geht es nicht.</div>
  <p class="klein">Anmelden nur mit Passkey (Touch ID/Face ID). Jeder Passkey gehört zu einem Gerät bzw. Schlüsselbund
    (iCloud, Google). Wird ein Passkey entfernt, endet auch jede Sitzung, die damit angemeldet wurde.
    Adresse: <span class="mono">${esc(z.origin)}</span> · Passkey-Domain (rpId): <span class="mono">${esc(z.rpId)}</span></p>
  ${liste.length ? `<div class="breit"><table class="tabelle karten-handy geraete-tabelle"><thead><tr><th>Name</th><th class="l">angelegt</th><th class="l">zuletzt benutzt</th>
    <th class="l">Art</th><th class="l"><span class="vh">Aktion</span></th></tr></thead><tbody>${liste.map(zeile).join('')}</tbody></table></div>`
    : leer({ symbol: 'schluessel', text: 'Noch kein Passkey angelegt.' })}
  ${mikroLabel('Neuer Passkey', { ebene: 3 })}
  <form id="passkey-neu">
    <label>Name des Geräts<input name="name" value="Mac · Chrome" maxlength="40" required></label>
    <button class="gold" type="submit">Passkey hinzufügen (Touch ID)</button>
  </form>
  <p id="passkey-meldung" class="klein" role="status" aria-live="polite"></p>
  ${stufeNoetig ? '<p class="klein">Hinzufügen und Entfernen verlangen eine frische Bestätigung mit einem vorhandenen Passkey (gilt 5 Minuten).</p>' : ''}`,
  })}
${einrichtung ? '' : abschnitt({
    titel: 'Notfall', id: 'notfall',
    inhalt: `<p class="klein">Kein Gerät mit Passkey zur Hand (z. B. neuer Mac)? Auf dem HEX-FARM-Rechner
  <span class="mono">hex-farm zugang</span> (bzw. im HEX-FARM-Ordner <span class="mono">node tools/zugang-notfall.js</span>) ausführen. Der Code gilt 15 Minuten und einmal${auth.mitPasswort(ctx.config) ? ', zusammen mit dem Passwort' : ''}. Danach auf dem neuen Gerät einen Passkey anlegen und alte, verlorene Passkeys hier entfernen.</p>
  <p><a class="knopf klein zweit" href="/einstellungen">${symbol('zurueck')}Einstellungen</a></p>`,
  })}`;
  return rahmen('geraete', inhalt, {
    titel: 'HEX-FARM · Geräte & Passkeys', meldung, fehler, skripte: ['passkey.js'], ...leiste(ctx),
    kopf: seitenKopf({
      symbol: 'schluessel', titel: 'Geräte & Passkeys', zurueck: { href: '/einstellungen', text: 'Einstellungen' },
      unterzeile: 'Anmelden mit Touch ID oder Face ID – je Gerät oder Schlüsselbund ein Passkey',
    }),
  });
}

function routen(app, ctx) {
  const { db, config } = ctx;
  const log = ctx.log || console;
  const challenges = new passkey.Herausforderungen();
  const z = zugang(config);
  if (z.fehler) log.warn(`[zugang] ${z.fehler}`);
  if (!config.LOGIN_AUS && z.origin.startsWith('http:') && !['localhost', '127.0.0.1', '[::1]'].includes(z.rpId)) {
    log.warn(`[zugang] PUBLIC_URL ist ${z.origin} – Passkeys brauchen https (tailscale serve) oder localhost.`);
  }

  const antwortFehler = (res, e, status = 400) => {
    if (!(e instanceof passkey.PasskeyFehler)) {
      log.error(`[passkey] ${e && e.stack ? e.stack : e}`);
      return res.status(500).json({ ok: false, meldung: 'Interner Fehler – siehe Log.' });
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
    if (!config.LOGIN_AUS && !auth.eingerichtet(config)) return res.status(503).json({ ok: false, meldung: 'Anmeldung nicht bereit (kein Sitzungsschlüssel – siehe Log).' });
    if (auth.gebremst(req.ip)) return res.status(429).json({ ok: false, meldung: 'Zu viele Fehlversuche. Bitte 10 Minuten warten.' });
    if (startGebremst(req.ip)) return res.status(429).json({ ok: false, meldung: 'Zu viele Anmeldeversuche. Bitte kurz warten.' });
    if (!passkey.anzahl(db)) return res.status(409).json({ ok: false, meldung: `Noch kein Passkey angelegt – erst ${auth.mitPasswort(config) ? 'einmal mit Passwort' : 'mit dem Einrichtungscode'} anmelden.` });
    const challenge = challenges.neu('anmelden');
    return res.json({ ok: true, optionen: passkey.anmeldeOptionen({ rpId: optionenBasis().rpId, challenge }) });
  });

  app.post('/api/passkey/anmelden/ende', (req, res) => {
    const ip = req.ip;
    if (auth.gebremst(ip)) return res.status(429).json({ ok: false, meldung: 'Zu viele Fehlversuche. Bitte 10 Minuten warten.' });
    try {
      const erg = passkey.anmeldungPruefen(req.body, {
        db, ...optionenBasis(), challengeEinloesen: (c) => challenges.einloesen(c, 'anmelden'),
      });
      passkey.benutzt(db, erg.passkey.id, erg.signCount);
      if (auth.eingerichtet(config)) auth.sitzungSetzen(res, config, { art: 'voll', passkey: erg.passkey.id, nonce: passkey.sitzungNonce(db, erg.passkey.id) });
      return res.json({ ok: true, weiter: auth.sichererPfad(req.body && req.body.weiter) });
    } catch (e) {
      // Eine abgelaufene/fremde Challenge ist kein Rateversuch – nicht als Fehlversuch zählen
      if (e instanceof passkey.PasskeyFehler && !/^Challenge unbekannt/.test(e.message)) auth.fehlversuch(ip);
      return antwortFehler(res, e, 401);
    }
  });

  // ---- Registrieren ----
  const registrierenErlaubt = (req) => {
    const s = req.sitzung || {};
    if (config.LOGIN_AUS || auth.nurEinrichten(s.art)) return null;
    if (s.art !== 'voll') return 'Nicht angemeldet';
    if (passkey.anzahl(db) > 0 && !auth.stufeGueltig(req, config)) return 'stufe';
    return null;
  };

  app.post('/api/passkey/registrieren/start', (req, res) => {
    const nein = registrierenErlaubt(req);
    if (nein === 'stufe') return res.status(403).json({ ok: false, stufe: true, meldung: 'Bitte zuerst mit Touch ID bestätigen.' });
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
      log.log(`[zugang] Passkey #${id} angelegt.`);
      // Einrichtung abgeschlossen → volle Sitzung, gebunden an den neuen Passkey
      const einrichtung = auth.nurEinrichten(s.art);
      if (einrichtung) auth.zugangSitzungBeenden(db); // die Einrichtungs-/Notfall-Sitzung gilt nur für diesen einen Passkey
      if (einrichtung && auth.eingerichtet(config)) auth.sitzungSetzen(res, config, { art: 'voll', passkey: id, nonce: passkey.sitzungNonce(db, id) });
      const weiter = einrichtung ? '/?m=Passkey%20angelegt%20%E2%80%93%20willkommen!' : '/geraete?m=Passkey%20angelegt.';
      return res.json({ ok: true, id, weiter: typeof ctx.meldungsZiel === 'function' ? ctx.meldungsZiel(weiter) : weiter });
    } catch (e) {
      return antwortFehler(res, e);
    }
  });

  // ---- Bestätigen (Step-up) ----
  app.post('/api/passkey/bestaetigen/start', (req, res) => {
    const s = req.sitzung || {};
    if (config.LOGIN_AUS) return res.json({ ok: true, frisch: true });
    if (s.art !== 'voll') return res.status(401).json({ ok: false, meldung: 'Nicht angemeldet' });
    if (auth.stufeGueltig(req, config)) return res.json({ ok: true, frisch: true });
    if (auth.gebremst(req.ip)) return res.status(429).json({ ok: false, meldung: 'Zu viele Fehlversuche. Bitte 10 Minuten warten.' });
    const challenge = challenges.neu('bestaetigen', { sitzung: sitzungsBindung(req, config) });
    return res.json({ ok: true, optionen: passkey.bestaetigungsOptionen(db, { rpId: optionenBasis().rpId, challenge }) });
  });

  app.post('/api/passkey/bestaetigen/ende', (req, res) => {
    const s = req.sitzung || {};
    if (config.LOGIN_AUS) return res.json({ ok: true });
    if (s.art !== 'voll') return res.status(401).json({ ok: false, meldung: 'Nicht angemeldet' });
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
    return ok ? zurueck(res, 'Umbenannt.') : zurueck(res, null, 'Passkey nicht gefunden.');
  });

  app.post('/geraete/:id/entfernen', (req, res) => {
    const id = Number(req.params.id);
    if (!auth.stufeGueltig(req, config)) return zurueck(res, null, 'Entfernen braucht eine frische Bestätigung mit Touch ID – bitte erneut tippen.');
    const pk = passkey.holen(db, id);
    if (!pk) return zurueck(res, null, 'Passkey nicht gefunden.');
    const anzahl = passkey.anzahl(db);
    if (anzahl <= 1 && req.body.letzten !== 'ja') {
      return zurueck(res, null, 'Das ist der letzte Passkey. Zum Entfernen das Häkchen „letzten Passkey entfernen" setzen.');
    }
    passkey.entfernen(db, id);
    db.prepare('DELETE FROM push_abo WHERE passkey_id = ?').run(id); // Push an dieses Gerät beenden
    if (ctx.sse && typeof ctx.sse.sitzungenPruefen === 'function') ctx.sse.sitzungenPruefen(); // offene Live-Verbindungen
    if (typeof ctx.kameraSitzungenPruefen === 'function') ctx.kameraSitzungenPruefen(); // und Kamera-Streams
    log.warn(`[zugang] Passkey #${id} entfernt.`);
    const s = req.sitzung || {};
    if (!config.LOGIN_AUS && s.passkey === id) {
      auth.cookieLoeschen(res, config);
      return res.redirect(`/login?m=${encodeURIComponent('Passkey entfernt – diese Sitzung ist beendet.')}`);
    }
    return zurueck(res, anzahl <= 1 ? `Letzter Passkey entfernt. Die Anmeldung geht jetzt wieder einmalig mit ${auth.mitPasswort(config) ? 'Passwort' : 'einem Einrichtungscode (hex-farm zugang)'} – gleich einen neuen Passkey anlegen.` : 'Passkey entfernt.');
  });
}

module.exports = { routen, seiteGeraete };
