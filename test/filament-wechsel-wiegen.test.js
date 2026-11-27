// Filament: sicherer Rollenwechsel (volle Rolle derselben Sorte, Frage mit Rest und neuer Rolle,
// Gruppenzeile nur auf freie Plätze) und Nachwiegen (Tara aus voller Rolle, Grenzen, ändern;
// kein Wiegen im Druck; späte Gramm treffen keine per Wechsel später eingesetzte oder gewogene Rolle,
// fehlen aber auch nicht, wenn die alte Rolle nie leer gebucht wurde)
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const { miniApp, weiter } = require('./helfer/miniApp');
const { routen } = require('../src/web/seiten/filament');
const spulen = require('../src/filament/spulen');

const zustaende = {};
const eintrag = (id, name) => ({ drucker: { id, name, modell: 'P2S' }, zustand: { slots: [{ slot: 'ext', material: 'PETG' }], ...(zustaende[id] || {}) } });
const LISTE = () => [eintrag('p2s-1', 'P2S-1'), eintrag('a1-1', 'A1 PrintFlow')];
const Muster = { material: 'PETG', marke: 'Muster', farbe: 'Schwarz', farbe_hex: '#1c1c1c', netto_g: 5000 };
const T0 = Date.parse('2026-10-16T08:00:00Z');
const buchen = (db, id, g) => db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, ?, ?, 'druck')").run(id, T0 + 1, g);
// Bestätigungsfrage und Knopfklasse der Druckerkarte (data-bestaetigen ist escapt, hier ohne " und <)
const frage = (html, druckerId) => (html.match(new RegExp(`action="/filament/drucker/${druckerId}/wechseln" class="wechsel"\\s+data-bestaetigen="([^"]*)"`)) || [])[1];
const knopf = (html, druckerId) => (html.match(new RegExp(`action="/filament/drucker/${druckerId}/wechseln"[\\s\\S]*?<button class="klein (\\w+)"`)) || [])[1];
const gruppenZeilen = (html) => html.match(/<tr class="gruppe">[\s\S]*?<\/tr>/g) || [];
// einzelne Zeile der Rollen-Tabelle (auch unter „Volle Lager-Rollen einzeln anzeigen")
const zeileVon = (html, id) => (html.match(new RegExp(`<tr class="[^"]*">\\s*<td><i class="farbe"[^>]*></i><b>#${id}</b>[\\s\\S]*?</tr>`)) || [''])[0];
const platz = (db, id) => { const s = spulen.spule(db, id); return s.drucker_id ? `${s.drucker_id}|${s.slot}` : 'lager'; };

async function mitSeite(fn) {
  const db = testDb();
  const app = await miniApp(routen, { db, manager: { liste: LISTE } });
  try {
    await fn({ db, ...app, senden: async (pfad, felder) => weiter(await app.post(pfad, felder)) });
  } finally {
    await app.stop();
    for (const k of Object.keys(zustaende)) delete zustaende[k];
  }
}

