const test = require('node:test');
const assert = require('node:assert');
const { berechnen, explodieren, besteDatei, kompatibel } = require('../src/plan/druckplan');
const { testDb, stillesLog } = require('./helfer/testDb');
const plan = require('../src/plan');
const { EventEmitter } = require('events');

// ---- kleine Testwelt ----
const TEILE = [
  { id: 1, name: 'Schiene', lager_sku: 'BSP-SCHIENE-1', material: 'PETG', db_stueck: 5, mindestbestand: 0 },
  { id: 2, name: 'Dose', material: 'PETG', db_stueck: 2, mindestbestand: 0 },
  { id: 3, name: 'Klemme 40', material: 'PETG', db_stueck: 15, mindestbestand: 0 },
  { id: 4, name: 'Clip', material: 'PETG', db_stueck: 0.5, mindestbestand: 0 },
];
const DATEIEN = [
  { id: 10, name: 'Schiene', platten: 1, minuten_platte: 540, gramm_platte: 300, material: 'PETG', modelle: '', teile: [{ teil_id: 1, stueck_platte: 1 }] },
  { id: 11, name: 'Dose', platten: 1, minuten_platte: 360, gramm_platte: 250, material: 'PETG', modelle: '', teile: [{ teil_id: 2, stueck_platte: 1 }] },
  { id: 12, name: 'Klemme 40', platten: 1, minuten_platte: 210, gramm_platte: 140, material: 'PETG', modelle: '', teile: [{ teil_id: 3, stueck_platte: 1 }] },
];
const STUECKLISTE = [
  { sku: 'BSP-SCHIENE-3', teil_id: 1, menge: 3 },
  { sku: 'BSP-SATZ-1P', teil_id: 1, menge: 1 },
  { sku: 'BSP-SATZ-1P', teil_id: 2, menge: 1 },
  { sku: 'BSP-KLEMME-40', teil_id: 3, menge: 1 },
];
const welt = (mehr = {}) => ({
  teile: TEILE, druckdateien: DATEIEN, stueckliste: STUECKLISTE, bestand: {}, auftraege: [], laufend: [], drucker: [], ...mehr,
});
const zeile = (erg, teilId) => erg.teile.find((t) => t.teil_id === teilId);

test('Stückliste: Set wird in Teile aufgelöst, Lager-SKU und unbekannte SKU', () => {
  const { jeTeil, unbekannt } = explodieren(
    [{ sku: 'BSP-SCHIENE-3', menge: 2 }, { sku: 'BSP-SATZ-1P', menge: 1 }, { sku: 'BSP-SCHIENE-1', menge: 4 }, { sku: 'GIBTS-NICHT', menge: 1 }],
    STUECKLISTE, TEILE,
  );
  assert.strictEqual(jeTeil.get(1), 6 + 1 + 4);
  assert.strictEqual(jeTeil.get(2), 1);
  assert.deepStrictEqual(unbekannt, [{ sku: 'GIBTS-NICHT', menge: 1 }]);

  const erg = berechnen(welt({ bedarf: [{ sku: 'BSP-SCHIENE-3', menge: 2 }], bestand: { 1: 1 } }));
  const z = zeile(erg, 1);
  assert.strictEqual(z.bedarf, 6);
  assert.strictEqual(z.rueckstand, 5);
  assert.strictEqual(erg.vorschlaege[0].platten, 5);
  assert.strictEqual(erg.vorschlaege[0].minuten, 2700);
  assert.strictEqual(erg.vorschlaege[0].gramm, 1500);
});

test('Keine Vorschläge, wenn Bestand reicht', () => {
  const erg = berechnen(welt({
    bedarf: [{ sku: 'BSP-SATZ-1P', menge: 2 }],
    bestand: { 1: 2, 2: 5 },
    teile: TEILE.map((t) => (t.id === 2 ? { ...t, mindestbestand: 3 } : t)),
  }));
  assert.deepStrictEqual(erg.vorschlaege, []);
  assert.strictEqual(zeile(erg, 2).fehl, 0);
});

