// Test-Helfer: ein nachgebauter WebAuthn-Authenticator (ES256) mit winzigem
// CBOR-Schreiber. Erzeugt Registrierungs- und Anmelde-Antworten wie der Browser
// (base64url), mit Stellschrauben für Negativtests.
const crypto = require('crypto');

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256 = (d) => crypto.createHash('sha256').update(d).digest();

function cbor(v) {
  const kopf = (art, n) => {
    if (n < 24) return Buffer.from([(art << 5) | n]);
    if (n < 256) return Buffer.from([(art << 5) | 24, n]);
    if (n < 65536) { const b = Buffer.alloc(3); b[0] = (art << 5) | 25; b.writeUInt16BE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = (art << 5) | 26; b.writeUInt32BE(n, 1); return b;
  };
  if (typeof v === 'number') return v >= 0 ? kopf(0, v) : kopf(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([kopf(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v, 'utf8'); return Buffer.concat([kopf(3, b.length), b]); }
  if (Array.isArray(v)) return Buffer.concat([kopf(4, v.length), ...v.map(cbor)]);
  if (v instanceof Map) return Buffer.concat([kopf(5, v.size), ...[...v].flatMap(([k, w]) => [cbor(k), cbor(w)])]);
  if (v === false) return Buffer.from([0xf4]);
  if (v === true) return Buffer.from([0xf5]);
  if (v === null) return Buffer.from([0xf6]);
  throw new Error(`cbor: ${typeof v}`);
}

const FLAGS = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 };

class Authenticator {
  constructor({ rpId = 'localhost', origin = 'http://localhost:3100' } = {}) {
    this.rpId = rpId;
    this.origin = origin;
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = privateKey;
    this.jwk = publicKey.export({ format: 'jwk' });
    this.credId = crypto.randomBytes(16);
    this.zaehler = 0;
  }

  get id() { return b64u(this.credId); }

  coseKey({ alg = -7, kty = 2, crv = 1 } = {}) {
    return new Map([[1, kty], [3, alg], [-1, crv], [-2, Buffer.from(this.jwk.x, 'base64url')], [-3, Buffer.from(this.jwk.y, 'base64url')]]);
  }

  clientData({ typ, challenge, origin = this.origin, extra = {} }) {
    return Buffer.from(JSON.stringify({ type: typ, challenge, origin, crossOrigin: false, ...extra }));
  }

  // optionen = Antwort von /registrieren/start (oder { challenge })
  registrieren(optionen, {
    origin = this.origin, rpId = this.rpId, flags = FLAGS.UP | FLAGS.UV | FLAGS.AT, typ = 'webauthn.create',
    challenge = optionen.challenge, alg = -7, zaehler = 0, fmt = 'none', attStmt = new Map(), id = null, cose = null,
  } = {}) {
    const rpHash = sha256(rpId);
    const kopf = Buffer.alloc(37);
    rpHash.copy(kopf, 0);
    kopf[32] = flags;
    kopf.writeUInt32BE(zaehler, 33);
    const laenge = Buffer.alloc(2);
    laenge.writeUInt16BE(this.credId.length);
    const authData = Buffer.concat([kopf, Buffer.alloc(16), laenge, this.credId, cbor(cose || this.coseKey({ alg }))]);
    const attestationObject = cbor(new Map([['fmt', fmt], ['attStmt', attStmt], ['authData', authData]]));
    return {
      id: id || this.id, rawId: id || this.id, type: 'public-key',
      response: {
        clientDataJSON: b64u(this.clientData({ typ, challenge, origin })),
        attestationObject: b64u(attestationObject),
        transports: ['internal', 'hybrid'],
      },
    };
  }

  // optionen = Antwort von /anmelden/start bzw. /bestaetigen/start
  anmelden(optionen, {
    origin = this.origin, rpId = this.rpId, flags = FLAGS.UP | FLAGS.UV, typ = 'webauthn.get',
    challenge = optionen.challenge, zaehler = null, schluessel = this.privateKey, id = null, userHandle = undefined,
  } = {}) {
    if (zaehler === null) {
      this.zaehler += 1;
      zaehler = this.zaehler;
    }
    const authData = Buffer.alloc(37);
    sha256(rpId).copy(authData, 0);
    authData[32] = flags;
    authData.writeUInt32BE(zaehler, 33);
    const cdj = this.clientData({ typ, challenge, origin });
    const sig = crypto.sign('sha256', Buffer.concat([authData, sha256(cdj)]), { key: schluessel, dsaEncoding: 'der' });
    const antwort = {
      id: id || this.id, rawId: id || this.id, type: 'public-key',
      response: { clientDataJSON: b64u(cdj), authenticatorData: b64u(authData), signature: b64u(sig) },
    };
    if (userHandle !== undefined) antwort.response.userHandle = userHandle;
    return antwort;
  }
}

module.exports = { Authenticator, cbor, FLAGS, b64u, sha256 };
