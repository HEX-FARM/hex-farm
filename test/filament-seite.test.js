// Filament-Seite: Wareneingang, Rollenwechsel, Zuordnen, Raus, Nachwiegen, Leer – und die Anzeige
const test = require('node:test');
const assert = require('node:assert');
const { testDb } = require('./helfer/testDb');
const { miniApp, weiter } = require('./helfer/miniApp');
const { routen, seiteFilament } = require('../src/web/seiten/filament');

const eintrag = (id, name, modell = 'P2S', slots = [{ slot: 'ext', material: 'PETG' }]) => ({ drucker: { id, name, modell }, zustand: { slots } });
const LISTE = [eintrag('p2s-1', 'P2S-1'), eintrag('a1-1', 'A1 PrintFlow', 'A1')];

async function mitSeite(fn, liste = LISTE) {
  const db = testDb();
  const app = await miniApp(routen, { db, manager: { liste: () => liste } });
  try {
    await fn({ db, ...app, senden: async (pfad, felder) => weiter(await app.post(pfad, felder)) });
  } finally {
    await app.stop();
  }
}

const rollen = (db) => db.prepare("SELECT s.id, s.status, s.drucker_id, s.slot, s.netto_g + COALESCE((SELECT SUM(gramm) FROM spulenbuchung b WHERE b.spule_id = s.id), 0) AS rest FROM spule s ORDER BY id").all()
  .map((s) => `#${s.id}:${s.status}:${s.drucker_id ? `${s.drucker_id}|${s.slot}` : 'lager'}:${s.rest}`);

const EINGANG = { anzahl: '3', material: 'petg', marke: 'Muster', farbe: 'Schwarz', farbe_hex: '#1c1c1c', netto_g: '5000', tara_g: '1000', preis: '19.99', platz: 'p2s-1|ext' };

test('Wareneingang: mehrere Rollen auf einmal, erste gleich eingesetzt; Fehler legen nichts an', async () => {
  await mitSeite(async ({ db, senden }) => {
    assert.deepStrictEqual(await senden('/filament/spule', EINGANG), { status: 302, pfad: '/filament', m: '3 Rollen eingelagert (#1–#3).', f: null });
    assert.deepStrictEqual(rollen(db), ['#1:aktiv:p2s-1|ext:5000', '#2:aktiv:lager:5000', '#3:aktiv:lager:5000']);
    assert.deepStrictEqual(db.prepare('SELECT material, farbe_hex, tara_g, preis FROM spule WHERE id = 1').get(), { material: 'PETG', farbe_hex: '#1C1C1C', tara_g: 1000, preis: 19.99 });
    assert.strictEqual((await senden('/filament/spule', { ...EINGANG, anzahl: '', platz: '' })).m, 'Rolle #4 eingelagert.', 'ohne Anzahl: 1');

    for (const [felder, fehler] of [
      [{ anzahl: '0' }, 'Anzahl: 1 bis 100 Rollen'],
      [{ anzahl: '101' }, 'Anzahl: 1 bis 100 Rollen'],
      [{ anzahl: 'abc' }, 'Anzahl: 1 bis 100 Rollen'],
      [{ material: ' ' }, 'Material fehlt'],
      [{ farbe_hex: 'grün' }, 'Farbe (Hex) muss #RRGGBB sein'],
      [{ netto_g: '0' }, 'Nettogewicht muss > 0 sein'],
      // Leergewicht: dieselben Grenzen wie „für alle eintragen" (0 hieß früher „hat Tara" → Rest zu hoch)
      [{ tara_g: '-5' }, 'Leergewicht wäre -5 g – bitte das Gewicht prüfen (erlaubt 50 bis 3.000 g).'],
      [{ tara_g: '0' }, 'Leergewicht wäre 0 g – bitte das Gewicht prüfen (erlaubt 50 bis 3.000 g).'],
      [{ tara_g: '11500' }, 'Leergewicht wäre 11.500 g – bitte das Gewicht prüfen (erlaubt 50 bis 3.000 g).'],
      [{ tara_g: 'viel' }, 'Leergewicht (Tara) ungültig'],
      [{ preis: 'teuer' }, 'Preis ungültig'],
      [{ platz: 'gibts-nicht|ext' }, 'Drucker nicht gefunden'],
    ]) {
      assert.strictEqual((await senden('/filament/spule', { ...EINGANG, ...felder })).f, fehler, JSON.stringify(felder));
    }
    assert.strictEqual(rollen(db).length, 4, 'kein Teil-Eingang: alle oder keine');
  });
});