test('Wechsel: volle Rolle derselben Sorte vor angebrochener und anderer Sorte; Frage nennt Rest und neue Rolle', async () => {
  await mitSeite(async ({ db, get, senden }) => {
    const alt = spulen.anlegen(db, { ...Muster, drucker_id: 'p2s-1', slot: 'ext' }, T0); // #1
    const bambu = spulen.anlegen(db, { material: 'PETG', marke: 'Bambu', farbe: 'Weiß', netto_g: 1000 }, T0 - 86400000); // #2 älter, andere Sorte
    const teil = spulen.anlegen(db, Muster, T0); // #3 angebrochen im Lager
    buchen(db, teil, -3800);
    const voll = spulen.anlegen(db, Muster, T0); // #4 voll
    buchen(db, alt, -4820); // #1: 180 g
    assert.strictEqual(spulen.naechsteLagerRolle(db, spulen.spule(db, alt)).id, voll);
    let html = await get('/filament');
    assert.strictEqual(frage(html, 'p2s-1'), 'Rolle #1 in P2S-1 (laut Buchung noch 180 g) als leer buchen und volle Rolle #4 einsetzen?');
    assert.strictEqual(knopf(html, 'p2s-1'), 'gold', 'unter 5 % → fällig');
    assert.strictEqual(frage(html, 'a1-1'), 'Volle Rolle #4 (PETG Muster Schwarz, 5,00 kg) aus dem Lager in A1 PrintFlow einsetzen?');
    assert.strictEqual(knopf(html, 'a1-1'), 'gold', 'leerer Platz');

    // der Server nimmt dieselbe Rolle wie die Frage; Abschluss mit grund 'wechsel'
    const a = await senden('/filament/drucker/p2s-1/wechseln', { slot: 'ext', alt_id: String(alt) });
    assert.strictEqual(a.m, 'Rolle #1 leer gebucht (laut Buchung waren noch 180 g drauf), volle Rolle #4 steckt jetzt in P2S-1.');
    assert.deepStrictEqual(db.prepare('SELECT gramm, grund FROM spulenbuchung WHERE spule_id = ? ORDER BY id DESC LIMIT 1').get(alt), { gramm: -180, grund: 'wechsel' });

    // nur noch die angebrochene Muster und die andere Sorte im Lager → angebrochene derselben Sorte, deutlich benannt
    html = await get('/filament');
    assert.strictEqual(frage(html, 'p2s-1'),
      'Achtung: Rolle #4 in P2S-1 hat laut Buchung noch 5,00 kg (100 %). Falscher Drucker? Trotzdem als leer buchen und Rolle #3 (angebrochen, laut Buchung 1,20 kg) einsetzen?');
    assert.strictEqual(knopf(html, 'p2s-1'), 'aus');
    // laufender Druck ohne Meldung „Rolle leer" → Vorwarnung
    zustaende['p2s-1'] = { status: 'druckt', prozent: 63.4 };
    assert.ok(frage(await get('/filament'), 'p2s-1').startsWith('P2S-1 druckt gerade (63 %) und meldet keine leere Rolle. Achtung: Rolle #4'));
    // „Pause: Rolle leer": Der Drucker bestätigt die Karte – kein „Falscher Drucker?", Knopf gold
    const RUNOUT = 'P2S-1 meldet „Rolle leer“ – laut Buchung hätte Rolle #4 noch 5,00 kg (100 %). Als leer buchen und Rolle #3 (angebrochen, laut Buchung 1,20 kg) einsetzen?';
    zustaende['p2s-1'] = { status: 'pause', hinweis: 'Pause: Rolle leer' };
    html = await get('/filament');
    assert.strictEqual(frage(html, 'p2s-1'), RUNOUT);
    assert.strictEqual(knopf(html, 'p2s-1'), 'gold');
    delete zustaende['p2s-1'];
    // mit Tara: „Sonst erst wiegen." – aber nicht, solange ein Druck läuft: wiegen() lehnt dann ab
    spulen.taraNachtragen(db, Muster, 1150);
    assert.ok(frage(await get('/filament'), 'p2s-1').includes('Falscher Drucker? Sonst erst wiegen. Trotzdem als leer buchen'));
    const lauf = db.prepare("INSERT INTO job (drucker_id, fingerabdruck, ergebnis) VALUES ('p2s-1', 'lauf', 'laeuft')").run().lastInsertRowid;
    zustaende['p2s-1'] = { status: 'druckt', prozent: 63.4 };
    assert.strictEqual(frage(await get('/filament'), 'p2s-1'), 'P2S-1 druckt gerade (63 %) und meldet keine leere Rolle. Achtung: Rolle #4 in P2S-1 hat laut '
      + 'Buchung noch 5,00 kg (100 %). Falscher Drucker? Trotzdem als leer buchen und Rolle #3 (angebrochen, laut Buchung 1,20 kg) einsetzen?');
    zustaende['p2s-1'] = { status: 'pause', hinweis: 'Pause: Rolle leer' }; // der Job läuft in der Pause weiter
    assert.strictEqual(frage(await get('/filament'), 'p2s-1'), RUNOUT);
    assert.strictEqual((await senden(`/filament/spule/${voll}/wiegen`, { brutto: '1150' })).f.split(' – ')[0], 'P2S-1 druckt gerade');
    db.prepare('DELETE FROM job WHERE id = ?').run(lauf);
    delete zustaende['p2s-1'];
    // andere Sorte wird benannt, wenn keine derselben Sorte mehr da ist – voll bzw. angebrochen
    spulen.leerMarkieren(db, teil);
    assert.ok(frage(await get('/filament'), 'p2s-1').endsWith('Trotzdem als leer buchen und volle Rolle #2 (PETG Bambu Weiß, 1,00 kg) einsetzen?'));
    buchen(db, bambu, -400);
    html = await get('/filament');
    assert.ok(frage(html, 'p2s-1').endsWith('Trotzdem als leer buchen und Rolle #2 (PETG Bambu Weiß, 1,00 kg – angebrochen, laut Buchung 600 g) einsetzen?'));
    assert.ok(!/NaN|undefined/.test(html));
  });
});