test('In Arbeit: offene Aufträge und laufende Jobs ohne Doppelzählung', () => {
  const erg = berechnen(welt({
    bedarf: [{ sku: 'BSP-SCHIENE-1', menge: 5 }],
    auftraege: [
      { id: 1, druckdatei_id: 10, platten: 2, status: 'geplant' },
      { id: 2, druckdatei_id: 10, platten: 1, status: 'gestartet', drucker_id: 'p2s-1' },
      { id: 3, druckdatei_id: 10, platten: 9, status: 'verworfen' },
    ],
    laufend: [
      { drucker_id: 'p2s-1', druckdatei_id: 10 }, // gehört zu Auftrag 2
      { drucker_id: 'p2s-2', druckdatei_id: 10 }, // ohne Auftrag → zählt
    ],
  }));
  const z = zeile(erg, 1);
  assert.strictEqual(z.inArbeit, 4);
  assert.strictEqual(z.fehl, 1);
  assert.strictEqual(erg.vorschlaege[0].platten, 1);
});

test('Mehrteil-Platte zählt für alle Teile (keine Doppelplanung)', () => {
  const dateien = [
    ...DATEIEN.filter((d) => d.id !== 11),
    { id: 20, name: 'Tray+Dose Kombi', platten: 1, minuten_platte: 840, gramm_platte: 550, material: 'PETG',
      teile: [{ teil_id: 1, stueck_platte: 1 }, { teil_id: 2, stueck_platte: 2 }] },
  ];
  // Dose gibt es nur auf der Kombi-Platte
  const erg = berechnen(welt({ druckdateien: dateien, bedarf: [{ sku: 'BSP-SATZ-1P', menge: 0 }], teile: TEILE.map((t) => (t.id === 2 ? { ...t, mindestbestand: 4 } : t)) }));
  assert.strictEqual(erg.vorschlaege.length, 1);
  const v = erg.vorschlaege[0];
  assert.strictEqual(v.druckdatei_id, 20);
  assert.strictEqual(v.platten, 2);
  assert.deepStrictEqual(v.deckt.map((d) => [d.teil_id, d.stueck]), [[1, 2], [2, 4]]);

  // Beide Teile fehlen, beide nur über die Kombi: Schiene (Rückstand 3) plant die Kombi 3×,
  // damit sind 6 Dosen gedeckt → Dose (Rückstand 2) wird nicht extra geplant
  const nurKombi = dateien.filter((d) => d.id === 20 || d.id === 12);
  const erg2 = berechnen(welt({
    druckdateien: nurKombi,
    bedarf: [{ sku: 'BSP-SCHIENE-1', menge: 1 }, { sku: 'BSP-SATZ-1P', menge: 2 }],
  }));
  assert.deepStrictEqual(erg2.vorschlaege.map((x) => [x.teil_id, x.druckdatei_id, x.platten]), [[1, 20, 3]]);
  assert.strictEqual(zeile(erg2, 2).rueckstand, 2);

  // Mit eigener Schiene-Datei (0,1 Stück/h schlägt Kombi 0,067/h): Tray über eigene Datei,
  // Dose über 1 Kombi-Platte (die nebenbei 1 Tray liefert)
  const erg3 = berechnen(welt({
    druckdateien: dateien,
    bedarf: [{ sku: 'BSP-SCHIENE-1', menge: 1 }, { sku: 'BSP-SATZ-1P', menge: 2 }],
  }));
  assert.deepStrictEqual(erg3.vorschlaege.map((x) => [x.teil_id, x.druckdatei_id, x.platten]), [[1, 10, 3], [2, 20, 1]]);
});