test('Rollenwechsel: alte leer, älteste passende aus dem Lager; Doppeltippen und leeres Lager abgefangen', async () => {
  await mitSeite(async ({ db, senden }) => {
    await senden('/filament/spule', { ...EINGANG, anzahl: '3' });
    let a = await senden('/filament/drucker/p2s-1/wechseln', { slot: 'ext', alt_id: '1' });
    assert.strictEqual(a.m, 'Rolle #1 leer gebucht (laut Buchung waren noch 5,00 kg drauf), volle Rolle #2 steckt jetzt in P2S-1.');
    assert.deepStrictEqual(rollen(db).slice(0, 2), ['#1:leer:lager:0', '#2:aktiv:p2s-1|ext:5000']);
    // zweites Tippen mit dem alten Formular: abgelehnt, nichts doppelt gebucht
    a = await senden('/filament/drucker/p2s-1/wechseln', { slot: 'ext', alt_id: '1' });
    assert.strictEqual(a.f, 'Die Rolle wurde inzwischen schon gewechselt – bitte die Seite neu laden.');
    assert.strictEqual(rollen(db)[2], '#3:aktiv:lager:5000');

    // leerer Platz (A1), ungültiger Slot fällt auf „ext" zurück
    a = await senden('/filament/drucker/a1-1/wechseln', { slot: '<x>', alt_id: '' });
    assert.strictEqual(a.m, 'Volle Rolle #3 steckt jetzt in A1 PrintFlow.');
    assert.strictEqual(rollen(db)[2], '#3:aktiv:a1-1|ext:5000');
    // Lager leer
    a = await senden('/filament/drucker/p2s-1/wechseln', { slot: 'ext', alt_id: '2' });
    assert.strictEqual(a.f, 'Keine PETG-Rolle mehr im Lager – bitte Wareneingang buchen.');

    // während eines Drucks: alte Rolle raus, Rest bleibt für die Verrechnung stehen
    await senden('/filament/spule', { ...EINGANG, anzahl: '1', platz: '' });
    db.prepare("INSERT INTO job (drucker_id, fingerabdruck, ergebnis) VALUES ('p2s-1', 'x', 'laeuft')").run();
    a = await senden('/filament/drucker/p2s-1/wechseln', { slot: 'ext', alt_id: '2' });
    assert.strictEqual(a.m, 'Rolle #2 raus (Rest wird mit dem laufenden Druck verrechnet), volle Rolle #4 steckt jetzt in P2S-1.');
    assert.deepStrictEqual([rollen(db)[1], rollen(db)[3]], ['#2:leer:lager:5000', '#4:aktiv:p2s-1|ext:5000']);

    assert.strictEqual((await senden('/filament/drucker/gibts-nicht/wechseln', { slot: 'ext' })).f, 'Unbekannter Drucker');
    assert.strictEqual((await senden('/filament/drucker/p2s-1/wechseln', { slot: 'ext', alt_id: 'abc' })).f, 'Ungültige Rolle');
  });
});