test('Gruppenzeile und einzelne Lager-Rollen: nur auf freie Plätze; belegter Platz und veraltete Seite werden abgelehnt, nichts ändert sich', async () => {
  await mitSeite(async ({ db, get, senden }) => {
    spulen.anlegen(db, { ...Muster, drucker_id: 'p2s-1', slot: 'ext' }, T0); // #1
    for (let i = 0; i < 4; i += 1) spulen.anlegen(db, Muster, T0); // #2–#5
    let html = await get('/filament');
    let gruppe = gruppenZeilen(html)[0];
    assert.ok(gruppe.includes('name="aus_lager" value="1"') && gruppe.includes('value="a1-1|ext"') && !gruppe.includes('value="p2s-1|ext"'), 'nur der freie A1');
    assert.ok(gruppe.includes('<option value="">freier Drucker …</option>') && gruppe.includes('>#2 einsetzen</button>'));
    // dieselben Rollen einzeln („Volle Lager-Rollen einzeln anzeigen") genauso; die eingesetzte #1 darf umstecken
    const einzeln = zeileVon(html, 2);
    assert.ok(einzeln.includes('name="aus_lager" value="1"') && einzeln.includes('value="a1-1|ext"') && !einzeln.includes('value="p2s-1|ext"'));
    assert.ok(einzeln.includes('>einsetzen</button>'));
    const eingesetzt = zeileVon(html, 1);
    assert.ok(eingesetzt.includes('value="p2s-1|ext" selected') && eingesetzt.includes('value="a1-1|ext"') && !eingesetzt.includes('aus_lager'));
    const belegt = await senden('/filament/spule/2/zuordnen', { platz: 'p2s-1|ext', aus_lager: '1' });
    assert.strictEqual(belegt.f, 'P2S-1 hat schon Rolle #1 – zum Wechseln „Rolle leer → neue einsetzen" an der Druckerkarte tippen.');
    assert.deepStrictEqual([platz(db, 1), platz(db, 2)], ['p2s-1|ext', 'lager'], 'alte Rolle bleibt, wo sie ist');

    // veraltete Seite: Die Karte hat #2 schon in P2S-1 gesetzt, die alte Gruppenzeile will #2 in den A1
    assert.strictEqual((await senden('/filament/drucker/p2s-1/wechseln', { slot: 'ext', alt_id: '1' })).m,
      'Rolle #1 leer gebucht (laut Buchung waren noch 5,00 kg drauf), volle Rolle #2 steckt jetzt in P2S-1.');
    assert.strictEqual((await senden('/filament/spule/2/zuordnen', { platz: 'a1-1|ext', aus_lager: '1' })).f,
      'Rolle #2 steckt inzwischen in P2S-1 – bitte die Seite neu laden.');
    assert.deepStrictEqual([platz(db, 2), spulen.spuleAmPlatz(db, 'a1-1')], ['p2s-1|ext', null], 'P2S-1 behält #2, A1 bleibt leer');

    // frische Seite: #3; dasselbe Formular nach „Zurück" noch einmal → abgelehnt statt versetzt
    assert.ok(gruppenZeilen(await get('/filament'))[0].includes('>#3 einsetzen</button>'));
    assert.strictEqual((await senden('/filament/spule/3/zuordnen', { platz: 'a1-1|ext', aus_lager: '1' })).m, 'Spule #3 steckt jetzt in A1 PrintFlow.');
    assert.strictEqual((await senden('/filament/spule/3/zuordnen', { platz: 'p2s-1|ext', aus_lager: '1' })).f,
      'Rolle #3 steckt inzwischen in A1 PrintFlow – bitte die Seite neu laden.');
    html = await get('/filament');
    gruppe = gruppenZeilen(html)[0];
    assert.ok(!gruppe.includes('<form') && gruppe.includes('Alle Drucker haben eine Rolle – zum Wechseln „Rolle leer → neue einsetzen" an der Druckerkarte tippen.'));
    assert.ok(zeileVon(html, 4).includes('<span class="klein">kein freier Drucker</span>') && !zeileVon(html, 4).includes('/zuordnen"'),
      'einzelne Lager-Rolle: kein Formular, das die Rolle eines Druckers still ins Lager schöbe');
    assert.ok(zeileVon(html, 2).includes('value="a1-1|ext"'), 'eingesetzte Rolle: umstecken weiter möglich');
    // ohne aus_lager (Zeile einer eingesetzten Rolle) nimmt der Server weiter jeden Platz (Rollen zwischen Druckern tauschen)
    assert.strictEqual((await senden('/filament/spule/4/zuordnen', { platz: 'a1-1|ext' })).m, 'Spule #4 steckt jetzt in A1 PrintFlow.');
    assert.deepStrictEqual([platz(db, 3), platz(db, 4)], ['lager', 'a1-1|ext']);
  });
});

