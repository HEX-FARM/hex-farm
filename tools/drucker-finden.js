#!/usr/bin/env node
// ============================================================
//  Drucker finden – hört nur zu, sendet nichts.
//  Bambu-Drucker kündigen sich im Netz regelmäßig an (SSDP „NOTIFY" an
//  239.255.255.250:1990 bzw. als Broadcast an Port 2021) – mit IP,
//  Seriennummer, Modell und dem Namen aus Bambu Handy. Damit lassen sich die
//  Drucker den festen IPs im Router zuordnen, und man sieht, ob dieser
//  Rechner im selben Netz hängt wie die Drucker.
//
//    node tools/drucker-finden.js [--sekunden 30] [--json]
//    am Mac für den Pi:  ssh <pi> 'node - --sekunden 30' < tools/drucker-finden.js
//
//  Nur Node-Bordmittel, keine Installation nötig. Der LAN-Zugangscode ist
//  nicht Teil der Ankündigung und wird hier nie gebraucht.
// ============================================================
const dgram = require('dgram');

const PORTS = [1990, 2021];
const GRUPPE = '239.255.255.250';
// bekannte Modell-Codes aus der Ankündigung (DevModel.bambu.com); unbekannte werden roh gezeigt.
// N7 = P2S, N9 = A2L: an echten Druckern beobachtet
const MODELLE = { 'BL-P001': 'X1 Carbon', 'BL-P002': 'X1', C13: 'X1E', C11: 'P1P', C12: 'P1S', N1: 'A1 mini', N2S: 'A1', N7: 'P2S', N9: 'A2L', O1D: 'H2D' };

const HILFE = 'Usage: node tools/drucker-finden.js [--seconds 30] [--json]   (only listens, sends nothing)';

// Text aus dem Netz für das Terminal: ohne Steuerzeichen (ESC-Folgen könnten die Anzeige fälschen), gekürzt
const sauber = (t) => String(t || '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').slice(0, 80);

// SSDP-Nachricht → { ip, seriennummer, modell, modellCode, name, verbindung, signal, firmware } oder null
function ankuendigungLesen(text, absender = '') {
  const zeilen = String(text).split(/\r?\n/);
  if (!/^NOTIFY \* HTTP\/1\.1/i.test(zeilen[0] || '')) return null;
  const k = {};
  for (const z of zeilen.slice(1)) {
    const i = z.indexOf(':');
    if (i > 0) k[z.slice(0, i).trim().toLowerCase()] = z.slice(i + 1).trim();
  }
  if (!/bambulab/i.test(k.nt || '') && !k['devmodel.bambu.com']) return null;
  const code = sauber(k['devmodel.bambu.com']);
  return {
    ip: /^\d{1,3}(\.\d{1,3}){3}$/.test(k.location || '') ? k.location : sauber(absender),
    seriennummer: sauber(k.usn),
    modellCode: code,
    modell: Object.hasOwn(MODELLE, code) ? MODELLE[code] : (code ? `unknown (${code})` : '?'),
    name: sauber(k['devname.bambu.com']),
    verbindung: sauber(k['devconnect.bambu.com']),
    signal: sauber(k['devsignal.bambu.com']),
    firmware: sauber(k['devversion.bambu.com']),
  };
}

// sekunden lang zuhören → { drucker: [...] (je Seriennummer einmal, nach IP), probleme: [...] }
// ports/gruppe nur für Tests ändern
function finden({ sekunden = 30, ports = PORTS, gruppe = GRUPPE } = {}) {
  return new Promise((fertig) => {
    const gefunden = new Map();
    const probleme = [];
    const sockets = ports.map((port) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('message', (nachricht, info) => {
        const a = ankuendigungLesen(nachricht.toString('utf8'), info.address);
        if (a && a.seriennummer) gefunden.set(a.seriennummer, a);
      });
      s.on('error', (e) => probleme.push(`Port ${port}: ${e.code || e.message}`));
      s.bind(port, () => {
        try { s.addMembership(gruppe); } catch (e) { /* ohne Multicast-Route reicht der Broadcast */ }
      });
      return s;
    });
    setTimeout(() => {
      for (const s of sockets) {
        try { s.close(); } catch (e) { /* schon zu */ }
      }
      const drucker = [...gefunden.values()].sort((a, b) => a.ip.localeCompare(b.ip, 'de', { numeric: true }));
      fertig({ drucker, probleme });
    }, sekunden * 1000);
  });
}

async function main(argv = process.argv.slice(2)) {
  const a = { sekunden: 30, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--seconds' || argv[i] === '--sekunden') {
      a.sekunden = Math.max(1, Math.min(600, Number(argv[i + 1]) || 30));
      i += 1;
    } else if (argv[i] === '--json') {
      a.json = true;
    } else {
      console.log(HILFE);
      process.exit(argv[i] === '--help' || argv[i] === '--hilfe' || argv[i] === '-h' ? 0 : 2);
    }
  }
  if (!a.json) console.log(`Listening ${a.sekunden} s for announcements of Bambu printers (sends nothing) …`);
  const { drucker, probleme } = await finden({ sekunden: a.sekunden });
  if (a.json) {
    console.log(JSON.stringify(drucker, null, 2));
    return;
  }
  for (const p of probleme) console.log(`  Note: ${p}`);
  if (!drucker.length) {
    console.log('No announcement heard. Possible reasons: printers off, this computer is in another network/Wi-Fi'
      + ' (e.g. guest network or device isolation), or the router does not pass multicast.');
    process.exitCode = 1;
    return;
  }
  const spalten = [['IP', 'ip', 16], ['Serial number', 'seriennummer', 20], ['Model', 'modell', 18], ['Name', 'name', 18], ['Connection', 'verbindung', 12], ['Signal', 'signal', 7]];
  console.log(`Found: ${drucker.length}`);
  console.log(`  ${spalten.map(([t, , b]) => t.padEnd(b)).join('')}`);
  for (const d of drucker) console.log(`  ${spalten.map(([, f, b]) => String(d[f] || '–').padEnd(b)).join('')}`);
}

// direkt aufgerufen – auch per Pipe (node - < datei, dort heißt das Modul „[stdin]"); beim require() aus
// anderem Code (Tests, Werkzeuge, node -e) startet es NICHT von selbst
if (require.main === module || module.id === '[stdin]') main();

module.exports = { ankuendigungLesen, finden, MODELLE };
