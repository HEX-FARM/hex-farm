// tools/pruefung.js: liest nur, findet bekannte Fehlermuster in Protokoll und Status
// (Startfehler-Zeilen, Wartungscode als Fehlergrund, „fehlgeschlagen" mit spätem Abbruch-Code,
// Nachtrag ohne Lücke, Drucker druckt ohne Job) und ändert die Datenbank nicht. Ab 0.5.0 dazu:
// Überlappung gegen das bisher späteste Ende (auch laufende Jobs, alle Paare), --seit als Zeitraum
// und die Spur der Erkennung (ereignis mit job_id, Grund in code – Arten und Gründe aus SPUREN).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

process.env.HMS_TEXTE = require('path').join(__dirname, 'fixtures', 'hms', 'texte.json'); // eigene Texte, auch für das Werkzeug (erbt die Umgebung)
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const db = require('../src/db');
const { SPUREN } = require('../src/jobs/protokoll');

const WERKZEUG = path.join(__dirname, '..', 'tools', 'pruefung.js');
const MIN = 60000;
const H = 60 * MIN;

test('Prüfwerkzeug: neue Prüfungen schlagen an, Datenbank bleibt unverändert', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-pruefung-'));
  const datei = path.join(tmp, 'hexfarm.db');
  try {
    const d = db.oeffnen(datei);
    const jetzt = Date.now();
    d.prepare(`INSERT INTO drucker (id, name, modell, adapter, seriennummer, kamera, printflow, sortierung)
      VALUES (?, ?, 'P2S', 'bambu', ?, 'keine', 0, 0)`).run('p2s-1', 'P2S-1', 'SN1');
    d.prepare(`INSERT INTO drucker (id, name, modell, adapter, seriennummer, kamera, printflow, sortierung)
      VALUES (?, ?, 'P2S', 'bambu', ?, 'keine', 0, 1)`).run('p2s-6', 'P2S-6', 'SN6');
    const job = d.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis, fehlercode, geprueft)
      VALUES (@d, @fp, @datei, @start, @sq, @ende, @eq, @erg, @code, @gp)`);
    const t0 = jetzt - 20 * 60 * MIN;
    job.run({ d: 'p2s-1', fp: 'a', datei: 'Dose', start: t0, sq: 'geschaetzt', ende: t0 + 814 * MIN, eq: 'beobachtet', erg: 'fertig', code: null, gp: 1 });
    job.run({ d: 'p2s-1', fp: 'b', datei: 'Dose', start: t0 + 820 * MIN, sq: 'beobachtet', ende: t0 + 821 * MIN, eq: 'beobachtet', erg: 'fehlgeschlagen', code: '0501_0400_0003_0002', gp: 1 });
    job.run({ d: 'p2s-6', fp: 'c', datei: 'Schiene', start: null, sq: 'nachgetragen', ende: t0 + 100 * MIN, eq: 'nachgetragen', erg: 'fertig', code: null, gp: 0 });
    // Nachtrag nach dem App-Start mit Startzeit vom Drucker: Ende = Start + Katalogdauer, also vor dem online-Ereignis → kein Befund
    job.run({ d: 'p2s-1', fp: 'd', datei: 'Nieten', start: t0 - 5 * 60 * MIN, sq: 'drucker', ende: t0 - 3 * 60 * MIN, eq: 'nachgetragen', erg: 'fertig', code: null, gp: 0 });
    d.prepare("INSERT INTO ereignis (drucker_id, zeit, art) VALUES ('p2s-1', ?, 'online')").run(t0 - 60 * MIN);
    d.prepare("INSERT INTO ereignis (drucker_id, zeit, art, code, text) VALUES ('p2s-1', ?, 'fehler', '0300_400C', 'Druck abgebrochen')").run(t0 + 821 * MIN + 21000);
    d.prepare("INSERT INTO status_intervall (drucker_id, status, von, bis) VALUES ('p2s-6', 'druckt', ?, NULL)").run(jetzt - 30 * MIN);
    d.close();
    const vorher = crypto.createHash('sha256').update(fs.readFileSync(datei)).digest('hex');

    const r = spawnSync(process.execPath, [WERKZEUG, '--db', datei, '--tage', '7'], {
      encoding: 'utf8', env: { ...process.env, TZ: 'Europe/Berlin', HOME: tmp },
    });
    assert.strictEqual(r.status, 0, r.stderr);
    const zeile = (titel) => r.stdout.split('\n').find((z) => z.includes(titel)) || '';
    assert.match(zeile('Start estimated, end observed'), /!!.*: 1$/);
    assert.match(zeile('Error code is not a reason'), /!!.*: 1$/);
    assert.match(r.stdout, /code 0501_0400_0003_0002 Gewindestangen schmieren \(Wartung fällig\)\./);
    assert.match(zeile('actually cancelled'), /!!.*: 1$/);
    assert.match(zeile('Late entry without a connection event'), /!!.*: 1$/);
    assert.match(zeile('Printer is printing, but without a running job'), /!!.*: 1$/);
    assert.match(r.stdout, /P2S-6: druckt since/);
    assert.match(r.stdout, /version \d+\.\d+\.\d+/);
    assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(datei)).digest('hex'), vorher, 'nur lesend');

    const falsch = spawnSync(process.execPath, [WERKZEUG, '--tage', '0'], { encoding: 'utf8' });
    assert.strictEqual(falsch.status, 2);
    const fehlt = spawnSync(process.execPath, [WERKZEUG, '--db', path.join(tmp, 'gibtsnicht.db')], { encoding: 'utf8' });
    assert.strictEqual(fehlt.status, 1);
    assert.ok(!fs.existsSync(path.join(tmp, 'gibtsnicht.db')), 'legt keine Datenbank an');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Zeiten von Hand (Protokoll.korrigieren): eine vor einer Zählung gebuchte Lagerbuchung bleibt, auch wenn das
// Ende danach hinter die Zählung rückt; ebenso die Spulenbuchung, wenn die Rolle zwischen neuem Ende und
// Buchung gewogen wurde
test('Prüfwerkzeug: nach Zeiten von Hand behaltene Buchungen gelten als Absicht (wie Protokoll.lagerNeuBuchen/spulenAnpassen)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-pruefung-'));
  const datei = path.join(tmp, 'hexfarm.db');
  try {
    const d = db.oeffnen(datei);
    const t0 = Date.now() - 30 * 60 * MIN;
    d.prepare(`INSERT INTO drucker (id, name, modell, adapter, seriennummer, kamera, printflow, sortierung)
      VALUES ('p2s-1', 'P2S-1', 'P2S', 'bambu', 'SN1', 'keine', 0, 0)`).run();
    const teil = Number(d.prepare("INSERT INTO teil (name, material) VALUES ('Tasse', 'PETG')").run().lastInsertRowid);
    const dd = Number(d.prepare(`INSERT INTO druckdatei (name, muster, platten, minuten_platte, gramm_platte, material)
      VALUES ('Tasse', 'tasse', 1, 100, 150, 'PETG')`).run().lastInsertRowid);
    d.prepare('INSERT INTO druckdatei_teil (druckdatei_id, teil_id, stueck_platte) VALUES (?, ?, 1)').run(dd, teil);
    const job = d.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis,
        druckdatei_id, platten_ist, platten_quelle, gramm_ist, gramm_quelle)
      VALUES ('p2s-1', ?, 'Tasse', ?, 'beobachtet', ?, 'manuell', 'fertig', ?, ?, ?, ?, ?)`);
    const lagerBuchen = d.prepare('INSERT INTO lagerbuchung (teil_id, zeit, menge, grund, job_id) VALUES (?, ?, ?, ?, ?)');
    // A: beim Ende (+100 min) gebucht, bei +200 gezählt; danach Ende von Hand auf +300 und 2 Platten → Buchung bleibt
    const a = Number(job.run('a', t0, t0 + 300 * MIN, dd, 2, 'manuell', 150, 'katalog').lastInsertRowid);
    lagerBuchen.run(teil, t0 + 100 * MIN, 1, 'druck', a);
    lagerBuchen.run(teil, t0 + 200 * MIN, 0, 'inventur', null);
    // B: Verbrauch bei +500 gebucht, Rolle bei +450 gewogen; danach Ende von Hand auf +400 und 300 g → Rolle bleibt
    const b = Number(job.run('b', t0 + 350 * MIN, t0 + 400 * MIN, dd, 1, 'datei', 300, 'manuell').lastInsertRowid);
    lagerBuchen.run(teil, t0 + 500 * MIN, 1, 'druck', b);
    const rolle = Number(d.prepare("INSERT INTO spule (material, netto_g) VALUES ('PETG', 1000)").run().lastInsertRowid);
    const spuleBuchen = d.prepare('INSERT INTO spulenbuchung (spule_id, zeit, gramm, grund, job_id) VALUES (?, ?, ?, ?, ?)');
    spuleBuchen.run(rolle, t0 + 500 * MIN, -150, 'druck', b);
    spuleBuchen.run(rolle, t0 + 450 * MIN, 0, 'wiegen', null);
    d.close();

    const r = spawnSync(process.execPath, [WERKZEUG, '--db', datei, '--tage', '7'], {
      encoding: 'utf8', env: { ...process.env, TZ: 'Europe/Berlin', HOME: tmp },
    });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`#${a} P2S-1 Tasse fertig: Tasse expected 2, booked 1 \\(counted later – on purpose\\)`));
    assert.match(r.stdout, new RegExp(`#${b} P2S-1 Tasse: log 300 g, spool 150 g \\(spool weighed or empty afterwards – on purpose\\)`));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Überlappung je Drucker gegen das bisher späteste Ende (nicht nur den Vorgänger), laufende Jobs bis jetzt,
