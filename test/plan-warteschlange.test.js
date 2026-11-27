// Warteschlange (W1): Reihenfolge, Ziel-Drucker, „Als Nächstes" je Drucker, Verknüpfen beim Druckstart,
// Fehlschlag zurück an die Spitze, Backup-Vorschlag aus dem letzten Plan
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const Database = require('better-sqlite3');
const { testDb, stillesLog } = require('./helfer/testDb');
const { umgebung, zustand, MINUTE } = require('./helfer/jobsHelfer');
const { migrieren } = require('../src/db');
const plan = require('../src/plan');
const warteschlange = require('../src/plan/warteschlange');
const druckplan = require('../src/plan/druckplan');

const JETZT = Date.UTC(2026, 9, 29, 8, 0);

function katalog(db) {
  db.prepare("INSERT INTO teil (id, name, material, db_stueck, mindestbestand) VALUES (1, 'Teil A', 'PETG', 5, 0), (2, 'Teil B', 'PETG', 3, 4)").run();
  db.prepare(`INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte, material, modelle) VALUES
    (10, 'Datei A', '', 1, 300, 200, 'PETG', 'P2S'),
    (11, 'Datei B', '', 1, 120, 80, 'PETG', ''),
    (12, 'Datei C (PLA)', '', 1, 60, 40, 'PLA', ''),
    (13, 'Datei Serie', '', 3, 400, 300, 'PETG', 'A1')`).run();
  db.prepare('INSERT INTO druckdatei_teil VALUES (10, 1, 1), (11, 2, 2), (12, 2, 1), (13, 1, 2)').run();
}

const eintrag = (db, id, status = 'bereit') => ({
  drucker: db.prepare('SELECT * FROM drucker WHERE id = ?').get(id),
  zustand: { online: true, status, slots: [] },
});

function dienst(db, liste = [], uhr = () => JETZT) {
  const jobs = new EventEmitter();
  const manager = { liste: () => liste, drucker: new Map(liste.map((e) => [e.drucker.id, e.drucker])) };
  const p = plan.erstellen({ db, manager, dienste: { jobs }, log: stillesLog, uhr });
  return { p, jobs, manager };
}

const reihe = (db) => warteschlange.liste(db).map((a) => `${a.druckdatei}×${a.platten}`);

test('Warteschlange: hinten anstellen, verschieben (hoch, runter, an die Spitze), Ziel-Drucker', () => {
  const db = testDb();
  katalog(db);
  const { p } = dienst(db);
  const a = p.auftragAnlegen(10, 2);
  const b = p.auftragAnlegen(11, 1);
  const c = p.auftragAnlegen(12, 3, { druckerZiel: 'p2s-1' });
  assert.deepStrictEqual(reihe(db), ['Datei A×2', 'Datei B×1', 'Datei C (PLA)×3']);
  assert.ok(p.verschieben(c, 'hoch'));
  assert.deepStrictEqual(reihe(db), ['Datei A×2', 'Datei C (PLA)×3', 'Datei B×1']);
  assert.ok(p.verschieben(b, 'oben'));
  assert.deepStrictEqual(reihe(db), ['Datei B×1', 'Datei A×2', 'Datei C (PLA)×3']);
  assert.strictEqual(p.verschieben(b, 'hoch'), false, 'schon ganz oben');
  assert.ok(p.verschieben(a, 'runter'));
  assert.deepStrictEqual(reihe(db), ['Datei B×1', 'Datei C (PLA)×3', 'Datei A×2']);
  assert.throws(() => p.verschieben(a, 'quer'), /Richtung/);
  assert.strictEqual(warteschlange.liste(db).find((x) => x.id === c).ziel_name, 'P2S-1');
  assert.throws(() => p.zielSetzen(a, 'gibt-es-nicht'), /Drucker nicht gefunden/);
  p.zielSetzen(c, null);
  assert.strictEqual(warteschlange.liste(db).find((x) => x.id === c).drucker_ziel, null);
  assert.throws(() => p.auftragAnlegen(10, 1, { druckerZiel: 'x' }), /Drucker nicht gefunden/);
});