test('Stufen: Rückstand vor Mindestbestand vor Auffüllen – Rückstand schlägt höheren DB/h', () => {
  const teile = [
    { id: 1, name: 'Schiene', material: 'PETG', db_stueck: 6, mindestbestand: 0 },       // Rückstand, DB/h 0,6
    { id: 3, name: 'Klemme 40', material: 'PETG', db_stueck: 15, mindestbestand: 10 }, // Auffüllen, DB/h 4
    { id: 2, name: 'Dose', material: 'PETG', db_stueck: 2, mindestbestand: 10 },            // unter Mindestbestand
  ];
  const erg = berechnen(welt({
    teile,
    stueckliste: [{ sku: 'T', teil_id: 1, menge: 1 }, { sku: 'L', teil_id: 3, menge: 1 }],
    bedarf: [{ sku: 'T', menge: 2 }, { sku: 'L', menge: 5 }],
    bestand: { 1: 0, 2: 4, 3: 12 },
  }));
  assert.deepStrictEqual(erg.vorschlaege.map((v) => [v.teil_id, v.stufe]), [[1, 1], [2, 2], [3, 3]]);
  assert.strictEqual(erg.vorschlaege[2].fehl, 3); // 5 + 10 − 12
  assert.ok(erg.vorschlaege[2].dbStunde > erg.vorschlaege[0].dbStunde);

  // innerhalb Stufe 1: größerer Rückstand zuerst
  const erg2 = berechnen(welt({
    bedarf: [{ sku: 'BSP-SCHIENE-1', menge: 2 }, { sku: 'BSP-KLEMME-40', menge: 7 }],
  }));
  assert.deepStrictEqual(erg2.vorschlaege.map((v) => v.teil_id), [3, 1]);

  // innerhalb Stufe 3: höherer DB/h schlägt größere Fehlmenge
  const erg3 = berechnen(welt({
    teile: TEILE.map((t) => ({ ...t, mindestbestand: t.id === 1 ? 5 : t.id === 3 ? 1 : 0 })),
    bedarf: [{ sku: 'BSP-SCHIENE-1', menge: 5 }, { sku: 'BSP-KLEMME-40', menge: 1 }],
    bestand: { 1: 6, 3: 1 },
  }));
  assert.deepStrictEqual(erg3.vorschlaege.map((v) => [v.teil_id, v.stufe, v.fehl]), [[3, 3, 1], [1, 3, 4]]);
});