test('Tara: volle Rolle (brutto − netto), Grenzen, Tippfehler korrigierbar, Rest ändert sich nie; ganze Gramm; Vorschlag im Wareneingang', async () => {
  await mitSeite(async ({ db, get, senden }) => {
    for (let i = 0; i < 3; i += 1) spulen.anlegen(db, Muster, T0);
    buchen(db, 1, -2220);
    let html = await get('/filament');
    assert.ok(html.includes('<input name="tara_g" type="number" min="50" max="3000" step="1" placeholder="Leerspule g"'));
    assert.ok(html.includes('name="voll_brutto_g"') && html.includes('dann gilt Tara = brutto − netto:'));
    // Schreibt auf alle Rollen der Sorte → nie ohne Rückfrage
    assert.ok(html.includes('data-bestaetigen="Leergewicht für alle Rollen dieser Sorte ohne Tara eintragen?"') && html.includes('>für alle eintragen</button>'));
    assert.ok(html.includes('placeholder="für Nachwiegen">'), 'ohne Tara kein Vorschlag im Wareneingang');
    const S = JSON.stringify(['PETG', 'Muster', 5000]);
    for (const [felder, fehler] of [
      [{ sorte: S }, 'Bitte entweder die leere Spule oder die volle Rolle wiegen und eintragen'],
      [{ sorte: S, tara_g: '1150', voll_brutto_g: '6150' }, 'Bitte entweder die leere Spule oder die volle Rolle wiegen und eintragen'],
      [{ sorte: S, voll_brutto_g: '4900' }, 'Volle Rolle: brutto muss mehr als 5.000 g netto sein'],
      [{ sorte: S, voll_brutto_g: '16180' }, 'Leergewicht wäre 11.180 g – bitte das Gewicht prüfen (erlaubt 50 bis 3.000 g).'],
      [{ sorte: S, tara_g: '11500' }, 'Leergewicht wäre 11.500 g – bitte das Gewicht prüfen (erlaubt 50 bis 3.000 g).'],
      [{ sorte: S, tara_g: '15' }, 'Leergewicht wäre 15 g – bitte das Gewicht prüfen (erlaubt 50 bis 3.000 g).'],
      [{ sorte: S, tara_g: '1e308' }, 'Leergewicht (Tara) ungültig'],
    ]) assert.strictEqual((await senden('/filament/tara', felder)).f, fehler, JSON.stringify(felder));
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM spule WHERE tara_g IS NOT NULL').get().n, 0, 'Fehler ändern nichts');

    const restVorher = spulen.materialRest(db).PETG;
    assert.strictEqual((await senden('/filament/tara', { sorte: S, voll_brutto_g: '6180' })).m,
      'Leergewicht 1.180 g (6.180 g brutto − 5.000 g netto) bei 3 Rollen eingetragen – Nachwiegen geht jetzt.');
    html = await get('/filament');
    assert.ok(html.includes('<summary class="klein">Leergewicht ändern (PETG Muster 5,00 kg: 1.180 g)</summary>'));
    assert.ok(html.includes('name="ueberschreiben" value="1"') && !html.includes('Leergewicht (Tara) fehlt'));
    assert.ok(html.includes('data-bestaetigen="Leergewicht für alle aktiven Rollen dieser Sorte ändern? Der Rest ändert sich nicht – '
      + 'schon gewogene Rollen danach neu wiegen."') && html.includes('>für alle ändern</button>'), 'Überschreiben aller Rollen nur mit Rückfrage');
    assert.ok(html.includes('je 5.000 g netto · Tara 1.180 g · #2–#3') && html.includes('5.000 g netto · Tara 1.180 g</div>'), 'ganze Gramm');
    assert.ok(html.includes('placeholder="für Nachwiegen" value="1180">'), 'Wareneingang schlägt die Tara der Sorte vor');
    // … nur für diese Sorte: Hinweis am Feld; unverändert für eine andere Sorte abgeschickt → abgelehnt
    assert.ok(html.includes('Leerspule/Tara (g)<span class="klein">Vorschlag für PETG Muster 5,00 kg</span><input name="tara_g"'));
    assert.ok(html.includes('<input type="hidden" name="tara_vorschlag" value="1180">'));
    const BAMBU = { anzahl: '1', material: 'PETG', marke: 'Bambu', farbe: 'Weiß', netto_g: '1000', tara_vorschlag: '1180' };
    assert.strictEqual((await senden('/filament/spule', { ...BAMBU, tara_g: '1180' })).f, 'Leergewicht 1.180 g ist der Vorschlag für '
      + 'PETG Muster 5,00 kg – für eine andere Sorte bitte deren leere Spule wiegen oder das Feld leer lassen.');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM spule').get().n, 3, 'nichts eingelagert');

    assert.strictEqual((await senden('/filament/tara', { sorte: S, tara_g: '1150', ueberschreiben: '1' })).m,
      'Leergewicht 1.150 g bei 3 Rollen geändert – schon gewogene Rollen bitte neu wiegen.');
    assert.deepStrictEqual(db.prepare('SELECT DISTINCT tara_g FROM spule').all(), [{ tara_g: 1150 }]);
    assert.strictEqual(spulen.materialRest(db).PETG, restVorher, 'Tara ändert nie den Rest');
    assert.strictEqual((await senden('/filament/tara', { sorte: JSON.stringify(['PETG', 'Muster', 1000]), tara_g: '250', ueberschreiben: '1' })).f,
      'Keine aktive Rolle dieser Sorte gefunden');

    // neue Lieferung mit 2 g anderer Tara: zwei Gruppen, unterscheidbar; kein Vorschlag mehr (nicht einheitlich)
    assert.strictEqual((await senden('/filament/spule', { anzahl: '2', ...Muster, tara_g: '1148' })).m, '2 Rollen eingelagert (#4–#5).');
    html = await get('/filament');
    assert.ok(html.includes('je 5.000 g netto · Tara 1.150 g · #2–#3') && html.includes('je 5.000 g netto · Tara 1.148 g · #4–#5'));
    assert.ok(html.includes('Leergewicht ändern (PETG Muster 5,00 kg: 1.148–1.150 g)'));
    assert.ok(html.includes('placeholder="für Nachwiegen">'), 'uneinheitliche Tara → kein Vorschlag');
    assert.ok(!html.includes('Vorschlag für') && !html.includes('name="tara_vorschlag"'));
    assert.ok(!/NaN|undefined/.test(html));
    // der Vorschlag passt zur Standard-Sorte (Farbe egal); andere Sorte: Feld leer oder eigenes Leergewicht
    assert.strictEqual((await senden('/filament/spule', { anzahl: '1', ...Muster, farbe: 'Grau', tara_g: '1150', tara_vorschlag: '1150' })).m, 'Rolle #6 eingelagert.');
    assert.strictEqual((await senden('/filament/spule', { ...BAMBU, tara_g: '' })).m, 'Rolle #7 eingelagert.');
    assert.strictEqual((await senden('/filament/spule', { ...BAMBU, tara_g: '250' })).m, 'Rolle #8 eingelagert.');
    assert.deepStrictEqual(db.prepare('SELECT id, tara_g FROM spule WHERE id >= 6 ORDER BY id').all(),
      [{ id: 6, tara_g: 1150 }, { id: 7, tara_g: null }, { id: 8, tara_g: 250 }]);
  });
});

