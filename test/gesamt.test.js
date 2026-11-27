// Gesamttest: nachgebauter Bambu-Drucker → echte App (Manager, Adapter, Jobs,
// Protokoll, Lager) → genau ein Protokolleintrag, genau eine Lagerbuchung,
// nur Statusabfragen an den Drucker – auch nach doppeltem FINISH und Neustart.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FakeBambu, warte } = require('./helfer/fakeBambu');
const { starten } = require('./helfer/server');

const still = { log() {}, warn() {}, error() {} };

async function bis(fn, ms = 5000) {
  const ende = Date.now() + ms;
  while (Date.now() < ende) {
    if (fn()) return true;
    await warte(25);
  }
  return false;
}

test('Druck vom Fake-Drucker bis ins Protokoll – einmal gezählt, nur lesend', async () => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-gesamt-'));
  const druckerDatei = path.join(ordner, 'drucker.json');
  fs.writeFileSync(druckerDatei, JSON.stringify([
    { id: 'p2s-t', name: 'P2S-Test', modell: 'P2S', adapter: 'bambu', host: '127.0.0.1', seriennummer: 'SNE2E1', kamera: 'keine' },
  ]));
  process.env.DRUCKER_P2S_T_CODE = 'geheim12';
  const fake = new FakeBambu({ seriennummer: 'SNE2E1', code: 'geheim12' });
  await fake.starten();
  const optionen = {
    PORT: 0, DB_DATEI: path.join(ordner, 'hexfarm.db'), DATEN_DIR: ordner, DRUCKER_DATEI: druckerDatei,
    BAMBU_PORT: fake.port, SIM_ALLE: false, LOGIN_AUS: true, log: still,
  };
  const szenario = path.join(__dirname, 'fixtures', 'bambu', 'synthetisch', 'druck-normal.jsonl');
  const zeilen = fs.readFileSync(szenario, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  let app = starten(optionen);
  try {
    const { db, manager } = app.ctx;
    // Katalog: Druckdatei für „Schiene_1x_PETG" mit 1 Teil je Platte
    db.prepare("INSERT INTO teil (id, name, material) VALUES (1, 'Schiene 1x', 'PETG')").run();
    db.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte, material) VALUES (1, 'Schiene', 'schiene 1x petg', 1, 540, 300, 'PETG')").run();
    db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (1, 1, 1)').run();

    assert.ok(await bis(() => fake.empfangen.length > 0), 'Adapter verbindet sich und fragt pushall');
    await fake.abspielen(zeilen);
    const jobs = () => db.prepare('SELECT * FROM job').all();
    assert.ok(await bis(() => jobs().some((j) => j.ergebnis === 'fertig')), 'Job wird abgeschlossen');
    assert.strictEqual(jobs().length, 1);
    const job = jobs()[0];
    assert.strictEqual(job.druckdatei_id, 1, 'Datei zugeordnet');
    assert.strictEqual(job.platten_ist, 1);
    assert.strictEqual(db.prepare('SELECT SUM(menge) AS n FROM lagerbuchung').get().n, 1);
    assert.ok(manager.eintrag('p2s-t').zustand.online);

    // FINISH noch einmal senden → keine zweite Zählung
    await fake.senden(zeilen[zeilen.length - 2].msg);
    await warte(200);
    assert.strictEqual(jobs().length, 1);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM lagerbuchung').get().n, 1);

    // Neustart der App, Drucker steht weiter auf FINISH → keine zweite Zählung
    await app.stoppen();
    app = starten(optionen);
    const db2 = app.ctx.db;
    assert.ok(await bis(() => app.ctx.manager.eintrag('p2s-t').zustand.sync === true), 'nach Neustart wieder synchron');
    await fake.senden(zeilen[zeilen.length - 2].msg);
    await warte(300);
    assert.strictEqual(db2.prepare('SELECT COUNT(*) AS n FROM job').get().n, 1);
    assert.strictEqual(db2.prepare('SELECT SUM(menge) AS n FROM lagerbuchung').get().n, 1);

    // Nur-Lesen-Beweis über die ganze Strecke
    const arten = [...fake.anfrageArten()];
    assert.ok(arten.length > 0);
    for (const a of arten) assert.ok(['pushing.pushall', 'info.get_version'].includes(a), `unerlaubt: ${a}`);

    // Zugangscode taucht weder in der DB noch in der API auf
    const dump = JSON.stringify(db2.prepare('SELECT * FROM zustand_letzt').all()) + JSON.stringify(db2.prepare('SELECT * FROM ereignis').all());
    assert.ok(!dump.includes('geheim12'), 'Code nicht in der DB');
    const port = app.server.address().port;
    const api = await (await fetch(`http://127.0.0.1:${port}/api/drucker.json`)).text();
    assert.ok(!api.includes('geheim12'), 'Code nicht in der API');
  } finally {
    await app.stoppen();
    await fake.stoppen();
    delete process.env.DRUCKER_P2S_T_CODE;
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});

