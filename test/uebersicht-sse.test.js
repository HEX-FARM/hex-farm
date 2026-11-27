// Übersicht: SSE-Hub – nur geänderte Kacheln, Reihenfolge, Obergrenze, Rückstau (S5)
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { leererZustand, ampelFuer } = require('../src/drucker/normalform');
const { SseHub, MAX_CLIENTS, MAX_PUFFER } = require('../src/web/sse');
const { naechsterText } = require('../src/web/kachel');
const { sprite } = require('../src/web/symbole');

const JETZT = Date.UTC(2026, 8, 29, 8, 0);

// Manager-Attrappe: liste()/eintrag() wie der echte Manager
class FakeManager extends EventEmitter {
  constructor(drucker) {
    super();
    this.drucker = new Map(drucker.map((d) => [d.id, { kamera: 'keine', printflow: 0, bekannt_hinweis: null, modell: 'P2S', ...d }]));
    this.zustaende = new Map(drucker.map((d) => [d.id, { ...leererZustand(d.id), online: true, sync: true, status: 'bereit', zeit: JETZT }]));
  }

  setzen(id, aenderung) { this.zustaende.set(id, { ...this.zustaende.get(id), ...aenderung }); }

  eintrag(id) {
    const d = this.drucker.get(id);
    if (!d) return null;
    const zustand = this.zustaende.get(id);
    return { drucker: d, zustand, ampel: ampelFuer(d, zustand) };
  }

  liste() { return [...this.drucker.keys()].map((id) => this.eintrag(id)); }
}

// Response-Attrappe (nur, was der Hub benutzt)
function fakeRes() {
  return {
    code: null, kopf: null, text: '', writableLength: 0, destroyed: false, writableEnded: false,
    writeHead(code, kopf) { this.code = code; this.kopf = kopf; },
    write(t) { this.text += t; return true; },
    end(t) { if (t) this.text += t; this.writableEnded = true; },
    destroy() { this.destroyed = true; },
  };
}
function fakeReq(query = {}) {
  const r = new EventEmitter();
  r.query = query;
  return r;
}

// „event: x\ndata: {…}\n\n" → [{ name, daten }]
function ereignisse(text) {
  return text.split('\n\n').filter((b) => b.startsWith('event: ')).map((b) => {
    const [kopf, daten] = b.split('\n');
    return { name: kopf.slice(7), daten: JSON.parse(daten.slice(6)) };
  });
}