// alle Paare; Druckerspalte 16 Zeichen; Spur der Erkennung je Art mit Drucker, Grund und Jobs; --seit grenzt ein
test('Prüfwerkzeug: Überlappung gegen das späteste Ende (auch laufende Jobs), alle Paare; Spur der Erkennung je Grund; --seit grenzt ein', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-pruefung-'));
  const datei = path.join(tmp, 'hexfarm.db');
  try {
    const d = db.oeffnen(datei);
    const jetzt = Date.now();
    const drucker = d.prepare(`INSERT INTO drucker (id, name, modell, adapter, seriennummer, kamera, printflow, sortierung)
      VALUES (?, ?, ?, ?, NULL, 'keine', 0, ?)`);
    [['p2s-1', 'P2S-1', 'P2S', 'bambu'], ['p2s-2', 'P2S-2', 'P2S', 'bambu'], ['e5m-1', 'Ender-5 Max', 'ENDER5MAX', 'creality'], ['e5m-2', 'Ender-5 Max 2.', 'ENDER5MAX', 'creality']]
      .forEach(([id, name, modell, adapter], i) => drucker.run(id, name, modell, adapter, i));
    const job = d.prepare(`INSERT INTO job (drucker_id, fingerabdruck, datei, start, start_quelle, ende, ende_quelle, ergebnis, fehlercode)
      VALUES (?, ?, 'Tasse', ?, 'beobachtet', ?, ?, ?, ?)`);
    let n = 0;
    const j = (dr, start, ende, erg = 'fertig', code = null) => Number(job.run(dr, `fp${n += 1}`, start, ende, ende == null ? null : 'beobachtet', erg, code).lastInsertRowid);
    // P2S-1: B und C liegen ganz in A – der Nachbarvergleich sah nur A–B
    const a = j('p2s-1', jetzt - 72 * H, jetzt - 62 * H);
    j('p2s-1', jetzt - 71 * H, jetzt - 70 * H);
    const c = j('p2s-1', jetzt - 66 * H, jetzt - 65 * H, 'fehlgeschlagen');
    // P2S-2: der laufende Job begann vor dem Ende des letzten (zählt bis jetzt)
    const v = j('p2s-2', jetzt - 5 * H, jetzt - H);
    const l = j('p2s-2', jetzt - 2 * H, null, 'laeuft');
    // Ender-5 Max 2.: 14 Überlappungen hintereinander (früher nach 12 abgeschnitten)
    for (let i = 0; i < 15; i += 1) j('e5m-2', jetzt - 120 * H + i * 30 * MIN, jetzt - 120 * H + i * 30 * MIN + 45 * MIN);
    // Ender-5 Max: Nachbarn überlappen
    j('e5m-1', jetzt - 90 * H, jetzt - 86 * H);
    j('e5m-1', jetzt - 88 * H, jetzt - 85 * H);
    // Fehlercode aus der Zeit vor 0.5.0: der Lade-Dialog war damals ein Grund
    j('p2s-1', jetzt - 200 * H, jetzt - 199 * H, 'fehlgeschlagen', '07FF_7000_0002_0003');
    d.prepare("INSERT INTO ereignis (drucker_id, zeit, art, code, text) VALUES ('e5m-2', ?, 'fehler', '0300_8016', 'Fehler')").run(jetzt - 100 * H);
    // Spur wie vom Schreiber (Protokoll): Grund in code, job_id gesetzt; eine zeigt auf einen gelöschten Job
    const spur = d.prepare('INSERT INTO ereignis (drucker_id, zeit, art, code, text, job_id) VALUES (?, ?, ?, ?, ?, ?)');
    spur.run('p2s-1', jetzt - 64 * H, 'wiedergeoeffnet', 'unbekannt', `Job #${c} wieder geöffnet („unbekannt" läuft weiter, neue Kennung)`, c);
    spur.run('p2s-1', jetzt - 61 * H, 'nachtrag', 'ungesehen', `Job #${a} nachgetragen (fertig)`, a);
    spur.run('p2s-1', jetzt - 61 * H + MIN, 'wiedergeoeffnet', 'ruecknahme', `Job #${a} wieder geöffnet (läuft gleich wieder)`, a);
    spur.run('p2s-2', jetzt - 100 * MIN, 'fortgesetzt', 'strom', `Job #${l} mit neuer Kennung fortgesetzt (Stromausfall, 40 %)`, l);
    spur.run('p2s-2', jetzt - 90 * MIN, 'fortgesetzt', 'fortschritt', 'Job #99999 mit neuer Kennung fortgesetzt (gleicher Stand – bitte prüfen, 40 %)', 99999);
    // ohne Grund (von Hand oder aus einem Vorab-Stand): zählt als „–" hinter den Gründen aus SPUREN
    spur.run('p2s-2', jetzt - 80 * MIN, 'fortgesetzt', null, `Job #${l} fortgesetzt`, l);
    d.close();
    const vorher = crypto.createHash('sha256').update(fs.readFileSync(datei)).digest('hex');

    const lauf = (...args) => spawnSync(process.execPath, [WERKZEUG, '--db', datei, ...args], {
      encoding: 'utf8', env: { ...process.env, TZ: 'Europe/Berlin', HOME: tmp },
    });
    const zeile = (r, titel) => r.stdout.split('\n').find((z) => z.includes(titel)) || '';
    let r = lauf();
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(zeile(r, 'Overlapping prints'), /\(P2S-1 2 · P2S-2 1 · Ender-5 Max 1 · Ender-5 Max 2\. 14\): 18$/);
    assert.match(r.stdout, new RegExp(`P2S-1: #${a} .+ and #${c} `), 'C liegt ganz in A');
    assert.match(r.stdout, new RegExp(`P2S-2: #${v} .+ and #${l} .+–running`), 'laufender Job zählt bis jetzt');
    assert.ok(!/… and \d+ more/.test(r.stdout), 'alle Paare, nicht nach 12 abgeschnitten');
    assert.match(r.stdout, / Ender-5 Max 2\. {3}Tasse/, 'Druckerspalte 16 Zeichen: der Name bleibt ganz');
    assert.match(r.stdout, / Ender-5 Max 2\. {3}0300_8016/, 'ebenso bei den letzten Fehlern');
    assert.match(zeile(r, 'Detection – Late entries'), new RegExp(`: 1 \\(P2S-1 1; ungesehen 1; Jobs #${a}\\)$`));
    assert.match(zeile(r, 'Detection – Reopened'), new RegExp(`: 2 \\(P2S-1 2; ruecknahme 1 · unbekannt 1; Jobs #${c}, #${a}\\)$`),
      'Gründe in der Reihenfolge von SPUREN, Jobs nach Zeit');
    assert.match(zeile(r, 'Detection – Resumed'), new RegExp(`: 3 \\(P2S-2 3; strom 1 · fortschritt 1 · – 1; Jobs #${l}, #99999\\)$`));
    const spurZeilen = r.stdout.split('\n').filter((z) => z.startsWith('  i   Detection – '));
    assert.strictEqual(spurZeilen.length, Object.keys(SPUREN).length, 'eine Zeile je Art aus SPUREN');
    assert.ok(spurZeilen.every((z) => /^ {2}i {3}Detection – [A-Z]/.test(z)), `jede Art mit Titel: ${spurZeilen.join(' | ')}`);
    assert.match(zeile(r, 'Detection trace without a job'), /!!.*: 1$/);
    assert.match(r.stdout, / P2S-2 fortgesetzt job 99999$/m);
    assert.match(zeile(r, 'Error code is not a reason'), /!!.*loading dialog – before 0\.5\.0\): 1$/);
    assert.match(r.stdout, /code 07FF_7000_0002_0003 Kommt Filament aus der Düse\?/);
    assert.match(r.stdout, /-- cross-check 7 days: /);
    assert.match(r.stdout, /==== Events \(7 days\) ====/);
    assert.match(r.stdout, /outgoing 7 days: /);

    // --seit TT.MM.JJJJ: nur Jobs, die danach beginnen oder enden – hier bleibt nur P2S-2; Spuren und Fehler ab da
    const gestern = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(jetzt - 26 * H));
    r = lauf('--seit', gestern);
    assert.strictEqual(r.status, 0, r.stderr);
    const ab = `since ${gestern.slice(0, 2)}/${gestern.slice(3, 5)} 00:00`; // Ausgabe englisch: TT/MM
    for (const text of [`period ${ab} ·`, `Log (${ab}, running first`, `cross-check ${ab}: `, `Events (${ab})`, `outgoing ${ab}: `]) assert.ok(r.stdout.includes(text), text);
    assert.match(r.stdout, /Prints: 2 /);
    assert.match(zeile(r, 'Overlapping prints'), /\(P2S-2 1\): 1$/);
    assert.match(zeile(r, 'Detection – Late entries'), /: 0$/);
    assert.match(zeile(r, 'Detection – Reopened'), /: 0$/);
    assert.match(zeile(r, 'Detection – Resumed'), /: 3 /);
    assert.match(zeile(r, 'Error code is not a reason'), /^ {2}ok /);
    assert.ok(!r.stdout.includes('0300_8016'), 'letzte Fehler erst ab --seit');
    const zeitraum = (x) => (/period (since [^·]+)·/.exec(x.stdout) || [])[1];
    assert.strictEqual(zeitraum(lauf('--seit', gestern.split('.').reverse().join('-'))), zeitraum(r), 'JJJJ-MM-TT wie TT.MM.JJJJ');
    // derselbe Zeitpunkt (vor 3 h, auf die Minute) mit Z, mit +02:00 und als Wandzeit in TZ. Die Wandzeit muss genau
    // einen Zeitpunkt meinen: die doppelte Stunde der Herbst-Umstellung gibt es zweimal (das Werkzeug nimmt die spätere;
    // beide zeigen dieselbe Uhrzeit, der Vergleich wäre dort blind) → Stunde um Stunde zurück. Berlin stellt um 1 h um:
    // nur ±1 h kann dieselbe Wandzeit haben.
    const wandzeit = (ms) => new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(ms)).replace(' ', 'T');
    let vor3 = Math.floor((jetzt - 3 * H) / MIN) * MIN;
    while (wandzeit(vor3 - H) === wandzeit(vor3) || wandzeit(vor3 + H) === wandzeit(vor3)) vor3 -= H;
    const mitZ = lauf('--seit', `${new Date(vor3).toISOString().slice(0, 16)}Z`);
    assert.match(mitZ.stdout, /Prints: 2 /, 'ISO mit Z');
    assert.strictEqual(zeitraum(lauf('--seit', `${new Date(vor3 + 2 * H).toISOString().slice(0, 16)}+02:00`)), zeitraum(mitZ), '±HH:MM');
    assert.strictEqual(zeitraum(lauf('--seit', wandzeit(vor3))), zeitraum(mitZ), 'Wandzeit in TZ');
    assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(datei)).digest('hex'), vorher, 'nur lesend');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Prüfwerkzeug: --seit falsch, in der Zukunft, mehr als 365 Tage zurück oder zusammen mit --tage → Exit 2', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hexfarm-pruefung-'));
  try {
    const jetzt = Date.now();
    const isoTag = (ms) => new Date(ms).toISOString().slice(0, 10);
    const datum = isoTag(jetzt - 26 * H);
    for (const [args, meldung] of [
      [['--seit', '31.02.2026'], /--since needs a date/],
      [['--seit', `${datum.slice(0, 4)}-02-30`], /--since needs a date/],
      [['--seit', 'gestern'], /--since needs a date/],
      [['--seit'], /--since needs a date/],
      [['--seit', `${datum}T24:00`], /--since needs a date/],
      [['--seit', `${datum}T10:00+0100`], /--since needs a date/],
      [['--tage', '3', '--seit', datum], /--days and --since cannot be combined/],
      [['--days', '3', '--since', datum], /--days and --since cannot be combined/],
      [['--since', 'yesterday'], /--since needs a date/],
      [['--seit', datum, '--tage', '3'], /--days and --since cannot be combined/],
      [['--seit', isoTag(jetzt + 48 * H)], /--since lies in the future/],
      [['--seit', isoTag(jetzt - 400 * 24 * H)], /--since at most 365 days back/],
    ]) {
      const r = spawnSync(process.execPath, [WERKZEUG, '--db', path.join(tmp, 'gibtsnicht.db'), ...args], {
        encoding: 'utf8', env: { ...process.env, TZ: 'Europe/Berlin', HOME: tmp },
      });
      assert.strictEqual(r.status, 2, args.join(' '));
      assert.match(r.stderr, meldung, args.join(' '));
    }
    assert.ok(!fs.existsSync(path.join(tmp, 'gibtsnicht.db')), 'legt keine Datenbank an');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
