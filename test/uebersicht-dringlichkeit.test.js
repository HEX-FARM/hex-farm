// Übersicht: Dringlichkeit, Sortierung, Bereiche, Zähler, „Nächster fertig"
const test = require('node:test');
const assert = require('node:assert');
const { leererZustand } = require('../src/drucker/normalform');
const d = require('../src/web/dringlichkeit');

const MIN = 60000;
const JETZT = Date.UTC(2026, 8, 29, 8, 0);

function eintrag(id, status, extra = {}, drucker = {}) {
  return {
    drucker: { id, name: id.toUpperCase(), modell: 'P2S', printflow: 0, bekannt_hinweis: null, ...drucker },
    zustand: { ...leererZustand(id), online: status !== 'offline', status, zeit: JETZT, ...extra },
    ampel: 'grau',
  };
}

test('gruppeFuer: jeder Status landet in der richtigen Gruppe', () => {
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'fehler')), 'stoerung');
  // schwere Meldung: Störung nur, solange der Drucker deswegen steht – sonst bleibt er in seiner Gruppe
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'druckt', { fehler: [{ code: 'x', stufe: 'ernst' }] })), 'druckt', 'druckt weiter');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'druckt', { fehler: [{ code: 'x', stufe: 'fatal' }] })), 'druckt');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'druckt', { fehler: [{ code: 'x' }] })), 'druckt', 'ohne Stufe, druckt weiter');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'fertig', { fehler: [{ code: 'x', stufe: 'ernst' }] })), 'abnehmen');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'bereit', { fehler: [{ code: 'x', stufe: 'ernst' }] })), 'frei');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'pause', { fehler: [{ code: 'x', stufe: 'ernst' }] })), 'stoerung', 'angehalten');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'pause', { fehler: [{ code: 'x' }] })), 'stoerung', 'ohne Stufe = schwer');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'pause', { fehler: [{ code: 'x', stufe: 'normal' }] })), 'pause');
  // Pause aus der Druckdatei / am Drucker pausiert: kein Problem-Stopp, auch wenn noch eine Meldung ansteht
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'pause', { fehler: [{ code: '0300_8001' }] })), 'pause');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'pause', { fehler: [{ code: '0300_8013' }, { code: 'x', stufe: 'ernst' }] })), 'pause');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'druckt', { fehler: [{ code: 'x', stufe: 'normal' }] })), 'druckt');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'druckt', { fehler: [{ code: 'x', stufe: 'info' }] })), 'druckt');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'fertig')), 'abnehmen');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'pause')), 'pause');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'offline')), 'offline');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'druckt', { online: false })), 'offline', 'Verbindung weg zählt als offline');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'druckt')), 'druckt');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'vorbereiten')), 'druckt');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'bereit')), 'frei');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'unbekannt')), 'frei');
  assert.strictEqual(d.gruppeFuer(eintrag('a', 'manuell', { online: false })), 'ohne');
});

test('gruppeFuer: bekannter Hinweis → offline ans Ende, HMS nicht als Störung', () => {
  const bekannt = { bekannt_hinweis: 'Ohne Root keine Live-Daten' };
  assert.strictEqual(d.gruppeFuer(eintrag('e', 'offline', {}, bekannt)), 'ohne');
  assert.strictEqual(d.gruppeFuer(eintrag('e', 'druckt', { fehler: [{ code: 'x', stufe: 'ernst' }] }, bekannt)), 'druckt');
  assert.strictEqual(d.gruppeFuer(eintrag('e', 'fehler', {}, bekannt)), 'stoerung', 'echter Fehlerstatus bleibt Störung');
  assert.strictEqual(d.gruppeFuer(eintrag('e', 'druckt', {}, bekannt)), 'druckt');
});

test('sortieren: Störung → Abnehmen → Pause → Offline → frei → läuft → ohne (frei braucht den nächsten Auftrag)', () => {
  const liste = [
    eintrag('frei1', 'bereit'),
    eintrag('ohne1', 'manuell', { online: false }),
    eintrag('druck1', 'druckt', { restMin: 120 }),
    eintrag('off1', 'offline'),
    eintrag('pause1', 'pause'),
    eintrag('ab1', 'fertig'),
    eintrag('fehler1', 'fehler'),
  ];
  const kopie = liste.map((e) => e.drucker.id);
  const sortiert = d.sortieren(liste, JETZT).map((e) => e.drucker.id);
  assert.deepStrictEqual(sortiert, ['fehler1', 'ab1', 'pause1', 'off1', 'frei1', 'druck1', 'ohne1']);
  assert.deepStrictEqual(liste.map((e) => e.drucker.id), kopie, 'Eingabe bleibt unverändert');
});

