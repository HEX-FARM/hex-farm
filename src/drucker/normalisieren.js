// ============================================================
//  Bambu-Gesamtstand (nach tiefMerge) → Normalform.
//  Rein funktional. Wirft nie: fehlende oder unbekannt geformte Felder
//  werden zu null (neuere Modelle wie H2/P2S haben teils andere Layouts).
//
//  Externe Rolle (ohne AMS der Normalfall in dieser Farm):
//   • P1/A1/X1 melden sie als vt_tray (id 254),
//   • P2S/A2L/H2 als vir_slot[] (id "255", bei zwei Düsen zusätzlich "254"),
//     ohne vt_tray (vgl. MOCK-P2S/MOCK-A2L in ha-bambulab, MIT).
//   → genau EIN Slot 'ext' (vir_slot 255, sonst 254, sonst vt_tray).
//   Aktiv, wenn ams.tray_now == 254, oder device.extruder.info[0].snow ==
//   0xFF00 (externe Rolle; 0xFFFF = nichts geladen), oder wenn kein AMS da
//   ist und ein Druck läuft (dann gibt es keinen anderen Weg).
//   remain der externen Rolle ist bedeutungslos (immer 0) → restProzent null.
//
//  Kammertemperatur: A1/A2L haben keinen Sensor und melden fest 5 °C →
//  null (Modell über zusatz.modell; Rückfall: 5 °C ohne device.ctc).
//
//  Hinweis „Pause: Rolle leer": stg_cur 6 (Pause wegen Filamentende) oder
//  print_error 07FF_8011/07FF_8030 während eines Drucks.
// ============================================================
const { leererZustand } = require('./normalform');
const { hmsEintrag, druckFehlerEintrag, ROLLE_LEER_CODES } = require('./hms');
const { t } = require('../sprache');

const STATUS_AUS_GCODE = {
  IDLE: 'bereit',
  PREPARE: 'vorbereiten',
  SLICING: 'vorbereiten',
  INIT: 'vorbereiten',
  RUNNING: 'druckt',
  PAUSE: 'pause',
  FINISH: 'fertig',
  FAILED: 'fehler',
};

const istObjekt = (w) => w !== null && typeof w === 'object' && !Array.isArray(w);
const LAUFEND = new Set(['vorbereiten', 'druckt', 'pause']);
const SNOW_EXTERN = 0xff00;  // device.extruder.info[].snow: externe Rolle
const STG_ROLLE_LEER = 6;    // stg_cur: pausiert wegen Filamentende
// Modelle ohne Kammersensor (melden chamber_temper = 5 als Platzhalter)
const OHNE_KAMMER = /^(A1|A2)/i;