function aufbau(optionen = {}) {
  const m = new FakeManager([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  m.setzen('a', { status: 'druckt', restMin: 60, prozent: 40, datei: 'A.3mf' });
  m.setzen('b', { status: 'druckt', restMin: 30, prozent: 70, datei: 'B.3mf' });
  const hub = new SseHub(m, { taktMs: 0, herzMs: 0, uhr: () => JETZT, ...optionen });
  return { m, hub };
}

test('Verbinden: kompletter Stand (Kacheln, Reihenfolge, Gesamt) und SSE-Köpfe', () => {
  const { hub } = aufbau();
  const res = fakeRes();
  assert.strictEqual(hub.verbinden(fakeReq(), res), true);
  assert.strictEqual(res.code, 200);
  assert.strictEqual(res.kopf['Content-Type'], 'text/event-stream; charset=utf-8');
  assert.ok(res.text.startsWith('retry: 3000\n\n'));
  const ev = ereignisse(res.text);
  assert.deepStrictEqual(ev.map((e) => e.name), ['kachel', 'kachel', 'kachel', 'reihenfolge', 'gesamt']);
  // sortiert: c (frei – braucht den nächsten Auftrag) vor den laufenden, b (früher fertig) vor a
  assert.deepStrictEqual(ev.slice(0, 3).map((e) => e.daten.id), ['c', 'b', 'a']);
  const k = ev[1].daten;
  assert.deepStrictEqual(Object.keys(k).sort(), ['ampel', 'gruppe', 'html', 'id', 'kopf', 'name', 'suche']);
  assert.strictEqual(k.gruppe, 'druckt');
  assert.ok(k.kopf.includes('k-status'));
  // für Sortieren nach Name und die Suche im Browser (data-name, data-suche)
  assert.deepStrictEqual([k.name, k.suche], ['B', 'b b.3mf']);
  assert.deepStrictEqual(ev[3].daten, { bereiche: [{ id: 'dich', ids: ['c'] }, { id: 'rest', ids: ['b', 'a'] }] });
  const g = ev[4].daten;
  assert.strictEqual(g.zaehler.druckt, 2);
  assert.strictEqual(g.zaehler.frei, 1);
  assert.deepStrictEqual([g.zaehler.ampel_stoerung, g.zaehler.ampel_dich, g.zaehler.ampel_druckt], [0, 1, 2], 'Ampel für die Chips');
  assert.deepStrictEqual(g.naechster, { id: 'b', name: 'B', text: 'heute 10:30 · in 30 min', prozent: 70 });
  // Kapseln für den Seitenkopf, fertig gerendert
  assert.strictEqual(g.zusammenfassung, '<span class="pill zf-pill zf-dich"><i class="zf-punkt"></i><b>1</b> braucht dich</span>'
    + '<span class="pill zf-pill zf-druckt"><i class="zf-punkt"></i><b>2</b> drucken</span>');
  hub.stop();
});

test('Nur geänderte Kacheln werden gesendet (Vergleich über das fertige HTML)', () => {
  const { m, hub } = aufbau();
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  hub.aktualisieren(); // erster Takt: Vergleichsstand aufbauen
  res.text = '';
  hub.aktualisieren();
  assert.strictEqual(res.text, '', 'nichts geändert → nichts gesendet');

  // Temperaturen stehen jetzt auf der Karte: sie erscheinen einmal …
  m.setzen('a', { temp: { duese: 250, dueseZiel: 250, bett: 70, bettZiel: 70, kammer: 30 } });
  hub.senden('a');
  assert.deepStrictEqual(ereignisse(res.text).map((e) => [e.name, e.daten.id]), [['kachel', 'a']]);
  res.text = '';
  // … das Zittern am Ziel (± 2 °C) ändert die Karte nicht → kein Ereignis
  m.setzen('a', { temp: { duese: 251.6, dueseZiel: 250, bett: 69.4, bettZiel: 70, kammer: 30.2 } });
  hub.senden('a');
  assert.strictEqual(res.text, '');

  // Fortschritt ändert sich → genau eine Kachel
  m.setzen('a', { prozent: 41 });
  hub.senden('a');
  const ev = ereignisse(res.text);
  assert.deepStrictEqual(ev.map((e) => [e.name, e.daten.id]), [['kachel', 'a']]);
  assert.ok(ev[0].daten.html.includes('41 %'));
  hub.stop();
});

test('Gruppenwechsel → neue Reihenfolge und neue Zähler', () => {
  const { m, hub } = aufbau();
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  hub.aktualisieren();
  res.text = '';
  m.setzen('a', { status: 'fertig', prozent: 100, restMin: 0 });
  hub.senden('a');
  const ev = ereignisse(res.text);
  assert.deepStrictEqual(ev.map((e) => e.name), ['kachel', 'reihenfolge', 'gesamt']);
  assert.strictEqual(ev[0].daten.gruppe, 'abnehmen');
  assert.ok(ev[0].daten.html.includes('Platte ist leer'));
  assert.deepStrictEqual(ev[1].daten.bereiche, [{ id: 'dich', ids: ['a', 'c'] }, { id: 'rest', ids: ['b'] }]);
  assert.strictEqual(ev[2].daten.zaehler.abnehmen, 1);
  assert.strictEqual(ev[2].daten.zaehler.dich, 2, 'abnehmen und frei');
  // gleiche Reihenfolge noch einmal → kein weiteres reihenfolge-Ereignis
  res.text = '';
  m.setzen('a', { zeit: JETZT });
  hub.senden('a');
  assert.ok(!res.text.includes('event: reihenfolge'));
  hub.stop();
});

test('Takt rendert neu: „wartet seit" zählt weiter, ohne dass der Drucker etwas meldet', () => {
  let uhr = JETZT;
  const m = new FakeManager([{ id: 'a', name: 'A' }]);
  m.setzen('a', { status: 'fertig' });
  const seit = JETZT - 10 * 60000;
  const hub = new SseHub(m, {
    taktMs: 0, herzMs: 0, uhr: () => uhr,
    anreichern: (e) => ({ ...e, gruppe: 'abnehmen', seit }),
  });
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  hub.aktualisieren();
  res.text = '';
  uhr += 30000;
  hub.aktualisieren();
  assert.strictEqual(res.text, '', 'gleiche Minute → nichts');
  uhr += 45000;
  hub.aktualisieren();
  const ev = ereignisse(res.text);
  assert.strictEqual(ev.length, 1);
  assert.ok(ev[0].daten.kopf.includes('wartet seit 11 min'));
  hub.stop();
});

test('Druckermeldung löst gedrosselt ein Ereignis aus', async () => {
  const { m, hub } = aufbau({ uhr: Date.now });
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  res.text = '';
  m.setzen('c', { status: 'druckt', restMin: 5, prozent: 1 });
  m.emit('zustand', m.drucker.get('c'), m.zustaende.get('c'));
  m.emit('zustand', m.drucker.get('c'), m.zustaende.get('c')); // zweite Meldung: schon eingeplant
  await new Promise((r) => setTimeout(r, 30));
  const kacheln = ereignisse(res.text).filter((e) => e.name === 'kachel');
  assert.ok(kacheln.some((e) => e.daten.id === 'c' && e.daten.gruppe === 'druckt'));
  hub.stop();
});

test('Höchstens 50 Clients – danach 503', () => {
  assert.strictEqual(MAX_CLIENTS, 50);
  const { hub } = aufbau({ maxClients: 2 });
  const r1 = fakeRes();
  const r2 = fakeRes();
  const r3 = fakeRes();
  assert.strictEqual(hub.verbinden(fakeReq(), r1), true);
  assert.strictEqual(hub.verbinden(fakeReq(), r2), true);
  assert.strictEqual(hub.verbinden(fakeReq(), r3), false);
  assert.strictEqual(r3.code, 503);
  assert.strictEqual(r3.kopf['Retry-After'], '30');
  assert.ok(r3.writableEnded);
  assert.strictEqual(hub.clients.size, 2);
  hub.stop();
});

test('Rückstau: Client mit > 512 KB ungesendeten Daten wird getrennt', () => {
  assert.strictEqual(MAX_PUFFER, 512 * 1024);
  const { m, hub } = aufbau();
  const wach = fakeRes();
  const schlaeft = fakeRes();
  hub.verbinden(fakeReq(), wach);
  hub.verbinden(fakeReq(), schlaeft);
  wach.text = '';
  schlaeft.text = '';
  schlaeft.writableLength = MAX_PUFFER + 1;
  m.setzen('a', { prozent: 55 });
  hub.senden('a');
  assert.ok(schlaeft.destroyed, 'getrennt');
  assert.strictEqual(schlaeft.text, '', 'nichts mehr hineingeschrieben');
  assert.ok(!hub.clients.has(schlaeft));
  assert.ok(wach.text.includes('55 %'), 'die anderen bekommen es weiter');
  assert.strictEqual(hub.getrennt, 1);
  // genau an der Grenze noch erlaubt
  const grenze = fakeRes();
  hub.verbinden(fakeReq(), grenze);
  grenze.writableLength = MAX_PUFFER;
  m.setzen('a', { prozent: 56 });
  hub.senden('a');
  assert.ok(!grenze.destroyed);
  hub.stop();
});

test('Verbindung schließen entfernt den Client; stop() beendet alle', () => {
  const { hub } = aufbau();
  const req = fakeReq();
  const res = fakeRes();
  hub.verbinden(req, res);
  assert.strictEqual(hub.clients.size, 1);
  req.emit('close');
  assert.strictEqual(hub.clients.size, 0);
  const res2 = fakeRes();
  hub.verbinden(fakeReq(), res2);
  hub.stop();
  assert.ok(res2.writableEnded);
  assert.strictEqual(hub.clients.size, 0);
});

test('Detailseite (?detail=id): werte-Ereignis nur für diesen Client; unbekannte id wird ignoriert', () => {
  const { m, hub } = aufbau();
  const detail = fakeRes();
  const normal = fakeRes();
  const fremd = fakeRes();
  hub.verbinden(fakeReq({ detail: 'a' }), detail);
  hub.verbinden(fakeReq(), normal);
  hub.verbinden(fakeReq({ detail: 'gibt-es-nicht' }), fremd);
  assert.ok(ereignisse(detail.text).some((e) => e.name === 'werte' && e.daten.id === 'a'));
  assert.ok(!normal.text.includes('event: werte'));
  assert.ok(!fremd.text.includes('event: werte'));
  hub.aktualisieren();
  detail.text = '';
  normal.text = '';
  m.setzen('a', { temp: { duese: 199, dueseZiel: 250, bett: 60, bettZiel: 70, kammer: null } });
  hub.senden('a');
  const w = ereignisse(detail.text).filter((e) => e.name === 'werte');
  assert.strictEqual(w.length, 1);
  assert.ok(w[0].daten.html.includes('199/250°'));
  assert.ok(!normal.text.includes('event: werte'), 'Live-Werte nur für die Detailseite');
  assert.ok(ereignisse(normal.text).some((e) => e.name === 'kachel' && e.daten.html.includes('<b>199 / 250°</b>')),
    'die Karte zeigt die Temperatur beim Aufheizen');
  hub.stop();
});

test('SSE-Fragmente sind escapt', () => {
  const m = new FakeManager([{ id: 'x', name: '<img src=x onerror=alert(1)>' }]);
  m.setzen('x', { status: 'druckt', datei: '<script>alert(2)</script>', restMin: 5, fehler: [{ code: '<b>', text: '<i>' }] });
  const hub = new SseHub(m, { taktMs: 0, herzMs: 0, uhr: () => JETZT });
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  const k = ereignisse(res.text).find((e) => e.name === 'kachel').daten;
  const alles = k.kopf + k.html;
  assert.ok(!alles.includes('<img src=x') && !alles.includes('<script>') && !alles.includes('<i>'));
  assert.ok(k.kopf.includes('&lt;img src=x onerror=alert(1)&gt;'));
  hub.stop();
});

test('Karte live: Suchtext folgt dem Druck (Datei), Name für die Sortierung, Kamerabild im Fragment (app.js behält das geladene)', () => {
  const m = new FakeManager([{ id: 'k', name: 'Kamera-Drucker', kamera: 'rtsps' }, { id: 'o', name: 'Ohne' }]);
  const hub = new SseHub(m, { taktMs: 0, herzMs: 0, uhr: () => JETZT });
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  const start = ereignisse(res.text).filter((e) => e.name === 'kachel');
  const k = start.find((e) => e.daten.id === 'k').daten;
  assert.deepStrictEqual([k.name, k.suche], ['Kamera-Drucker', 'kamera-drucker']);
  assert.ok(k.html.includes('<img class="kamera" data-kamera="k" data-kamera-topf="ffmpeg" alt="" hidden>'), 'Platz für das Kamerabild in jedem Fragment');
  assert.ok(!start.find((e) => e.daten.id === 'o').daten.html.includes('data-kamera'), 'ohne Kamera kein Bild');
  hub.aktualisieren();
  res.text = '';
  m.setzen('k', { status: 'druckt', datei: 'Neuer_Druck.3mf', restMin: 20, prozent: 3 });
  hub.senden('k');
  const neu = ereignisse(res.text).find((e) => e.name === 'kachel').daten;
  assert.strictEqual(neu.suche, 'kamera-drucker neuer_druck.3mf');
  res.text = '';
  m.setzen('k', { status: 'bereit', prozent: null, restMin: null });
  hub.senden('k');
  assert.strictEqual(ereignisse(res.text).find((e) => e.name === 'kachel').daten.suche, 'kamera-drucker', 'alte Datei zählt nach dem Druck nicht');
  hub.stop();
});

test('Gesamt live: Kapseln im Seitenkopf und „Nächster fertig" mit Fortschritt folgen den Gruppen', () => {
  const { m, hub } = aufbau();
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  hub.aktualisieren();
  res.text = '';
  m.setzen('a', { status: 'fertig', prozent: 100, restMin: 0 });
  hub.senden('a');
  const g = ereignisse(res.text).find((e) => e.name === 'gesamt').daten;
  assert.ok(g.zusammenfassung.includes('<span class="pill zf-pill zf-dich"><i class="zf-punkt"></i><b>2</b> brauchen dich</span>'), 'abnehmen + frei, Mehrzahl');
  assert.ok(g.zusammenfassung.includes('<b>1</b> druckt</span>'), 'Einzahl');
  // Uhrzeit in der Zeitzone des Servers (TZ) – erwartet wird derselbe Text wie im Seitenkopf, gleich in welcher Zone
  assert.deepStrictEqual(g.naechster, { id: 'b', name: 'B', text: naechsterText({ ende: JETZT + 30 * 60000, restMin: 30 }, JETZT), prozent: 70 });
  assert.match(g.naechster.text, /^heute \d\d:\d\d · in 30 min$/);
  // escapt (Name kommt aus der Datenbank) – die Kapseln enthalten nur Zahlen und feste Wörter
  assert.ok(!/<(?!\/?(span|i|b)\b)/.test(g.zusammenfassung));
  hub.stop();
});

test('Nach dem Druck kühlt er ab: keine neue Karte je Sekunde – „Platte ist leer" bleibt stehen', () => {
  let uhr = JETZT;
  const m = new FakeManager([{ id: 'p', name: 'P2S-1' }]);
  m.setzen('p', { status: 'fertig', datei: 'Teil.3mf', prozent: 100, restMin: 0, temp: { duese: 250, dueseZiel: 0, bett: 70, bettZiel: 0, kammer: 38 } });
  const hub = new SseHub(m, { taktMs: 0, herzMs: 0, uhr: () => uhr });
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  const start = ereignisse(res.text).find((e) => e.name === 'kachel').daten;
  assert.ok(start.html.includes('class="platte-leer"'), 'Knopf „Platte ist leer" auf der Karte');
  assert.ok(!start.html.includes('Temperaturen'), 'abnehmen ohne Ziel: keine Temperaturen');
  hub.aktualisieren(uhr); // erster Takt: Vergleichsstand aufbauen
  res.text = '';
  // 60 s Abkühlen wie ein echter Drucker: Düse −2 °C/s, Bett −0,3 °C/s, Kammer −0,05 °C/s, je Sekunde ein Bericht
  for (let s = 1; s <= 60; s += 1) {
    uhr = JETZT + s * 1000;
    m.setzen('p', { temp: { duese: 250 - 2 * s, dueseZiel: 0, bett: 70 - 0.3 * s, bettZiel: 0, kammer: 38 - 0.05 * s }, zeit: uhr });
    hub.senden('p', uhr);
  }
  assert.deepStrictEqual(ereignisse(res.text).filter((e) => e.name === 'kachel'), [], 'kein kachel-Ereignis – das Formular wird nicht ersetzt');
  // heizt er wieder (neues Ziel), kommt die Karte einmal neu – mit Temperaturen
  m.setzen('p', { temp: { duese: 150, dueseZiel: 220, bett: 50, bettZiel: 0, kammer: 35 } });
  hub.senden('p', uhr);
  const neu = ereignisse(res.text).filter((e) => e.name === 'kachel');
  assert.strictEqual(neu.length, 1);
  assert.ok(neu[0].daten.html.includes('<b>150 / 220°</b>'));
  hub.stop();
});

test('Druckt er, hält die Toleranz am Ziel die Karte ruhig: Reglerzittern ± 2 °C → keine neue Karte', () => {
  let uhr = JETZT;
  const m = new FakeManager([{ id: 'p', name: 'P2S-1' }]);
  m.setzen('p', { status: 'druckt', datei: 'Teil.3mf', prozent: 40, restMin: 90, temp: { duese: 250, dueseZiel: 250, bett: 70, bettZiel: 70, kammer: 38 } });
  const hub = new SseHub(m, { taktMs: 0, herzMs: 0, uhr: () => uhr });
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  hub.aktualisieren(uhr); // erster Takt: Vergleichsstand aufbauen
  res.text = '';
  for (let s = 1; s <= 30; s += 1) {
    const zittern = [1.6, -1.9, 0.4, -0.8, 2][s % 5];
    m.setzen('p', { temp: { duese: 250 + zittern, dueseZiel: 250, bett: 70 - zittern / 2, bettZiel: 70, kammer: 38.2 }, zeit: JETZT });
    hub.senden('p', uhr);
  }
  assert.strictEqual(ereignisse(res.text).filter((e) => e.name === 'kachel').length, 0);
  hub.stop();
});

test('Hält nach dem Druck nur das Bett sein Ziel, bleibt die Karte beim Abkühlen der Düse ruhig: kein kachel-Ereignis in 60 s', () => {
  let uhr = JETZT;
  const m = new FakeManager([{ id: 'p', name: 'P2S-1' }]);
  m.setzen('p', { status: 'fertig', datei: 'Teil.3mf', prozent: 100, restMin: 0, temp: { duese: 250, dueseZiel: 0, bett: 60, bettZiel: 60, kammer: 38 } });
  const hub = new SseHub(m, { taktMs: 0, herzMs: 0, uhr: () => uhr });
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  const start = ereignisse(res.text).find((e) => e.name === 'kachel').daten;
  assert.ok(start.html.includes('class="platte-leer"'), 'Knopf „Platte ist leer" auf der Karte');
  assert.ok(start.html.includes('<b>60 / 60°</b>'), 'das Bett mit Ziel');
  assert.doesNotMatch(start.html, /t-duese|t-kammer/, 'Düse und Kammer ohne Ziel nicht');
  hub.aktualisieren(uhr); // erster Takt: Vergleichsstand aufbauen
  res.text = '';
  for (let s = 1; s <= 60; s += 1) {
    uhr = JETZT + s * 1000;
    const zittern = [0.6, -1.2, 0.3, -0.4, 1.1][s % 5];
    m.setzen('p', { temp: { duese: 250 - 2 * s, dueseZiel: 0, bett: 60 + zittern, bettZiel: 60, kammer: 38 - 0.05 * s }, zeit: uhr });
    hub.senden('p', uhr);
  }
  assert.deepStrictEqual(ereignisse(res.text).filter((e) => e.name === 'kachel'), [], 'kein kachel-Ereignis – das Formular wird nicht ersetzt');
  hub.stop();
});

test('SSE-Fragmente tragen nur Verweise auf das Sprite der Seite – kein Pfad je Nachricht, jedes Ziel existiert', () => {
  const m = new FakeManager([{ id: 'a', name: 'A', kamera: 'rtsps' }, { id: 'b', name: 'B', modell: 'A1' }, { id: 'c', name: 'C', modell: 'ENDER5MAX' }]);
  m.setzen('a', { status: 'druckt', restMin: 30, prozent: 50, datei: 'A.3mf', temp: { duese: 250, dueseZiel: 250, bett: 70, bettZiel: 70, kammer: 38 } });
  m.setzen('b', { status: 'fehler', fehler: [{ code: '0300_4001', text: 'Düse verstopft', stufe: 'ernst' }] });
  m.setzen('c', { status: 'fertig', datei: 'C.3mf' });
  const hub = new SseHub(m, { taktMs: 0, herzMs: 0, uhr: () => JETZT });
  const res = fakeRes();
  hub.verbinden(fakeReq(), res);
  const ids = new Set([...sprite().matchAll(/<symbol id="([^"]+)"/g)].map((x) => x[1]));
  for (const { daten } of ereignisse(res.text).filter((e) => e.name === 'kachel')) {
    const html = daten.kopf + daten.html;
    const verweise = [...html.matchAll(/<use href="#([^"]+)"\/>/g)].map((x) => x[1]);
    assert.ok(verweise.length >= 2, daten.id);
    for (const v of verweise) assert.ok(ids.has(v), `${daten.id}: #${v} im Sprite`);
    assert.doesNotMatch(html, /<path|<rect|<circle|viewBox/, `${daten.id}: keine Pfade im Fragment`);
    assert.strictEqual((html.match(/<svg /g) || []).length, verweise.length, 'jedes Symbol ein Verweis');
  }
  hub.stop();
});