test('Als Nächstes: Modell, PrintFlow, Material der Rolle und Ziel-Drucker entscheiden – in Reihenfolge', () => {
  const db = testDb();
  katalog(db);
  const { p } = dienst(db);
  const p2s = db.prepare("SELECT * FROM drucker WHERE id = 'p2s-1'").get();
  const a1 = db.prepare("SELECT * FROM drucker WHERE id = 'a1-1'").get();
  assert.strictEqual(warteschlange.naechsterFuer(db, p2s), null, 'leere Warteschlange');
  const pla = p.auftragAnlegen(12, 1); // PLA – an keinem Drucker eine PLA-Rolle (Vorgabe PETG)
  const serie = p.auftragAnlegen(13, 5); // nur A1, PrintFlow-Datei mit 3 Platten je Lauf
  const b = p.auftragAnlegen(11, 2, { druckerZiel: 'a1-1' });
  const a = p.auftragAnlegen(10, 1);
  // P2S: PLA passt nicht zum Material, Serie nicht zum Modell, B ist für den A1 → A
  assert.deepStrictEqual(warteschlange.naechsterFuer(db, p2s),
    { auftrag_id: a, druckdatei_id: 10, druckdatei: 'Datei A', teil: 'Teil A', platten: 1, rest: 1, material: 'PETG', ziel: null });
  // A1 (PrintFlow): die Serie mit 3 Platten je Lauf
  const naechsterA1 = warteschlange.naechsterFuer(db, a1);
  assert.deepStrictEqual([naechsterA1.auftrag_id, naechsterA1.platten, naechsterA1.rest], [serie, 3, 5]);
  // PLA-Rolle im P2S → jetzt ist der PLA-Auftrag dran (er steht vorn)
  db.prepare("INSERT INTO spule (material, netto_g, drucker_id, slot, status) VALUES ('PLA', 1000, 'p2s-1', 'ext', 'aktiv')").run();
  assert.strictEqual(warteschlange.naechsterFuer(db, p2s).auftrag_id, pla);
  // Ziel-Drucker: B nur für den A1
  p.verschieben(b, 'oben');
  assert.strictEqual(warteschlange.naechsterFuer(db, a1).auftrag_id, b);
  assert.strictEqual(warteschlange.naechsterFuer(db, p2s).auftrag_id, pla);
});

test('Druckplan: freie Drucker nehmen die Warteschlange in ihrer Reihenfolge, Ziel-Drucker gilt', () => {
  const db = testDb();
  katalog(db);
  const liste = [eintrag(db, 'p2s-1'), eintrag(db, 'e5m-1')];
  const { p } = dienst(db, liste);
  const erst = p.auftragAnlegen(11, 1);
  const zweit = p.auftragAnlegen(11, 1, { druckerZiel: 'e5m-1' });
  p.verschieben(zweit, 'oben');
  const frei = Object.fromEntries(p.berechnen().freieDrucker.map((f) => [f.drucker_id, f.vorschlag && f.vorschlag.auftrag_id]));
  assert.deepStrictEqual(frei, { 'p2s-1': erst, 'e5m-1': zweit }, 'das Ziel für e5m-1 überspringt der P2S');
  // ohne reihenfolge (ältere Zeilen) gilt erstellt
  assert.ok(druckplan.reihenfolgeVergleich({ id: 2, erstellt: 1, reihenfolge: null }, { id: 1, erstellt: 2, reihenfolge: 7 }) > 0);
});

