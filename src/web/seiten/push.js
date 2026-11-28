// ============================================================
//  PUSH – Routen und Einstellungs-Abschnitt.
//    GET  /sw.js                        Service Worker (ohne Login, siehe auth OFFEN)
//    POST /api/push/abo                 Abo dieses Geräts speichern (JSON)
//    POST /api/push/abo/loeschen        Abo löschen (JSON, endpoint)
//    POST /api/push/test                Testmeldung an alle Geräte
//    POST /einstellungen/push           Anlässe + Ruhezeit
//    POST /einstellungen/push/abo/:id/entfernen
//  abschnitt(ctx) → Karte für die Einstellungen (public/push.js): Dieses Gerät (ein/Test/aus),
//  Geräte, Anlässe mit Ruhezeit, letzte Meldungen
// ============================================================
const fs = require('fs');
const path = require('path');
const { esc } = require('../rahmen');
const { abschnitt: karte, mikroLabel, leer } = require('../muster');
const auth = require('../auth');
const { datumZeit } = require('../format');
const { zugang } = require('../../config');
const melder = require('../../push/melder');
const { t, tx, th, T } = require('../../sprache');

const SW_DATEI = path.join(__dirname, '..', 'public', 'sw.js');

const STATUS_TEXT = {
  gesendet: T('sent'), test: T('Test'), aus: T('reason off'), ruhezeit: T('Quiet hours'), grenze: T('Limit'),
  keine_abos: T('no device'), fehler: T('Error'),
};

const hostVon = (url) => {
  try { return new URL(url).host; } catch (e) { return '?'; }
};

function abschnitt(ctx) {
  const p = ctx.dienste && ctx.dienste.push;
  const z = zugang(ctx.config);
  if (!p) return karte({ titel: t('Push notifications'), id: 'push', inhalt: `<p class="leer">${tx('Push service not loaded.')}</p>` });
  const e = p.einstellungen();
  const abos = p.abos();
  const meldungen = p.meldungen(15);
  // eine Zeile je Gerät (am Handy eine Karte: Name oben, darunter beschriftet)
  const aboZeile = (a) => `<tr class="${a.aktiv ? '' : 'pruefen'}">
      <td>${esc(a.geraet || t('Device'))}${a.aktiv ? '' : ` <span class="klein">(${tx('off')})</span>`}
        <div class="klein mono">${esc(hostVon(a.endpoint))}</div>
        ${a.sitzung_beendet ? `<div class="klein">${tx('added in a session that has ended since – if you open the settings on this device, the note goes away; if you do not know the device: remove it')}</div>` : ''}</td>
      <td class="l" data-label="${esc(t('since'))}">${esc(datumZeit(a.erstellt))}</td>
      <td class="l" data-label="${esc(t('last delivered'))}">${a.zuletzt_ok ? esc(datumZeit(a.zuletzt_ok)) : '–'}</td>
      <td class="l klein${a.letzter_fehler ? '' : ' leer-zelle'}" data-label="${esc(t('Error'))}">${esc(a.letzter_fehler || '')}</td>
      <td class="l aktionen-zelle"><form method="post" action="/einstellungen/push/abo/${a.id}/entfernen" data-bestaetigen="${esc(t('Remove the device from the push list?'))}">
        <button class="klein aus" type="submit">${tx('Remove')}</button></form></td></tr>`;

  return karte({
    titel: t('Push notifications'), anzahl: abos.length || null, id: 'push',
    attribute: { 'data-vapid': p.oeffentlicherSchluessel || '', 'data-origin': z.origin },
    inhalt: `
  ${p.bereit ? '' : `<div class="warn">${tx('Push is off: {grund} Then restart HEX-FARM.', { grund: t(p.grund) })}</div>`}
  <p class="klein">${tx('Notifications arrive even when HEX-FARM is closed.')}
    <b>iPhone</b> ${tx('(from iOS 16.4): open HEX-FARM in Safari → Share → “Add to Home Screen”, start the app from there and switch it on here.')}
    <b>Mac</b>: ${tx('switch it on in Chrome (Chrome has to be running).')}
    ${tx('The content is end-to-end encrypted; for this HEX-FARM only talks to the push service of the device (iPhone: Apple, Chrome: Google).')}</p>
  ${mikroLabel(t('This device'), { ebene: 3 })}
  <p id="push-status" class="klein" role="status" aria-live="polite"></p>
  <div class="push-knoepfe">
    <button type="button" id="push-an" class="klein gold"${p.bereit ? '' : ' disabled'}>${tx('Switch on push on this device')}</button>
    <button type="button" id="push-test" class="klein haupt"${p.bereit ? '' : ' disabled'}>${tx('Send a test notification')}</button>
    <button type="button" id="push-aus" class="klein zweit"${p.bereit ? '' : ' disabled'}>${tx('Switch off on this device')}</button>
  </div>
  ${mikroLabel(t('Devices'), { ebene: 3 })}
  ${abos.length ? `<div class="breit"><table class="tabelle karten-handy"><thead><tr><th>${tx('Device')}</th><th class="l">${tx('since')}</th><th class="l">${tx('last delivered')}</th>
    <th class="l">${tx('Error')}</th><th class="l"><span class="vh">${tx('Action')}</span></th></tr></thead><tbody>${abos.map(aboZeile).join('')}</tbody></table></div>`
    : leer({ symbol: 'glocke', text: t('No device signed up yet.') })}
  ${mikroLabel(t('Reasons'), { ebene: 3 })}
  ${e.neuAufgeteilt ? `<div class="warn">${tx('Since version 0.4.0 the reasons are split differently: “Failed / failed start” and “Cancelled (own cancel)” are separate, “Spool empty” and “Filament stuck” belong to “Pause, …” (so far they came as “Fault”). Please check the boxes once and save.')}</div>` : ''}
  <form method="post" action="/einstellungen/push" class="push-anlaesse">
    <div class="haken-liste">
    ${melder.KATEGORIEN.map((k) => `<label class="haken"><input type="checkbox" name="kat_${esc(k.name)}"${e.kategorien[k.name] ? ' checked' : ''}> ${esc(t(k.titel))}</label>`).join('')}
    </div>
    <div class="ruhezeit einsatz">
      <label class="haken"><input type="checkbox" name="ruhe_an"${e.ruhe.an ? ' checked' : ''}> ${tx('Quiet hours')}</label>
      <label>${tx('from')}<input name="ruhe_von" value="${esc(e.ruhe.von)}" pattern="[0-2][0-9]:[0-5][0-9]" inputmode="numeric"></label>
      <label>${tx('to')}<input name="ruhe_bis" value="${esc(e.ruhe.bis)}" pattern="[0-2][0-9]:[0-5][0-9]" inputmode="numeric"></label>
      <label class="haken dringend"><input type="checkbox" name="ruhe_dringend"${e.ruhe.dringendTrotzdem ? ' checked' : ''}> ${tx('Urgent ones also in quiet hours (fault, failed, spool empty, filament stuck)')}</label>
    </div>
    <div><button class="klein haupt" type="submit">${tx('Save')}</button></div>
  </form>
  <p class="klein">${tx('Same printer and reason at most every 10 minutes (offline: 60 minutes; every print end on its own), in total at most 30 notifications per hour.')}
    ${tx('A print end arrives after about 1.5 minutes – before that HEX-FARM checks whether it really was one.')}</p>
  ${meldungen.length ? `<details><summary>${tx('Recent notifications')}</summary><div class="breit"><table class="tabelle"><tbody>
    ${meldungen.map((m) => `<tr><td>${esc(datumZeit(m.zeit))}</td><td class="l">${esc(m.titel)}<div class="klein">${esc(m.text || '').replace(/\n/g, ' · ')}</div></td>
      <td class="l klein">${esc(STATUS_TEXT[m.status] ? t(STATUS_TEXT[m.status]) : m.status)}${m.empfaenger ? ` · ${m.empfaenger}` : ''}</td></tr>`).join('')}
  </tbody></table></div></details>` : ''}`,
  });
}

