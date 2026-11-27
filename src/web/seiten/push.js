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

const SW_DATEI = path.join(__dirname, '..', 'public', 'sw.js');

const STATUS_TEXT = {
  gesendet: 'gesendet', test: 'Test', aus: 'Anlass aus', ruhezeit: 'Ruhezeit', grenze: 'Obergrenze',
  keine_abos: 'kein Gerät', fehler: 'Fehler',
};

const hostVon = (url) => {
  try { return new URL(url).host; } catch (e) { return '?'; }
};

function abschnitt(ctx) {
  const p = ctx.dienste && ctx.dienste.push;
  const z = zugang(ctx.config);
  if (!p) return karte({ titel: 'Push-Meldungen', id: 'push', inhalt: '<p class="leer">Push-Dienst nicht geladen.</p>' });
  const e = p.einstellungen();
  const abos = p.abos();
  const meldungen = p.meldungen(15);
  // eine Zeile je Gerät (am Handy eine Karte: Name oben, darunter beschriftet)
  const aboZeile = (a) => `<tr class="${a.aktiv ? '' : 'pruefen'}">
      <td>${esc(a.geraet || 'Gerät')}${a.aktiv ? '' : ' <span class="klein">(aus)</span>'}
        <div class="klein mono">${esc(hostVon(a.endpoint))}</div>
        ${a.sitzung_beendet ? `<div class="klein">angelegt in einer inzwischen beendeten Sitzung – öffnest du die Einstellungen
          auf diesem Gerät, ist der Hinweis weg; kennst du das Gerät nicht: entfernen</div>` : ''}</td>
      <td class="l" data-label="seit">${esc(datumZeit(a.erstellt))}</td>
      <td class="l" data-label="zuletzt zugestellt">${a.zuletzt_ok ? esc(datumZeit(a.zuletzt_ok)) : '–'}</td>
      <td class="l klein${a.letzter_fehler ? '' : ' leer-zelle'}" data-label="Fehler">${esc(a.letzter_fehler || '')}</td>
      <td class="l aktionen-zelle"><form method="post" action="/einstellungen/push/abo/${a.id}/entfernen" data-bestaetigen="Gerät aus der Push-Liste entfernen?">
        <button class="klein aus" type="submit">Entfernen</button></form></td></tr>`;

  return karte({
    titel: 'Push-Meldungen', anzahl: abos.length || null, id: 'push',
    attribute: { 'data-vapid': p.oeffentlicherSchluessel || '', 'data-origin': z.origin },
    inhalt: `
  ${p.bereit ? '' : `<div class="warn">Push ist aus: ${esc(p.grund)} Danach HEX-FARM neu starten.</div>`}
  <p class="klein">Meldungen kommen auch, wenn HEX-FARM geschlossen ist.
    <b>iPhone</b> (ab iOS 16.4): HEX-FARM in Safari öffnen → Teilen → „Zum Home-Bildschirm“, die App von dort starten und hier einschalten.
    <b>Mac</b>: in Chrome einschalten (Chrome muss laufen).
    Der Inhalt ist Ende-zu-Ende verschlüsselt; HEX-FARM spricht dafür nur mit dem Push-Dienst des Geräts (iPhone: Apple, Chrome: Google).</p>
  ${mikroLabel('Dieses Gerät', { ebene: 3 })}
  <p id="push-status" class="klein" role="status" aria-live="polite"></p>
  <div class="push-knoepfe">
    <button type="button" id="push-an" class="klein gold"${p.bereit ? '' : ' disabled'}>Push auf diesem Gerät einschalten</button>
    <button type="button" id="push-test" class="klein haupt"${p.bereit ? '' : ' disabled'}>Testmeldung senden</button>
    <button type="button" id="push-aus" class="klein zweit"${p.bereit ? '' : ' disabled'}>Auf diesem Gerät ausschalten</button>
  </div>
  ${mikroLabel('Geräte', { ebene: 3 })}
  ${abos.length ? `<div class="breit"><table class="tabelle karten-handy"><thead><tr><th>Gerät</th><th class="l">seit</th><th class="l">zuletzt zugestellt</th>
    <th class="l">Fehler</th><th class="l"><span class="vh">Aktion</span></th></tr></thead><tbody>${abos.map(aboZeile).join('')}</tbody></table></div>`
    : leer({ symbol: 'glocke', text: 'Noch kein Gerät angemeldet.' })}
  ${mikroLabel('Anlässe', { ebene: 3 })}
  ${e.neuAufgeteilt ? `<div class="warn">Seit Version 0.4.0 sind die Anlässe neu aufgeteilt: „Fehlschlag / Fehlstart“ und „Abgebrochen (eigener Abbruch)“
    sind getrennt, „Rolle leer“ und „Filament klemmt“ gehören zu „Pause, …“ (bisher kamen sie als „Störung“). Bitte die Haken einmal prüfen und speichern.</div>` : ''}
  <form method="post" action="/einstellungen/push" class="push-anlaesse">
    <div class="haken-liste">
    ${melder.KATEGORIEN.map((k) => `<label class="haken"><input type="checkbox" name="kat_${esc(k.name)}"${e.kategorien[k.name] ? ' checked' : ''}> ${esc(k.titel)}</label>`).join('')}
    </div>
    <div class="ruhezeit einsatz">
      <label class="haken"><input type="checkbox" name="ruhe_an"${e.ruhe.an ? ' checked' : ''}> Ruhezeit</label>
      <label>von<input name="ruhe_von" value="${esc(e.ruhe.von)}" pattern="[0-2][0-9]:[0-5][0-9]" inputmode="numeric"></label>
      <label>bis<input name="ruhe_bis" value="${esc(e.ruhe.bis)}" pattern="[0-2][0-9]:[0-5][0-9]" inputmode="numeric"></label>
      <label class="haken dringend"><input type="checkbox" name="ruhe_dringend"${e.ruhe.dringendTrotzdem ? ' checked' : ''}> Dringendes auch in der Ruhezeit (Störung, Fehlschlag, Rolle leer, Filament klemmt)</label>
    </div>
    <div><button class="klein haupt" type="submit">Speichern</button></div>
  </form>
  <p class="klein">Gleicher Drucker und Anlass höchstens alle 10 Minuten (offline: 60 Minuten; jedes Druckende einzeln), insgesamt höchstens 30 Meldungen je Stunde.
    Ein Druckende kommt nach etwa 1,5 Minuten – vorher prüft HEX-FARM, ob es wirklich eins war.</p>
  ${meldungen.length ? `<details><summary>Letzte Meldungen</summary><div class="breit"><table class="tabelle"><tbody>
    ${meldungen.map((m) => `<tr><td>${esc(datumZeit(m.zeit))}</td><td class="l">${esc(m.titel)}<div class="klein">${esc(m.text || '').replace(/\n/g, ' · ')}</div></td>
      <td class="l klein">${esc(STATUS_TEXT[m.status] || m.status)}${m.empfaenger ? ` · ${m.empfaenger}` : ''}</td></tr>`).join('')}
  </tbody></table></div></details>` : ''}`,
  });
}

