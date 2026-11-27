// Web Push: der echte HTTPS-Versand (httpsAnfrage) – nur gegen einen lokalen HTTPS-Server auf 127.0.0.1
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');
const { httpsAnfrage } = require('../src/push/webpush');

const TLS = path.join(__dirname, 'fixtures', 'tls');
const KEY = fs.readFileSync(path.join(TLS, 'key.pem'));
const CERT = fs.readFileSync(path.join(TLS, 'cert.pem'));

async function server(behandeln) {
  const s = https.createServer({ key: KEY, cert: CERT }, behandeln);
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return {
    url: `https://127.0.0.1:${s.address().port}/push/abc`,
    stop: () => new Promise((ok) => { s.closeAllConnections(); s.close(ok); }),
  };
}

// Agent, der dem Test-Zertifikat vertraut (es trägt keinen Rechnernamen) – der Standard-Agent bleibt unberührt
const vertraut = () => new https.Agent({ ca: CERT, checkServerIdentity: () => undefined, keepAlive: false });

test('Versand: POST mit Kopfzeilen und Inhalt; Antwort mit Status, Kopf und Text', async () => {
  let erhalten = null;
  const s = await server((req, res) => {
    const teile = [];
    req.on('data', (t) => teile.push(t));
    req.on('end', () => {
      erhalten = { methode: req.method, pfad: req.url, ttl: req.headers.ttl, inhalt: Buffer.concat(teile).toString() };
      res.writeHead(201, { location: '/nachricht/1' });
      res.end('angenommen');
    });
  });
  try {
    const a = await httpsAnfrage(s.url, { headers: { TTL: '60' }, body: Buffer.from('verschlüsselt'), agent: vertraut() });
    assert.deepStrictEqual(erhalten, { methode: 'POST', pfad: '/push/abc', ttl: '60', inhalt: 'verschlüsselt' });
    assert.deepStrictEqual([a.status, a.headers.location, a.text], [201, '/nachricht/1', 'angenommen']);
  } finally {
    await s.stop();
  }
});

test('Versand: Antwort wird nach 1 KB abgeschnitten (kein Speicherfüllen durch den Push-Dienst)', async () => {
  const s = await server((req, res) => { req.resume(); res.writeHead(400); res.end('x'.repeat(50000)); });
  try {
    const a = await httpsAnfrage(s.url, { headers: {}, body: 'a', agent: vertraut() });
    assert.deepStrictEqual([a.status, a.text.length], [400, 1024]);
  } finally {
    await s.stop();
  }
});

test('Versand: Zeitlimit greift, Meldung nennt das echte Limit', async () => {
  const s = await server((req) => { req.resume(); }); // antwortet nie
  try {
    await assert.rejects(httpsAnfrage(s.url, { headers: {}, body: 'a', timeoutMs: 200, agent: vertraut() }), /^Error: Zeitüberschreitung \(0\.2 s\)$/);
  } finally {
    await s.stop();
  }
});

test('Versand: unbekanntes Zertifikat wird abgelehnt – es geht nichts raus', async () => {
  let aufgerufen = false;
  const s = await server((req, res) => { aufgerufen = true; res.end(); });
  try {
    await assert.rejects(httpsAnfrage(s.url, { headers: {}, body: 'geheim' }), (e) => /self[- ]signed|certificate/i.test(`${e.code} ${e.message}`));
    assert.strictEqual(aufgerufen, false);
  } finally {
    await s.stop();
  }
});

test('Versand: Verbindung abgelehnt → Fehler statt Hängen', async () => {
  const frei = await new Promise((ok) => { const n = net.createServer(); n.listen(0, '127.0.0.1', () => { const p = n.address().port; n.close(() => ok(p)); }); });
  await assert.rejects(httpsAnfrage(`https://127.0.0.1:${frei}/x`, { headers: {}, body: 'a', timeoutMs: 2000 }), (e) => e.code === 'ECONNREFUSED');
});
