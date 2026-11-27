// Web Push: RFC-8291-Testvektor, VAPID-JWT, Positivliste der Endpunkte,
// Versand mit Fake-Anfrage (kein Netz), Dienst (410 → aus, Fehlerzähler,
// Retry-After, 5xx-Wiederholung), Routen, statischer https-Test.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const webpush = require('../src/push/webpush');
const pushDienst = require('../src/push');
const { testDb, stillesLog } = require('./helfer/testDb');

const B = (s) => Buffer.from(s, 'base64url');

// ---- RFC 8291, Anhang A ----
const RFC = {
  klartext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivat: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivat: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  ecdhSecret: 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs',
  ikm: 'S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg',
  cek: 'oIhVW04MRdy2XN9CiKLxTg',
  nonce: '4h_95klXJ5E_qnoN',
  ergebnis: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

test('RFC 8291 Anhang A: Zwischenwerte und verschlüsselte Nachricht stimmen exakt', () => {
  const a = webpush.ableiten({ uaPublic: B(RFC.uaPublic), authSecret: B(RFC.auth), salt: B(RFC.salt), asPrivat: B(RFC.asPrivat) });
  assert.strictEqual(a.asPublic.toString('base64url'), RFC.asPublic);
  assert.strictEqual(a.ecdhSecret.toString('base64url'), RFC.ecdhSecret);
  assert.strictEqual(a.ikm.toString('base64url'), RFC.ikm);
  assert.strictEqual(a.cek.toString('base64url'), RFC.cek);
  assert.strictEqual(a.nonce.toString('base64url'), RFC.nonce);
  const aus = webpush.verschluesseln({
    p256dh: RFC.uaPublic, auth: RFC.auth, klartext: RFC.klartext, salt: B(RFC.salt), asPrivat: B(RFC.asPrivat),
  });
  assert.strictEqual(aus.toString('base64url'), RFC.ergebnis);
});

test('Verschlüsselung lässt sich mit dem Geräteschlüssel wieder öffnen (Gegenprobe wie im Browser)', () => {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const text = JSON.stringify({ titel: 'P2S-1: Platte abnehmen', text: 'Umlaute äöü ✓' });
  const body = webpush.verschluesseln({ p256dh: ua.getPublicKey(), auth: authSecret, klartext: text });
  const salt = body.subarray(0, 16);
  assert.strictEqual(body.readUInt32BE(16), 4096);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const geheim = ua.computeSecret(asPublic);
  const hk = (s, i, info, n) => Buffer.from(crypto.hkdfSync('sha256', i, s, info, n));
  const ikm = hk(authSecret, geheim, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const rest = body.subarray(21 + idlen);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(rest.subarray(rest.length - 16));
  const klar = Buffer.concat([d.update(rest.subarray(0, rest.length - 16)), d.final()]);
  assert.strictEqual(klar[klar.length - 1], 0x02, 'Trenner des letzten Datensatzes');
  assert.strictEqual(klar.subarray(0, -1).toString('utf8'), text);
  assert.throws(() => webpush.verschluesseln({ p256dh: ua.getPublicKey(), auth: authSecret, klartext: 'x'.repeat(4000) }), /zu lang/);
});

// ---- VAPID ----

test('VAPID-JWT: ES256 prüfbar mit crypto.verify, aud = Origin, exp ≤ 12 h, sub = Kontakt', () => {
  const { privat, oeffentlich } = webpush.vapidErzeugen();
  const s = webpush.vapidSchluessel(privat);
  assert.strictEqual(s.oeffentlichB64, oeffentlich);
  assert.strictEqual(s.oeffentlich.length, 65);
  const jetzt = 1_700_000_000_000;
  const jwt = webpush.vapidJwt({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc:def', kontakt: 'mailto:test@example.org', schluessel: s, jetzt });
  const [kopf, inhalt, sig] = jwt.split('.');
  assert.deepStrictEqual(JSON.parse(B(kopf)), { typ: 'JWT', alg: 'ES256' });
  const c = JSON.parse(B(inhalt));
  assert.strictEqual(c.aud, 'https://fcm.googleapis.com');
  assert.strictEqual(c.sub, 'mailto:test@example.org');
  assert.ok(c.exp > jetzt / 1000 && c.exp <= jetzt / 1000 + 12 * 3600);
  assert.strictEqual(B(sig).length, 64, 'ieee-p1363 (r||s)');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: s.oeffentlich.subarray(1, 33).toString('base64url'), y: s.oeffentlich.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${kopf}.${inhalt}`), { key: pub, dsaEncoding: 'ieee-p1363' }, B(sig)));
  assert.ok(!crypto.verify('sha256', Buffer.from(`${kopf}.${inhalt}x`), { key: pub, dsaEncoding: 'ieee-p1363' }, B(sig)));
  // ungültige Schlüssel/Kontakte
  assert.throws(() => webpush.vapidSchluessel('abc'), /32 Byte/);
  assert.throws(() => webpush.vapidSchluessel(Buffer.alloc(32).toString('base64url')), /gültig/);
  assert.ok(webpush.kontaktPruefen('mailto:farm@example.org'));
  assert.ok(!webpush.kontaktPruefen('farm@example.org'));
  assert.ok(!webpush.kontaktPruefen('mailto:'));
});

// ---- Positivliste ----

test('Endpunkt-Positivliste: nur https-Push-Dienste, keine Ports, Zugangsdaten, IPs oder Tricks', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://web.push.apple.com/QGx0dGVzdA',
    'https://api.push.apple.com/3/device/x',
    'https://push.apple.com/x',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB',
    'https://FCM.googleapis.com/fcm/send/abc',
  ]) assert.ok(webpush.endpunktPruefen(ok), ok);
  for (const [boese, grund] of [
    ['http://fcm.googleapis.com/fcm/send/abc', /https/],
    ['https://push.apple.com.evil.com/x', /nicht erlaubt/],
    ['https://evilpush.apple.com/x', /nicht erlaubt/],
    ['https://fcm.googleapis.com.evil.com/x', /nicht erlaubt/],
    ['https://fcm.googleapis.com./x', /nicht erlaubt/],
    ['https://user:pw@fcm.googleapis.com/x', /Zugangsdaten/],
    ['https://fcm.googleapis.com@evil.com/x', /Zugangsdaten/],
    ['https://fcm.googleapis.com:8443/x', /Port/],
    ['https://fcm.googleapis.com:443/x', /Port/],
    ['https://142.250.1.1/fcm/send/x', /nicht erlaubt/],
    ['https://[::1]/x', /Port|nicht erlaubt/],
    ['https://127.0.0.1/x', /nicht erlaubt/],
    ['https://localhost/x', /nicht erlaubt/],
    ['https://notify.windows.com/x', /nicht erlaubt/],
    ['https://a.b.notify.windows.com/x', /nicht erlaubt/],
    ['https://fcm.g\u043e\u043egleapis.com/x', /nicht erlaubt/], // kyrillische „о" → xn--…
    ['https://xn--fcm-googleapis-com/x', /keine URL|nicht erlaubt/],
    ['ftp://fcm.googleapis.com/x', /https/],
    ['javascript:alert(1)', /https/],
    ['https://fcm.googleapis.com/x y', /unerlaubte/],
    ['', /fehlt/],
    [`https://fcm.googleapis.com/${'a'.repeat(3000)}`, /zu lang/],
  ]) assert.throws(() => webpush.endpunktPruefen(boese), grund, boese);
});

test('Abo-Prüfung: p256dh 65 Byte mit 0x04 und auf der Kurve, auth 16 Byte', () => {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const gut = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  assert.deepStrictEqual(Object.keys(webpush.aboPruefen(gut)), ['endpoint', 'p256dh', 'auth']);
  const mit = (keys) => ({ ...gut, keys: { ...gut.keys, ...keys } });
  assert.throws(() => webpush.aboPruefen(mit({ p256dh: ua.getPublicKey('base64url', 'compressed') })), /65 Byte/);
  const p = ua.getPublicKey();
  p[0] = 0x05;
  assert.throws(() => webpush.aboPruefen(mit({ p256dh: p.toString('base64url') })), /65 Byte/);
  const kurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]);
  assert.throws(() => webpush.aboPruefen(mit({ p256dh: kurve.toString('base64url') })), /P-256/);
  assert.throws(() => webpush.aboPruefen(mit({ auth: crypto.randomBytes(8).toString('base64url') })), /16 Byte/);
  assert.throws(() => webpush.aboPruefen(mit({ auth: '!!!' })), /base64url/);
  assert.throws(() => webpush.aboPruefen({ ...gut, endpoint: 'https://evil.example/push' }), /nicht erlaubt/);
});

