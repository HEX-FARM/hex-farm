const test = require('node:test');
const assert = require('node:assert');
const { testDb, stillesLog } = require('./helfer/testDb');
const auth = require('../src/web/auth');
const { kachelInfo, kachelKopf, kachel } = require('../src/web/kachel');
const { leererZustand, ampelFuer, gesamtAmpel } = require('../src/drucker/normalform');
const { Manager } = require('../src/drucker/manager');
const SimAdapter = require('../src/drucker/adapter/sim');

test('Migrationen legen alle Tabellen an und sind wiederholbar', () => {
  const d = testDb();
  const tabellen = d.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['drucker', 'job', 'lagerbuchung', 'spule', 'spulenbuchung', 'druckdatei', 'einstellung']) {
    assert.ok(tabellen.includes(t), t);
  }
  const stand = d.pragma('user_version', { simple: true });
  assert.ok(stand >= 2);
  require('../src/db').migrieren(d); // zweiter Lauf ändert nichts
  assert.strictEqual(d.pragma('user_version', { simple: true }), stand);
});

test('Nur ein offener Job je Drucker (Teil-Index)', () => {
  const d = testDb();
  const ein = d.prepare("INSERT INTO job (drucker_id, fingerabdruck) VALUES ('p2s-1', ?)");
  ein.run('a');
  assert.throws(() => ein.run('b'), /UNIQUE/);
  d.prepare("UPDATE job SET ergebnis = 'fertig' WHERE fingerabdruck = 'a'").run();
  ein.run('b');
  assert.throws(() => d.prepare("INSERT INTO job (drucker_id, fingerabdruck, ergebnis) VALUES ('p2s-1', 'a', 'fertig')").run(), /UNIQUE/);
});

test('Passwort-Hash und Cookie', () => {
  const h = auth.hashErzeugen('ein-langes-passwort', 1024);
  assert.ok(auth.passwortPruefen('ein-langes-passwort', h));
  assert.ok(!auth.passwortPruefen('falsch', h));
  assert.ok(!auth.passwortPruefen('x', 'kaputt'));
  const c = auth.cookieWert('geheim', 1);
  assert.ok(auth.cookieGueltig('geheim', c));
  assert.ok(!auth.cookieGueltig('anderes', c));
  assert.ok(!auth.cookieGueltig('geheim', c.replace(/.$/, (x) => (x === 'a' ? 'b' : 'a'))));
  assert.ok(!auth.cookieGueltig('geheim', auth.cookieWert('geheim', -1)));
  assert.ok(!auth.cookieGueltig('geheim', '123.zzz'));
  assert.strictEqual(auth.sichererPfad('//boese.de'), '/');
  assert.strictEqual(auth.sichererPfad('https://x'), '/');
  assert.strictEqual(auth.sichererPfad('/druckplan?a=1'), '/druckplan?a=1');
});