test('PrintFlow-Datei: Platten je Auftrag gedeckelt, nur auf PrintFlow-Druckern', () => {
  const dateien = [
    { id: 30, name: 'Nieten PrintFlow', platten: 11, minuten_platte: 60, gramm_platte: 40, material: 'PETG', modelle: '', teile: [{ teil_id: 4, stueck_platte: 10 }] },
  ];
  const drucker = [
    { drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', printflow: 0 }, zustand: { status: 'bereit', online: true, slots: [{ slot: 'A1', material: 'PETG' }] } },
    { drucker: { id: 'a1-1', name: 'A1 PrintFlow', modell: 'A1', printflow: 1 }, zustand: { status: 'bereit', online: true, slots: [{ slot: 'ext', material: 'PETG' }] } },
  ];
  const erg = berechnen(welt({
    druckdateien: dateien, drucker,
    stueckliste: [{ sku: 'CLIP', teil_id: 4, menge: 1 }],
    bedarf: [{ sku: 'CLIP', menge: 300 }],
    filamentRest: { PETG: 5000 },
  }));
  assert.strictEqual(erg.vorschlaege[0].platten, 11, 'gedeckelt auf 11 statt 30');
  const p2s = erg.freieDrucker.find((f) => f.drucker_id === 'p2s-1');
  const a1 = erg.freieDrucker.find((f) => f.drucker_id === 'a1-1');
  assert.strictEqual(p2s.vorschlag, null);
  assert.strictEqual(a1.vorschlag.druckdatei_id, 30);
  assert.strictEqual(a1.vorschlag.platten, 11);
  assert.strictEqual(a1.warnung, null);
});

test('Freie Drucker: Modell- und Materialfilter, Filamentwarnung, geplante Aufträge zuerst', () => {
  const dateien = [
    ...DATEIEN,
    { id: 40, name: 'Platte 40x40', platten: 1, minuten_platte: 1200, gramm_platte: 900, material: 'PETG', modelle: 'ENDER5MAX, A2L', teile: [{ teil_id: 5, stueck_platte: 1 }] },
  ];
  const teile = [...TEILE, { id: 5, name: 'Platte 40x40', material: 'PETG', db_stueck: 10, mindestbestand: 0 }];
  const drucker = [
    { drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S' }, zustand: { status: 'bereit', online: true, slots: [{ slot: 'A1', material: 'PLA' }] } },
    { drucker: { id: 'p2s-2', name: 'P2S-2', modell: 'P2S' }, zustand: { status: 'bereit', online: true, slots: [{ slot: 'A1', material: 'PLA' }, { slot: 'A2', material: 'PETG' }] } },
    { drucker: { id: 'a2l-1', name: 'A2L', modell: 'A2L' }, zustand: { status: 'bereit', online: true, slots: [{ slot: 'A1', material: 'PETG' }] } },
    { drucker: { id: 'p2s-3', name: 'P2S-3', modell: 'P2S' }, zustand: { status: 'druckt', online: true, slots: [{ slot: 'A1', material: 'PETG' }] } },
  ];
  const erg = berechnen(welt({
    druckdateien: dateien, teile, drucker,
    stueckliste: [...STUECKLISTE, { sku: 'GROSS', teil_id: 5, menge: 1 }],
    bedarf: [{ sku: 'GROSS', menge: 5 }, { sku: 'BSP-KLEMME-40', menge: 1 }],
    filamentRest: { PETG: 800 },
  }));
  assert.deepStrictEqual(erg.freieDrucker.map((f) => f.drucker_id), ['p2s-1', 'p2s-2', 'a2l-1']);
  const [p1, p2, a2l] = erg.freieDrucker;
  assert.strictEqual(p1.vorschlag, null, 'nur PLA geladen');
  assert.strictEqual(p2.vorschlag.teil_id, 3, 'Platte 40x40 passt nicht auf P2S → Klemme');
  assert.strictEqual(a2l.vorschlag.teil_id, 5);
  assert.match(a2l.warnung, /800 g PETG/);
  assert.strictEqual(p2.warnung, null);

  // Modellfilter für die Tabelle
  const nurP2s = berechnen(welt({ druckdateien: dateien, teile, stueckliste: [{ sku: 'GROSS', teil_id: 5, menge: 1 }], bedarf: [{ sku: 'GROSS', menge: 1 }] }), { modell: 'P2S' });
  assert.strictEqual(nurP2s.vorschlaege.length, 0);
  assert.strictEqual(nurP2s.ohneDatei[0].teil_id, 5);

  // Übernommener (geplanter) Auftrag geht an den ersten passenden freien Drucker
  const erg3 = berechnen(welt({
    drucker: [drucker[1]],
    auftraege: [{ id: 7, druckdatei_id: 11, platten: 3, status: 'geplant', erstellt: 1 }],
    bedarf: [{ sku: 'BSP-KLEMME-40', menge: 1 }],
  }));
  assert.strictEqual(erg3.freieDrucker[0].vorschlag.art, 'auftrag');
  assert.strictEqual(erg3.freieDrucker[0].vorschlag.auftrag_id, 7);
  assert.strictEqual(erg3.freieDrucker[0].vorschlag.platten, 1);
});

test('besteDatei wählt die meisten Stück je Stunde, kompatibel prüft Modelle', () => {
  const dateien = [
    { id: 1, name: 'a', minuten_platte: 60, teile: [{ teil_id: 9, stueck_platte: 2 }] },
    { id: 2, name: 'b', minuten_platte: 60, teile: [{ teil_id: 9, stueck_platte: 5 }], modelle: 'A1' },
    { id: 3, name: 'c', minuten_platte: 30, teile: [{ teil_id: 9, stueck_platte: 2 }], aktiv: 0 },
  ];
  assert.strictEqual(besteDatei(dateien, 9).id, 2);
  assert.strictEqual(besteDatei(dateien, 9, { modell: 'P2S' }).id, 1);
  assert.ok(kompatibel({ modelle: ' p2s , a1 ' }, { modell: 'A1' }));
  assert.ok(!kompatibel({ material: 'PETG' }, { materialien: new Set(['PLA']) }));
  assert.ok(kompatibel({ material: 'PETG' }, { materialien: null }));
});

// ---- Dienst mit echter DB: Aufträge anlegen, starten, abschließen ----
test('Plan-Dienst: Auftrag übernehmen, gestartet an Drucker (Teilung), Job schließt Auftrag', () => {
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name, material, db_stueck) VALUES (1, 'Schiene', 'PETG', 6)").run();
  db.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte, material) VALUES (10, 'Schiene', '', 1, 540, 300, 'PETG')").run();
  db.prepare('INSERT INTO druckdatei_teil VALUES (10, 1, 1)').run();
  db.prepare("INSERT INTO artikel (sku) VALUES ('BSP-SCHIENE-3')").run();
  db.prepare("INSERT INTO artikel_teil VALUES ('BSP-SCHIENE-3', 1, 3)").run();
  db.prepare("INSERT INTO bedarf_manuell VALUES ('BSP-SCHIENE-3', 1, 0)").run();
  const jobs = new EventEmitter();
  const manager = { liste: () => [] };
  const p = plan.erstellen({ db, manager, log: stillesLog, dienste: { jobs } });

  let erg = p.berechnen();
  assert.strictEqual(erg.vorschlaege[0].platten, 3);
  const id = p.auftragAnlegen(10, 3);
  erg = p.berechnen();
  assert.strictEqual(erg.vorschlaege.length, 0, 'übernommen = in Arbeit');

  const start = p.gestartetAn(id, 'p2s-1');
  assert.notStrictEqual(start.id, id, 'Auftrag wurde geteilt');
  const offen = p.auftraegeOffen();
  assert.deepStrictEqual(offen.map((a) => [a.status, a.platten]).sort(), [['geplant', 2], ['gestartet', 1]]);

  // Job fertig → Auftrag fertig
  db.prepare("INSERT INTO job (id, drucker_id, fingerabdruck, ergebnis, ende, druckdatei_id) VALUES (5, 'p2s-1', 'x', 'fertig', ?, 10)").run(Date.now() + 1000);
  jobs.emit('abgeschlossen', db.prepare('SELECT * FROM job WHERE id = 5').get());
  assert.strictEqual(db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(start.id).status, 'fertig');
  jobs.emit('wiedergeoeffnet', { id: 5 });
  assert.strictEqual(db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(start.id).status, 'gestartet');

  // Fehlschlag → zurück in die Planung
  jobs.emit('abgeschlossen', { id: 5, drucker_id: 'p2s-1', ergebnis: 'fehlgeschlagen', druckdatei_id: 10, ende: Date.now() + 2000 });
  const a = db.prepare('SELECT * FROM druckauftrag WHERE id = ?').get(start.id);
  assert.strictEqual(a.status, 'geplant');
  assert.strictEqual(a.drucker_id, null);

  // verwerfen
  p.verwerfen(id);
  assert.strictEqual(db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(id).status, 'verworfen');
  assert.throws(() => p.verwerfen(id), /schon abgeschlossen/);

  // Sofort starten; ein weiterer Start auf demselben Drucker schließt den vorherigen
  const s1 = p.sofortStarten(10, 1, 'a1-1');
  const s2 = p.sofortStarten(10, 1, 'a1-1');
  assert.strictEqual(s2.vorherigeFertig, 1);
  assert.strictEqual(db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(s1.id).status, 'fertig');
  // … außer er hängt an einem noch laufenden Job (den pflegt der Jobs-Dienst)
  db.prepare("INSERT INTO job (id, drucker_id, fingerabdruck, ergebnis, druckdatei_id) VALUES (6, 'a1-1', 'y', 'laeuft', 10)").run();
  db.prepare('UPDATE druckauftrag SET job_id = 6 WHERE id = ?').run(s2.id);
  // dieselbe Datei läuft dort schon als Auftrag → abgelehnt, nichts angelegt (sonst zählte ein Druck doppelt)
  const anzahl = () => db.prepare('SELECT COUNT(*) AS n FROM druckauftrag').get().n;
  const vorher = anzahl();
  assert.throws(() => p.sofortStarten(10, 1, 'a1-1'), new RegExp(`A1 PrintFlow druckt diese Datei schon als Auftrag #${s2.id}`));
  assert.strictEqual(anzahl(), vorher);
  // andere Datei: gilt für den nächsten Druck, der laufende Auftrag bleibt
  db.prepare("INSERT INTO druckdatei (id, name, muster, platten, material) VALUES (11, 'Deckel', '', 1, 'PETG')").run();
  assert.strictEqual(p.sofortStarten(11, 1, 'a1-1').vorherigeFertig, 0);
  assert.strictEqual(db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(s2.id).status, 'gestartet');

  // Vom Jobs-Dienst verknüpfter Job (auftrag_id gesetzt): hier keine Wirkung auf andere Aufträge
  const s3 = p.sofortStarten(10, 1, 'e5m-1');
  jobs.emit('abgeschlossen', { id: 7, drucker_id: 'e5m-1', auftrag_id: 999, ergebnis: 'fertig', druckdatei_id: 10, ende: Date.now() + 5000 });
  assert.strictEqual(db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(s3.id).status, 'gestartet');
  // Ergebnis unbekannt: verknüpft, bleibt offen; spätere Korrektur „fertig" schließt ihn
  db.prepare("INSERT INTO job (id, drucker_id, fingerabdruck, ergebnis) VALUES (8, 'e5m-1', 'z', 'unbekannt')").run();
  jobs.emit('abgeschlossen', { id: 8, drucker_id: 'e5m-1', ergebnis: 'unbekannt', druckdatei_id: 10, ende: Date.now() + 5000 });
  assert.deepStrictEqual(db.prepare('SELECT status, job_id FROM druckauftrag WHERE id = ?').get(s3.id), { status: 'gestartet', job_id: 8 });
  jobs.emit('abgeschlossen', { id: 8, drucker_id: 'e5m-1', ergebnis: 'fertig', druckdatei_id: 10, ende: Date.now() + 5000 });
  assert.strictEqual(db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(s3.id).status, 'fertig');
  p.stop();
  assert.strictEqual(jobs.listenerCount('abgeschlossen'), 0);
});