function routen(app, ctx) {
  const log = ctx.log || console;
  const dienst = () => ctx.dienste && ctx.dienste.push;
  let sw = null;
  try { sw = fs.readFileSync(SW_DATEI, 'utf8'); } catch (e) { log.error(`[push] ${SW_DATEI} is missing`); }

  app.get('/sw.js', (req, res) => {
    if (!sw) return res.status(404).send(t('Not found'));
    res.set({
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/',
    });
    return res.send(sw);
  });

  const json = (fn) => async (req, res) => {
    const p = dienst();
    if (!p) return res.status(503).json({ ok: false, meldung: t('Push service not loaded.') });
    try {
      return res.json({ ok: true, ...(await fn(p, req)) });
    } catch (e) {
      return res.status(400).json({ ok: false, meldung: String(e.message || e).slice(0, 200) });
    }
  };

  app.post('/api/push/abo', json((p, req) => ({
    id: p.aboSpeichern(req.body || {}, {
      passkeyId: req.sitzung && req.sitzung.passkey > 0 ? req.sitzung.passkey : null,
      sitzungNonce: req.sitzung && req.sitzung.passkey > 0 ? req.sitzung.nonce : null,
    }),
  })));
  app.post('/api/push/abo/loeschen', json((p, req) => ({ geloescht: p.aboLoeschen({ endpoint: req.body && req.body.endpoint }) })));
  app.post('/api/push/test', async (req, res) => {
    const p = dienst();
    if (!p) return res.status(503).json({ ok: false, meldung: t('Push service not loaded.') });
    try {
      const erg = await p.test();
      return res.status(erg.ok ? 200 : 400).json(erg);
    } catch (e) {
      log.error(`[push] Test: ${e.message}`);
      return res.status(500).json({ ok: false, meldung: t('Internal error – see the log.') });
    }
  });

  const zurueck = (res, m, f) => res.redirect(`/einstellungen?${m ? `m=${encodeURIComponent(m)}` : `f=${encodeURIComponent(f)}`}#push`);
  app.post('/einstellungen/push', (req, res) => {
    const p = dienst();
    if (!p) return zurueck(res, null, t('Push service not loaded.'));
    try {
      p.einstellungenSpeichern(req.body || {});
      return zurueck(res, t('Push settings saved.'));
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });
  app.post('/einstellungen/push/abo/:id/entfernen', (req, res) => {
    const p = dienst();
    if (!p) return zurueck(res, null, t('Push service not loaded.'));
    // fremde Geräte (anderer Passkey) nur mit frischer Touch-ID-Bestätigung entfernen
    const abo = ctx.db.prepare('SELECT passkey_id FROM push_abo WHERE id = ?').get(Number(req.params.id));
    const eigenes = abo && req.sitzung && abo.passkey_id && abo.passkey_id === req.sitzung.passkey;
    if (abo && !eigenes && !auth.stufeGueltig(req, ctx.config)) {
      return zurueck(res, null, t('Removing other devices needs a fresh confirmation with Touch ID.'));
    }
    return p.aboLoeschen({ id: Number(req.params.id) }) ? zurueck(res, t('Device removed.')) : zurueck(res, null, t('Device not found.'));
  });
}

module.exports = { routen, abschnitt };
