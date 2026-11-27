// ============================================================
//  Drucker ohne Live-Anbindung (z. B. Ender-5 Max ohne Root).
//  Liefert nur einen festen Zustand; Drucke werden im Protokoll
//  von Hand nachgetragen.
// ============================================================
const { EventEmitter } = require('events');
const { leererZustand } = require('../normalform');

class ManuellAdapter extends EventEmitter {
  constructor(drucker) {
    super();
    this.drucker = drucker;
  }

  start() {
    const z = leererZustand(this.drucker.id);
    z.status = 'manuell';
    z.zeit = Date.now();
    setImmediate(() => this.emit('zustand', z));
  }

  stop() {}
}

module.exports = ManuellAdapter;