test('sortieren: läuft – früheste Fertigstellung zuerst; Abnehmen – wartet am längsten zuerst', () => {
  const liste = [
    eintrag('lang', 'druckt', { restMin: 300 }),
    eintrag('ohneZeit', 'vorbereiten', { restMin: null }),
    eintrag('kurz', 'druckt', { restMin: 20 }),
    // restMin gilt ab der letzten Nachricht: vor 50 min „noch 60" → in 10 min fertig
    eintrag('alt', 'druckt', { restMin: 60, zeit: JETZT - 50 * MIN }),
    eintrag('abNeu', 'fertig'),
    eintrag('abAlt', 'fertig'),
  ];
  liste[4].seit = JETZT - 5 * MIN;
  liste[5].seit = JETZT - 80 * MIN;
  const sortiert = d.sortieren(liste, JETZT).map((e) => e.drucker.id);
  assert.deepStrictEqual(sortiert, ['abAlt', 'abNeu', 'alt', 'kurz', 'lang', 'ohneZeit']);
});

test('sortieren: Gleichstand behält die bisherige Reihenfolge (stabil)', () => {
  const liste = ['c', 'a', 'b'].map((id) => eintrag(id, 'bereit'));
  assert.deepStrictEqual(d.sortieren(liste, JETZT).map((e) => e.drucker.id), ['c', 'a', 'b']);
  // vorgegebene Gruppe (angereichert) wird übernommen
  const mitGruppe = [{ ...eintrag('x', 'bereit'), gruppe: 'stoerung' }, eintrag('y', 'fehler')];
  assert.deepStrictEqual(d.sortieren(mitGruppe, JETZT).map((e) => e.drucker.id), ['x', 'y']);
});

test('bereiche: „Braucht dich" und der Rest, in Sortierreihenfolge', () => {
  const liste = d.sortieren([
    eintrag('a', 'druckt', { restMin: 30 }), eintrag('b', 'fertig'), eintrag('c', 'bereit'),
    eintrag('d', 'offline'), eintrag('e', 'manuell', { online: false }),
  ], JETZT);
  assert.deepStrictEqual(d.bereiche(liste), [
    { id: 'dich', ids: ['b', 'd', 'c'] },
    { id: 'rest', ids: ['a', 'e'] },
  ]);
  assert.deepStrictEqual(d.bereiche([]), [{ id: 'dich', ids: [] }, { id: 'rest', ids: [] }]);
});

test('zaehlen: je Gruppe, gesamt und „braucht dich"', () => {
  const z = d.zaehlen([
    eintrag('a', 'druckt'), eintrag('b', 'druckt'), eintrag('c', 'fertig'), eintrag('d', 'fehler'),
    eintrag('e', 'bereit'), eintrag('f', 'offline'), eintrag('g', 'offline', {}, { bekannt_hinweis: 'x' }),
    eintrag('h', 'pause'),
  ]);
  assert.deepStrictEqual(z, {
    stoerung: 1, abnehmen: 1, pause: 1, offline: 1, druckt: 2, frei: 1, ohne: 1, gesamt: 8, dich: 5,
    ampel_stoerung: 2, ampel_dich: 3, ampel_druckt: 2,
  }, 'Ampel: Störung = Fehler + offline, braucht dich = abnehmen + Pause + frei; „ohne" in keiner Ampel');
});

test('naechsterFertig: kleinster Endzeitpunkt unter den laufenden Drucken', () => {
  const liste = [
    eintrag('p1', 'druckt', { restMin: 90 }),
    eintrag('p2', 'druckt', { restMin: 45 }),
    eintrag('p3', 'pause', { restMin: 5 }), // Pause zählt nicht
    eintrag('p4', 'fertig', { restMin: 0 }),
  ];
  const n = d.naechsterFertig(liste, JETZT);
  assert.deepStrictEqual(n, { id: 'p2', name: 'P2', ende: JETZT + 45 * MIN, restMin: 45, prozent: null });
  // Fortschritt für den kleinen Balken im Seitenkopf: ganze Zahl 0–100
  assert.strictEqual(d.naechsterFertig([eintrag('p', 'druckt', { restMin: 5, prozent: 66.6 })], JETZT).prozent, 67);
  assert.strictEqual(d.naechsterFertig([eintrag('p', 'druckt', { restMin: 5, prozent: 140 })], JETZT).prozent, 100);
  assert.strictEqual(d.naechsterFertig([eintrag('x', 'bereit')], JETZT), null);
  assert.strictEqual(d.naechsterFertig([eintrag('x', 'druckt', { restMin: null })], JETZT), null);
});

test('filterPruefen: nur die Ampel; alte Filter (Lesezeichen) führen auf ihre Ampel', () => {
  assert.deepStrictEqual(d.FILTER, ['stoerung', 'dich', 'druckt']);
  for (const f of d.FILTER) assert.strictEqual(d.filterPruefen(f), f);
  assert.deepStrictEqual(['abnehmen', 'pause', 'frei', 'offline'].map(d.filterPruefen), ['dich', 'dich', 'dich', 'stoerung']);
  assert.strictEqual(d.filterPruefen('ohne'), '');
  assert.strictEqual(d.filterPruefen('"><script>'), '');
  assert.strictEqual(d.filterPruefen(['druckt']), '');
  assert.strictEqual(d.filterPruefen(undefined), '');
});
