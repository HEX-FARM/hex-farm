// Push-Abschnitt in den Einstellungen: Geräte entfernen (fremde nur mit frischer Touch-ID-Bestätigung),
// Verhalten ohne Push-Dienst, Fehler beim Test, Anzeige
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { testDb, stillesLog } = require('./helfer/testDb');
const { miniApp, weiter } = require('./helfer/miniApp');
const { routen, abschnitt } = require('../src/web/seiten/push');
const webpush = require('../src/push/webpush');
const pushDienst = require('../src/push');
const auth = require('../src/web/auth');

const GEHEIM = 'g'.repeat(64);
const CONFIG = { SESSION_SECRET: GEHEIM, VAPID_PRIVAT: webpush.vapidErzeugen().privat, PUSH_KONTAKT: 'mailto:t@example.org' };

function geraet(nr) {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  return { endpoint: `https://web.push.apple.com/geraet${nr}`, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }, geraet: `iPhone ${nr}` };
}

// Sitzung wie nach dem Login: req.sitzung.passkey aus dem Test-Kopf; Cookies gehen unverändert durch
const mitSitzung = (app, ctx) => {
  app.use((req, res, next) => { req.sitzung = { passkey: Number(req.headers['x-passkey'] || 0) }; next(); });
  routen(app, ctx);
};

// gültiges Bestätigungs-Cookie (hexfarm_uv) für die Sitzung „sitzung", ausgestellt um „jetzt"
function stufeCookie(sitzung, jetzt = Date.now()) {
  let wert = null;
  auth.stufeSetzen({ headers: { cookie: `${auth.COOKIE}=${sitzung}` } }, { cookie: (name, w) => { wert = w; } }, CONFIG, jetzt);
  return `${auth.COOKIE}=${sitzung}; ${auth.COOKIE_STUFE}=${wert}`;
}

async function mitPush(fn, { dienst } = {}) {
  const db = testDb();
  const d = dienst === undefined ? pushDienst.erstellen({ db, config: CONFIG, log: stillesLog, dienste: {} }, { taktMs: 0 }) : dienst;
  const ctx = { db, config: CONFIG, log: stillesLog, dienste: d ? { push: d } : {} };
  const app = await miniApp(mitSitzung, ctx);
  const entfernen = async (id, kopf = {}) => weiter(await fetch(`${app.basis}/einstellungen/push/abo/${id}/entfernen`, { method: 'POST', redirect: 'manual', headers: kopf }));
  try {
    await fn({ db, d, ctx, app, entfernen });
  } finally {
    await app.stop();
  }
}

const aktiv = (db) => db.prepare('SELECT id FROM push_abo ORDER BY id').all().map((a) => a.id);

test('Gerät entfernen: eigenes sofort, fremdes nur mit frischer Bestätigung derselben Sitzung', async () => {
  await mitPush(async ({ db, d, entfernen }) => {
    const meins = d.aboSpeichern(geraet(1), { passkeyId: 1 });
    const fremd = d.aboSpeichern(geraet(2), { passkeyId: 2 });
    const ohne = d.aboSpeichern(geraet(3), { passkeyId: null });

    assert.deepStrictEqual(await entfernen(fremd, { 'x-passkey': '1' }),
      { status: 302, pfad: '/einstellungen', m: null, f: 'Fremde Geräte entfernen braucht eine frische Bestätigung mit Touch ID.' });
    assert.strictEqual((await entfernen(ohne, { 'x-passkey': '1' })).f, 'Fremde Geräte entfernen braucht eine frische Bestätigung mit Touch ID.', 'Gerät ohne Passkey gilt als fremd');
    // Bestätigung abgelaufen (älter als 5 min) oder aus einer anderen Sitzung → abgelehnt
    assert.ok((await entfernen(fremd, { 'x-passkey': '1', cookie: stufeCookie('S1', Date.now() - auth.STUFE_MS - 1000) })).f);
    const fremdeSitzung = stufeCookie('ANDERE').replace(`${auth.COOKIE}=ANDERE`, `${auth.COOKIE}=S1`);
    assert.ok((await entfernen(fremd, { 'x-passkey': '1', cookie: fremdeSitzung })).f);
    assert.deepStrictEqual(aktiv(db), [meins, fremd, ohne], 'nichts entfernt');

    assert.strictEqual((await entfernen(fremd, { 'x-passkey': '1', cookie: stufeCookie('S1') })).m, 'Gerät entfernt.');
    assert.strictEqual((await entfernen(meins, { 'x-passkey': '1' })).m, 'Gerät entfernt.', 'eigenes Gerät ohne Bestätigung');
    assert.deepStrictEqual(aktiv(db), [ohne]);
    assert.strictEqual((await entfernen(999, { 'x-passkey': '1' })).f, 'Gerät nicht gefunden.');
  });
});

