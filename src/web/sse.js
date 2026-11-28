// ============================================================
//  Server-Sent Events: /api/ereignisse  (Detailseite: ?detail=<drucker-id>)
//
//  Ereignisse:
//    kachel       { id, gruppe, ampel, kopf, html, name, suche } – Statusband + Info einer Karte;
//                 name/suche für Sortieren nach Name und die Suche im Browser (data-name, data-suche)
//    reihenfolge  { bereiche: [{ id:'dich', ids }, { id:'rest', ids }] }
//                 nur wenn sich die Sortierung/Zuordnung ändert
//    gesamt       { ampel, text, zaehler: {stoerung, abnehmen, pause, offline, druckt, frei,
//                   ohne, gesamt, dich}, zusammenfassung (Kapseln im Seitenkopf, fertiges HTML),
//                   naechster: { id, name, text, prozent } | null,
//                   hinweise: { anzahl, html, wartung } }   – Kasten „Meldungen der Drucker";
//                   wartung = Zahl am Abzeichen WARTUNG (abzeichen.wartungAnzahl: fällige Aufgaben des
//                   Wartungsprogramms + Erinnerungen der Drucker)
//    werte        { id, html }  – nur an Clients mit ?detail=<id> (Detailseite)
//
//  Beim Verbinden: kompletter Stand. Danach je Drucker höchstens 1×/s und nur,
//  wenn sich das fertige HTML ändert. Alle 30 s werden alle Kacheln neu
//  gerendert, damit „wartet seit …"/„seit … offline" aktuell bleiben.
//  Herzschlag alle 20 s. Schutz: höchstens 50 Clients (sonst 503); wer mehr
//  als 512 KB ungesendet puffert (z. B. schlafendes Handy), wird getrennt –
//  der Browser verbindet sich beim Aufwachen selbst neu (retry).
// ============================================================
const {
  kachelKopf, kachelInfo, gesamtText, zusammenfassungHtml, naechsterText, werteHtml, hinweiseListe, hinweiseHtml, suchText,
} = require('./kachel');
const { gesamtAmpel } = require('../drucker/normalform');
const { sortieren, bereiche, zaehlen, naechsterFertig } = require('./dringlichkeit');
const kachelDaten = require('./kachelDaten');
const { wartungAnzahl } = require('./abzeichen');
const { t } = require('../sprache');

const DROSSEL_MS = 1000;
const HERZSCHLAG_MS = 20000;
const TAKT_MS = 30000;
const MAX_CLIENTS = 50;
const MAX_PUFFER = 512 * 1024;

const ereignis = (name, daten) => `event: ${name}\ndata: ${JSON.stringify(daten)}\n\n`;

class SseHub {
  // optionen: anreichern(e, jetzt) (kachelDaten), wartung (Dienst, für das Abzeichen), maxClients, maxPuffer,
  // taktMs, herzMs, uhr – Letztere für Tests
  constructor(manager, {
    anreichern = null, wartung = null, maxClients = MAX_CLIENTS, maxPuffer = MAX_PUFFER,
    taktMs = TAKT_MS, herzMs = HERZSCHLAG_MS, uhr = Date.now,
  } = {}) {
    this.manager = manager;
    this.anreichern = anreichern || kachelDaten.fuer(manager).anreichern;
    this.wartung = wartung;
    this.maxClients = maxClients;
    this.maxPuffer = maxPuffer;
    this.uhr = uhr;
    this.clients = new Map(); // res → { detail: drucker-id | null }
    this.letzteKachel = new Map(); // id → zuletzt gesendetes kachel-Ereignis
    this.letzteWerte = new Map(); // id → zuletzt gesendetes werte-Ereignis
    this.letzteZeit = new Map(); // id → ms (Drossel)
    this.wartend = new Map(); // id → Timer
    this.letzteReihenfolge = '';
    this.letzteGesamt = '';
    this.getrennt = 0; // wegen Rückstau getrennte Clients (Diagnose)
    this.hoerer = (d) => { if (d && d.id != null) this.geaendert(d.id); };
    manager.on('zustand', this.hoerer);
    this.herz = herzMs > 0 ? setInterval(() => { this.sitzungenPruefen(); this.alle(': herz\n\n'); }, herzMs) : null;
    if (this.herz && this.herz.unref) this.herz.unref();
    this.takt = taktMs > 0 ? setInterval(() => this.aktualisieren(), taktMs) : null;
    if (this.takt && this.takt.unref) this.takt.unref();
  }

  // angereicherte, nach Dringlichkeit sortierte Liste
  liste(jetzt = this.uhr()) {
    return sortieren(this.manager.liste().map((e) => this.anreichern(e, jetzt)), jetzt);
  }