test('Druckstart erkannt: der erste passende Auftrag dieser Druckdatei läuft und ist verknüpft (Platten heruntergezählt)', () => {
  const db = testDb();
  katalog(db);
  const liste = [eintrag(db, 'p2s-1'), eintrag(db, 'a1-1')];
  const { p, jobs } = dienst(db, liste);
  const a = p.auftragAnlegen(11, 3);
  const job = (drucker, druckdateiId, extra = {}) => {
    const id = Number(db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ergebnis, druckdatei_id)
      VALUES (?, ?, 'x.3mf', ?, 'laeuft', ?)`).run(drucker, `fp-${Math.random()}`, JETZT, druckdateiId).lastInsertRowid);
    return { ...db.prepare('SELECT * FROM job WHERE id = ?').get(id), ...extra };
  };
  const j1 = job('p2s-1', 11);
  jobs.emit('geoeffnet', j1);
  const gestartet = db.prepare("SELECT * FROM druckauftrag WHERE status = 'gestartet'").get();
  assert.deepStrictEqual([gestartet.drucker_id, gestartet.job_id, gestartet.platten, gestartet.gestartet], ['p2s-1', j1.id, 1, JETZT]);
  assert.strictEqual(db.prepare('SELECT auftrag_id FROM job WHERE id = ?').get(j1.id).auftrag_id, gestartet.id);
  assert.strictEqual(db.prepare('SELECT platten FROM druckauftrag WHERE id = ?').get(a).platten, 2, 'Rest bleibt in der Warteschlange');
  // ohne passenden Auftrag, schon verknüpft, ohne Druckdatei, schon beendet → nichts
  const j2 = job('a1-1', 10);
  assert.strictEqual(p.jobGeoeffnet(j2), null, 'Datei A gibt es nur für den P2S und nicht in der Warteschlange');
  db.prepare('UPDATE job SET druckdatei_id = 11 WHERE id = ?').run(j2.id);
  assert.strictEqual(p.jobGeoeffnet({ ...j2, auftrag_id: 99 }), null);
  db.prepare('UPDATE job SET druckdatei_id = NULL WHERE id = ?').run(j2.id);
  assert.strictEqual(p.jobGeoeffnet(j2), null, 'ohne Druckdatei');
  db.prepare("UPDATE job SET druckdatei_id = 11, ergebnis = 'fertig', ende = ? WHERE id = ?").run(JETZT + 60000, j2.id);
  assert.strictEqual(p.jobGeoeffnet(j2), null, 'schon beendet');
  assert.strictEqual(p.jobDatei(j2), null);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM druckauftrag WHERE status = 'gestartet'").get().n, 1);
  // später angelegt als der Druckstart: meint den nächsten Druck
  db.prepare("UPDATE job SET ergebnis = 'laeuft', ende = NULL, start = ? WHERE id = ?").run(JETZT - 10 * 60000, j2.id);
  db.prepare('UPDATE druckauftrag SET erstellt = ? WHERE id = ?').run(JETZT, a);
  assert.strictEqual(p.jobDatei(j2), null, 'Auftrag erst 10 min nach dem Druckstart angelegt');
  db.prepare('UPDATE druckauftrag SET erstellt = ? WHERE id = ?').run(JETZT - 11 * 60000, a);
  assert.strictEqual(p.jobDatei(j2).status, 'gestartet', 'Name kam nach dem Start (P2S) → jetzt verknüpft');
  assert.strictEqual(db.prepare('SELECT platten FROM druckauftrag WHERE id = ?').get(a).platten, 1);
});

test('Fehlgeschlagener Druck: Auftrag zurück an die Spitze der Warteschlange', () => {
  const db = testDb();
  katalog(db);
  const { p } = dienst(db, [eintrag(db, 'p2s-1')]);
  const a = p.auftragAnlegen(10, 1);
  p.auftragAnlegen(11, 1);
  const { id } = p.gestartetAn(a, 'p2s-1');
  const ende = Date.now() + 1000;
  const jobId = Number(db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id)
    VALUES ('p2s-1', 'f', 'x', ?, ?, 'fehlgeschlagen', 10)`).run(ende - 5000, ende).lastInsertRowid);
  p.jobAbgeschlossen({ ...db.prepare('SELECT * FROM job WHERE id = ?').get(jobId), auftrag_id: null });
  assert.strictEqual(db.prepare('SELECT status FROM druckauftrag WHERE id = ?').get(id).status, 'geplant');
  assert.deepStrictEqual(reihe(db), ['Datei A×1', 'Datei B×1'], 'der fehlgeschlagene Auftrag steht vorn');
});

