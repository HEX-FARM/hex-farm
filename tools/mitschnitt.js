#!/usr/bin/env node
// ============================================================
//  Mitschnitt eines Bambu-Druckers (NUR LESEN) – für echte Testdaten.
//
//  Aufruf (Zugangscode nur über die Umgebung, nie als Argument):
//    HEXFARM_CODE=<LAN-Code> node tools/mitschnitt.js --host 192.0.2.50 --seriennummer <Seriennummer>
//  Optionen:
//    --datei <pfad>     Ziel (Vorgabe: test/fixtures/aufgezeichnet/mitschnitt-<zeit>.jsonl, nicht in git)
//    --minuten <n>      nach n Minuten beenden (Vorgabe: bis Strg+C)
//    --port <n>         MQTT-Port (Vorgabe 8883)
//
//  Schreibt je empfangener Nachricht eine Zeile { t: ms seit Start, msg }.
//  Die Seriennummer wird überall durch „SERIAL" ersetzt, der Zugangscode
//  wird nie geschrieben oder ausgegeben. An den Drucker gehen nur pushall
//  und get_version (über src/drucker/nurLesen.js).
//  Die Datei lässt sich mit test/helfer/fakeBambu.js wieder abspielen.
//
//  TLS fest auf 1.2 (die P2S-Firmware beantwortet kein TLS 1.3).
//  A1: nie zwei MQTT-Clients gleichzeitig – die HEX-FARM-App für diesen
//  Drucker vorher anhalten (die A1 erlaubt nur eine lokale Verbindung).
// ============================================================
const fs = require('fs');
const path = require('path');
const mqtt = require('mqtt');
const { sendeNurLesen, anfrageTopic } = require('../src/drucker/nurLesen');
const { TLS_OPTIONEN } = require('../src/drucker/adapter/bambu');

function argumente(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--help' || k === '-h') a.hilfe = true;
    else if (k.startsWith('--')) { a[k.slice(2)] = argv[i + 1]; i += 1; }
  }
  return a;
}

const HILFE = `Aufruf: HEXFARM_CODE=<LAN-Code> node tools/mitschnitt.js --host <IP> --seriennummer <SN> [--datei x.jsonl] [--minuten n] [--port 8883]`;

function zeitstempel(d = new Date()) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

function main() {
  const a = argumente(process.argv.slice(2));
  if (a.hilfe) { console.log(HILFE); return; }
  const host = String(a.host || '').trim();
  const sn = String(a.seriennummer || '').trim();
  const code = String(process.env.HEXFARM_CODE || '').trim();
  const port = Number(a.port || 8883);
  if (!host || !sn) { console.error(HILFE); process.exit(2); }
  if (!code) { console.error('Zugangscode fehlt: bitte HEXFARM_CODE setzen (nicht als Argument übergeben).'); process.exit(2); }
  console.error('Hinweis: Dieses Werkzeug prüft das Zertifikat des Druckers NICHT (anders als HEX-FARM selbst) – nur im eigenen, vertrauten Netz benutzen.');
  try { anfrageTopic(sn); } catch (e) { console.error(e.message); process.exit(2); }

  const datei = path.resolve(a.datei || path.join(__dirname, '..', 'test', 'fixtures', 'aufgezeichnet', `mitschnitt-${zeitstempel()}.jsonl`));
  fs.mkdirSync(path.dirname(datei), { recursive: true });
  const aus = fs.createWriteStream(datei, { flags: 'a' });

  // Seriennummer → SERIAL, Code (falls er je auftauchen sollte) → ***
  const schwaerzen = (text) => text.split(sn).join('SERIAL').split(code).join('***');

  const start = Date.now();
  let anzahl = 0;
  const reportTopic = `device/${sn}/report`;
  const client = mqtt.connect(`mqtts://${host}:${port}`, {
    username: 'bblp',
    password: code,
    clientId: `hexfarm_rec_${Math.random().toString(16).slice(2, 8)}`,
    protocolVersion: 4,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
    ...TLS_OPTIONEN, // TLS 1.2, selbst signiertes Druckerzertifikat (siehe src/drucker/adapter/bambu.js)
  });

  const melden = (e) => console.error(`→ ${e.ziel.split(sn).join('SERIAL')} ${JSON.stringify(e.inhalt)}`);

  client.on('connect', () => {
    console.error(`Verbunden mit ${host}:${port} – schreibe nach ${datei}`);
    client.subscribe(reportTopic, { qos: 0 }, (err) => {
      if (err) { console.error(`Abonnieren fehlgeschlagen: ${err.message}`); return; }
      try {
        sendeNurLesen(client, sn, 'info.get_version', melden);
        sendeNurLesen(client, sn, 'pushing.pushall', melden);
      } catch (e) {
        console.error(e.message);
      }
    });
  });

  client.on('message', (topic, payload) => {
    if (topic !== reportTopic) return;
    const text = payload.toString('utf8');
    let msg;
    try { msg = JSON.parse(schwaerzen(text)); } catch (e) { msg = schwaerzen(text); }
    let zeile;
    try {
      zeile = JSON.stringify({ t: Date.now() - start, msg });
    } catch (e) { // z. B. absurd tief verschachtelt → als Text sichern
      zeile = JSON.stringify({ t: Date.now() - start, msg: schwaerzen(text) });
    }
    aus.write(`${zeile}\n`);
    anzahl += 1;
    if (anzahl === 1 || anzahl % 25 === 0) console.error(`${anzahl} Nachrichten`);
  });

  client.on('error', (err) => console.error(`Fehler: ${err.message}`));
  let beendet = false;
  client.on('close', () => { if (!beendet) console.error('Verbindung getrennt – neuer Versuch in 5 s'); });

  const beenden = () => {
    if (beendet) return;
    beendet = true;
    console.error(`Beende – ${anzahl} Nachrichten in ${datei}`);
    client.end(true, () => aus.end(() => process.exit(0)));
  };
  process.on('SIGINT', beenden);
  process.on('SIGTERM', beenden);
  if (a.minuten) setTimeout(beenden, Number(a.minuten) * 60000);
}

main();