test('Ohne Push-Dienst: Seite und alle Routen sagen es, statt abzustürzen', async () => {
  await mitPush(async ({ ctx, app, entfernen }) => {
    // Karte wie alle Abschnitte (muster.abschnitt), Sprungmarke #push bleibt
    assert.strictEqual(abschnitt(ctx), '<section class="abschnitt" id="push"><div class="ab-kopf"><h2>Push-Meldungen</h2></div>'
      + '<p class="leer">Push-Dienst nicht geladen.</p></section>');
    for (const pfad of ['/api/push/abo', '/api/push/abo/loeschen', '/api/push/test']) {
      const r = await fetch(`${app.basis}${pfad}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.deepStrictEqual([r.status, await r.json()], [503, { ok: false, meldung: 'Push-Dienst nicht geladen.' }], pfad);
    }
    assert.strictEqual(weiter(await app.post('/einstellungen/push', {})).f, 'Push-Dienst nicht geladen.');
    assert.strictEqual((await entfernen(1)).f, 'Push-Dienst nicht geladen.');
  }, { dienst: null });
});

test('Testmeldung: interner Fehler wird gemeldet, ohne Details nach außen', async () => {
  const fehler = [];
  const kaputt = { test: async () => { throw new Error('geheimes Detail'); } };
  const db = testDb();
  const app = await miniApp(routen, { db, config: CONFIG, log: { ...stillesLog, error: (t) => fehler.push(t) }, dienste: { push: kaputt } });
  try {
    const r = await fetch(`${app.basis}/api/push/test`, { method: 'POST' });
    assert.deepStrictEqual([r.status, await r.json()], [500, { ok: false, meldung: 'Interner Fehler – siehe Log.' }]);
    assert.deepStrictEqual(fehler, ['[push] Test: geheimes Detail']);
  } finally {
    await app.stop();
  }
});

test('Push-Abschnitt: iPhone-Anleitung, ausgeschaltete Geräte markiert, letzte Meldungen, Push aus mit Grund', async () => {
  await mitPush(async ({ db, d, ctx }) => {
    let html = abschnitt(ctx);
    // leerer Zustand nach dem Muster (Glocke), Text unverändert
    assert.match(html, /<div class="leerstand"><svg class="sym" width="48" height="48"[^>]*><use href="#sym-glocke"\/><\/svg><p>Noch kein Gerät angemeldet\.<\/p><\/div>/);
    assert.ok(!html.includes('neu aufgeteilt'), 'ohne alte Einstellungen kein Hinweis');
    // Einstellungen aus der Zeit vor 0.4.0 (etwas abgewählt, nie neu gespeichert) → Hinweis, bis gespeichert wird
    db.prepare("INSERT INTO einstellung (schluessel, wert) VALUES ('push_kategorien_aus', 'abbruch')").run();
    assert.ok(abschnitt(ctx).includes('Seit Version 0.4.0 sind die Anlässe neu aufgeteilt'));
    assert.ok(abschnitt(ctx).includes('<input type="checkbox" name="kat_abbruch"> Fehlschlag / Fehlstart'), 'alte Wahl bleibt');
    d.einstellungenSpeichern({ kat_fertig: 'on', kat_abbruch: 'on' });
    html = abschnitt(ctx);
    assert.ok(!html.includes('neu aufgeteilt'));
    // Haken aus KATEGORIEN: alle gehakt außer „abgebrochen" (eigener Abbruch, Standard aus)
    assert.ok(html.includes('<input type="checkbox" name="kat_abgebrochen"> Abgebrochen (eigener Abbruch)'));
    assert.ok(html.includes('<input type="checkbox" name="kat_abbruch" checked> Fehlschlag / Fehlstart'));
    assert.ok(html.includes('<b>iPhone</b> (ab iOS 16.4): HEX-FARM in Safari öffnen → Teilen → „Zum Home-Bildschirm“'));
    assert.ok(!html.includes('Push ist aus'));

    const id = d.aboSpeichern(geraet(1), { passkeyId: 1 });
    db.prepare("UPDATE push_abo SET aktiv = 0, letzter_fehler = 'HTTP 410 <abgelaufen>', endpoint = 'kaputt' WHERE id = ?").run(id);
    db.prepare("INSERT INTO push_meldung (zeit, kategorie, titel, text, status, empfaenger) VALUES (?, 'fertig', 'P2S-1 fertig', 'Platte <abnehmen>\nZeile 2', 'gesendet', 2)").run(Date.now());
    db.prepare("INSERT INTO push_meldung (zeit, kategorie, titel, status) VALUES (?, 'offline', 'A1 offline', 'unbekannt')").run(Date.now());
    html = abschnitt(ctx);
    assert.match(html, /<tr class="pruefen">\s*<td>iPhone 1 <span class="klein">\(aus\)<\/span>\s*<div class="klein mono">\?<\/div>/, 'unlesbarer Endpunkt → „?"');
    assert.ok(html.includes('HTTP 410 &lt;abgelaufen&gt;'));
    assert.ok(html.includes('<summary>Letzte Meldungen</summary>'));
    assert.ok(html.includes('gesendet · 2') && html.includes('Platte &lt;abnehmen&gt; · Zeile 2'), 'zwei Zeilen in einer');
    assert.ok(html.includes('<td class="l klein">unbekannt</td>'), 'unbekannter Status erscheint roh (escaped)');
  });

  const ohneVapid = { db: testDb(), config: { SESSION_SECRET: GEHEIM }, log: stillesLog };
  ohneVapid.dienste = { push: pushDienst.erstellen({ ...ohneVapid, dienste: {} }, { taktMs: 0 }) };
  const html = abschnitt(ohneVapid);
  assert.match(html, /<div class="warn">Push ist aus: Kein Push-Schlüssel .*VAPID_PRIVAT.* Danach HEX-FARM neu starten\.<\/div>/);
  assert.strictEqual((html.match(/ disabled>/g) || []).length, 3, 'alle drei Knöpfe gesperrt');
});

test('Push-Abschnitt 0.6: Karte mit Zahl der Geräte, Unterüberschriften, „ausschalten" sichtbar als Knopf, Anlässe und Ruhezeit getrennt', async () => {
  await mitPush(async ({ d, ctx }) => {
    let html = abschnitt(ctx);
    // Karte mit den Attributen für public/push.js
    assert.match(html, /^<section class="abschnitt" id="push" data-vapid="[\w-]{87}" data-origin="[^"]*"><div class="ab-kopf"><h2>Push-Meldungen<\/h2><\/div>/);
    assert.deepStrictEqual([...html.matchAll(/<h3 class="mikro">([^<]+)<\/h3>/g)].map((m) => m[1]), ['Dieses Gerät', 'Geräte', 'Anlässe']);
    // alle drei Knöpfe mit Farbklasse (früher war „ausschalten" ein ungestalteter Browser-Knopf)
    assert.ok(html.includes('<button type="button" id="push-an" class="klein gold">'));
    assert.ok(html.includes('<button type="button" id="push-test" class="klein haupt">'));
    assert.ok(html.includes('<button type="button" id="push-aus" class="klein zweit">'));
    // Anlässe als Haken-Liste, Ruhezeit als eigener Block – Feldnamen und Ziel unverändert
    const form = html.slice(html.indexOf('<form method="post" action="/einstellungen/push" class="push-anlaesse">'), html.indexOf('</form>', html.indexOf('class="push-anlaesse"')));
    assert.ok(form.length > 0);
    const haken = form.slice(form.indexOf('<div class="haken-liste">'), form.indexOf('<div class="ruhezeit einsatz">'));
    assert.strictEqual((haken.match(/name="kat_\w+"/g) || []).length, require('../src/push/melder').KATEGORIEN.length);
    const ruhe = form.slice(form.indexOf('<div class="ruhezeit einsatz">'));
    for (const name of ['ruhe_an', 'ruhe_von', 'ruhe_bis', 'ruhe_dringend']) assert.ok(ruhe.includes(`name="${name}"`), name);
    // Gerätezeilen: am Handy Karten, Name oben ohne Beschriftung, Entfernen unten
    d.aboSpeichern(geraet(1), { passkeyId: 1 });
    html = abschnitt(ctx);
    assert.match(html, /<h2>Push-Meldungen <span class="anzahl">1<\/span><\/h2>/);
    assert.match(html, /<table class="tabelle karten-handy"><thead>/);
    assert.match(html, /<td class="l" data-label="seit">[^<]+<\/td>\s*<td class="l" data-label="zuletzt zugestellt">–<\/td>\s*<td class="l klein leer-zelle" data-label="Fehler"><\/td>\s*<td class="l aktionen-zelle"><form method="post" action="\/einstellungen\/push\/abo\/\d+\/entfernen"/);
  });
});
