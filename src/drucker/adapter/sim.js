// ============================================================
//  Simulierter Drucker für die Entwicklung am Mac (SIM_ALLE=1).
//  Durchläuft bereit → vorbereiten → druckt → fertig → bereit, mit
//  gelegentlichem Fehler, Pause und Verbindungsabbruch. Liefert die
//  Normalform direkt (der echte Bambu-Pfad wird mit fakeBambu getestet).
// ============================================================
const { EventEmitter } = require('events');
const { leererZustand } = require('../normalform');

const DATEIEN = {
  P2S: [
    ['Schiene_1x_PETG.gcode.3mf', 480],
    ['Klemme_40_2er.gcode.3mf', 480],
    ['Klemme_60.gcode.3mf', 300],
    ['BSP-Kappe8_12er.gcode.3mf', 360],
    ['Verbinder_18er.gcode.3mf', 240],
    ['Klammer_16er.gcode.3mf', 180],
  ],
  A1: [['Klammer_16er_4x.gcode.flow.3mf', 720], ['Klemme_40_3x.gcode.flow.3mf', 900]],
  A2L: [['Schiene_1x_PETG.gcode.3mf', 500], ['Klemme_60.gcode.3mf', 310]],
  ENDER5MAX: [['Schiene_XL_Dose.gcode', 840]],
};

class SimAdapter extends EventEmitter {
  constructor(drucker, { config = {}, zufall = Math.random } = {}) {
    super();
    this.drucker = drucker;
    this.tempo = config.SIM_TEMPO || 60; // Sim-Minuten je echter Minute
    this.zufall = zufall;
    // SIM_VORGABE (nur tools/screenshots.js): fester Zustand je Drucker statt Zufall, danach eingefroren
    // { [id]: { phase, datei?, minuten?, anteil? } } – kommt nie aus der .env
    this.vorgabe = config.SIM_VORGABE ? config.SIM_VORGABE[drucker.id] || { phase: 'bereit' } : null;
    this.z = leererZustand(drucker.id);
    this.bett = 26; // °C – nach dem Druck kühlt es langsam ab (Abkühlen vor dem Abnehmen)
    this.kammer = 26;
    this.phase = 'bereit';
    this.restPhase = 0; // Sim-Minuten bis Phasenwechsel
    this.dauer = 0;
    this.gelaufen = 0;
    this.timer = null;
    this.slotsAnlegen();
  }

  // Simulation: je Drucker eine externe Rolle PETG schwarz (ohne AMS)
  slotsAnlegen() {
    this.z.slots = [{ slot: 'ext', material: 'PETG', farbe: '#1C1C1C', restProzent: null, rfid: null, aktiv: false }];
  }

