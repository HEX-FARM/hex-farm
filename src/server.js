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
const auth = require('./web/auth');
const sprache = require('./sprache');
const wartungVorgaben = require('./wartung/vorgaben');

// Dienste: src/<name>/index.js mit erstellen(ctx) → { stop? }. Fehlt einer, startet HEX-FARM nicht.
// Reihenfolge zählt: Jobs zuerst (Protokoll), dann was darauf aufbaut. Die Statistik rechnet
// bei jedem Aufruf aus dem Protokoll und braucht keinen Dienst.
const DIENSTE = ['jobs', 'filament', 'packstation', 'plan', 'kamera', 'abkuehlen', 'wartung', 'push'];

function starten(uebersteuern = {}) {
  const cfg = { ...config, ...uebersteuern };
  const log = uebersteuern.log || console;
  // Ohne Login nur in der Entwicklung: eine https-Adresse heißt Betrieb hinter tailscale serve
  if (cfg.LOGIN_AUS && config.zugang(cfg).secure) {
    throw new Error(`LOGIN_OFF=1 is not allowed with PUBLIC_URL=${config.zugang(cfg).origin} – remove LOGIN_OFF (or LOGIN_AUS) from the .env.`);
  }
  // … und nur, solange HEX-FARM ausschließlich auf diesem Rechner lauscht und kein Proxy davor steht
  if (cfg.LOGIN_AUS && (cfg.HINTER_PROXY || (cfg.HOST && !['127.0.0.1', '::1', 'localhost'].includes(cfg.HOST)))) {
    throw new Error('LOGIN_OFF=1 only if HEX-FARM listens locally only (HOST=127.0.0.1, without BEHIND_PROXY) – remove LOGIN_OFF (or LOGIN_AUS) from the .env.');
  }
  const dbDatei = cfg.DB_DATEI || path.join(cfg.DATEN_DIR, 'hexfarm.db');
  const datenbank = db.oeffnen(dbDatei);
  // Sprache der Oberfläche: UI_LANGUAGE (.env) vor der Einstellung (Settings → Appearance), sonst Englisch
  if (cfg.UI_LANGUAGE && !sprache.lesen(cfg.UI_LANGUAGE)) log.warn(`UI_LANGUAGE=${cfg.UI_LANGUAGE} is unknown – use en or de.`);
  sprache.setzen(sprache.lesen(cfg.UI_LANGUAGE) || sprache.lesen(db.einstellung(datenbank, 'sprache')) || 'en');
  wartungVorgaben.uebersetzen(datenbank, sprache.aktuell());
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
  if (g.neu.length) log.log(`Newly created in ${path.join(cfg.DATEN_DIR, geheim.ORDNER)}: ${g.neu.join(', ')}.`);
  for (const f of g.fehler) log.error(`Secrets: ${f}`);
  const neu = db.druckerSeeden(datenbank, cfg.DRUCKER_DATEI);
  if (neu) log.log(`${neu} printers taken over from ${cfg.DRUCKER_DATEI}.`);
  const texte = hms.tabelleLaden({ datei: cfg.HMS_TEXTE, datenDir: cfg.DATEN_DIR });
  for (const f of texte.fehler) log.warn(`Message texts: ${f}`);
  const herkunft = { HMS_TEXTE: 'HMS_TEXTS', Datenordner: 'data folder' }[texte.art] || texte.art; // Log immer englisch
  const angaben = [texte.stand && `as of ${texte.stand}`, texte.codes && `${texte.codes} codes`].filter(Boolean).join(', ');
  log.log(texte.art === 'keine' ? 'Message texts: no Bambu table – own texts only (put hms_texte.json into the data folder).'
    : `Message texts: ${herkunft}${angaben ? ` (${angaben})` : ''}.`);
  // Muster, die (z. B. nach strengeren Regeln) nicht mehr gelten, ordnen nichts mehr zu – sagen, welche
  for (const d of datenbank.prepare('SELECT id, name, muster FROM druckdatei WHERE aktiv = 1').all()) {
    for (const m of zuordnung.musterListe(d.muster)) {
      if (zuordnung.istRegex(m) && !zuordnung.regexAus(m)) {
        log.warn(`Catalog: pattern ${m} of print file #${d.id} “${d.name}” is invalid or too risky and is ignored – adjust it in the catalog.`);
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
  // auch andere Nutzer der Gruppe adm) – man erzeugt ihn auf dem Rechner mit hex-farm access bzw. tools/zugang-notfall.js.
  const ohnePasskey = !cfg.LOGIN_AUS && cfg.SESSION_SECRET && !cfg.LOGIN_HASH && passkey.anzahl(datenbank) === 0;
  const gestartet = () => {
    const alle = !cfg.HOST || ['0.0.0.0', '::'].includes(cfg.HOST);
    log.log(`HEX-FARM is running on port ${server.address().port}${alle ? ' (all addresses)' : ` (only ${cfg.HOST})`}`
      + `${cfg.SIM_ALLE ? ' (SIMULATION)' : ''}${cfg.LOGIN_AUS ? ' – LOGIN OFF' : ''}`);
    if (!cfg.LOGIN_AUS && !cfg.SESSION_SECRET) {
      log.warn('No session key – the interface stays locked (see the error above, or set SESSION_SECRET in the .env).');
    }
    if (ohnePasskey) {
      log.warn(`Setup: no passkey yet. Create a setup code on this computer: ${auth.ZUGANG_BEFEHL} `
        + `(or in the HEX-FARM folder node tools/zugang-notfall.js), then enter it at ${config.zugang(cfg).origin}/login.`);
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
    console.error(`HEX-FARM does not start: ${e.message}`);
    process.exit(1);
  }
  const ende = () => laufend.stoppen().then(() => process.exit(0));
  process.on('SIGTERM', ende);
  process.on('SIGINT', ende);
}

module.exports = { starten };