test('Zuordnen, Raus, Nachwiegen, Leer – mit verständlichen Fehlern', async () => {
  await mitSeite(async ({ db, senden }) => {
    await senden('/filament/spule', { ...EINGANG, anzahl: '2', platz: '' });
    await senden('/filament/spule', { ...EINGANG, anzahl: '1', platz: '', tara_g: '' });
    assert.strictEqual((await senden('/filament/spule/1/zuordnen', { platz: 'a1-1|ext' })).m, 'Spule #1 steckt jetzt in A1 PrintFlow.');
    assert.strictEqual((await senden('/filament/spule/2/zuordnen', { platz: 'a1-1|ext' })).m, 'Spule #2 steckt jetzt in A1 PrintFlow.');
    assert.deepStrictEqual(rollen(db).slice(0, 2), ['#1:aktiv:lager:5000', '#2:aktiv:a1-1|ext:5000'], 'die bisherige Rolle des Platzes geht ins Lager');
    assert.strictEqual((await senden('/filament/spule/1/zuordnen', { platz: '' })).f, 'Bitte Drucker und Slot wählen');
    assert.strictEqual((await senden('/filament/spule/1/zuordnen', { platz: 'a1-1|<x>' })).f, 'Slot muss z. B. A1…D4 oder ext sein');
    assert.strictEqual((await senden('/filament/spule/99/zuordnen', { platz: 'a1-1|ext' })).f, 'Spule nicht gefunden');

    assert.strictEqual((await senden('/filament/spule/2/freigeben')).m, 'Spule #2 ist wieder im Lager.');
    assert.strictEqual((await senden('/filament/spule/99/freigeben')).f, 'Spule nicht gefunden');

    // Nachwiegen: brutto − Tara = Rest; Meldung mit deutschen Zahlen
    assert.strictEqual((await senden('/filament/spule/1/wiegen', { brutto: '3512,5' })).m, 'Spule #1: Rest 2.513 g (Korrektur -2.487,5 g).');
    assert.strictEqual(rollen(db)[0], '#1:aktiv:lager:2512.5');
    assert.strictEqual((await senden('/filament/spule/1/wiegen', { brutto: '6000' })).m, 'Spule #1: Rest 5.000 g (Korrektur +2.487,5 g).');
    assert.strictEqual((await senden('/filament/spule/1/wiegen', { brutto: '' })).f, 'Gewicht ungültig');
    assert.strictEqual((await senden('/filament/spule/3/wiegen', { brutto: '2000' })).f, 'Leergewicht (Tara) der Spule fehlt – ohne Tara kein Nachwiegen');

    assert.strictEqual((await senden('/filament/spule/1/leer')).m, 'Spule #1 als leer markiert.');
    assert.strictEqual(rollen(db)[0], '#1:leer:lager:0');
    assert.strictEqual((await senden('/filament/spule/1/zuordnen', { platz: 'a1-1|ext' })).f, 'Nur aktive Spulen können zugeordnet werden');
    assert.strictEqual((await senden('/filament/spule/99/leer')).f, 'Spule nicht gefunden');
  });
});