test('Wiegen nicht während eines Drucks; späte Gramm treffen keine Rolle, die danach per Wechsel eingesetzt oder gewogen wurde', () => {
  const db = testDb();
  const slots = JSON.stringify([{ slot: 'ext', material: 'PETG', aktiv: true }]);
  const job = (felder) => db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis, gramm_ist, slots_json)
    VALUES ('p2s-1', ?, ?, ?, ?, ?, ?)`).run(felder.fp, felder.start, felder.ende ?? null, felder.ergebnis, felder.gramm ?? null, slots).lastInsertRowid;
  const zeile = (id) => db.prepare('SELECT * FROM job WHERE id = ?').get(id);
  const gramm = (id, g) => db.prepare('UPDATE job SET gramm_ist = ? WHERE id = ?').run(g, id);
  const a = spulen.anlegen(db, { ...Muster, tara_g: 1150, drucker_id: 'p2s-1', slot: 'ext' }, T0);
  const b = spulen.anlegen(db, { ...Muster, tara_g: 1150 }, T0);
  // (1) laufender Druck → kein Wiegen (Meldung mit Druckernamen)
  const laeuft = job({ fp: 'l', start: T0 + 1000, ergebnis: 'laeuft' });
  assert.throws(() => spulen.wiegen(db, a, 5000, T0 + 2000), /^Error: P2S-1 druckt gerade – bitte nach dem Druck wiegen, sonst zählt der laufende Druck doppelt\.$/);
  db.prepare("UPDATE job SET ergebnis = 'fertig', ende = ?, gramm_ist = 450 WHERE id = ?").run(T0 + 3000, laeuft);
  assert.strictEqual(spulen.verbrauchBuchen(db, zeile(laeuft)).gebucht, true);
  // (2) Druck ohne Gramm, dann gewogen, dann Gramm nachträglich → nicht noch einmal abziehen
  const ohne = job({ fp: 'o', start: T0 + 4000, ende: T0 + 5000, ergebnis: 'fertig' });
  assert.strictEqual(spulen.verbrauchBuchen(db, zeile(ohne)).grund, 'kein Verbrauch');
  spulen.wiegen(db, a, 4250 + 1150, T0 + 6000); // gewogen: 4550 − 300
  gramm(ohne, 300);
  assert.deepStrictEqual(spulen.verbrauchBuchen(db, zeile(ohne)), { gebucht: false, grund: 'Rolle wurde nach dem Druck gewogen' });
  assert.strictEqual(spulen.spule(db, a).rest_g, 4250);
  // (2b) Wägung ohne Unterschied (0 g) sperrt genauso
  const ohne1 = job({ fp: 'o1', start: T0 + 6100, ende: T0 + 6200, ergebnis: 'fertig' });
  assert.deepStrictEqual(spulen.wiegen(db, a, 4250 + 1150, T0 + 6300), { alt: 4250, neu: 4250, differenz: 0 });
  gramm(ohne1, 100);
  assert.strictEqual(spulen.verbrauchBuchen(db, zeile(ohne1)).grund, 'Rolle wurde nach dem Druck gewogen');
  // (3) Druck ohne Gramm, dann Rollenwechsel, dann Gramm → nicht auf die neue Rolle
  const ohne2 = job({ fp: 'o2', start: T0 + 7000, ende: T0 + 8000, ergebnis: 'fertig' });
  spulen.verbrauchBuchen(db, zeile(ohne2));
  assert.deepStrictEqual(spulen.wechseln(db, 'p2s-1', 'ext', T0 + 9000, { altErwartet: a }), { alt: a, neu: b, waehrendDruck: false });
  gramm(ohne2, 200);
  assert.deepStrictEqual(spulen.verbrauchBuchen(db, zeile(ohne2)), { gebucht: false, grund: 'Job endete vor dem Einsetzen der Rolle' });
  assert.strictEqual(spulen.spule(db, b).rest_g, 5000);
  // (4) Druck nach dem Wechsel bucht normal
  const danach = job({ fp: 'd', start: T0 + 10000, ende: T0 + 11000, ergebnis: 'fertig', gramm: 100 });
  assert.strictEqual(spulen.verbrauchBuchen(db, zeile(danach)).gebucht, true);
  assert.strictEqual(spulen.spule(db, b).rest_g, 4900);
  // (5) zuordnen setzt eingesetzt nur bei einem neuen Platz
  spulen.zuordnen(db, b, 'p2s-1', 'ext', T0 + 20000);
  assert.strictEqual(spulen.spule(db, b).eingesetzt, T0 + 9000, 'gleicher Platz → unverändert');
  spulen.zuordnen(db, b, 'a1-1', 'ext', T0 + 21000);
  assert.strictEqual(spulen.spule(db, b).eingesetzt, T0 + 21000);
});

test('Späte Gramm ohne Abschluss der alten Rolle („raus" und wieder rein, umgesteckt, RFID) werden weiter gebucht', () => {
  const EXT = [{ slot: 'ext', material: 'PETG', aktiv: true }];
  // Druck endet ohne Gramm (T0 + 2000); die Gramm kommen erst nach dem Umstecken (Protokoll: Zuordnen)
  const job = (db, drucker, slots) => db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, start, ende, ergebnis, slots_json)
    VALUES (?, 'x', ?, ?, 'fertig', ?)`).run(drucker, T0 + 1000, T0 + 2000, JSON.stringify(slots)).lastInsertRowid;
  const spaet = (db, id, g) => {
    db.prepare('UPDATE job SET gramm_ist = ? WHERE id = ?').run(g, id);
    return spulen.verbrauchBuchen(db, db.prepare('SELECT * FROM job WHERE id = ?').get(id));
  };
  // (a) „raus" und dieselbe Rolle wieder in denselben Drucker (Fehltipp, Trocknen) → bucht auf sie
  let db = testDb();
  const r1 = spulen.anlegen(db, { ...Muster, drucker_id: 'p2s-1', slot: 'ext' }, T0);
  spulen.anlegen(db, Muster, T0);
  let j = job(db, 'p2s-1', EXT);
  spulen.freigeben(db, r1);
  spulen.zuordnen(db, r1, 'p2s-1', 'ext', T0 + 3000);
  assert.deepStrictEqual(spaet(db, j, 300), { gebucht: true, spule_id: r1, gramm: 300 });
  assert.strictEqual(spulen.materialRest(db).PETG, 9700);
  // (b) Rolle in einen anderen Drucker umgesteckt, der leere Platz bekommt per Karte eine neue – nichts
  // wurde leer gebucht: wie bisher auf die Rolle am Platz, damit die Gramm im Bestand nicht fehlen
  db = testDb();
  const b1 = spulen.anlegen(db, { ...Muster, drucker_id: 'p2s-1', slot: 'ext' }, T0);
  spulen.anlegen(db, Muster, T0);
  j = job(db, 'p2s-1', EXT);
  spulen.zuordnen(db, b1, 'e5m-1', 'ext', T0 + 3000);
  const w = spulen.wechseln(db, 'p2s-1', 'ext', T0 + 4000, { altErwartet: null });
  assert.deepStrictEqual(spaet(db, j, 300), { gebucht: true, spule_id: w.neu, gramm: 300 });
  assert.strictEqual(spulen.materialRest(db).PETG, 9700);
  // (c) RFID-Rolle im AMS umgesteckt (RFID-Abgleich): die RFID beweist die Rolle
  db = testDb();
  const BAMBU = { material: 'PETG', marke: 'Bambu', farbe: 'Weiß', netto_g: 1000, rfid: 'TRAY-X' };
  const rf = spulen.anlegen(db, { ...BAMBU, drucker_id: 'a1-1', slot: 'A1' }, T0);
  j = job(db, 'a1-1', [{ slot: 'A1', rfid: 'TRAY-X', material: 'PETG', aktiv: true }]);
  assert.strictEqual(spulen.rfidAbgleich(db, 'a1-1', [{ slot: 'A2', rfid: 'TRAY-X' }])[0].art, 'zugeordnet');
  assert.deepStrictEqual(spaet(db, j, 120), { gebucht: true, spule_id: rf, gramm: 120 });
  assert.strictEqual(spulen.spule(db, rf).rest_g, 880);
  // … auch wenn sie danach per Kartenwechsel (mit Abschluss der alten Rolle) in einen anderen Drucker kam
  db = testDb();
  const rf2 = spulen.anlegen(db, { ...BAMBU, drucker_id: 'a1-1', slot: 'A1' }, T0);
  const alt = spulen.anlegen(db, { ...Muster, drucker_id: 'p2s-1', slot: 'ext' }, T0);
  j = job(db, 'a1-1', [{ slot: 'A1', rfid: 'TRAY-X', material: 'PETG', aktiv: true }]);
  spulen.freigeben(db, rf2);
  assert.deepStrictEqual(spulen.wechseln(db, 'p2s-1', 'ext', T0 + 5000, { altErwartet: alt }), { alt, neu: rf2, waehrendDruck: false });
  assert.deepStrictEqual(spaet(db, j, 120), { gebucht: true, spule_id: rf2, gramm: 120 });
});