test('Backup: Vorschlag des zuletzt gerechneten Plans je freiem Drucker, nach 5 min verworfen', () => {
  const db = testDb();
  katalog(db); // Teil B: Mindestbestand 4, Bestand 0 → Vorschlag
  const { p } = dienst(db, [eintrag(db, 'p2s-1')]);
  assert.strictEqual(p.vorschlagFuer('p2s-1'), null, 'vor dem ersten Plan nichts');
  p.berechnen();
  const v = p.vorschlagFuer('p2s-1');
  assert.ok(v && v.art === 'plan' && v.teil === 'Teil B', JSON.stringify(v));
  assert.strictEqual(p.vorschlagFuer('p2s-1', Date.now() + 6 * 60000), null);
  p.berechnen({ modell: 'A1' }); // gefilterter Plan überschreibt den Vorrat nicht
  assert.ok(p.vorschlagFuer('p2s-1'));
});

test('Backup im Hintergrund: ohne Plan, alter Plan oder eben frei gewordener Drucker → nach der laufenden Arbeit neu gerechnet', async () => {
  const db = testDb();
  katalog(db);
  const liste = [eintrag(db, 'p2s-1', 'druckt')];
  let jetzt = JETZT;
  const { p } = dienst(db, liste, () => jetzt);
  const naechsteRunde = () => new Promise((r) => { setImmediate(r); });
  assert.strictEqual(p.vorschlagFuer('p2s-1'), null, 'nie während der Anfrage gerechnet');
  await naechsteRunde();
  assert.strictEqual(p.vorschlagFuer('p2s-1'), null, 'gerechnet, aber der Drucker druckt');
  liste[0] = eintrag(db, 'p2s-1', 'bereit');
  jetzt += 6000;
  assert.strictEqual(p.vorschlagFuer('p2s-1'), null, 'eben frei geworden: noch der alte Stand');
  await naechsteRunde();
  assert.strictEqual(p.vorschlagFuer('p2s-1').teil, 'Teil B');
  p.stop();
});

test('Verteilung: zwei freie Drucker, ein Lauf übrig → nur der erste bekommt ihn; „Danach" aus dem Rest; wie im Druckplan', () => {
  const db = testDb({ drucker: [
    { id: 'p2s-1', name: 'P2S-1', modell: 'P2S', adapter: 'bambu', seriennummer: 'SN-1', kamera: 'keine', printflow: 0 },
    { id: 'p2s-2', name: 'P2S-2', modell: 'P2S', adapter: 'bambu', seriennummer: 'SN-2', kamera: 'keine', printflow: 0 },
    { id: 'p2s-3', name: 'P2S-3', modell: 'P2S', adapter: 'bambu', seriennummer: 'SN-3', kamera: 'keine', printflow: 0 },
  ] });
  katalog(db);
  const liste = [eintrag(db, 'p2s-1'), eintrag(db, 'p2s-2'), eintrag(db, 'p2s-3', 'fertig')];
  const { p } = dienst(db, liste);
  const a = p.auftragAnlegen(10, 1);
  const zuteilung = () => Object.fromEntries([...warteschlange.verteilen(db, liste, { jetzt: JETZT })].map(([id, n]) => [id, n.auftrag_id]));
  assert.deepStrictEqual(zuteilung(), { 'p2s-1': a }, 'P2S-2 bekommt nichts, P2S-3 (voll) auch nicht');
  const plan2 = Object.fromEntries(p.berechnen().freieDrucker.filter((f) => f.vorschlag && f.vorschlag.art === 'auftrag')
    .map((f) => [f.drucker_id, f.vorschlag.auftrag_id]));
  assert.deepStrictEqual(plan2, { 'p2s-1': a }, 'derselbe Stand wie auf der Druckplan-Seite');
  db.prepare('UPDATE druckauftrag SET platten = 3 WHERE id = ?').run(a);
  assert.deepStrictEqual(zuteilung(), { 'p2s-1': a, 'p2s-2': a, 'p2s-3': a }, 'drei Läufe: jeder einen, die volle Platte zuletzt');
  // eben „gestartet an" gemeldet, Drucker noch bereit → bekommt nichts (wie im Druckplan „belegt")
  const b = p.auftragAnlegen(11, 1);
  p.gestartetAn(b, 'p2s-1');
  assert.deepStrictEqual(zuteilung(), { 'p2s-2': a, 'p2s-3': a });
});