// ---- Versand ----

function fakeAnfrage(antworten) {
  const liste = [...antworten];
  const aufrufe = [];
  const fn = async (url, optionen) => {
    aufrufe.push({ url, ...optionen });
    const a = liste.length > 1 ? liste.shift() : liste[0];
    if (a instanceof Error) throw a;
    return typeof a === 'number' ? { status: a, headers: {} } : a;
  };
  fn.aufrufe = aufrufe;
  return fn;
}

function geraet() {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/geraet1', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
}

test('senden(): Kopfzeilen, 201 ok, 410 abgelaufen, 429 warten, 5xx genau eine Wiederholung', async () => {
  const s = webpush.vapidSchluessel(webpush.vapidErzeugen().privat);
  const abo = webpush.aboPruefen(geraet());
  const opt = { schluessel: s, kontakt: 'mailto:t@example.org', warte: async () => {} };
  let f = fakeAnfrage([201]);
  let e = await webpush.senden(abo, { titel: 'x' }, { ...opt, anfrage: f, ttl: 600, dringlichkeit: 'high', thema: 'abc_DEF-1' });
  assert.strictEqual(e.ergebnis, 'ok');
  const h = f.aufrufe[0].headers;
  assert.strictEqual(h['Content-Encoding'], 'aes128gcm');
  assert.strictEqual(h.TTL, '600');
  assert.strictEqual(h.Urgency, 'high');
  assert.strictEqual(h.Topic, 'abc_DEF-1');
  assert.match(h.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
  assert.strictEqual(f.aufrufe[0].timeoutMs, 10000);
  assert.strictEqual(f.aufrufe[0].url.hostname, 'fcm.googleapis.com');
  assert.ok(f.aufrufe[0].body.length > 86);

  assert.strictEqual((await webpush.senden(abo, 'x', { ...opt, anfrage: fakeAnfrage([410]) })).ergebnis, 'abgelaufen');
  assert.strictEqual((await webpush.senden(abo, 'x', { ...opt, anfrage: fakeAnfrage([404]) })).ergebnis, 'abgelaufen');
  assert.strictEqual((await webpush.senden(abo, 'x', { ...opt, anfrage: fakeAnfrage([403]) })).ergebnis, 'fehler');
  e = await webpush.senden(abo, 'x', { ...opt, jetzt: 1000, anfrage: fakeAnfrage([{ status: 429, headers: { 'retry-after': '120' } }]) });
  assert.deepStrictEqual([e.ergebnis, e.bis], ['warten', 1000 + 120000]);
  f = fakeAnfrage([503, 201]);
  assert.strictEqual((await webpush.senden(abo, 'x', { ...opt, anfrage: f })).ergebnis, 'ok');
  assert.strictEqual(f.aufrufe.length, 2);
  f = fakeAnfrage([502, 500, 201]);
  assert.strictEqual((await webpush.senden(abo, 'x', { ...opt, anfrage: f })).ergebnis, 'server');
  assert.strictEqual(f.aufrufe.length, 2, 'nur eine Wiederholung');
  assert.strictEqual((await webpush.senden(abo, 'x', { ...opt, anfrage: fakeAnfrage([new Error('ECONNRESET')]) })).ergebnis, 'netz');
  // 3xx wird nicht verfolgt
  assert.strictEqual((await webpush.senden(abo, 'x', { ...opt, anfrage: fakeAnfrage([{ status: 301, headers: { location: 'https://evil.example' } }]) })).ergebnis, 'fehler');
  // Endpunkt wird auch beim Senden geprüft
  await assert.rejects(webpush.senden({ ...abo, endpoint: 'https://evil.example/x' }, 'x', { ...opt, anfrage: fakeAnfrage([201]) }), /nicht erlaubt/);
  assert.strictEqual(webpush.wartezeit('5'), 60000, 'mindestens 1 min');
  assert.strictEqual(webpush.wartezeit('999999'), 3600000, 'höchstens 1 h');
});

// ---- Dienst ----

function dienst({ antworten = [201], uhr = () => 1_700_000_000_000, db = testDb(), extra = {} } = {}) {
  const { privat } = webpush.vapidErzeugen();
  const anfrage = fakeAnfrage(antworten);
  const d = pushDienst.erstellen({
    db, config: { VAPID_PRIVAT: privat, PUSH_KONTAKT: 'mailto:t@example.org', ZEITZONE: 'Europe/Berlin', ...extra }, log: stillesLog, dienste: {},
  }, { anfrage, uhr, warte: async () => {}, taktMs: 0 });
  return { d, db, anfrage };
}

test('Dienst: ohne VAPID/PUSH_KONTAKT nicht bereit (mit Grund), Abos werden dann abgelehnt', () => {
  const db = testDb();
  const d = pushDienst.erstellen({ db, config: {}, log: stillesLog, dienste: {} }, { taktMs: 0 });
  assert.strictEqual(d.bereit, false);
  assert.match(d.grund, /VAPID_PRIVAT/);
  assert.throws(() => d.aboSpeichern(geraet()), /nicht eingerichtet/);
  const d2 = pushDienst.erstellen({ db, config: { VAPID_PRIVAT: webpush.vapidErzeugen().privat }, log: stillesLog, dienste: {} }, { taktMs: 0 });
  assert.match(d2.grund, /PUSH_KONTAKT/);
  const d3 = pushDienst.erstellen({ db, config: { VAPID_PRIVAT: 'kaputt', PUSH_KONTAKT: 'mailto:a@example.org' }, log: stillesLog, dienste: {} }, { taktMs: 0 });
  assert.match(d3.grund, /ungültig/);
});

test('Dienst: 410 vom Push-Dienst deaktiviert das Abo; 3× 400 ebenso; Retry-After sperrt', async () => {
  const { d, db } = dienst({ antworten: [410] });
  const id = d.aboSpeichern({ ...geraet(), geraet: 'Mac · Chrome' });
  const erg = await d.test();
  assert.strictEqual(erg.ok, false);
  const z = db.prepare('SELECT * FROM push_abo WHERE id = ?').get(id);
  assert.strictEqual(z.aktiv, 0);
  assert.match(z.letzter_fehler, /410/);

  const b = dienst({ antworten: [400] });
  const id2 = b.d.aboSpeichern(geraet());
  await b.d.test();
  await b.d.test();
  assert.strictEqual(b.db.prepare('SELECT aktiv, fehler_anzahl FROM push_abo WHERE id = ?').get(id2).aktiv, 1);
  await b.d.test();
  assert.deepStrictEqual({ ...b.db.prepare('SELECT aktiv, fehler_anzahl FROM push_abo WHERE id = ?').get(id2) }, { aktiv: 0, fehler_anzahl: 3 });
  // erneut abonnieren setzt zurück
  const g = geraet();
  b.d.aboSpeichern(g);
  assert.strictEqual(b.d.aboSpeichern(g), b.d.aboSpeichern(g), 'gleicher Endpunkt → gleiche Zeile');

  let jetzt = 1_700_000_000_000;
  const c = dienst({ antworten: [{ status: 429, headers: { 'retry-after': '600' } }, 201], uhr: () => jetzt });
  c.d.aboSpeichern(geraet());
  await c.d.test();
  assert.strictEqual(c.anfrage.aufrufe.length, 1);
  await c.d.test();
  assert.strictEqual(c.anfrage.aufrufe.length, 1, 'während Retry-After nichts senden');
  jetzt += 601000;
  assert.strictEqual((await c.d.test()).ok, true);
  assert.strictEqual(c.anfrage.aufrufe.length, 2);
});

test('Dienst: Abo mit altem VAPID-Schlüssel wird nicht beliefert, Obergrenze 20 Geräte', async () => {
  const { d, db, anfrage } = dienst();
  const id = d.aboSpeichern(geraet());
  db.prepare("UPDATE push_abo SET vapid_k = 'alt' WHERE id = ?").run(id);
  await d.test();
  assert.strictEqual(anfrage.aufrufe.length, 0);
  assert.match(db.prepare('SELECT letzter_fehler FROM push_abo WHERE id = ?').get(id).letzter_fehler, /VAPID/);
  for (let i = 0; i < 19; i += 1) d.aboSpeichern({ ...geraet(), endpoint: `https://fcm.googleapis.com/fcm/send/g${i}` });
  assert.throws(() => d.aboSpeichern({ ...geraet(), endpoint: 'https://fcm.googleapis.com/fcm/send/zuviel' }), /Höchstens 20/);
  assert.ok(d.aboLoeschen({ endpoint: 'https://fcm.googleapis.com/fcm/send/g3' }));
  assert.ok(!d.aboLoeschen({ endpoint: 'https://fcm.googleapis.com/fcm/send/gibtsnicht' }));
});

// ---- Routen ----

test('Routen: /sw.js ohne Login mit richtigen Köpfen; Abo speichern/prüfen, Test, Einstellungen', async () => {
  const { starten } = require('./helfer/server');
  const anfrage = fakeAnfrage([201]);
  const app = starten({
    PORT: 0, DB_DATEI: ':memory:', SIM_ALLE: true, LOGIN_AUS: true, SIM_TEMPO: 1,
    DRUCKER_DATEI: path.join(__dirname, '..', 'seed', 'demo-drucker.json'), log: stillesLog,
    VAPID_PRIVAT: webpush.vapidErzeugen().privat, PUSH_KONTAKT: 'mailto:t@example.org', PUSH_ANFRAGE: anfrage,
  });
  try {
    const basis = `http://127.0.0.1:${app.server.address().port}`;
    let r = await fetch(`${basis}/sw.js`);
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/javascript/);
    assert.strictEqual(r.headers.get('cache-control'), 'no-cache');
    assert.strictEqual(r.headers.get('service-worker-allowed'), '/');
    assert.match(await r.text(), /showNotification/);

    const json = (pfad, daten, kopf = {}) => fetch(`${basis}${pfad}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...kopf }, body: JSON.stringify(daten),
    });
    r = await json('/api/push/abo', { ...geraet(), endpoint: 'https://push.apple.com.evil.com/x' });
    assert.strictEqual(r.status, 400);
    assert.match((await r.json()).meldung, /nicht erlaubt/);
    r = await json('/api/push/abo', { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'AAAA', auth: 'AAAA' } });
    assert.strictEqual(r.status, 400);
    // fremde Herkunft
    r = await json('/api/push/abo', geraet(), { 'sec-fetch-site': 'cross-site' });
    assert.strictEqual(r.status, 403);
    const g = geraet();
    r = await json('/api/push/abo', { ...g, geraet: 'Mac · Chrome <script>' });
    assert.strictEqual(r.status, 200);
    r = await json('/api/push/test', {});
    const t = await r.json();
    assert.strictEqual(t.ok, true, JSON.stringify(t));
    assert.strictEqual(t.gesendet, 1);
    assert.ok(anfrage.aufrufe.length >= 1);

    const html = await (await fetch(`${basis}/einstellungen`)).text();
    assert.match(html, /id="push" data-vapid="[\w-]{87}"/);
    assert.match(html, /\/static\/push\.js/);
    assert.ok(!html.includes('<script>'), 'Gerätename ohne spitze Klammern');
    assert.match(html, /Mac · Chrome script/);

    r = await fetch(`${basis}/einstellungen/push`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' },
      body: new URLSearchParams({ kat_fertig: 'on', kat_stoerung: 'on', ruhe_an: 'on', ruhe_von: '22:00', ruhe_bis: '06:30' }),
    });
    assert.strictEqual(r.status, 302);
    let e = app.ctx.dienste.push.einstellungen();
    assert.strictEqual(e.kategorien.fertig, true);
    assert.strictEqual(e.kategorien.offline, false);
    assert.strictEqual(e.kategorien.abgebrochen, false, '„abgebrochen" bleibt aus, solange es nicht gehakt ist');
    assert.deepStrictEqual(e.ruhe, { an: true, von: '22:00', bis: '06:30', dringendTrotzdem: false });
    r = await fetch(`${basis}/einstellungen/push`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' },
      body: new URLSearchParams({ kat_fertig: 'on', kat_abgebrochen: 'on', ruhe_von: '22:00', ruhe_bis: '07:00' }),
    });
    e = app.ctx.dienste.push.einstellungen();
    assert.deepStrictEqual([e.kategorien.abgebrochen, e.kategorien.abbruch, e.kategorien.fertig], [true, false, true]);
    assert.ok((await (await fetch(`${basis}/einstellungen`)).text()).includes('<input type="checkbox" name="kat_abgebrochen" checked>'));
    r = await fetch(`${basis}/einstellungen/push`, {
      method: 'POST', redirect: 'manual', headers: { 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams({ ruhe_von: '25:00' }),
    });
    assert.match(decodeURIComponent(r.headers.get('location')), /f=Ruhezeit/);

    r = await json('/api/push/abo/loeschen', { endpoint: g.endpoint });
    assert.strictEqual((await r.json()).geloescht, true);
  } finally {
    await app.stoppen();
  }
});

// ---- Statisch ----

test('STATISCH: „https" wird in src/ nur in src/push/webpush.js geladen', () => {
  const src = path.join(__dirname, '..', 'src');
  const erlaubt = path.join(src, 'push', 'webpush.js');
  const treffer = [];
  let dateien = 0;
  (function durchsuchen(ordner) {
    for (const eintrag of fs.readdirSync(ordner, { withFileTypes: true })) {
      const p = path.join(ordner, eintrag.name);
      if (eintrag.isDirectory()) { durchsuchen(p); continue; }
      if (!eintrag.isFile() || !/\.(c?m?js)$/.test(eintrag.name)) continue;
      dateien += 1;
      const text = fs.readFileSync(p, 'utf8');
      // require('https'), require("node:https"), import … from 'https', import('https')
      if (/(?:require|import)\s*\(\s*['"`](?:node:)?https['"`]\s*\)|from\s+['"`](?:node:)?https['"`]/.test(text) && p !== erlaubt) {
        treffer.push(path.relative(src, p));
      }
    }
  }(src));
  assert.ok(dateien > 10, 'src/ wurde durchsucht');
  assert.deepStrictEqual(treffer, [], `https außerhalb von webpush.js: ${treffer.join(', ')}`);
  assert.match(fs.readFileSync(erlaubt, 'utf8'), /require\('https'\)/);
});
