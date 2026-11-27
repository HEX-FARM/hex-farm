// ============================================================
//  Test-Helfer: nachgebaute Bambu-A1-Kamera (TLS, Port 6000-Protokoll)
//  - prüft das 80-Byte-Auth-Paket (Magie, 'bblp', Zugangscode)
//  - sendet JPEGs mit 16-Byte-Kopf, absichtlich in krummen Stücken
//  - kaputterKopf: Längenfeld big-endian → Quelle muss auf Rohsuche umschalten
//  Zertifikat: test/fixtures/tls/{key,cert}.pem falls vorhanden, sonst per
//  openssl in ein Temp-Verzeichnis erzeugt. Ohne openssl → null (Test skippt).
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { execFileSync } = require('child_process');

let zertifikat = null;

function zertifikatHolen() {
  if (zertifikat) return zertifikat;
  const fix = path.join(__dirname, '..', 'fixtures', 'tls');
  const kandidaten = [[path.join(fix, 'key.pem'), path.join(fix, 'cert.pem')]];
  for (const [k, c] of kandidaten) {
    if (fs.existsSync(k) && fs.existsSync(c)) {
      zertifikat = { key: fs.readFileSync(k), cert: fs.readFileSync(c) };
      return zertifikat;
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-tls-'));
  const k = path.join(dir, 'key.pem');
  const c = path.join(dir, 'cert.pem');
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', k, '-out', c,
      '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore', timeout: 20000 });
    zertifikat = { key: fs.readFileSync(k), cert: fs.readFileSync(c) };
  } catch (e) {
    zertifikat = null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return zertifikat;
}

// künstliche, strukturell gültige JPEGs (Segmente, SOS, maskierte FF-Bytes,
// RST-Marker) – reproduzierbar ohne ffmpeg
function kuenstlichesJpeg(nr, { groesse = 300, mitVorschau = false } = {}) {
  const teile = [Buffer.from([0xff, 0xd8])];
  // APP0 „JFIF"
  teile.push(Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
  if (mitVorschau) {
    // APP1 mit eingebettetem Mini-JPEG (FF D8 … FF D9) – darf das Bild NICHT beenden
    const inhalt = Buffer.concat([Buffer.from('Exif\0\0'), Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0xff, 0xd9, 0xff, 0xd8])]);
    const kopf = Buffer.from([0xff, 0xe1, 0, 0]);
    kopf.writeUInt16BE(inhalt.length + 2, 2);
    teile.push(kopf, inhalt);
  }
  // SOS-Kopf (Länge 8)
  teile.push(Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]));
  // komprimierte Daten: pseudozufällig, FF → FF 00, alle 50 Bytes ein RST-Marker
  const daten = [];
  let x = (nr * 7919 + 1) >>> 0;
  for (let i = 0; i < groesse; i += 1) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    const b = (x >>> 16) & 0xff;
    daten.push(b);
    if (b === 0xff) daten.push(0x00);
    if (i % 50 === 49) daten.push(0xff, 0xd0 + (Math.floor(i / 50) % 8));
  }
  // garantiert ein paar maskierte FF
  daten.push(0xff, 0x00, 0xff, 0x00);
  teile.push(Buffer.from(daten));
  teile.push(Buffer.from([0xff, 0xd9]));
  return Buffer.concat(teile);
}

// deterministische „krumme" Stückgrößen
const STUECKE = [1, 7, 13, 2, 333, 5, 64, 3, 1021, 17, 4096, 11];

function authPruefen(p, code) {
  if (p.length !== 80) return false;
  if (p.readUInt32LE(0) !== 0x40 || p.readUInt32LE(4) !== 0x3000 || p.readUInt32LE(8) !== 0 || p.readUInt32LE(12) !== 0) return false;
  const feld = (ab) => p.subarray(ab, ab + 32).toString('ascii').replace(/\0+$/, '');
  const nullenOk = (ab, n) => p.subarray(ab + n, ab + 32).every((x) => x === 0);
  return feld(16) === 'bblp' && nullenOk(16, 4) && feld(48) === code && nullenOk(48, Buffer.byteLength(code));
}

// optionen: code, bilder (Buffer[]), intervallMs, kaputterKopf, stueckeln,
//           hoechstens (so viele Bilder, danach Stille bei offener Verbindung)
async function fakeKamera6000({
  code = '12345678', bilder, intervallMs = 50, kaputterKopf = false, stueckeln = true, hoechstens = Infinity,
} = {}) {
  const z = zertifikatHolen();
  if (!z) return null;
  const zustand = { verbindungen: 0, authOk: 0, authFehler: 0, gesendet: 0, offen: new Set() };

  const server = tls.createServer({ key: z.key, cert: z.cert }, (sock) => {
    zustand.verbindungen += 1;
    zustand.offen.add(sock);
    let empfangen = Buffer.alloc(0);
    let timer = null;
    let nr = 0;
    let stueck = 0;
    sock.on('error', () => {});
    sock.on('close', () => { clearInterval(timer); zustand.offen.delete(sock); });

    const schreibenStueckweise = (daten) => {
      if (!stueckeln) { sock.write(daten); return; }
      let i = 0;
      while (i < daten.length) {
        const n = STUECKE[stueck % STUECKE.length];
        stueck += 1;
        sock.write(daten.subarray(i, i + n));
        i += n;
      }
    };

    const senden = () => {
      if (sock.destroyed || nr >= hoechstens) return;
      const bild = bilder[nr % bilder.length];
      nr += 1;
      const kopf = Buffer.alloc(16);
      if (kaputterKopf) kopf.writeUInt32BE(bild.length, 0); // abweichendes Format
      else kopf.writeUInt32LE(bild.length, 0);
      kopf.writeUInt32LE(0, 4);
      kopf.writeUInt32LE(1, 8);
      kopf.writeUInt32LE(0, 12);
      schreibenStueckweise(Buffer.concat([kopf, bild]));
      zustand.gesendet += 1;
    };

    sock.on('data', (d) => {
      if (timer || sock.destroyed) return;
      empfangen = Buffer.concat([empfangen, d]);
      if (empfangen.length < 80) return;
      if (!authPruefen(empfangen.subarray(0, 80), code)) {
        zustand.authFehler += 1;
        sock.destroy();
        return;
      }
      zustand.authOk += 1;
      senden();
      timer = setInterval(senden, intervallMs);
    });
  });

  await new Promise((fertig) => server.listen(0, '127.0.0.1', fertig));
  return {
    port: server.address().port,
    zustand,
    stop: () => new Promise((fertig) => {
      for (const s of zustand.offen) s.destroy();
      server.close(() => fertig());
    }),
  };
}

module.exports = { fakeKamera6000, zertifikatHolen, authPruefen, kuenstlichesJpeg };