test('P2S ohne AMS (vir_slot, task_id, Name kommt später) bis ins Protokoll – TLS 1.2, einmal gezählt, nur lesend', async () => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-gesamt-p2s-'));
  const druckerDatei = path.join(ordner, 'drucker.json');
  fs.writeFileSync(druckerDatei, JSON.stringify([
    { id: 'p2s-t', name: 'P2S-Test', modell: 'P2S', adapter: 'bambu', host: '127.0.0.1', seriennummer: 'SNE2E2', kamera: 'keine' },
  ]));
  process.env.DRUCKER_P2S_T_CODE = 'geheim34';
  const szenario = path.join(__dirname, 'fixtures', 'bambu', 'synthetisch', 'p2s-vir-slot.jsonl');
  const zeilen = fs.readFileSync(szenario, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const fake = new FakeBambu({ seriennummer: 'SNE2E2', code: 'geheim34', vollstand: zeilen[0].msg });
  await fake.starten();
  const optionen = {
    PORT: 0, DB_DATEI: path.join(ordner, 'hexfarm.db'), DATEN_DIR: ordner, DRUCKER_DATEI: druckerDatei,
    BAMBU_PORT: fake.port, SIM_ALLE: false, LOGIN_AUS: true, log: still,
  };
  let app = starten(optionen);
  try {
    const { db, manager } = app.ctx;
    db.prepare("INSERT INTO teil (id, name, material) VALUES (1, 'Schiene 1x', 'PETG')").run();
    db.prepare("INSERT INTO druckdatei (id, name, muster, platten, minuten_platte, gramm_platte, material) VALUES (1, 'Schiene', 'schiene 1x petg', 1, 540, 300, 'PETG')").run();
    db.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (1, 1, 1)').run();

    assert.ok(await bis(() => manager.eintrag('p2s-t') && manager.eintrag('p2s-t').zustand.sync === true), 'verbunden und synchron');
    const leer = manager.eintrag('p2s-t').zustand;
    assert.deepStrictEqual(leer.slots.map((s) => s.slot), ['ext'], 'externe Rolle aus vir_slot');
    await fake.abspielen(zeilen.slice(1));
    const jobs = () => db.prepare('SELECT * FROM job').all();
    assert.ok(await bis(() => jobs().some((j) => j.ergebnis === 'fertig')), 'Job wird abgeschlossen');
    assert.strictEqual(jobs().length, 1);
    const job = jobs()[0];
    assert.strictEqual(job.fingerabdruck, 'SNE2E2|task:6456');
    assert.strictEqual(job.datei, 'Schiene_1x_PETG', 'nachgereichter Name, ohne Leerzeichen');
    assert.strictEqual(job.druckdatei_id, 1);
    assert.strictEqual(db.prepare('SELECT SUM(menge) AS n FROM lagerbuchung').get().n, 1);
    assert.ok(fake.protokolle.length >= 1 && fake.protokolle.every((p) => p === 'TLSv1.2'), fake.protokolle.join(','));

    // Neustart, Drucker steht weiter auf FINISH → keine zweite Zählung
    await app.stoppen();
    app = starten(optionen);
    assert.ok(await bis(() => app.ctx.manager.eintrag('p2s-t').zustand.sync === true), 'nach Neustart wieder synchron');
    await fake.senden(zeilen[zeilen.length - 1].msg);
    await warte(300);
    assert.strictEqual(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM job').get().n, 1);
    assert.strictEqual(app.ctx.db.prepare('SELECT SUM(menge) AS n FROM lagerbuchung').get().n, 1);

    for (const a of fake.anfrageArten()) assert.ok(['pushing.pushall', 'info.get_version'].includes(a), `unerlaubt: ${a}`);
    const dump = JSON.stringify(app.ctx.db.prepare('SELECT * FROM zustand_letzt').all());
    assert.ok(!dump.includes('geheim34'), 'Code nicht in der DB');
  } finally {
    await app.stoppen();
    await fake.stoppen();
    delete process.env.DRUCKER_P2S_T_CODE;
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});
