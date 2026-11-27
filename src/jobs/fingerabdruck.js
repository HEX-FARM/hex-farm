// ============================================================
//  Fingerabdruck eines Druckjobs – eindeutig je Lauf, stabil über
//  Neustarts der App und Wiederverbindungen.
//  moonraker: moonraker:<job_id>
//  stark:     seriennummer|task:<task_id>           (bevorzugt bei Bambu, task_id ≠ '0')
//  stark:     seriennummer|datei|gcode_start_time   (Rückfall)
//  schwach:   seriennummer|datei|m<erste RUNNING-Minute>  (vom Aufrufer übergeben)
//  Ohne Kennung und ohne Minute → null (Aufrufer entscheidet über „schwach").
//
//  Warum task_id zuerst: gcode_start_time fehlt in echten P2S/A2L-Mitschnitten
//  ganz und ist bei Nachdrucken am Display veraltet (bleibt vom vorigen Druck
//  stehen). Die Datei wird getrimmt (der P2S hängt ein Leerzeichen an).
// ============================================================

// Startzeit (Sekunden laut Normalform) als ganze Sekunden oder null.
// '0', 0, leer und Unsinn gelten als „keine Startzeit".
function startZeitSekunden(startZeit) {
  if (startZeit == null || startZeit === '') return null;
  const n = Number(startZeit);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Schutz: falls ein Adapter Millisekunden liefert
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

// Startzeit des Jobs in Millisekunden (oder null)
function startZeitMs(zustand) {
  const k = (zustand && zustand.jobKennung) || {};
  const s = startZeitSekunden(k.startZeit);
  return s == null ? null : s * 1000;
}

function fingerabdruck(drucker, zustand, ersteLaufMinute = null) {
  const k = (zustand && zustand.jobKennung) || {};
  const basis = (drucker && (drucker.seriennummer || drucker.id)) || '?';
  const datei = String((zustand && zustand.datei) || '').trim();
  if (k.moonrakerJobId) return { wert: `moonraker:${k.moonrakerJobId}`, art: 'moonraker' };
  const task = k.taskId == null ? '' : String(k.taskId).trim();
  if (task && task !== '0') return { wert: `${basis}|task:${task}`, art: 'stark', quelle: 'task' };
  const start = startZeitSekunden(k.startZeit);
  if (start != null) return { wert: `${basis}|${datei}|${start}`, art: 'stark', quelle: 'start' };
  if (ersteLaufMinute != null) return { wert: `${basis}|${datei}|m${ersteLaufMinute}`, art: 'schwach' };
  return null;
}

module.exports = { fingerabdruck, startZeitMs, startZeitSekunden };
