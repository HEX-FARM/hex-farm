// ============================================================
//  HEX-FARM – Druckfarm-Manager
//  v1: nur überwachen. An Drucker gehen ausschließlich Statusabfragen
//  (pushall/get_version), siehe src/drucker/nurLesen.js.
// ============================================================
const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const { Manager } = require('./drucker/manager');
const { SseHub } = require('./web/sse');
const kachelDaten = require('./web/kachelDaten');
const hms = require('./drucker/hms');
const geheim = require('./geheim');
const passkey = require('./web/passkey');
const zuordnung = require('./katalog/zuordnung');
const { TlsPins } = require('./drucker/tlsPin');
const { routenAnlegen } = require('./web/routen');

// Dienste: src/<name>/index.js mit erstellen(ctx) → { stop? }. Fehlt einer, startet HEX-FARM nicht.
// Reihenfolge zählt: Jobs zuerst (Protokoll), dann was darauf aufbaut. Die Statistik rechnet
// bei jedem Aufruf aus dem Protokoll und braucht keinen Dienst.
const DIENSTE = ['jobs', 'filament', 'packstation', 'plan', 'kamera', 'abkuehlen', 'wartung', 'push'];

function starten(uebersteuern = {}) {
  const cfg = { ...config, ...uebersteuern };
  const log = uebersteuern.log || console;
  // Ohne Login nur in der Entwicklung: eine https-Adresse heißt Betrieb hinter tailscale serve
  if (cfg.LOGIN_AUS && config.zugang(cfg).secure) {
    throw new Error(`LOGIN_AUS=1 ist mit PUBLIC_URL=${config.zugang(cfg).origin} nicht erlaubt – LOGIN_AUS aus der .env nehmen.`);
  }
  // … und nur, solange HEX-FARM ausschließlich auf diesem Rechner lauscht und kein Proxy davor steht
  if (cfg.LOGIN_AUS && (cfg.HINTER_PROXY || (cfg.HOST && !['127.0.0.1', '::1', 'localhost'].includes(cfg.HOST)))) {
    throw new Error('LOGIN_AUS=1 nur, wenn HEX-FARM ausschließlich lokal lauscht (HOST=127.0.0.1, ohne HINTER_PROXY) – LOGIN_AUS aus der .env nehmen.');
  }
  const dbDatei = cfg.DB_DATEI || path.join(cfg.DATEN_DIR, 'hexfarm.db');
  const datenbank = db.oeffnen(dbDatei);
  // Geheimnisse: .env hat Vorrang, sonst <DATEN_DIR>/geheim (src/geheim.js); DB im Speicher (Tests) = flüchtig
  const g = geheim.einrichten({
    datenDir: cfg.DATEN_DIR, sessionSecret: cfg.SESSION_SECRET, vapidPrivat: cfg.VAPID_PRIVAT,
    fluechtig: dbDatei === ':memory:', ohneSitzung: Boolean(cfg.LOGIN_AUS),
  });
  cfg.SESSION_SECRET = g.SESSION_SECRET;
  cfg.VAPID_PRIVAT = g.VAPID_PRIVAT;
  cfg.geheimQuellen = g.quellen;
  cfg.druckerCodes = g.codes;
  if (!uebersteuern.codeFuer) {
    // Zugangscode: .env (DRUCKER_<ID>_CODE) vor dem Drucker-Formular
    cfg.codeFuer = (id) => config.envCodeFuer(id) || g.codes.get(id);
  }
  if (g.neu.length) log.log(`Neu erzeugt in ${path.join(cfg.DATEN_DIR, geheim.ORDNER)}: ${g.neu.join(', ')}.`);
  for (const f of g.fehler) log.error(`Geheimnisse: ${f}`);
  const neu = db.druckerSeeden(datenbank, cfg.DRUCKER_DATEI);
  if (neu) log.log(`${neu} Drucker aus ${cfg.DRUCKER_DATEI} übernommen.`);
  const texte = hms.tabelleLaden({ datei: cfg.HMS_TEXTE, datenDir: cfg.DATEN_DIR });
  for (const f of texte.fehler) log.warn(`Meldungstexte: ${f}`);
  log.log(texte.art === 'keine' ? 'Meldungstexte: keine Bambu-Tabelle – nur eigene Texte (hms_texte.json in den Datenordner legen).'
    : `Meldungstexte: ${texte.art}${texte.stand ? ` (Stand ${texte.stand})` : ''}.`);
  // Muster, die (z. B. nach strengeren Regeln) nicht mehr gelten, ordnen nichts mehr zu – sagen, welche
  for (const d of datenbank.prepare('SELECT id, name, muster FROM druckdatei WHERE aktiv = 1').all()) {
    for (const m of zuordnung.musterListe(d.muster)) {
      if (zuordnung.istRegex(m) && !zuordnung.regexAus(m)) {
        log.warn(`Katalog: Muster ${m} von Druckdatei #${d.id} „${d.name}" ist ungültig oder zu riskant und wird ignoriert – im Katalog anpassen.`);
      }
    }
  }

  // Druckerzertifikate merken und prüfen, bevor ein Zugangscode rausgeht (Tests können eigene Prüfer übergeben)
  const tlsPins = new TlsPins(datenbank, { log });
  if (!uebersteuern.tlsPruefen) cfg.tlsPruefen = tlsPins.pruefer();
  const manager = new Manager({ db: datenbank, config: cfg, log });
  const ctx = { db: datenbank, manager, config: cfg, log, dienste: {}, tlsPins };
  for (const name of DIENSTE) ctx.dienste[name] = require(`./${name}`).erstellen(ctx);
  ctx.kachelDaten = kachelDaten.erstellen(ctx); // Übersicht: Teil, Rolle, „seit" je Kachel
  ctx.sse = new SseHub(manager, { anreichern: ctx.kachelDaten.anreichern, wartung: ctx.dienste.wartung });

  const app = express();
  app.set('trust proxy', config.trustProxy(cfg)); // HINTER_PROXY=1: auch Docker-Bridge (tailscale serve)
  routenAnlegen(app, ctx);
  manager.start();
  const backupTimer = cfg.DB_DATEI === ':memory:' ? null : db.backupPlanen(datenbank, cfg.DATEN_DIR, log);

  // Erster Start ohne Passwort: Hinweis auf den Einrichtungscode. Der Code selbst steht nie im Log (das Journal lesen
  // auch andere Nutzer der Gruppe adm) – man erzeugt ihn auf dem Rechner mit hex-farm zugang bzw. tools/zugang-notfall.js.
  const ohnePasskey = !cfg.LOGIN_AUS && cfg.SESSION_SECRET && !cfg.LOGIN_HASH && passkey.anzahl(datenbank) === 0;
  const gestartet = () => {
    const alle = !cfg.HOST || ['0.0.0.0', '::'].includes(cfg.HOST);
    log.log(`HEX-FARM läuft auf Port ${server.address().port}${alle ? ' (alle Adressen)' : ` (nur ${cfg.HOST})`}`
      + `${cfg.SIM_ALLE ? ' (SIMULATION)' : ''}${cfg.LOGIN_AUS ? ' – LOGIN AUS' : ''}`);
    if (!cfg.LOGIN_AUS && !cfg.SESSION_SECRET) {
      log.warn('Kein Sitzungsschlüssel – die Oberfläche bleibt gesperrt (siehe Fehler oben, oder SESSION_SECRET in der .env setzen).');
    }
    if (ohnePasskey) {
      log.warn('Einrichtung: Noch kein Passkey. Einrichtungscode auf diesem Rechner erzeugen: hex-farm zugang '
        + `(bzw. im HEX-FARM-Ordner node tools/zugang-notfall.js), dann unter ${config.zugang(cfg).origin}/login eingeben.`);
    }
  };
  // HOST leer = alle Adressen (nur noch über uebersteuern, z. B. Tests); Vorgabe aus der config: 127.0.0.1
  const server = cfg.HOST ? app.listen(cfg.PORT, cfg.HOST, gestartet) : app.listen(cfg.PORT, gestartet);

  const stoppen = () => new Promise((fertig) => {
    manager.stop();
    ctx.sse.stop();
    for (const d of Object.values(ctx.dienste)) if (d && typeof d.stop === 'function') d.stop();
    if (backupTimer) clearInterval(backupTimer);
    server.close(() => {
      datenbank.close();
      fertig();
    });
  });
  return { app, server, ctx, stoppen };
}

if (require.main === module) {
  // alles, was HEX-FARM anlegt, nur für den Dienst-Nutzer (wie UMask=0077 in der Dienst-Datei von install.sh)
  process.umask(0o077);
  let laufend;
  try {
    laufend = starten();
  } catch (e) {
    console.error(`HEX-FARM startet nicht: ${e.message}`);
    process.exit(1);
  }
  const ende = () => laufend.stoppen().then(() => process.exit(0));
  process.on('SIGTERM', ende);
  process.on('SIGINT', ende);
}

module.exports = { starten };
