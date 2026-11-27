#!/usr/bin/env node
// ============================================================
//  Kamera-Probe: eine Kamera vor Ort testen und ein Bild speichern.
//
//    HEXFARM_CODE=<LAN-Zugangscode> node tools/kamera-probe.js \
//      --host 192.0.2.50 --art rtsps|bambu6000 --aus /tmp/bild.jpg \
//      [--modus live|standbild] [--messen 20] [--zeit 30] [--port N] [--direkt]
//
//  --messen N  zählt N Sekunden lang die Bilder (zeigt die tatsächliche
//              Bildrate; im Modus „standbild" = Abstand der Schlüsselbilder).
//              Beim P2S mit --messen 300 prüfen, ob der Strom stabil bleibt.
//  --direkt    rtsps ohne den TLS-1.2-Proxy (ffmpeg spricht selbst RTSPS) –
//              nur zum Vergleich; die App nutzt immer den Proxy.
//  Modus-Vorgabe bei rtsps: live (wie die App, siehe KAMERA_RTSPS_MODUS).
//  Der Zugangscode kommt nur aus HEXFARM_CODE und wird nie ausgegeben.
//  Nur im eigenen LAN verwenden – verbindet sich direkt mit dem Drucker.
//  Beim P2S muss „LAN Mode Liveview" an sein, bei A1/A2L die Einstellung „Video".
// ============================================================
const fs = require('fs');
const path = require('path');
const { QuelleFfmpeg, rtspsEingabe, maskieren } = require('../src/kamera/quelleFfmpeg');
const { QuelleBambu6000 } = require('../src/kamera/quelleBambu6000');

function argumente(liste) {
  const a = {};
  for (let i = 0; i < liste.length; i += 1) {
    const s = liste[i];
    if (s.startsWith('--')) {
      const name = s.slice(2);
      const wert = liste[i + 1] && !liste[i + 1].startsWith('--') ? liste[(i += 1)] : 'ja';
      a[name] = wert;
    }
  }
  return a;
}

function hilfe(meldung) {
  if (meldung) console.error(`Fehler: ${meldung}\n`);
  console.error('Aufruf: HEXFARM_CODE=… node tools/kamera-probe.js --host <IP> --art rtsps|bambu6000 --aus <datei.jpg>'
    + ' [--modus live|standbild] [--messen <s>] [--zeit <s>] [--port <n>] [--direkt]');
  process.exit(2);
}

// JPEG-Größe aus dem SOF-Segment lesen (nur zur Anzeige)
function jpegGroesse(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { hoehe: b.readUInt16BE(i + 5), breite: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function main() {
  const a = argumente(process.argv.slice(2));
  const host = a.host;
  const art = a.art;
  const aus = a.aus;
  const code = (process.env.HEXFARM_CODE || '').trim();
  if (!host || !/^[A-Za-z0-9.:-]+$/.test(host)) hilfe('--host fehlt oder ist ungültig');
  if (!['rtsps', 'bambu6000'].includes(art)) hilfe('--art muss rtsps oder bambu6000 sein');
  if (!aus) hilfe('--aus fehlt');
  if (!code) hilfe('Umgebungsvariable HEXFARM_CODE fehlt');
  console.error('Hinweis: Dieses Werkzeug prüft das Zertifikat des Druckers NICHT (anders als HEX-FARM selbst) – nur im eigenen, vertrauten Netz benutzen.');
  const modus = a.modus === 'standbild' ? 'standbild' : 'live';
  const direkt = a.direkt === 'ja';
  const messenS = Math.max(0, parseInt(a.messen, 10) || 0);
  const zeitS = Math.max(5, parseInt(a.zeit, 10) || 30);
  const port = a.port ? parseInt(a.port, 10) : undefined;

  const quelle = art === 'rtsps'
    ? new QuelleFfmpeg({
      ffmpeg: process.env.FFMPEG || 'ffmpeg',
      eingabe: rtspsEingabe({ host, code, modus, direkt, ...(port ? { port } : {}) }),
      ersteBildMs: zeitS * 1000,
    })
    : new QuelleBambu6000({ host, code, ersteBildMs: zeitS * 1000, ...(port ? { port } : {}) });

  const start = Date.now();
  let erstes = null;
  let anzahl = 0;
  let groesseSumme = 0;
  let fertig = false;

  const beenden = (codeAus) => {
    if (fertig) return;
    fertig = true;
    quelle.stop();
    setTimeout(() => process.exit(codeAus), 300);
  };

  console.log(`Verbinde mit ${host} (${art}${art === 'rtsps' ? `, Modus ${modus}, ${direkt ? 'direkt' : 'über TLS-1.2-Proxy'}` : ''}) …`);
  quelle.on('bild', (b) => {
    anzahl += 1;
    groesseSumme += b.length;
    if (!erstes) {
      erstes = Date.now();
      const ziel = path.resolve(aus);
      fs.writeFileSync(ziel, b);
      const g = jpegGroesse(b);
      console.log(`Erstes Bild nach ${((erstes - start) / 1000).toFixed(1)} s: ${b.length} Bytes`
        + `${g ? `, ${g.breite}×${g.hoehe}` : ''} → ${ziel}`
        + `${quelle.protokoll ? ` (${quelle.protokoll})` : ''}`
        + `${quelle.proxy && quelle.proxy.protokolle.length ? ` (Proxy: ${quelle.proxy.protokolle[0]})` : ''}`);
      if (!messenS) beenden(0);
      else {
        console.log(`Messe ${messenS} s …`);
        setTimeout(() => {
          const dauer = (Date.now() - erstes) / 1000;
          console.log(`${anzahl} Bilder in ${dauer.toFixed(1)} s = ${(anzahl / dauer).toFixed(2)} Bilder/s,`
            + ` Ø ${Math.round(groesseSumme / anzahl)} Bytes`
            + `${quelle.verworfen ? `, ${quelle.verworfen} zu schnelle verworfen` : ''}`
            + `${quelle.rueckfallGrund ? ` (Kopf-Rückfall: ${quelle.rueckfallGrund})` : ''}`);
          beenden(0);
        }, messenS * 1000);
      }
    }
  });
  quelle.on('fehler', (e) => console.error(`Fehler: ${maskieren(e.message, [code])}`));
  quelle.on('ende', () => {
    if (!erstes) {
      console.error('Kein Bild erhalten.');
      beenden(1);
    } else if (!fertig) {
      console.error('Verbindung beendet.');
      beenden(anzahl ? 0 : 1);
    }
  });
  setTimeout(() => {
    if (!erstes) {
      console.error(`Kein Bild nach ${zeitS} s.`);
      beenden(1);
    }
  }, zeitS * 1000 + 1000).unref();
  process.on('SIGINT', () => beenden(130));
  quelle.start();
}

main();