  // optionen.pruefen(): false → Sitzung ungültig geworden (Passkey entfernt, abgemeldet)
  verbinden(req, res, { pruefen = null } = {}) {
    if (this.clients.size >= this.maxClients) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '30' });
      res.end(t('Too many live connections – please try again later.'));
      return false;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const wunsch = req && req.query && typeof req.query.detail === 'string' ? req.query.detail : null;
    const detail = wunsch && this.manager.eintrag(wunsch) ? wunsch : null;
    this.clients.set(res, { detail, pruefen: typeof pruefen === 'function' ? pruefen : null });
    if (req && typeof req.on === 'function') req.on('close', () => this.clients.delete(res));

    // kompletter Stand nur für diesen Client (die Vergleichswerte bleiben unberührt,
    // sonst bekämen ältere Clients eine gerade anstehende Änderung nicht mehr)
    const jetzt = this.uhr();
    const liste = this.liste(jetzt);
    let text = 'retry: 3000\n\n';
    for (const e of liste) text += ereignis('kachel', this.kachelNutzdaten(e, jetzt));
    text += ereignis('reihenfolge', { bereiche: bereiche(liste) });
    text += ereignis('gesamt', this.gesamtDaten(liste, jetzt));
    if (detail) {
      const e = liste.find((x) => x.drucker.id === detail);
      if (e) text += ereignis('werte', { id: detail, html: werteHtml(e) });
    }
    this.schreiben(res, text);
    return true;
  }

  // schreibt mit Rückstau-Schutz; false = Client getrennt
  schreiben(res, text) {
    if (res.destroyed || res.writableEnded) {
      this.clients.delete(res);
      return false;
    }
    if ((res.writableLength || 0) > this.maxPuffer) {
      this.trennen(res);
      return false;
    }
    try {
      res.write(text);
    } catch (e) {
      this.trennen(res);
      return false;
    }
    return true;
  }

  // Clients mit ungültig gewordener Sitzung trennen (Herzschlag + nach Passkey-Entfernen)
  sitzungenPruefen() {
    for (const [res, info] of [...this.clients]) {
      let ok = true;
      try { ok = !info.pruefen || info.pruefen(); } catch (e) { ok = false; }
      if (!ok) {
        this.clients.delete(res);
        try { res.destroy(); } catch (e) { /* egal */ }
      }
    }
  }

  trennen(res) {
    this.clients.delete(res);
    this.getrennt += 1;
    try { res.destroy(); } catch (e) { /* egal */ }
  }

  alle(text) {
    for (const res of [...this.clients.keys()]) this.schreiben(res, text);
  }

  kachelNutzdaten(e, jetzt) {
    return {
      id: e.drucker.id, gruppe: e.gruppe, ampel: e.ampel, kopf: kachelKopf(e, jetzt), html: kachelInfo(e, jetzt),
      name: e.drucker.name, suche: suchText(e),
    };
  }

  gesamtDaten(liste, jetzt) {
    const n = naechsterFertig(liste, jetzt);
    const hinweise = hinweiseListe(liste);
    return {
      ampel: gesamtAmpel(liste.map((e) => e.ampel)),
      text: gesamtText(liste),
      zaehler: zaehlen(liste),
      zusammenfassung: zusammenfassungHtml(liste),
      naechster: n ? { id: n.id, name: n.name, text: naechsterText(n, jetzt), prozent: n.prozent } : null,
      hinweise: { anzahl: hinweise.length, html: hinweiseHtml(liste), wartung: wartungAnzahl(liste, this.wartung) },
    };
  }

  geaendert(id) {
    if (this.wartend.has(id)) return; // wird ohnehin gleich gesendet
    const warte = Math.max(0, DROSSEL_MS - (this.uhr() - (this.letzteZeit.get(id) || 0)));
    const tl = setTimeout(() => {
      this.wartend.delete(id);
      this.senden(id);
    }, warte);
    this.wartend.set(id, tl);
  }

  // eine Kachel prüfen (nach einer Druckermeldung) – plus Reihenfolge und Gesamt
  senden(id, jetzt = this.uhr()) {
    if (!this.clients.size) return; // niemand schaut zu – beim Verbinden gibt es ohnehin den ganzen Stand
    const liste = this.liste(jetzt);
    const e = liste.find((x) => x.drucker.id === id);
    if (e) {
      if (this.kachelPruefen(e, jetzt)) this.letzteZeit.set(id, jetzt);
      this.wertePruefen(e);
    }
    this.reihenfolgePruefen(liste);
    this.gesamtPruefen(liste, jetzt);
  }

  // alle Kacheln neu rendern (Takt) – gesendet wird nur, was sich geändert hat
  aktualisieren(jetzt = this.uhr()) {
    if (!this.clients.size) return;
    const liste = this.liste(jetzt);
    for (const e of liste) this.kachelPruefen(e, jetzt);
    this.reihenfolgePruefen(liste);
    this.gesamtPruefen(liste, jetzt);
  }

  kachelPruefen(e, jetzt) {
    const text = ereignis('kachel', this.kachelNutzdaten(e, jetzt));
    if (this.letzteKachel.get(e.drucker.id) === text) return false;
    this.letzteKachel.set(e.drucker.id, text);
    this.alle(text);
    return true;
  }

  wertePruefen(e) {
    const id = e.drucker.id;
    const ziele = [...this.clients].filter(([, info]) => info.detail === id).map(([res]) => res);
    if (!ziele.length) return;
    const text = ereignis('werte', { id, html: werteHtml(e) });
    if (this.letzteWerte.get(id) === text) return;
    this.letzteWerte.set(id, text);
    for (const res of ziele) this.schreiben(res, text);
  }

  reihenfolgePruefen(liste) {
    const text = ereignis('reihenfolge', { bereiche: bereiche(liste) });
    if (text === this.letzteReihenfolge) return;
    this.letzteReihenfolge = text;
    this.alle(text);
  }

  gesamtPruefen(liste, jetzt) {
    const text = ereignis('gesamt', this.gesamtDaten(liste, jetzt));
    if (text === this.letzteGesamt) return;
    this.letzteGesamt = text;
    this.alle(text);
  }

  stop() {
    if (this.herz) clearInterval(this.herz);
    if (this.takt) clearInterval(this.takt);
    for (const tl of this.wartend.values()) clearTimeout(tl);
    this.wartend.clear();
    if (typeof this.manager.off === 'function') this.manager.off('zustand', this.hoerer);
    for (const res of this.clients.keys()) {
      try { res.end(); } catch (e) { /* egal */ }
    }
    this.clients.clear();
  }
}

module.exports = { SseHub, MAX_CLIENTS, MAX_PUFFER, TAKT_MS };