test('Plan-Dienst: unbekannte Bedarfsquelle (alter Wert) rechnet mit dem Bedarf von Hand und ruft nichts auf', () => {
  const db = testDb();
  db.prepare("UPDATE einstellung SET wert = 'alt' WHERE schluessel = 'bedarfsquelle'").run();
  db.prepare("INSERT INTO bedarf_manuell VALUES ('X', 5, 0)").run();
  const p = plan.erstellen({ db, manager: null, log: stillesLog, dienste: {} });
  const erg = p.berechnen();
  assert.deepStrictEqual(erg.bedarf.map((b) => [b.sku, b.menge]), [['X', 5]]);
});

test('Eben gestarteter Drucker bekommt keinen neuen Vorschlag, solange er noch „bereit" meldet', () => {
  const drucker = [{ drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S' }, zustand: { status: 'bereit', online: true, slots: [{ slot: 'A1', material: 'PETG' }] } }];
  const daten = welt({
    drucker,
    bedarf: [{ sku: 'BSP-KLEMME-40', menge: 3 }],
    auftraege: [{ id: 9, druckdatei_id: 12, platten: 1, status: 'gestartet', drucker_id: 'p2s-1', gestartet: 1000 }],
  });
  const eben = berechnen({ ...daten, jetzt: 1000 + 5 * 60000 });
  assert.strictEqual(eben.freieDrucker[0].vorschlag, null);
  assert.strictEqual(eben.freieDrucker[0].belegt, true);
  assert.match(eben.freieDrucker[0].hinweis, /#9/);
  const spaeter = berechnen({ ...daten, jetzt: 1000 + 60 * 60000 });
  assert.strictEqual(spaeter.freieDrucker[0].vorschlag.teil_id, 3);
});

test('Druckplan-Seite escapt Namen aus Katalog, Bedarf und Druckern', () => {
  const { seiteDruckplan } = require('../src/web/seiten/druckplan');
  const db = testDb();
  const boese = '<script>alert(1)</script>';
  db.prepare('INSERT INTO teil (id, name, material, db_stueck) VALUES (1, ?, ?, 5)').run(boese, 'PETG');
  db.prepare("INSERT INTO druckdatei (id, name, muster, minuten_platte, gramm_platte, material) VALUES (10, ?, '', 60, 50, 'PETG')").run(boese);
  db.prepare('INSERT INTO druckdatei_teil VALUES (10, 1, 1)').run();
  db.prepare('INSERT INTO artikel (sku, titel) VALUES (?, ?)').run('"><img src=x>', boese);
  db.prepare('INSERT INTO artikel_teil VALUES (?, 1, 1)').run('"><img src=x>');
  db.prepare('INSERT INTO bedarf_manuell VALUES (?, 2, 0)').run('"><img src=x>');
  const manager = { liste: () => [{ drucker: { id: 'p2s-1', name: boese, modell: 'P2S' }, zustand: { status: 'bereit', online: true, slots: [{ slot: 'A1', material: 'PETG' }] } }] };
  const html = seiteDruckplan({ db, manager, log: stillesLog, dienste: {}, config: {} }, { meldung: boese, modell: boese });
  assert.ok(!html.includes('<script>alert'), 'kein Skript');
  assert.ok(!html.includes('<img src=x>'), 'kein Bild');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('gestartet an &lt;script&gt;'));
});

test('Druckplan leer: Anleitung zeigt, was fehlt – mit Mindestbestand nur „keine Fehlmengen"', () => {
  const { seiteDruckplan } = require('../src/web/seiten/druckplan');
  const db = testDb();
  db.prepare("INSERT INTO teil (id, name, material) VALUES (1, 'Schiene', 'PETG')").run();
  const manager = { liste: () => [] };
  const ctx = () => ({ db, manager, log: stillesLog, dienste: {}, config: {} });
  const leer = seiteDruckplan(ctx(), {});
  assert.ok(leer.includes('So schlägt der Druckplan etwas vor'));
  assert.ok(leer.includes('✗ <b>Mindestbestand je Teil</b>') && leer.includes('href="/katalog#teile"'));
  assert.ok(leer.includes('✗ <b>Artikel (SKU) mit Stückliste</b>') && leer.includes('✗ <b>Bedarf je SKU</b>'));
  // Mindestbestand gesetzt und durch Bestand gedeckt → es fehlt nichts, nur nichts zu tun
  db.prepare('UPDATE teil SET mindestbestand = 2 WHERE id = 1').run();
  db.prepare("INSERT INTO lagerbuchung (teil_id, zeit, menge, grund) VALUES (1, 0, 5, 'inventur')").run();
  const gedeckt = seiteDruckplan(ctx(), {});
  assert.ok(!gedeckt.includes('So schlägt der Druckplan etwas vor'));
  assert.ok(gedeckt.includes('Keine Fehlmengen'));
});

// ---- A8: Material aus der eingesetzten Rolle (DB) statt aus der Druckermeldung ----
test('A8: Material der Rolle (DB) vor Druckermeldung vor PETG-Vorgabe', () => {
  const { materialienFuer } = require('../src/plan/druckplan');
  const a1Pla = { status: 'bereit', online: true, slots: [{ slot: 'ext', material: 'PLA' }] };
  const p2sLeer = { status: 'bereit', online: true, slots: [{ slot: 'ext', material: null }] };
  assert.deepStrictEqual(materialienFuer('a1-1', a1Pla, { 'a1-1': ['PETG'] }), { materialien: new Set(['PETG']), quelle: 'rolle' });
  assert.deepStrictEqual(materialienFuer('a1-1', a1Pla, {}), { materialien: new Set(['PLA']), quelle: 'drucker' });
  assert.deepStrictEqual(materialienFuer('p2s-1', p2sLeer, {}), { materialien: new Set(['PETG']), quelle: 'vorgabe' });
  assert.deepStrictEqual(materialienFuer('p2s-1', p2sLeer, { 'p2s-1': 'petg ' }).materialien, new Set(['PETG']));

  const drucker = [
    { drucker: { id: 'a1-1', name: 'A1', modell: 'A1', printflow: 0 }, zustand: a1Pla },
    { drucker: { id: 'p2s-1', name: 'P2S-1', modell: 'P2S' }, zustand: p2sLeer },
  ];
  const daten = welt({ drucker, bedarf: [{ sku: 'BSP-KLEMME-40', menge: 5 }] });
  // ohne Rollen in der DB: A1 meldet PLA → kein PETG-Vorschlag; P2S meldet nichts → PETG angenommen
  const ohne = berechnen(daten);
  assert.strictEqual(ohne.freieDrucker[0].vorschlag, null);
  assert.strictEqual(ohne.freieDrucker[0].materialQuelle, 'drucker');
  assert.strictEqual(ohne.freieDrucker[1].vorschlag.material, 'PETG');
  assert.strictEqual(ohne.freieDrucker[1].hinweis, 'Keine Rolle zugeordnet – PETG angenommen.');
  // mit PETG-Rolle am A1 → PETG-Vorschlag trotz „PLA"-Meldung
  const mit = berechnen({ ...daten, spulenMaterial: { 'a1-1': ['PETG'], 'p2s-1': ['PETG'] } });
  assert.strictEqual(mit.freieDrucker[0].vorschlag.material, 'PETG');
  assert.deepStrictEqual(mit.freieDrucker[0].materialien, ['PETG']);
  assert.strictEqual(mit.freieDrucker[0].materialQuelle, 'rolle');
  assert.strictEqual(mit.freieDrucker[1].hinweis, null);
});

test('A8: Plan-Dienst liest das Material der eingesetzten Rollen aus der DB', () => {
  const { spulenMaterialLaden } = require('../src/plan');
  const db = testDb();
  const spule = db.prepare('INSERT INTO spule (material, netto_g, drucker_id, slot, status) VALUES (?, 5000, ?, ?, ?)');
  spule.run('petg', 'a1-1', 'ext', 'aktiv');
  spule.run('PLA', 'p2s-1', 'ext', 'leer');   // leer → zählt nicht
  spule.run('PETG', null, null, 'aktiv');     // im Lager → zählt nicht
  assert.deepStrictEqual(spulenMaterialLaden(db), { 'a1-1': ['PETG'] });
  db.prepare("INSERT INTO teil (id, name, material, db_stueck) VALUES (1, 'Schiene', 'PETG', 6)").run();
  db.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte, material) VALUES (10, 'Schiene', '', 1, 540, 300, 'PETG')").run();
  db.prepare('INSERT INTO druckdatei_teil VALUES (10, 1, 1)').run();
  db.prepare("INSERT INTO artikel (sku) VALUES ('BSP-SCHIENE-3')").run();
  db.prepare("INSERT INTO artikel_teil VALUES ('BSP-SCHIENE-3', 1, 3)").run();
  db.prepare("INSERT INTO bedarf_manuell VALUES ('BSP-SCHIENE-3', 1, 0)").run();
  const manager = { liste: () => [{ drucker: { id: 'a1-1', name: 'A1', modell: 'A1' }, zustand: { status: 'bereit', online: true, slots: [{ slot: 'ext', material: 'PLA' }] } }] };
  const p = plan.erstellen({ db, manager, log: stillesLog, dienste: {} });
  const erg = p.berechnen();
  assert.strictEqual(erg.freieDrucker[0].vorschlag.druckdatei_id, 10, 'PETG-Vorschlag, obwohl die A1 „PLA" meldet');
});