test('Ziel-Drucker muss zur Druckdatei passen; deaktivierte Druckdatei lässt sich nicht anstellen', () => {
  const db = testDb();
  katalog(db);
  const { p } = dienst(db);
  assert.throws(() => p.auftragAnlegen(10, 1, { druckerZiel: 'a1-1' }), /Datei A passt nicht zu A1 PrintFlow/);
  assert.throws(() => p.auftragAnlegen(13, 1, { druckerZiel: 'p2s-1' }), /Datei Serie passt nicht zu P2S-1/);
  const a = p.auftragAnlegen(10, 1);
  assert.throws(() => p.zielSetzen(a, 'a1-1'), /passt nicht/);
  assert.ok(p.zielSetzen(a, 'p2s-1'));
  db.prepare('UPDATE druckdatei SET aktiv = 0 WHERE id = 11').run();
  assert.throws(() => p.auftragAnlegen(11, 1), /Datei B ist deaktiviert/);
});

test('Zweimal fehlgeschlagen: jeder kommt an die Spitze, der letzte ganz nach vorn', () => {
  const db = testDb();
  katalog(db);
  const { p } = dienst(db, [eintrag(db, 'p2s-1'), eintrag(db, 'a1-1')]);
  const a = p.auftragAnlegen(10, 1);
  const b = p.auftragAnlegen(11, 1);
  const c = p.auftragAnlegen(11, 1);
  const fehlschlag = (auftrag, drucker) => {
    p.gestartetAn(auftrag, drucker);
    const jobId = Number(db.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, ende, ergebnis, druckdatei_id)
      VALUES (?, ?, 'x', ?, ?, 'fehlgeschlagen', 11)`).run(drucker, `f-${auftrag}`, JETZT, JETZT + 60000).lastInsertRowid);
    p.jobAbgeschlossen(db.prepare('SELECT * FROM job WHERE id = ?').get(jobId));
  };
  fehlschlag(b, 'p2s-1');
  fehlschlag(c, 'a1-1');
  assert.deepStrictEqual(warteschlange.liste(db).map((x) => x.id), [c, b, a]);
  assert.deepStrictEqual(warteschlange.liste(db).map((x) => x.reihenfolge), [-1, 0, 1]);
});

test('Migration 009 auf einer bestehenden Datenbank (Stand 8, Fremdschlüssel an): geplante Aufträge behalten ihre Reihenfolge', () => {
  const ordner = path.join(__dirname, '..', 'src', 'db', 'migrations');
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  for (const f of fs.readdirSync(ordner).filter((x) => /^\d{3}_.+\.sql$/.test(x)).sort()) {
    const nr = parseInt(f.slice(0, 3), 10);
    if (nr > 8) break;
    db.exec(fs.readFileSync(path.join(ordner, f), 'utf8'));
    db.pragma(`user_version = ${nr}`);
  }
  db.prepare("INSERT INTO drucker (id, name, modell, adapter) VALUES ('p', 'P', 'P2S', 'bambu')").run();
  db.prepare("INSERT INTO druckdatei (id, name, muster) VALUES (1, 'D', 'd')").run();
  const neu = db.prepare('INSERT INTO druckauftrag (druckdatei_id, platten, status, erstellt) VALUES (1, 1, ?, ?)');
  neu.run('geplant', 3);
  neu.run('fertig', 1);
  neu.run('geplant', 2);
  migrieren(db);
  assert.ok(db.pragma('user_version', { simple: true }) >= 9);
  assert.deepStrictEqual(db.prepare('SELECT id, reihenfolge, drucker_ziel FROM druckauftrag ORDER BY id').all(),
    [{ id: 1, reihenfolge: 1, drucker_ziel: null }, { id: 2, reihenfolge: null, drucker_ziel: null }, { id: 3, reihenfolge: 3, drucker_ziel: null }]);
  assert.deepStrictEqual(db.pragma('foreign_key_check'), []);
  assert.deepStrictEqual(warteschlange.liste(db).map((x) => x.id), [1, 3]);
  db.close();
});

// ---- Ablauf mit echtem Jobs-Dienst (Erkennung, Protokoll) ----
function ablauf() {
  const u = umgebung();
  const p = plan.erstellen({ db: u.db, manager: u.manager, dienste: { jobs: u.dienst }, log: stillesLog, uhr: () => u.uhr });
  const kennung = (taskId) => ({ startZeit: null, taskId: String(taskId), moonrakerJobId: null });
  const z = (status, extra = {}) => u.senden('p2s-1', zustand('p2s-1', status, extra));
  const job = (id) => u.db.prepare('SELECT * FROM job WHERE id = ?').get(id);
  const auftrag = (id) => u.db.prepare('SELECT * FROM druckauftrag WHERE id = ?').get(id);
  return { u, p, kennung, z, job, auftrag, dd: u.katalog.dateien, ende: () => { p.stop(); u.stop(); } };
}

test('Ablauf P2S: Name kommt erst nach dem Start → beim Namen verknüpft; Fehlschlag → zurück an die Spitze; der nächste Druck nimmt ihn', () => {
  const { u, p, kennung, z, job, auftrag, dd, ende } = ablauf();
  p.auftragAnlegen(dd.schiene, 3);
  p.auftragAnlegen(dd.klemme, 1);
  u.warte(1);
  z('vorbereiten', { datei: '/data/Metadata/plate_1.gcode', jobKennung: kennung(101) });
  const [j] = u.jobs('p2s-1');
  assert.deepStrictEqual([j.druckdatei_id, j.auftrag_id], [null, null], 'beim Öffnen noch ohne Druckdatei');
  assert.deepStrictEqual(reihe(u.db), ['Schiene 1x PETG×3', 'Klemme 40 2er×1']);
  u.warte(1);
  z('druckt', { datei: 'Schiene_1x_PETG', jobKennung: kennung(101), prozent: 2, restMin: 590 });
  const lauf = auftrag(job(j.id).auftrag_id);
  assert.deepStrictEqual([job(j.id).druckdatei_id, lauf.status, lauf.job_id, lauf.platten], [dd.schiene, 'gestartet', j.id, 1]);
  assert.deepStrictEqual(reihe(u.db), ['Schiene 1x PETG×2', 'Klemme 40 2er×1']);
  // Fehlschlag (über die Erkennung, Jobs-Dienst setzt zurück) → an die Spitze
  u.warte(30);
  z('fehler', { datei: 'Schiene_1x_PETG', jobKennung: kennung(101), prozent: 6, fehler: [{ code: '0500_4008' }] });
  assert.strictEqual(job(j.id).ergebnis, 'fehlgeschlagen');
  assert.deepStrictEqual(reihe(u.db), ['Schiene 1x PETG×1', 'Schiene 1x PETG×2', 'Klemme 40 2er×1']);
  // nächster Druck derselben Datei (Name gleich da) nimmt den Lauf von der Spitze
  u.warte(5);
  z('bereit', { datei: null, jobKennung: kennung(0), fehler: [] });
  u.warte(5);
  z('druckt', { datei: 'Schiene_1x_PETG', jobKennung: kennung(102), prozent: 1, restMin: 600 });
  const j2 = u.jobs('p2s-1').pop();
  assert.strictEqual(job(j2.id).auftrag_id, lauf.id, 'der zurückgestellte Lauf');
  u.warte(600);
  z('fertig', { datei: 'Schiene_1x_PETG', jobKennung: kennung(102), prozent: 100 });
  assert.deepStrictEqual([auftrag(lauf.id).status, auftrag(lauf.id).job_id], ['fertig', j2.id]);
  assert.deepStrictEqual(reihe(u.db), ['Schiene 1x PETG×2', 'Klemme 40 2er×1']);
  ende();
});

test('„gestartet an" während des Drucks: unverknüpft → gilt für diesen Druck; dieselbe Datei schon verknüpft → abgelehnt', () => {
  const { u, p, kennung, z, job, auftrag, dd, ende } = ablauf();
  const schiene = p.auftragAnlegen(dd.schiene, 3);
  u.warte(1);
  // Datei nicht im Katalog → beim Start kein Auftrag; „gestartet an" gilt sofort für diesen Druck
  z('druckt', { datei: 'Unbekannt_xy.3mf', jobKennung: kennung(201), prozent: 3, restMin: 300 });
  const [j] = u.jobs('p2s-1');
  assert.strictEqual(job(j.id).auftrag_id, null);
  const r = p.gestartetAn(schiene, 'p2s-1');
  assert.deepStrictEqual([r.job_id, job(j.id).auftrag_id, auftrag(r.id).job_id], [j.id, r.id, j.id]);
  u.warte(300);
  z('fertig', { datei: 'Unbekannt_xy.3mf', jobKennung: kennung(201), prozent: 100 });
  assert.deepStrictEqual([auftrag(r.id).status, auftrag(schiene).platten], ['fertig', 2], 'ein Druck, eine Platte');
  // Druck aus der Warteschlange (automatisch verknüpft) – spätes „gestartet an" derselben Datei zählt nicht doppelt
  u.warte(10);
  z('bereit', { datei: null, jobKennung: kennung(0) });
  u.warte(5);
  z('druckt', { datei: 'Schiene_1x_PETG', jobKennung: kennung(202), prozent: 1, restMin: 600 });
  const j2 = u.jobs('p2s-1').pop();
  assert.ok(job(j2.id).auftrag_id);
  assert.throws(() => p.gestartetAn(schiene, 'p2s-1'), /P2S-1 druckt diese Datei schon als Auftrag #\d+/);
  assert.strictEqual(auftrag(schiene).platten, 1);
  ende();
});

test('„gestartet an X", am Drucker startet aber Y aus der Warteschlange → X zurück an die Spitze, nicht „fertig"', () => {
  const { u, p, kennung, z, job, auftrag, dd, ende } = ablauf();
  z('bereit', { datei: null, jobKennung: kennung(0) });
  const y = p.auftragAnlegen(dd.schiene, 1);
  const x = p.auftragAnlegen(dd.klemme, 1);
  p.gestartetAn(x, 'p2s-1');
  u.warte(2);
  z('druckt', { datei: 'Schiene_1x_PETG', jobKennung: kennung(301), prozent: 1, restMin: 600 });
  const [j] = u.jobs('p2s-1');
  assert.deepStrictEqual([job(j.id).auftrag_id, auftrag(y).status, auftrag(y).job_id], [y, 'gestartet', j.id]);
  assert.strictEqual(auftrag(x).status, 'geplant');
  assert.deepStrictEqual(reihe(u.db), ['Klemme 40 2er×1']);
  ende();
});

test('P2S: „gestartet an X", Name kommt nach und ist Y → X zurück an die Spitze, Y aus der Warteschlange; ist es X, bleibt er', () => {
  const { u, p, kennung, z, job, auftrag, dd, ende } = ablauf();
  z('bereit', { datei: null, jobKennung: kennung(0) });
  const y = p.auftragAnlegen(dd.klemme, 1);
  const x = p.auftragAnlegen(dd.schiene, 1);
  p.gestartetAn(x, 'p2s-1');
  u.warte(1);
  z('vorbereiten', { datei: '/data/Metadata/plate_1.gcode', jobKennung: kennung(401) });
  const [j] = u.jobs('p2s-1');
  assert.deepStrictEqual([job(j.id).auftrag_id, auftrag(x).verknuepfung], [x, 'geraten'], 'beim Start ohne Datei nur geraten');
  u.warte(1);
  z('druckt', { datei: 'Klemme_40_2er', jobKennung: kennung(401), prozent: 2, restMin: 470 });
  assert.deepStrictEqual([auftrag(x).status, auftrag(x).job_id, auftrag(x).verknuepfung], ['geplant', null, null]);
  assert.deepStrictEqual([job(j.id).auftrag_id, auftrag(y).status, auftrag(y).verknuepfung], [y, 'gestartet', 'warteschlange']);
  assert.deepStrictEqual(reihe(u.db), ['Schiene 1x PETG×1']);
  u.warte(480);
  z('fertig', { datei: 'Klemme_40_2er', jobKennung: kennung(401), prozent: 100 });
  assert.strictEqual(auftrag(y).status, 'fertig');
  // jetzt wirklich X: der geratene Auftrag ist bestätigt und bleibt
  u.warte(5);
  z('bereit', { datei: null, jobKennung: kennung(0) });
  p.gestartetAn(x, 'p2s-1');
  u.warte(1);
  z('vorbereiten', { datei: '/data/Metadata/plate_1.gcode', jobKennung: kennung(402) });
  u.warte(1);
  z('druckt', { datei: 'Schiene_1x_PETG', jobKennung: kennung(402), prozent: 2, restMin: 590 });
  const j2 = u.jobs('p2s-1').pop();
  assert.deepStrictEqual([job(j2.id).auftrag_id, auftrag(x).status, auftrag(x).verknuepfung], [x, 'gestartet', null]);
  ende();
});

test('„gestartet an X", gedruckt wird eine Datei, die nicht in der Warteschlange steht → X trotzdem zurück an die Spitze', () => {
  const { u, p, kennung, z, auftrag, dd, ende } = ablauf();
  z('bereit', { datei: null, jobKennung: kennung(0) });
  const x = p.auftragAnlegen(dd.schiene, 1);
  p.gestartetAn(x, 'p2s-1');
  u.warte(2);
  z('druckt', { datei: 'Klemme_40_2er', jobKennung: kennung(501), prozent: 1, restMin: 480 });
  assert.deepStrictEqual([auftrag(x).status, auftrag(x).job_id, auftrag(x).drucker_id], ['geplant', null, null]);
  ende();
});

test('Automatisch verknüpfter Druck, im Protokoll auf eine andere Druckdatei korrigiert → Lauf zurück an die Spitze, der neue zählt', () => {
  const { u, p, kennung, z, job, auftrag, dd, ende } = ablauf();
  const schiene = p.auftragAnlegen(dd.schiene, 2);
  p.auftragAnlegen(dd.klemme, 2);
  u.warte(1);
  z('druckt', { datei: 'Schiene_1x_PETG', jobKennung: kennung(601), prozent: 1, restMin: 600 });
  const [j] = u.jobs('p2s-1');
  const lauf = job(j.id).auftrag_id;
  u.warte(600);
  z('fertig', { datei: 'Schiene_1x_PETG', jobKennung: kennung(601), prozent: 100 });
  assert.deepStrictEqual([auftrag(lauf).status, auftrag(schiene).platten], ['fertig', 1]);
  u.dienst.zuordnen(j.id, dd.klemme, { lernen: false });
  assert.strictEqual(auftrag(lauf).status, 'geplant', 'der Schiene-Lauf wurde nicht gedruckt');
  const neu = auftrag(job(j.id).auftrag_id);
  assert.deepStrictEqual([neu.druckdatei_id, neu.status, neu.job_id, neu.verknuepfung], [dd.klemme, 'fertig', j.id, 'warteschlange']);
  assert.deepStrictEqual(reihe(u.db), ['Schiene 1x PETG×1', 'Schiene 1x PETG×1', 'Klemme 40 2er×1']);
  ende();
});

test('Von Hand nachgetragener Druck (fertig) zählt aus der Warteschlange – nur Aufträge, die es beim Druckstart schon gab', () => {
  const { u, p, job, auftrag, dd, ende } = ablauf();
  const a = p.auftragAnlegen(dd.schiene, 2);
  u.warte(700);
  // nachtragen() gibt die Zeile vor den Ereignissen zurück → frisch lesen
  const nachtrag = (startVor) => job(u.dienst.nachtragen({
    druckerId: 'p2s-1', druckdateiId: dd.schiene, start: u.uhr - startVor * MINUTE, ende: u.uhr - 5 * MINUTE, ergebnis: 'fertig',
  }).id);
  const j = nachtrag(650);
  assert.ok(j.auftrag_id, 'verknüpft');
  assert.deepStrictEqual([auftrag(j.auftrag_id).status, auftrag(j.auftrag_id).beendet, auftrag(a).platten], ['fertig', j.ende, 1]);
  const vorher = nachtrag(800); // begann vor dem Anlegen des Auftrags
  assert.strictEqual(vorher.auftrag_id, null);
  assert.strictEqual(auftrag(a).platten, 1);
  ende();
});