  start() {
    // zufälliger Startpunkt, damit die Farm sofort lebendig aussieht
    this.z.online = true;
    this.z.sync = true;
    if (this.vorgabe) {
      this.vorgabeSetzen(this.vorgabe);
      this.senden();
      return; // eingefroren: jedes Bild gleich
    }
    if (this.zufall() < 0.6) this.druckBeginnen(this.zufall() * 0.9);
    else this.phaseSetzen('bereit', 5 + this.zufall() * 40);
    this.senden();
    this.timer = setInterval(() => this.tick(this.tempo / 60), 1000);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  vorgabeSetzen({ phase = 'bereit', datei = null, minuten = 0, anteil = 0 }) {
    if (datei) {
      this.dauer = minuten;
      this.gelaufen = minuten * anteil;
      this.z.datei = datei;
      this.z.jobKennung = { startZeit: Math.floor((Date.now() - this.gelaufen * 60000) / 1000), taskId: `vorgabe-${this.drucker.id}`, moonrakerJobId: null };
      this.z.schichtenGesamt = 240;
    }
    this.z.slots.forEach((s) => { s.aktiv = phase === 'druckt' || phase === 'pause'; });
    this.phaseSetzen(phase, Infinity);
  }

  phaseSetzen(phase, minuten) {
    this.phase = phase;
    this.restPhase = minuten;
  }

  druckBeginnen(anteilSchonFertig = 0) {
    const liste = DATEIEN[this.drucker.modell] || DATEIEN.P2S;
    const [datei, minuten] = liste[Math.floor(this.zufall() * liste.length)];
    this.dauer = minuten;
    this.gelaufen = minuten * anteilSchonFertig;
    this.z.datei = datei;
    this.z.jobKennung = {
      startZeit: Math.floor((Date.now() - this.gelaufen * 60000 / this.tempo) / 1000),
      taskId: String(Math.floor(this.zufall() * 1e9)),
      moonrakerJobId: null,
    };
    this.z.schichtenGesamt = 150 + Math.floor(this.zufall() * 250);
    this.aktiverSlot = 0;
    this.z.slots.forEach((s, i) => { s.aktiv = i === this.aktiverSlot; });
    this.phaseSetzen(anteilSchonFertig > 0 ? 'druckt' : 'vorbereiten', anteilSchonFertig > 0 ? minuten - this.gelaufen : 6);
  }

  // dt in Sim-Minuten
  tick(dt) {
    const z = this.z;
    // Verbindungsabbruch simulieren
    if (this.phase === 'offline') {
      this.restPhase -= dt;
      if (this.restPhase <= 0) {
        z.online = true;
        z.sync = false; // erst unvollständig, dann „pushall"-Antwort
        this.phase = this.vorOffline || 'bereit'; // vor dem Senden: nie „online, aber offline"
        this.restPhase = this.restVorOffline || 5;
        this.senden();
        z.sync = true;
      } else {
        return;
      }
    } else if (this.zufall() < 0.0008 * dt) {
      this.vorOffline = this.phase;
      this.restVorOffline = this.restPhase;
      this.phaseSetzen('offline', 5 + this.zufall() * 15);
      z.online = false;
      z.sync = false;
      this.senden();
      return;
    }

    this.restPhase -= dt;
    // ohne Heizen kühlen Bett und Kammer ab – in echter Zeit (HEX-FARM misst in echter Zeit, die Sim läuft
    // SIM_TEMPO-mal schneller): Bett τ 4 min Richtung Kammer, Kammer τ 2 min Richtung 24 °C (wie mit offener Tür)
    if (!['druckt', 'pause', 'vorbereiten'].includes(this.phase)) {
      const echtMin = dt / this.tempo;
      this.kammer = 24 + (this.kammer - 24) * Math.exp(-echtMin / 2);
      this.bett = this.kammer + (this.bett - this.kammer) * Math.exp(-echtMin / 4);
    }
    switch (this.phase) {
      case 'bereit':
        if (this.restPhase <= 0) this.druckBeginnen(0);
        break;
      case 'vorbereiten':
        if (this.restPhase <= 0) this.phaseSetzen('druckt', this.dauer);
        break;
      case 'druckt': {
        this.gelaufen += dt;
        const slot = z.slots[this.aktiverSlot];
        if (slot && slot.restProzent != null) slot.restProzent = Math.max(0, slot.restProzent - dt * 0.02);
        if (this.zufall() < 0.0004 * dt) { // Fehler
          z.fehler = [{ code: '0300_4001', text: 'Simulation: Filament-Tangle erkannt' }];
          this.phaseSetzen('fehler', 30 + this.zufall() * 60);
        } else if (this.zufall() < 0.0003 * dt) {
          this.phaseSetzen('pause', 10 + this.zufall() * 20);
          this.restNachPause = this.dauer - this.gelaufen;
        } else if (this.gelaufen >= this.dauer) {
          z.slots.forEach((s) => { s.aktiv = false; });
          // Platte wird nach 5–12 echten Minuten geleert – so lange ist das Abkühlen auf der Karte zu sehen
          this.phaseSetzen('fertig', this.drucker.printflow ? 3 : (5 + this.zufall() * 7) * this.tempo);
        }
        break;
      }
      case 'pause':
        if (this.restPhase <= 0) this.phaseSetzen('druckt', this.restNachPause || 10);
        break;
      case 'fertig':
      case 'fehler':
        if (this.restPhase <= 0) {
          z.fehler = [];
          this.phaseSetzen('bereit', 5 + this.zufall() * 30);
        }
        break;
      default:
        break;
    }
    this.senden();
  }

  senden() {
    const z = this.z;
    const p = this.phase;
    z.zeit = Date.now();
    if (p === 'offline') {
      z.status = 'offline';
    } else {
      z.status = p;
      z.rohStatus = { bereit: 'IDLE', vorbereiten: 'PREPARE', druckt: 'RUNNING', pause: 'PAUSE', fertig: 'FINISH', fehler: 'FAILED' }[p];
    }
    const aktiv = p === 'druckt' || p === 'pause' || p === 'vorbereiten';
    if (p === 'bereit') {
      z.prozent = null; z.restMin = null; z.schicht = null;
    } else if (this.dauer) {
      const anteil = Math.min(1, this.gelaufen / this.dauer);
      z.prozent = p === 'fertig' ? 100 : Math.floor(anteil * 100);
      z.restMin = aktiv ? Math.max(0, Math.round(this.dauer - this.gelaufen)) : 0;
      z.schicht = z.schichtenGesamt ? Math.floor(anteil * z.schichtenGesamt) : null;
    }
    const heiss = p === 'druckt' || p === 'pause';
    // wie normalisieren.js: A1/A2 ohne Kammersensor, der Ender-5 Max meldet keinen
    const ohneKammer = this.drucker.modell === 'ENDER5MAX' || /^(A1|A2)/i.test(this.drucker.modell || '');
    if (heiss || p === 'vorbereiten') {
      this.bett = 70;
      this.kammer = ohneKammer ? 26 : (heiss ? 38 : this.kammer);
    }
    z.temp = {
      duese: heiss ? 250 + Math.round(this.zufall() * 2 - 1) : (p === 'vorbereiten' ? 180 : 28),
      dueseZiel: heiss || p === 'vorbereiten' ? 250 : 0,
      bett: Math.round(this.bett),
      bettZiel: heiss || p === 'vorbereiten' ? 70 : 0,
      kammer: ohneKammer ? null : Math.round(this.kammer),
    };
    this.emit('zustand', JSON.parse(JSON.stringify(z)));
  }
}

module.exports = SimAdapter;