test('Filament-Seite: leer, gefüllt, Warnungen gebündelt, Wechsel-Knopf ohne Lagerrolle gesperrt, alles escaped', async () => {
  const db = testDb();
  const ctx = (liste = LISTE) => ({ db, manager: { liste: () => liste } });
  let html = seiteFilament({ db, manager: null });
  // leere Abschnitte: Muster „leer" (blasses Symbol, ein Satz); ohne Drucker mit Weg zum Anlegen
  const leerstand = (text) => new RegExp(`<div class="leerstand"><svg[^>]*>[\\s\\S]*?</svg><p>${text}</p>`);
  assert.match(html, leerstand('Noch keine Spulen erfasst\\.'));
  assert.match(html, leerstand('Noch keine Drucker angelegt\\.'));
  assert.ok(html.includes('<a class="knopf klein gold" href="/einstellungen#drucker">Drucker anlegen</a>'));

  const spulen = require('../src/filament/spulen');
  const id = spulen.anlegen(db, { material: 'PETG', marke: '<b>Marke</b>', farbe: '"><img>', tara_g: 1000, drucker_id: 'p2s-1', slot: 'ext' });
  html = seiteFilament(ctx(), { meldung: '<i>ok</i>' });
  assert.ok(html.includes('disabled title="keine Rolle im Lager">Rolle leer → neue einsetzen</button>'), 'nichts im Lager → Knopf gesperrt');
  assert.ok(html.includes('data-bestaetigen=""') && id, 'ohne Lagerrolle keine Frage (Knopf gesperrt)');
  assert.ok(html.includes('Rolle aus dem Lager einsetzen</button>'), 'A1 ohne Rolle');
  assert.ok(!html.includes('<b>Marke</b>') && !html.includes('"><img>') && !html.includes('<i>ok</i>'));
  assert.ok(html.includes('<h2>Alle Rollen (1 · davon 0 im Lager)</h2>'));

  // Rolle im Lager → Knopf frei; eine leere Spule archiviert (Einzahl)
  spulen.anlegen(db, { material: 'PETG', rfid: 'R1' });
  const leer = spulen.anlegen(db, { material: 'PETG' });
  spulen.leerMarkieren(db, leer);
  html = seiteFilament(ctx());
  assert.ok(!html.includes('disabled title="keine Rolle im Lager"'));
  assert.ok(html.includes('<p class="klein">1 leere Spule archiviert.</p>'));
  assert.strictEqual((html.match(/name="brutto"/g) || []).length, 1, 'ohne Tara kein Wiegen-Formular');
  assert.ok(html.includes('Leergewicht (Tara) fehlt bei <b>1</b> Rolle –'), 'einmal oben statt in jeder Zeile');
  assert.ok(!html.includes('Tara fehlt – kein Nachwiegen'));
  assert.ok(html.includes(' · RFID</div>'));

  // bis 2 fast leere Rollen einzeln, ab 3 in EINER Box
  const fastLeer = () => { const s = spulen.anlegen(db, { material: 'PLA', netto_g: 1000 }); db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, 0, -950, 'korrektur')").run(s); };
  fastLeer(); fastLeer();
  html = seiteFilament(ctx());
  assert.strictEqual((html.match(/<div class="warn">Rolle #\d+ \(PLA\) hat nur noch ca\. 50 g\.<\/div>/g) || []).length, 2);
  fastLeer();
  html = seiteFilament(ctx());
  assert.ok(html.includes('<b>3 Rollen fast leer</b> – neue Rollen bereitlegen:'));
  assert.strictEqual((html.match(/<li>Rolle #\d+ \(PLA\) hat nur noch ca\. 50 g\.<\/li>/g) || []).length, 3);
  assert.ok(!/NaN|undefined/.test(html));
});

test('Filament am Handy: beide Tabellen als Karten (Reichweite und Knöpfe ohne Wischen); Warnung nennt den Druckernamen', () => {
  const db = testDb();
  const spulen = require('../src/filament/spulen');
  const id = spulen.anlegen(db, { material: 'PETG', netto_g: 5000, drucker_id: 'e5m-1', slot: 'ext' });
  db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (?, 0, -4820, 'korrektur')").run(id);
  const html = seiteFilament({ db, manager: { liste: () => LISTE } });
  assert.strictEqual((html.match(/<table class="tabelle karten-handy">/g) || []).length, 2);
  for (const label of ['Rest gesamt', 'Rollen im Lager', 'Verbrauch/Tag', 'Reichweite', 'Rest', 'Drucker / Slot', 'Eingang']) {
    assert.ok(html.includes(`data-label="${label}"`), label);
  }
  assert.ok(html.includes('<td class="aktionen-zelle"><div class="aktionen">'));
  assert.ok(html.includes('hat nur noch ca. 180 g – steckt in Ender-5 Max. Neue Rolle bereitlegen.'), 'Name statt Kennung e5m-1');
});

test('Lager: volle gleiche Rollen in EINER Zeile, einsetzen nimmt die älteste; angebrochene, eingesetzte und andere Sorten einzeln', async () => {
  const { lagerGruppen, idBereiche } = require('../src/web/seiten/filament');
  assert.strictEqual(idBereiche([14, 10, 11, 12, 20, 21]), '#10–#12, #14, #20–#21');
  assert.strictEqual(idBereiche([7]), '#7');

  await mitSeite(async ({ db, get, senden }) => {
    await senden('/filament/spule', { ...EINGANG, anzahl: '6', tara_g: '' }); // #1 in p2s-1, #2–#6 im Lager
    await senden('/filament/spule', { ...EINGANG, anzahl: '1', platz: '', farbe: 'Weiß', tara_g: '' }); // #7 andere Farbe
    db.prepare("INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund) VALUES (3, 0, -500, 'korrektur')").run(); // #3 angebrochen

    const spulen = require('../src/filament/spulen');
    const gruppen = lagerGruppen(spulen.liste(db, { status: 'aktiv' }));
    assert.deepStrictEqual([...gruppen.keys()].sort(), [2, 4, 5, 6], 'nur volle Rollen gleicher Sorte, ab 2 Stück');

    let html = await get('/filament');
    assert.strictEqual((html.match(/<tr class="gruppe">/g) || []).length, 1);
    assert.ok(html.includes('<b>4×</b> PETG Muster Schwarz'));
    assert.ok(html.includes('je 5.000 g netto · #2, #4–#6'));
    assert.ok(html.includes('<b>20,00 kg</b><div class="klein">alle voll</div>'));
    assert.ok(html.includes('action="/filament/spule/2/zuordnen"') && html.includes('>#2 einsetzen</button>'));
    assert.ok(html.includes('Volle Lager-Rollen einzeln anzeigen (4)'), 'einzeln weiter erreichbar (z. B. für „leer")');
    assert.ok(html.includes('action="/filament/spule/6/leer"'));
    assert.ok(html.includes('<b>#3</b> PETG Muster Schwarz') && html.includes('<b>#7</b> PETG Muster Weiß'), 'angebrochen / andere Farbe einzeln');

    assert.strictEqual((await senden('/filament/spule/2/zuordnen', { platz: 'a1-1|ext', aus_lager: '1' })).m, 'Spule #2 steckt jetzt in A1 PrintFlow.');
    html = await get('/filament');
    assert.ok(html.includes('<b>3×</b> PETG Muster Schwarz') && html.includes('· #4–#6'));
    assert.ok(!/NaN|undefined/.test(html));
  });
});

test('Tara für eine ganze Sorte nachtragen: nur Rollen ohne Tara, vorhandene bleiben; Fehler verständlich', async () => {
  await mitSeite(async ({ db, get, senden }) => {
    await senden('/filament/spule', { ...EINGANG, anzahl: '3', platz: '', tara_g: '' }); // #1–#3 Muster 5 kg ohne Tara
    await senden('/filament/spule', { ...EINGANG, anzahl: '1', platz: '', tara_g: '900' }); // #4 hat schon Tara
    await senden('/filament/spule', { ...EINGANG, anzahl: '1', platz: '', marke: '', netto_g: '1000', tara_g: '' }); // #5 ohne Marke
    const html = await get('/filament');
    assert.ok(html.includes('Leergewicht (Tara) fehlt bei <b>4</b> Rollen'));
    assert.ok(html.includes('PETG Muster 5,00 kg (3 Rollen)</option>') && html.includes('PETG 1,00 kg (1 Rolle)</option>'));

    const tara = () => db.prepare('SELECT id, tara_g FROM spule ORDER BY id').all().map((s) => `#${s.id}:${s.tara_g}`);
    const Muster = JSON.stringify(['PETG', 'Muster', 5000]);
    assert.strictEqual((await senden('/filament/tara', { sorte: Muster, tara_g: '1150' })).m,
      'Leergewicht 1.150 g bei 3 Rollen eingetragen – Nachwiegen geht jetzt.');
    assert.deepStrictEqual(tara(), ['#1:1150', '#2:1150', '#3:1150', '#4:900', '#5:null']);
    assert.strictEqual((await senden('/filament/tara', { sorte: JSON.stringify(['PETG', null, 1000]), tara_g: '210' })).m,
      'Leergewicht 210 g bei 1 Rolle eingetragen – Nachwiegen geht jetzt.');
    assert.ok(!(await get('/filament')).includes('Leergewicht (Tara) fehlt'), 'Hinweis verschwindet');

    for (const [felder, fehler] of [
      [{ sorte: Muster, tara_g: '1000' }, 'Keine Rolle dieser Sorte ohne Leergewicht gefunden'],
      [{ sorte: Muster, tara_g: '0' }, 'Leergewicht wäre 0 g – bitte das Gewicht prüfen (erlaubt 50 bis 3.000 g).'],
      [{ sorte: Muster, tara_g: 'viel' }, 'Leergewicht (Tara) ungültig'],
      [{ sorte: '{kaputt', tara_g: '100' }, 'Bitte die Rollen-Sorte wählen'],
      [{ sorte: JSON.stringify(['PETG', 'Muster']), tara_g: '100' }, 'Bitte die Rollen-Sorte wählen'],
      [{ sorte: JSON.stringify([1, 'Muster', 5000]), tara_g: '100' }, 'Bitte die Rollen-Sorte wählen'],
    ]) {
      assert.strictEqual((await senden('/filament/tara', felder)).f, fehler, JSON.stringify(felder));
    }
    assert.deepStrictEqual(tara(), ['#1:1150', '#2:1150', '#3:1150', '#4:900', '#5:210'], 'Fehler ändern nichts');
  });
});
