// ============================================================
//  NORMALFORM – der feste Vertrag zwischen Adaptern und dem Rest der App.
//  Jeder Adapter (bambu, moonraker, creality, sim, manuell) liefert genau diese Form.
//
//  {
//    id:          'p2s-1',                 // drucker.id
//    online:      true,                    // Verbindung steht
//    sync:        true,                    // seit (Re-)Connect vollständiger Stand da (pushall beantwortet)
//    zeit:        1727600000000,           // letzte Nachricht (ms)
//    status:      'druckt',                // siehe STATUS
//    rohStatus:   'RUNNING',               // Original (gcode_state / print_stats.state;
//                                          //   Creality: state als Klipper-Name, 4 = 'cancelled')
//    prozent:     42 | null,
//    restMin:     123 | null,
//    schicht:     50 | null,
//    schichtenGesamt: 200 | null,
//    datei:       'Schiene_1x.gcode.3mf' | null,   // subtask_name / filename
//    jobKennung:  { startZeit: 1727599000 | null,   // Sekunden (gcode_start_time)
//                   taskId: 'abc' | null,           // task_id, falls ≠ '0'
//                   moonrakerJobId: '0001A' | null },
//    temp:        { duese, dueseZiel, bett, bettZiel, kammer }  (°C oder null),
//    slots:       [ { slot: 'A1'|'B3'|'ext', material: 'PETG'|null, farbe: '#RRGGBB'|null,
//                     restProzent: 0..100|null, rfid: 'uuid'|null, aktiv: bool } ],
//    fehler:      [ { code: '0300_400C', text: '…', stufe?: 'fatal'|'ernst'|'normal'|'info'|null,
//                     art?: 'fehler'|'wartung'|'intern'|'hinweis' } ],
//                 (stufe null/fehlend = rot; print_error: Abbruch 'info', Rolle leer/klemmt 'ernst';
//                  art fehlend = 'fehler'; Wartung/intern/Hinweis stehen im Hinweis-Kasten, siehe hms.js)
//    filamentMm:  number | null,           // nur Moonraker: verbrauchte mm im laufenden Job
//    hinweis?:    'Nicht eingerichtet: …' | 'Pause: Rolle leer' | …  // optional, für die Kachel
//                 ('Nicht eingerichtet: ' = NICHT_EINGERICHTET: Adapter verbindet sich gar nicht)
//    veraltet?:   true                     // optional: 60 s keine Nachricht während des Drucks
//                                          // (bzw. 90 s Funkstille → Neuverbindung läuft)
//  }
//  temp.kammer ist null bei Modellen ohne Kammersensor (A1/A2L melden fest 5 °C).
//
//  Adapter-Schnittstelle (EventEmitter):
//    new Adapter(druckerZeile, { config, code, log })
//    .start()  .stop()
//    Ereignisse: 'zustand' (Normalform), 'roh' (Originalnachricht, für Mitschnitt),
//                'ausgehend' ({ zeit, ziel, inhalt } – jede Nachricht AN den Drucker),
//                'fehler' (Error)
// ============================================================

const { PAUSEN_CODES } = require('./hms');

const STATUS = {
  offline: 'OFFLINE',
  bereit: 'BEREIT',
  vorbereiten: 'VORBEREITEN',
  druckt: 'DRUCKT',
  pause: 'PAUSE',
  fertig: 'FERTIG – PLATTE ABNEHMEN',
  fehler: 'FEHLER',
  unbekannt: 'UNBEKANNT',
  manuell: 'MANUELL',               // ohne Live-Anbindung (z. B. Ender-5 Max ohne Root)
};

function leererZustand(id) {
  return {
    id,
    online: false,
    sync: false,
    zeit: null,
    status: 'offline',
    rohStatus: null,
    prozent: null,
    restMin: null,
    schicht: null,
    schichtenGesamt: null,
    datei: null,
    jobKennung: { startZeit: null, taskId: null, moonrakerJobId: null },
    temp: { duese: null, dueseZiel: null, bett: null, bettZiel: null, kammer: null },
    slots: [],
    fehler: [],
    filamentMm: null,
  };
}

// Ampel je Drucker: rot | gelb | gruen | grau
// Adapter verbindet sich nicht, weil Angaben fehlen (IP, Seriennummer, Code)
const NICHT_EINGERICHTET = 'Nicht eingerichtet: ';
const nichtEingerichtet = (z) => Boolean(z && !z.online && typeof z.hinweis === 'string' && z.hinweis.startsWith(NICHT_EINGERICHTET));
// „Als bekannt markieren" auf der Karte (offline): fester Text, den der Manager beim Wiederkommen
// des Druckers selbst entfernt – sonst blieben Störungen dauerhaft gedämpft (grau/gelb statt rot)
const BEKANNT_AUS = 'Bewusst ausgeschaltet';

// Rot nur, solange der Drucker steht: gestoppt (Fehler) oder pausiert, ohne dass ein Pausen-Code (Pause aus der
// Druckdatei, am Drucker pausiert) die Pause erklärt. Druckt er weiter, ist er fertig oder frei, ist jede Meldung
// eine Warnung (gelb) – auch fatal: der Drucker hat selbst nicht angehalten.
const pausenCode = (f) => Boolean(f && f.code && PAUSEN_CODES.has(String(f.code).toUpperCase()));
function stehtWegenProblem(zustand) {
  if (!zustand) return false;
  if (zustand.status === 'fehler') return true;
  return zustand.status === 'pause' && !(zustand.fehler || []).some(pausenCode);
}
// Meldung rot? fatal/ernst/ohne Stufe bei stehendem Drucker; normal, info und Pausen-Codes nie
function meldungRot(f, zustand) {
  if (!f || f.stufe === 'info' || f.stufe === 'normal' || pausenCode(f)) return false;
  return stehtWegenProblem(zustand);
}

function ampelFuer(drucker, zustand) {
  if (zustand && zustand.status === 'manuell') return 'grau';
  if (nichtEingerichtet(zustand)) return 'grau'; // noch nicht zugeschaltet – kein Alarm
  const bekannt = Boolean(drucker && drucker.bekannt_hinweis);
  if (!zustand || !zustand.online || zustand.status === 'offline') return bekannt ? 'grau' : 'rot';
  // HMS-Stufe: fatal/ernst/ohne Stufe → rot, aber nur bei stehendem Drucker (meldungRot), sonst gelb;
  // normal → gelb, info → keine Wirkung
  const fehler = (zustand.fehler || []).filter((f) => f.stufe !== 'info');
  const schwer = fehler.some((f) => meldungRot(f, zustand));
  if (zustand.status === 'fehler' || schwer) return bekannt ? 'gelb' : 'rot';
  if (fehler.length) return 'gelb';
  if (zustand.status === 'pause' || zustand.status === 'fertig') return 'gelb';
  if (zustand.status === 'druckt' || zustand.status === 'vorbereiten') return 'gruen';
  return 'grau';
}

// Gesamt-Ampel der Farm: schlechteste Kachel; grau (Leerlauf) ist neutral
const RANG = { rot: 3, gelb: 2, gruen: 1, grau: 0 };
function gesamtAmpel(ampeln) {
  let schlechteste = 'grau';
  for (const a of ampeln) if (RANG[a] > RANG[schlechteste]) schlechteste = a;
  return schlechteste === 'grau' ? 'gruen' : schlechteste;
}

module.exports = { STATUS, leererZustand, ampelFuer, meldungRot, gesamtAmpel, NICHT_EINGERICHTET, nichtEingerichtet, BEKANNT_AUS };
