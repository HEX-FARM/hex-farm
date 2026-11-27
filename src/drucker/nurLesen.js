// ============================================================
//  NUR LESEN – die einzige Stelle in src/, die Nachrichten AN einen
//  Drucker schickt. Alles, was hier nicht ausdrücklich erlaubt ist,
//  wirft einen Fehler. Ein statischer Test (test/nurlesen.test.js)
//  prüft, dass kein anderer Quelltext unter src/ MQTT-publish aufruft.
//
//  Bambu (MQTT):  erlaubt sind genau
//                   pushing.pushall   – vollständigen Status anfordern
//                   info.get_version  – Firmware-/Modulversionen abfragen
//                 Beides ändert am Drucker nichts. Druckbefehle (print.*),
//                 G-Code, Licht, Lüfter, AMS usw. sind hier bewusst NICHT
//                 baubar – die Nachricht wird intern erzeugt, fremde
//                 Nutzlasten werden gar nicht angenommen.
//
//  Moonraker (HTTP): nur GET und nur diese Pfade (exakt, ohne Query):
//                   /printer/objects/query, /printer/info, /server/info,
//                   /server/history/list, /server/history/job
//
//  Creality (WebSocket, Port 9999): nur der Verbindungsaufbau (HTTP-Upgrade
//                 auf „/"). Danach wird kein einziger Rahmen gesendet – auch
//                 kein Pong und kein Close. Die Verbindung hat gar keine
//                 Sende-Methode; der Drucker schickt seinen Status von selbst.
// ============================================================
const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const ERLAUBTE_BEFEHLE = Object.freeze(['pushing.pushall', 'info.get_version']);

const ERLAUBTE_MOONRAKER_PFADE = Object.freeze([
  '/printer/objects/query',
  '/printer/info',
  '/server/info',
  '/server/history/list',
  '/server/history/job',
]);

// Seriennummer landet im MQTT-Topic → keine Platzhalter (#, +) und kein „/"
const SERIENNUMMER_MUSTER = /^[A-Za-z0-9_-]{1,64}$/;

let sequenz = 0;
function naechsteSequenz() {
  sequenz = (sequenz + 1) % 1000000;
  return String(sequenz);
}

function anfrageTopic(seriennummer) {
  if (!SERIENNUMMER_MUSTER.test(String(seriennummer || ''))) {
    throw new Error('Nur-Lesen: ungültige Seriennummer');
  }
  return `device/${seriennummer}/request`;
}

// Baut die Nutzlast für einen erlaubten Befehl. Alles andere wirft.
function anfrageBauen(befehl) {
  if (!ERLAUBTE_BEFEHLE.includes(befehl)) {
    throw new Error(`Nur-Lesen: Befehl „${String(befehl)}" ist nicht erlaubt`);
  }
  if (befehl === 'pushing.pushall') {
    return { pushing: { sequence_id: naechsteSequenz(), command: 'pushall', version: 1, push_target: 1 } };
  }
  return { info: { sequence_id: naechsteSequenz(), command: 'get_version' } };
}

// Schickt eine Nur-Lesen-Anfrage an einen Bambu-Drucker.
//   client:  verbundener mqtt-Client
//   melden:  Rückruf ({ zeit, ziel, inhalt }) – wird VOR dem Senden aufgerufen,
//            damit jede ausgehende Nachricht im Protokoll steht
// Gibt den Eintrag { zeit, ziel, inhalt } zurück.
function sendeNurLesen(client, seriennummer, befehl, melden) {
  const inhalt = anfrageBauen(befehl);
  const ziel = anfrageTopic(seriennummer);
  if (!client || typeof client.publish !== 'function') throw new Error('Nur-Lesen: kein MQTT-Client');
  const eintrag = { zeit: Date.now(), ziel, inhalt };
  if (typeof melden === 'function') melden(eintrag);
  client.publish(ziel, JSON.stringify(inhalt), { qos: 0, retain: false });
  return eintrag;
}

// ---------------- Moonraker ----------------

// Prüft Methode und Pfad; gibt die fertige URL zurück oder wirft.
function moonrakerUrl(basisUrl, pfad, methode = 'GET') {
  if (methode !== 'GET') throw new Error(`Nur-Lesen: Methode ${String(methode)} ist nicht erlaubt (nur GET)`);
  const basis = new URL(String(basisUrl));
  if (basis.protocol !== 'http:' && basis.protocol !== 'https:') throw new Error('Nur-Lesen: nur http/https');
  const p = String(pfad || '');
  // nur relative Pfade ab „/", keine fremden Hosts („//x", „http://x"), keine Kodier-/Pfadtricks
  if (!p.startsWith('/') || p.startsWith('//') || p.includes('\\') || p.includes('..') || p.includes('%') || p.includes('#')) {
    throw new Error(`Nur-Lesen: Moonraker-Pfad „${p}" ist nicht erlaubt`);
  }
  const url = new URL(p, basis);
  if (url.origin !== basis.origin || !ERLAUBTE_MOONRAKER_PFADE.includes(url.pathname)) {
    throw new Error(`Nur-Lesen: Moonraker-Pfad „${url.pathname}" ist nicht erlaubt`);
  }
  return url;
}