test('Kachel escapt Dateinamen und Fehlertexte', () => {
  const z = { ...leererZustand('p2s-1'), online: true, status: 'druckt', prozent: 10, restMin: 5,
    datei: '<img src=x onerror=alert(1)>', fehler: [{ code: '<b>', text: '"><script>' }],
    slots: [{ slot: 'A1', material: '<i>', farbe: 'red;background:url(x)', restProzent: 5, aktiv: true }] };
  const d = { id: 'p2s-1', name: '<P2S>', modell: 'P2S', kamera: 'rtsps' };
  const e = { drucker: d, zustand: z, ampel: 'gruen' };
  const html = kachelKopf(e) + kachelInfo(e) + kachel(e);
  assert.ok(!/<img src=x/.test(html));
  assert.ok(!/<script>/.test(html));
  assert.ok(html.includes('&lt;b&gt;'), 'HMS-Code escapt');
  assert.ok(html.includes('&lt;P2S&gt;'), 'Name escapt');
  assert.ok(kachelKopf(e).includes('&lt;P2S&gt;'), 'Name steht im Statusband');
  // AMS-Fach (A1) wird nur gezeigt, weil der Drucker es meldet – Material escapt, ungültige Farbe nie ins style
  assert.ok(html.includes('<b>A1</b> &lt;i&gt; · 5 %'), 'AMS-Fach escapt');
  assert.ok(!/url\(x\)/.test(html), 'ungültige Farbe darf nicht ins style');
  const nurExtern = kachelInfo({ ...e, zustand: { ...z, slots: [{ slot: 'ext', material: 'PETG', farbe: null, restProzent: null, aktiv: true }] } });
  assert.ok(!/class="ams/.test(nurExtern), 'keine Fach-Chips für die externe 5-kg-Rolle (Betrieb ohne AMS)');
  assert.match(kachel(e), /^<article class="dk g-druckt ampel-gruen" id="k-p2s-1" data-id="p2s-1" data-gruppe="druckt" data-name="&lt;P2S&gt;" data-suche="&lt;p2s&gt; &lt;img src=x onerror=alert\(1\)&gt;">/,
    'HMS ohne Stufe, druckt weiter = keine Störung; Name und Suchtext escapt');
  assert.match(kachel({ ...e, zustand: { ...z, status: 'pause' } }), /^<article class="dk g-stoerung ampel-gruen" id="k-p2s-1" data-id="p2s-1" data-gruppe="stoerung" /,
    'HMS ohne Stufe bei angehaltenem Drucker = Störung');
});

test('Ampel und Gesamt-Ampel', () => {
  const d = { bekannt_hinweis: null };
  assert.strictEqual(ampelFuer(d, leererZustand('x')), 'rot');
  assert.strictEqual(ampelFuer({ bekannt_hinweis: 'ok' }, leererZustand('x')), 'grau');
  assert.strictEqual(ampelFuer(d, { ...leererZustand('x'), online: true, status: 'druckt' }), 'gruen');
  assert.strictEqual(ampelFuer(d, { ...leererZustand('x'), online: true, status: 'fertig' }), 'gelb');
  assert.strictEqual(ampelFuer(d, { ...leererZustand('x'), status: 'manuell' }), 'grau');
  const laeuft = { ...leererZustand('x'), online: true, status: 'druckt' };
  assert.strictEqual(ampelFuer(d, { ...laeuft, fehler: [{ code: 'a', stufe: 'info' }] }), 'gruen', 'Info-HMS ohne Wirkung');
  assert.strictEqual(ampelFuer(d, { ...laeuft, fehler: [{ code: 'a', stufe: 'normal' }] }), 'gelb');
  // schwer (ernst, fatal, ohne Stufe): rot nur, solange der Drucker steht – druckt er weiter, ist er fertig oder frei: gelb
  assert.strictEqual(ampelFuer(d, { ...laeuft, fehler: [{ code: 'a', stufe: 'ernst' }] }), 'gelb', 'druckt weiter = Warnung');
  assert.strictEqual(ampelFuer(d, { ...laeuft, fehler: [{ code: 'a', stufe: 'fatal' }] }), 'gelb');
  assert.strictEqual(ampelFuer(d, { ...laeuft, fehler: [{ code: 'a' }] }), 'gelb', 'ohne Stufe, druckt weiter');
  assert.strictEqual(ampelFuer(d, { ...laeuft, status: 'fertig', fehler: [{ code: 'a', stufe: 'ernst' }] }), 'gelb');
  assert.strictEqual(ampelFuer(d, { ...laeuft, status: 'bereit', fehler: [{ code: 'a', stufe: 'fatal' }] }), 'gelb');
  const steht = { ...laeuft, status: 'pause' };
  assert.strictEqual(ampelFuer(d, { ...steht, fehler: [{ code: 'a', stufe: 'ernst' }] }), 'rot', 'angehalten');
  assert.strictEqual(ampelFuer(d, { ...steht, fehler: [{ code: 'a' }] }), 'rot', 'ohne Stufe = rot');
  assert.strictEqual(ampelFuer(d, { ...steht, fehler: [{ code: 'a', stufe: 'normal' }] }), 'gelb');
  assert.strictEqual(ampelFuer(d, { ...steht, fehler: [{ code: '0300_8001' }, { code: 'a', stufe: 'ernst' }] }), 'gelb', 'Pause aus der Druckdatei');
  assert.strictEqual(ampelFuer(d, { ...laeuft, status: 'fehler' }), 'rot', 'gestoppt');
  assert.strictEqual(ampelFuer({ bekannt_hinweis: 'ok' }, { ...steht, fehler: [{ code: 'a', stufe: 'ernst' }] }), 'gelb', 'bekannt dämpft');
  assert.strictEqual(gesamtAmpel(['grau', 'gruen']), 'gruen');
  assert.strictEqual(gesamtAmpel(['grau', 'grau']), 'gruen');
  assert.strictEqual(gesamtAmpel(['gruen', 'rot', 'gelb']), 'rot');
});

test('KI-Kamera meldet „Düse verstopft", der Drucker druckt weiter: Druckt mit gelber Meldung, keine Störung; fertig → Platte abnehmen; hält er an → Störung', () => {
  const { normalisieren } = require('../src/drucker/normalisieren');
  const melder = require('../src/push/melder');
  const { gruppeFuer } = require('../src/web/dringlichkeit');
  const d = { id: 'p2s-3', name: 'P2S-3', modell: 'P2S', printflow: 0, bekannt_hinweis: null };
  const hms = [{ attr: 0x0c000300, code: 0x0002001c }]; // 0C00_0300_0002_001C, Stufe ernst
  const stand = (gcode_state, extra = {}) => normalisieren({ print: { gcode_state, mc_percent: 79, mc_remaining_time: 139, subtask_name: 'Schiene', task_id: '7', ...extra } },
    { id: d.id, online: true, sync: true, zeit: 1, modell: d.modell });
  const ansicht = (z) => {
    const e = { drucker: d, zustand: z, ampel: ampelFuer(d, z) };
    return { gruppe: gruppeFuer(e), ampel: e.ampel, leicht: /class="hms leicht"/.test(kachel(e)) };
  };
  const druckt = stand('RUNNING', { hms });
  assert.deepStrictEqual(druckt.fehler.map((f) => [f.code, f.stufe]), [['0C00_0300_0002_001C', 'ernst']]);
  assert.deepStrictEqual(ansicht(druckt), { gruppe: 'druckt', ampel: 'gelb', leicht: true }, 'Meldung gelb auf der Karte');
  assert.deepStrictEqual(ansicht(stand('FINISH', { mc_percent: 100, hms })), { gruppe: 'abnehmen', ampel: 'gelb', leicht: true });
  assert.deepStrictEqual(ansicht(stand('PAUSE', { hms })), { gruppe: 'stoerung', ampel: 'rot', leicht: false });
  // Push: im Druck nichts, beim Anhalten genau eine Störung
  const m = melder.neuerMerker();
  melder.zustandPruefen(m, d, stand('RUNNING'), 1000);
  assert.deepStrictEqual(melder.zustandPruefen(m, d, druckt, 2000), []);
  assert.deepStrictEqual(melder.zustandPruefen(m, d, stand('PAUSE', { hms }), 3000).map((x) => [x.kategorie, x.titel]), [['stoerung', 'P2S-3: Störung']]);
});

test('Manager mit Sim-Adaptern: Zustände, Statusverlauf, Platte leer', async () => {
  const d = testDb();
  const m = new Manager({ db: d, config: { SIM_ALLE: true, SIM_TEMPO: 60, codeFuer: () => '' }, log: stillesLog });
  m.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(m.liste().length, 3);
  assert.ok(m.liste().every((e) => e.zustand.online));
  const n = d.prepare('SELECT COUNT(*) n FROM status_intervall WHERE bis IS NULL').get().n;
  assert.strictEqual(n, 3);
  // p2s-1 in „fertig" zwingen und Platte leeren
  const fertig = { ...m.zustaende.get('p2s-1'), status: 'fertig', datei: 'x.3mf', jobKennung: { startZeit: 123, taskId: null, moonrakerJobId: null } };
  m.zustandEmpfangen('p2s-1', fertig);
  assert.strictEqual(m.eintrag('p2s-1').zustand.status, 'fertig');
  m.platteLeer('p2s-1');
  assert.strictEqual(m.eintrag('p2s-1').zustand.status, 'bereit');
  // PrintFlow braucht kein „Platte leer"
  m.zustandEmpfangen('a1-1', { ...m.zustaende.get('a1-1'), status: 'fertig' });
  assert.strictEqual(m.eintrag('a1-1').zustand.status, 'bereit');
  m.stop();
});

test('Sim-Adapter: Verbindungsabbruch mit Wiederkehr, Fehler, Pause und Rückkehr nach „bereit" – gesteuert', () => {
  const werte = [];
  const s = new SimAdapter({ id: 's', modell: 'P2S', printflow: 0 }, { config: { SIM_TEMPO: 60 }, zufall: () => (werte.length ? werte.shift() : 0.5) });
  const z = [];
  s.on('zustand', (x) => z.push(x));
  s.z.online = true; s.z.sync = true;
  s.druckBeginnen(0.5);
  s.z.slots[0].restProzent = 50;
  const letzter = () => z[z.length - 1];

  // Verbindung bricht ab (Zufall 0) und kommt nach der Offline-Zeit zurück – erst unvollständig, dann vollständig
  werte.push(0, 0); // Abbruch, Dauer 5 min
  s.tick(1);
  assert.deepStrictEqual([s.phase, letzter().status, letzter().online], ['offline', 'offline', false]);
  s.tick(2);
  assert.strictEqual(z.length, 1, 'während offline nichts senden');
  s.tick(4);
  assert.deepStrictEqual(z.slice(1).map((x) => [x.online, x.sync, x.status]), [[true, false, 'druckt'], [true, true, 'druckt']]);
  assert.ok(letzter().slots[0].restProzent < 50, 'Rolle nimmt beim Drucken ab');

  // Fehler beim Drucken → nach der Fehlerzeit wieder bereit, Fehlerliste leer
  werte.push(0.5, 0, 0); // kein Abbruch, Fehler, Dauer 30 min
  s.tick(1);
  assert.deepStrictEqual([letzter().status, letzter().fehler.length], ['fehler', 1]);
  s.tick(31);
  assert.deepStrictEqual([letzter().status, letzter().fehler], ['bereit', []]);
  assert.strictEqual(letzter().prozent, null);

  // Pause mitten im Druck → danach weiter drucken
  s.druckBeginnen(0.5);
  werte.push(0.5, 0.5, 0, 0); // kein Abbruch, kein Fehler, Pause, Dauer 10 min
  s.tick(1);
  assert.strictEqual(letzter().status, 'pause');
  s.tick(11);
  assert.strictEqual(letzter().status, 'druckt');
  // unbekannte Phase: nur senden
  s.phase = 'wartung';
  s.tick(1);
  assert.strictEqual(letzter().status, 'wartung');
});

test('Sim-Adapter durchläuft einen kompletten Druck deterministisch', () => {
  let i = 0;
  const folge = [0.9, 0, 0, 0.5, 0.5, 0.5, 0.5];
  const zufall = () => { const v = folge[i % folge.length]; i += 1; return v > 0.99 ? 0.99 : v; };
  const s = new SimAdapter({ id: 's', modell: 'P2S', printflow: 0 }, { config: { SIM_TEMPO: 60 }, zufall: () => 0.5 });
  const status = [];
  s.on('zustand', (z) => status.push(z.status));
  s.z.online = true; s.z.sync = true;
  s.phaseSetzen('bereit', 1);
  for (let k = 0; k < 2000; k += 1) s.tick(1);
  assert.ok(status.includes('vorbereiten'));
  assert.ok(status.includes('druckt'));
  assert.ok(status.includes('fertig'));
  void zufall;
});