test('Wechsel mitten im Druck, dann „raus" und in einen anderen Drucker: dessen Druck bucht nicht auf die alte Rolle', () => {
  const db = testDb();
  const T = Date.parse('2026-10-24T08:00:00Z');
  const MIN = 60000;
  const slots = JSON.stringify([{ slot: 'ext', material: 'PETG', aktiv: true }]);
  const r1 = spulen.anlegen(db, { ...Muster, drucker_id: 'p2s-1', slot: 'ext' }, T - 1000);
  const r2 = spulen.anlegen(db, { ...Muster, drucker_id: 'a1-1', slot: 'ext' }, T - 1000);
  for (let i = 0; i < 3; i += 1) spulen.anlegen(db, Muster, T - 1000);
  buchen(db, r1, -4700); // #1: 300 g
  buchen(db, r2, -3000); // #2: 2000 g
  const job = (drucker, fp, start) => db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, start, ergebnis, slots_json)
    VALUES (?, ?, ?, 'laeuft', ?)`).run(drucker, fp, start, slots).lastInsertRowid;
  job('p2s-1', 'j1', T + 10 * MIN);
  const j2 = job('a1-1', 'j2', T + 20 * MIN);
  const w = spulen.wechseln(db, 'p2s-1', 'ext', T + 100 * MIN, { altErwartet: r1 });
  assert.deepStrictEqual([w.waehrendDruck, spulen.spule(db, w.neu).vorgaenger_id], [true, r1], 'Wechsel mitten im Druck merkt sich die Vorgängerin');
  // „raus": die Vorgängerin gilt nur in P2S-1
  spulen.freigeben(db, w.neu);
  assert.strictEqual(spulen.spule(db, w.neu).vorgaenger_id, null);
  spulen.zuordnen(db, w.neu, 'a1-1', 'ext', T + 200 * MIN);
  assert.deepStrictEqual([platz(db, w.neu), spulen.spule(db, w.neu).eingesetzt, platz(db, r2)], ['a1-1|ext', T + 200 * MIN, 'lager']);
  db.prepare("UPDATE job SET ergebnis = 'fertig', ende = ?, gramm_ist = 300 WHERE id = ?").run(T + 300 * MIN, j2);
  assert.deepStrictEqual(spulen.verbrauchBuchen(db, db.prepare('SELECT * FROM job WHERE id = ?').get(j2)), { gebucht: true, spule_id: w.neu, gramm: 300 });
  assert.deepStrictEqual([spulen.spule(db, r1).rest_g, spulen.spule(db, w.neu).rest_g], [300, 4700], 'A1-Druck nicht auf P2S-1s alte Rolle');
  // auch zuordnen ohne „raus" (Rolle direkt in einen anderen Drucker) vergisst die Vorgängerin
  const r6 = spulen.anlegen(db, Muster, T);
  db.prepare('UPDATE spule SET vorgaenger_id = ? WHERE id = ?').run(r1, r6);
  spulen.zuordnen(db, r6, 'p2s-1', 'ext', T + 400 * MIN);
  assert.strictEqual(spulen.spule(db, r6).vorgaenger_id, null);
});