// Führt eine Nur-Lesen-Anfrage an Moonraker aus (nur GET, nur erlaubte Pfade).
// Gibt das JSON zurück – bei Moonraker-üblicher Hülle { result } nur result.
//   optionen: { methode ('GET'), timeoutMs (5000), melden ({ zeit, ziel, inhalt }) }
// Antwort lesen, aber höchstens maxBytes – ein Gerät unter der Drucker-Adresse kann sonst beliebig viel Speicher belegen
async function textMitGrenze(antwort, maxBytes) {
  const laenge = Number(antwort.headers.get('content-length'));
  if (Number.isFinite(laenge) && laenge > maxBytes) {
    if (antwort.body) await antwort.body.cancel().catch(() => {});
    throw new Error(`Moonraker-Antwort zu groß (${laenge} Bytes)`);
  }
  if (!antwort.body) return '';
  const teile = [];
  let summe = 0;
  for await (const teil of antwort.body) {
    summe += teil.length;
    if (summe > maxBytes) throw new Error(`Moonraker-Antwort zu groß (über ${maxBytes} Bytes)`);
    teile.push(Buffer.from(teil));
  }
  return Buffer.concat(teile).toString('utf8');
}

const MOONRAKER_MAX_BYTES = 2 * 1024 * 1024;