function routen(app, ctx) {
  const log = ctx.log || console;
  const dienst = () => ctx.dienste && ctx.dienste.push;
  let sw = null;
  try { sw = fs.readFileSync(SW_DATEI, 'utf8'); } catch (e) { log.error(`[push] ${SW_DATEI} fehlt`); }

  app.get('/sw.js', (req, res) => {
    if (!sw) return res.status(404).send('Nicht gefunden');
    res.set({
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/',
    });
    return res.send(sw);
  });

  const json = (fn) => async (req, res) => {
    const p = dienst();
    if (!p) return res.status(503).json({ ok: false, meldung: 'Push-Dienst nicht geladen.' });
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
    if (!p) return res.status(503).json({ ok: false, meldung: 'Push-Dienst nicht geladen.' });
    try {
      const erg = await p.test();
      return res.status(erg.ok ? 200 : 400).json(erg);
    } catch (e) {
      log.error(`[push] Test: ${e.message}`);
      return res.status(500).json({ ok: false, meldung: 'Interner Fehler – siehe Log.' });
    }
  });

  const zurueck = (res, m, f) => res.redirect(`/einstellungen?${m ? `m=${encodeURIComponent(m)}` : `f=${encodeURIComponent(f)}`}#push`);
  app.post('/einstellungen/push', (req, res) => {
    const p = dienst();
    if (!p) return zurueck(res, null, 'Push-Dienst nicht geladen.');
    try {
      p.einstellungenSpeichern(req.body || {});
      return zurueck(res, 'Push-Einstellungen gespeichert.');
    } catch (e) {
      return zurueck(res, null, e.message);
    }
  });
  app.post('/einstellungen/push/abo/:id/entfernen', (req, res) => {
    const p = dienst();
    if (!p) return zurueck(res, null, 'Push-Dienst nicht geladen.');
    // fremde Geräte (anderer Passkey) nur mit frischer Touch-ID-Bestätigung entfernen
    const abo = ctx.db.prepare('SELECT passkey_id FROM push_abo WHERE id = ?').get(Number(req.params.id));
    const eigenes = abo && req.sitzung && abo.passkey_id && abo.passkey_id === req.sitzung.passkey;
    if (abo && !eigenes && !auth.stufeGueltig(req, ctx.config)) {
      return zurueck(res, null, 'Fremde Geräte entfernen braucht eine frische Bestätigung mit Touch ID.');
    }
    return p.aboLoeschen({ id: Number(req.params.id) }) ? zurueck(res, 'Gerät entfernt.') : zurueck(res, null, 'Gerät nicht gefunden.');
  });
}

module.exports = { routen, abschnitt };