function zahl(w) {
  if (typeof w === 'number') return Number.isFinite(w) ? w : null;
  if (typeof w === 'string' && w.trim() !== '') {
    const n = Number(w);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Text ohne führende/folgende Leerzeichen (der P2S hängt an subtask_name eines an)
function text(w) {
  if (typeof w === 'string') return w.trim() === '' ? null : w.trim();
  if (typeof w === 'number' && Number.isFinite(w)) return String(w);
  return null;
}

// Fehler in einem Teilbereich dürfen nie die ganze Normalform verhindern
function sicher(fn, ersatz) {
  try {
    const w = fn();
    return w === undefined ? ersatz : w;
  } catch (e) {
    return ersatz;
  }
}

function statusAusGcode(gcodeState) {
  if (typeof gcodeState !== 'string' || !gcodeState) return 'unbekannt';
  return STATUS_AUS_GCODE[gcodeState.toUpperCase()] || 'unbekannt';
}

// 'RRGGBBAA' / 'RRGGBB' → '#RRGGBB'; '00000000' (nicht gesetzt) → null
function farbe(w) {
  if (typeof w !== 'string') return null;
  const s = w.trim().replace(/^#/, '');
  if (!/^[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(s)) return null;
  if (/^0{8}$/.test(s)) return null;
  return `#${s.slice(0, 6).toUpperCase()}`;
}

function rfid(w) {
  const s = text(w);
  if (!s || /^0+$/.test(s)) return null;
  return s;
}

function restProzent(w) {
  const n = zahl(w);
  if (n === null || n < 0 || n > 100) return null;
  return n;
}

// Hex-Bitmaske ('f', '1', '3') → BigInt; fehlt/ungültig → null
// höchstens 32 Hex-Zeichen (128 Bit; echte Masken: 4 AMS × 4 Fächer = 16 Bit) – sonst kostet jede Meldung Rechenzeit
function bitmaske(w) {
  if (typeof w === 'number' && Number.isSafeInteger(w) && w >= 0) return BigInt(w);
  if (typeof w !== 'string' || !/^(0x)?[0-9A-Fa-f]{1,32}$/.test(w.trim())) return null;
  return BigInt(`0x${w.trim().replace(/^0x/i, '')}`);
}
const bitGesetzt = (maske, bit) => ((maske >> BigInt(bit)) & 1n) === 1n;

function slotName(amsId, trayId) {
  const prefix = amsId >= 0 && amsId < 26 ? String.fromCharCode(65 + amsId) : `AMS${amsId}-`;
  return `${prefix}${trayId + 1}`;
}

// neuere Modelle: Temperatur als (Ziel << 16 | Ist) gepackt – nur Rückfall, unbestätigt
function gepackt(w) {
  const n = zahl(w);
  if (n === null || n < 0) return { ist: null, ziel: null };
  if (n < 0x10000) return { ist: n, ziel: null };
  return { ist: n & 0xffff, ziel: Math.floor(n / 0x10000) & 0xffff };
}

// Hauptdüse aus device.extruder.info[] (id 0, sonst erster Eintrag)
function extruder0(p) {
  const dev = istObjekt(p.device) ? p.device : null;
  const info = dev && istObjekt(dev.extruder) && Array.isArray(dev.extruder.info) ? dev.extruder.info : [];
  return info.find((e) => istObjekt(e) && zahl(e.id) === 0) || info.find(istObjekt) || null;
}

function ohneKammersensor(p, modell) {
  if (typeof modell === 'string' && OHNE_KAMMER.test(modell.trim())) return true;
  // Rückfall ohne Modell: Platzhalter 5 °C bei neuem Layout ohne Kammer-Regler (ctc)
  const dev = istObjekt(p.device) ? p.device : null;
  return !modell && zahl(p.chamber_temper) === 5 && dev !== null && !istObjekt(dev.ctc);
}

function temperaturen(p, modell) {
  const tl = {
    duese: zahl(p.nozzle_temper),
    dueseZiel: zahl(p.nozzle_target_temper),
    bett: zahl(p.bed_temper),
    bettZiel: zahl(p.bed_target_temper),
    kammer: zahl(p.chamber_temper),
  };
  // Rückfall neues Layout (P2S/H2: device.extruder.info[], device.ctc.info) – mit Mitschnitt prüfen
  const dev = istObjekt(p.device) ? p.device : null;
  if (dev && tl.duese === null) {
    const e0 = extruder0(p);
    if (e0 && e0.temp != null) {
      const g = gepackt(e0.temp);
      tl.duese = g.ist;
      if (tl.dueseZiel === null) tl.dueseZiel = g.ziel;
    }
  }
  if (dev && tl.kammer === null && istObjekt(dev.ctc) && istObjekt(dev.ctc.info) && dev.ctc.info.temp != null) {
    tl.kammer = gepackt(dev.ctc.info.temp).ist;
  }
  if (ohneKammersensor(p, modell)) tl.kammer = null;
  return tl;
}

function trayZuSlot(tray, name, aktiv, { ohneRest = false } = {}) {
  return {
    slot: name,
    material: text(tray.tray_type),
    farbe: farbe(tray.tray_color),
    restProzent: ohneRest ? null : restProzent(tray.remain),
    rfid: rfid(tray.tray_uuid),
    aktiv,
  };
}

// Eintrag der externen Rolle: vir_slot (id 255, dann 254), sonst vt_tray
function externeRolle(p) {
  if (Array.isArray(p.vir_slot)) {
    for (const id of ['255', '254']) {
      const e = p.vir_slot.find((x) => istObjekt(x) && String(x.id).trim() === id);
      if (e) return e;
    }
  }
  return istObjekt(p.vt_tray) ? p.vt_tray : null;
}

function slots(p, status) {
  const erg = [];
  const ams = istObjekt(p.ams) ? p.ams : {};
  const trayNow = zahl(ams.tray_now);
  const amsMaske = bitmaske(ams.ams_exist_bits);
  const trayMaske = bitmaske(ams.tray_exist_bits);

  const einheiten = Array.isArray(ams.ams) ? ams.ams : [];
  for (const einheit of einheiten) {
    if (!istObjekt(einheit)) continue;
    const amsId = zahl(einheit.id);
    if (amsId === null || amsId < 0 || !Number.isInteger(amsId)) continue;
    // AMS HT u. ä. (id ≥ 128) liegen außerhalb der bekannten Bitmasken → nicht ausblenden
    const klassisch = amsId < 32;
    if (klassisch && amsMaske !== null && !bitGesetzt(amsMaske, amsId)) continue;
    const trays = Array.isArray(einheit.tray) ? einheit.tray : [];
    for (const tray of trays) {
      if (!istObjekt(tray)) continue;
      const trayId = zahl(tray.id);
      if (trayId === null || trayId < 0 || !Number.isInteger(trayId)) continue;
      if (klassisch && trayMaske !== null && !bitGesetzt(trayMaske, amsId * 4 + trayId)) continue;
      const aktiv = klassisch && trayNow !== null && trayNow < 254 && trayNow === amsId * 4 + trayId;
      erg.push(trayZuSlot(tray, slotName(amsId, trayId), aktiv));
    }
  }

  // externe Rolle (siehe Kopf)
  const ext = externeRolle(p);
  if (ext) {
    const keinAms = erg.length === 0;
    const e0 = extruder0(p);
    const snow = e0 ? zahl(e0.snow) : null;
    const aktiv = trayNow === 254 || snow === SNOW_EXTERN || (keinAms && LAUFEND.has(status));
    if (aktiv) for (const s of erg) s.aktiv = false; // es kann nur eine Quelle geben
    // ohne AMS immer zeigen (einziger Weg); mit AMS nur, wenn eingerichtet oder in Benutzung
    if (keinAms || aktiv || text(ext.tray_type)) erg.push(trayZuSlot(ext, 'ext', aktiv, { ohneRest: true }));
  }
  return erg;
}

// Kurzer Status-Hinweis für die Kachel (oder null)
function statusHinweis(p, status) {
  if (!LAUFEND.has(status)) return null;
  const e = sicher(() => druckFehlerEintrag(p.print_error), null);
  if (zahl(p.stg_cur) === STG_ROLLE_LEER || (e && ROLLE_LEER_CODES.includes(e.code))) return t('Pause: spool empty');
  if (e && e.code === '07FF_8010') return 'Pause: Filament klemmt';
  return null;
}

function fehlerListe(p, modell = null) {
  const erg = [];
  const gesehen = new Set();
  const dazu = (e) => {
    if (e && !gesehen.has(e.code)) {
      gesehen.add(e.code);
      erg.push(e);
    }
  };
  if (Array.isArray(p.hms)) for (const h of p.hms) dazu(sicher(() => hmsEintrag(h, modell), null));
  dazu(sicher(() => druckFehlerEintrag(p.print_error, modell), null));
  return erg;
}

// roh:     Gesamtstand { print: {...}, info: {...}, ... }
// zusatz:  { id, online (true), sync (false), zeit (null), modell (null, z. B. 'P2S') }
function normalisieren(roh, { id = null, online = true, sync = false, zeit = null, modell = null } = {}) {
  const z = leererZustand(id);
  z.online = Boolean(online);
  z.sync = Boolean(sync);
  z.zeit = zeit;
  const p = istObjekt(roh) && istObjekt(roh.print) ? roh.print : {};

  z.rohStatus = typeof p.gcode_state === 'string' && p.gcode_state ? p.gcode_state : null;
  z.status = z.online ? statusAusGcode(p.gcode_state) : 'offline';
  z.prozent = zahl(p.mc_percent);
  z.restMin = zahl(p.mc_remaining_time);
  z.schicht = zahl(p.layer_num);
  z.schichtenGesamt = zahl(p.total_layer_num);
  z.datei = text(p.subtask_name) || text(p.gcode_file) || null;

  const start = zahl(p.gcode_start_time);
  const task = text(p.task_id);
  z.jobKennung = {
    startZeit: start !== null && start > 0 ? start : null,
    taskId: task && task !== '0' ? task : null,
    moonrakerJobId: null,
  };

  z.temp = sicher(() => temperaturen(p, modell), z.temp);
  z.slots = sicher(() => slots(p, z.status), []);
  z.fehler = sicher(() => fehlerListe(p, modell), []);
  const hinweis = sicher(() => statusHinweis(p, z.status), null);
  if (hinweis) z.hinweis = hinweis;
  return z;
}

module.exports = {
  normalisieren, statusAusGcode, farbe, bitmaske, slotName, externeRolle, STATUS_AUS_GCODE, SNOW_EXTERN,
};