async function moonrakerAnfrage(basisUrl, pfad, { methode = 'GET', timeoutMs = 5000, melden, maxBytes = MOONRAKER_MAX_BYTES } = {}) {
  const url = moonrakerUrl(basisUrl, pfad, methode);
  if (typeof melden === 'function') melden({ zeit: Date.now(), ziel: `GET ${url.pathname}${url.search}`, inhalt: null });
  const antwort = await fetch(url, {
    method: 'GET',
    headers: { accept: 'application/json' },
    redirect: 'error', // keine Umleitung auf andere Pfade/Hosts
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!antwort.ok) {
    const err = new Error(`Moonraker antwortet mit HTTP ${antwort.status}`);
    err.status = antwort.status;
    throw err;
  }
  const daten = JSON.parse(await textMitGrenze(antwort, maxBytes));
  return daten && typeof daten === 'object' && Object.hasOwn(daten, 'result') ? daten.result : daten;
}

const moonrakerGet = (basisUrl, pfad, optionen = {}) => moonrakerAnfrage(basisUrl, pfad, { ...optionen, methode: 'GET' });

// ---------------- Creality (WebSocket) ----------------

const CREALITY_PORT = 9999;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const HOST_MUSTER = /^[A-Za-z0-9.-]{1,253}$/;
const MAX_KOPF = 16384;

// Baut die WebSocket-Verbindung zum Drucker auf und liest nur.
//   optionen: { port (9999), timeoutMs (5000, für den Aufbau), maxNachricht (1 MB),
//               melden ({ zeit, ziel, inhalt }) – vor dem Senden des Handshakes }
// Rückgabe: EventEmitter mit 'offen', 'nachricht' (Text), 'fehler' (Error), 'zu' (Grund)
//           und schliessen(). Eine Sende-Methode gibt es absichtlich nicht.
// Ping wird nicht beantwortet, Close nicht bestätigt (die Verbindung wird einfach getrennt).
function crealityVerbinden(host, { port = CREALITY_PORT, timeoutMs = 5000, maxNachricht = 1 << 20, melden } = {}) {
  const h = String(host || '').trim();
  if (!HOST_MUSTER.test(h)) throw new Error('Nur-Lesen: ungültige Creality-Adresse');
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('Nur-Lesen: ungültiger Port');
  const schluessel = crypto.randomBytes(16).toString('base64');
  const handshake = `GET / HTTP/1.1\r\nHost: ${h}:${p}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
    + `Sec-WebSocket-Key: ${schluessel}\r\nSec-WebSocket-Version: 13\r\n\r\n`;

  const v = new EventEmitter();
  let puffer = Buffer.alloc(0);
  let offen = false;
  let teile = [];
  let teileLaenge = 0;
  let beendet = false;

  const socket = net.connect({ host: h, port: p });
  const timer = setTimeout(() => ende('Zeitüberschreitung beim Verbinden', new Error('Creality: keine Antwort auf den Verbindungsaufbau')), timeoutMs);
  function ende(grund, fehler = null) {
    if (beendet) return;
    beendet = true;
    clearTimeout(timer);
    socket.destroy();
    if (fehler) v.emit('fehler', fehler);
    v.emit('zu', grund);
  }
  v.schliessen = () => ende('selbst getrennt');

  function kopfPruefen() {
    const i = puffer.indexOf('\r\n\r\n');
    if (i < 0) {
      if (puffer.length > MAX_KOPF) throw new Error('Creality: Antwort auf den Verbindungsaufbau zu lang');
      return false;
    }
    const zeilen = puffer.subarray(0, i).toString('latin1').split('\r\n');
    puffer = puffer.subarray(i + 4);
    if (!/^HTTP\/1\.[01] 101\b/.test(zeilen[0])) throw new Error(`Creality: Verbindungsaufbau abgelehnt (${zeilen[0].slice(0, 80)})`);
    const accept = zeilen.find((z) => /^sec-websocket-accept\s*:/i.test(z));
    const erwartet = crypto.createHash('sha1').update(schluessel + WS_GUID).digest('base64');
    if (accept && accept.slice(accept.indexOf(':') + 1).trim() !== erwartet) throw new Error('Creality: Sec-WebSocket-Accept passt nicht');
    offen = true;
    clearTimeout(timer);
    v.emit('offen');
    return true;
  }

  function rahmenLesen() {
    while (!beendet && puffer.length >= 2) {
      const b1 = puffer[0];
      const b2 = puffer[1];
      const op = b1 & 0x0f;
      const maskiert = (b2 & 0x80) !== 0;
      let laenge = b2 & 0x7f;
      let pos = 2;
      if (laenge === 126) {
        if (puffer.length < 4) return;
        laenge = puffer.readUInt16BE(2);
        pos = 4;
      } else if (laenge === 127) {
        if (puffer.length < 10) return;
        if (puffer.readUInt32BE(2) !== 0) throw new Error('Creality: Nachricht zu groß');
        laenge = puffer.readUInt32BE(6);
        pos = 10;
      }
      if (laenge > maxNachricht) throw new Error('Creality: Nachricht zu groß');
      const maskePos = pos;
      if (maskiert) pos += 4;
      if (puffer.length < pos + laenge) return;
      let nutz = puffer.subarray(pos, pos + laenge);
      if (maskiert) { // Server maskieren eigentlich nie – trotzdem lesbar machen
        const m = puffer.subarray(maskePos, maskePos + 4);
        nutz = Buffer.from(nutz);
        for (let k = 0; k < nutz.length; k += 1) nutz[k] ^= m[k & 3];
      }
      puffer = puffer.subarray(pos + laenge);
      if (op === 0x8) { ende('vom Drucker geschlossen'); return; }
      if (op === 0x9 || op === 0xa) continue; // Ping/Pong: bewusst keine Antwort
      if (op === 0x1 || op === 0x2) {
        teile = [nutz];
        teileLaenge = nutz.length;
      } else if (op === 0x0 && teile.length) {
        teile.push(nutz);
        teileLaenge += nutz.length;
        if (teileLaenge > maxNachricht) throw new Error('Creality: Nachricht zu groß');
      } else {
        throw new Error(`Creality: unerwarteter Rahmen (Typ ${op})`);
      }
      if (b1 & 0x80) {
        const text = Buffer.concat(teile).toString('utf8');
        teile = [];
        teileLaenge = 0;
        v.emit('nachricht', text);
      }
    }
  }

  socket.on('connect', () => {
    socket.setKeepAlive(true, 30000);
    if (typeof melden === 'function') melden({ zeit: Date.now(), ziel: `ws://${h}:${p}/`, inhalt: { methode: 'GET', pfad: '/ (WebSocket-Aufbau)' } });
    socket.write(handshake);
  });
  socket.on('data', (d) => {
    if (beendet) return;
    try {
      puffer = puffer.length ? Buffer.concat([puffer, d]) : d;
      if (!offen && !kopfPruefen()) return;
      rahmenLesen();
    } catch (e) {
      ende('Protokollfehler', e);
    }
  });
  socket.on('error', (e) => ende('Verbindungsfehler', e));
  socket.on('close', () => ende('Verbindung getrennt'));
  return v;
}

module.exports = {
  ERLAUBTE_BEFEHLE,
  ERLAUBTE_MOONRAKER_PFADE,
  anfrageBauen,
  anfrageTopic,
  sendeNurLesen,
  moonrakerUrl,
  moonrakerAnfrage,
  moonrakerGet,
  textMitGrenze,
  CREALITY_PORT,
  crealityVerbinden,
};
