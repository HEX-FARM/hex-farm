// .env-Namen (0.11.0): englische Namen, die früheren deutschen gelten weiter – eine .env von vor 0.11.0 (wie die der
// Farm) ergibt dieselbe Konfiguration; steht beides da, gilt der englische Name. Schalter verstehen auch yes/on.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const WURZEL = path.join(__dirname, '..');
const SCHLUESSEL = ['DATEN_DIR', 'LOGIN_AUS', 'SESSION_TAGE', 'HINTER_PROXY', 'VAPID_PRIVAT', 'PUSH_KONTAKT', 'PACKSTATION_URL',
  'PACKSTATION_MIN', 'BEDARFSQUELLE_NAME', 'DRUCKER_DATEI', 'HMS_TEXTE', 'KAMERA_MAX_PARALLEL', 'KAMERA_MAX_6000', 'KAMERA_RTSPS_MODUS',
  'SIM_ALLE', 'SIM_TEMPO'];

// config in einem eigenen Prozess laden (ohne .env aus dem Arbeitsordner: cwd = tmp)
function laden(env) {
  const r = spawnSync(process.execPath, ['-e', `const c = require(${JSON.stringify(path.join(WURZEL, 'src', 'config'))});
    process.stdout.write(JSON.stringify({ ...Object.fromEntries(${JSON.stringify(SCHLUESSEL)}.map((k) => [k, c[k]])),
      code: c.envCodeFuer('p2s-1'), name: c.envName('p2s-1', 'CODE') }));`],
  { encoding: 'utf8', cwd: os.tmpdir(), env: { PATH: process.env.PATH, ...env } });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const ALT = {
  DATEN_DIR: '/srv/farm-daten', LOGIN_AUS: 'ja', SESSION_TAGE: '7', HINTER_PROXY: 'an', VAPID_PRIVAT: 'vp', PUSH_KONTAKT: 'mailto:a@example.org',
  PACKSTATION_URL: 'http://127.0.0.1:3000', PACKSTATION_MIN: '9', BEDARFSQUELLE_NAME: 'Lager', DRUCKER_DATEI: '/srv/drucker.json',
  HMS_TEXTE: '/srv/hms.json', KAMERA_MAX_PARALLEL: '1', KAMERA_MAX_6000: '2', KAMERA_RTSPS_MODUS: 'standbild', SIM_ALLE: '1', SIM_TEMPO: '30',
  DRUCKER_P2S_1_CODE: 'test-alt-1',
};
const NEU = {
  DATA_DIR: '/srv/farm-daten', LOGIN_OFF: 'yes', SESSION_DAYS: '7', BEHIND_PROXY: 'on', VAPID_PRIVATE: 'vp', PUSH_CONTACT: 'mailto:a@example.org',
  DEMAND_SOURCE_URL: 'http://127.0.0.1:3000', DEMAND_SOURCE_MIN: '9', DEMAND_SOURCE_NAME: 'Lager', PRINTERS_FILE: '/srv/drucker.json',
  HMS_TEXTS: '/srv/hms.json', CAMERA_MAX_PARALLEL: '1', CAMERA_MAX_6000: '2', CAMERA_RTSPS_MODE: 'still', SIM_ALL: 'true', SIM_SPEED: '30',
  PRINTER_P2S_1_CODE: 'test-alt-1',
};
const ERWARTET = {
  DATEN_DIR: '/srv/farm-daten', LOGIN_AUS: true, SESSION_TAGE: 7, HINTER_PROXY: true, VAPID_PRIVAT: 'vp', PUSH_KONTAKT: 'mailto:a@example.org',
  PACKSTATION_URL: 'http://127.0.0.1:3000', PACKSTATION_MIN: 9, BEDARFSQUELLE_NAME: 'Lager', DRUCKER_DATEI: '/srv/drucker.json',
  HMS_TEXTE: '/srv/hms.json', KAMERA_MAX_PARALLEL: 1, KAMERA_MAX_6000: 2, KAMERA_RTSPS_MODUS: 'standbild', SIM_ALLE: true, SIM_TEMPO: 30,
  code: 'test-alt-1',
};

test('.env von vor 0.11.0 (alte Namen) und mit neuen Namen ergeben dieselbe Konfiguration', () => {
  assert.deepStrictEqual(laden(ALT), { ...ERWARTET, name: 'DRUCKER_P2S_1_CODE' }, 'alte Namen; angezeigt wird der Name, unter dem der Code steht');
  assert.deepStrictEqual(laden(NEU), { ...ERWARTET, name: 'PRINTER_P2S_1_CODE' });
});

test('.env: der englische Name gilt vor dem früheren, leer zählt als nicht gesetzt; ohne Angabe die Vorgaben', () => {
  const beide = laden({ DATA_DIR: '/neu', DATEN_DIR: '/alt', SIM_SPEED: '', SIM_TEMPO: '5', PRINTER_P2S_1_CODE: 'test-neu-1', DRUCKER_P2S_1_CODE: 'test-alt-1' });
  assert.strictEqual(beide.DATEN_DIR, '/neu');
  assert.strictEqual(beide.SIM_TEMPO, 5);
  assert.strictEqual(beide.code, 'test-neu-1');
  assert.strictEqual(beide.name, 'PRINTER_P2S_1_CODE');
  const leer = laden({});
  assert.strictEqual(leer.DATEN_DIR, path.join(WURZEL, 'data'));
  assert.strictEqual(leer.LOGIN_AUS, false);
  assert.strictEqual(leer.KAMERA_RTSPS_MODUS, 'live');
  assert.strictEqual(leer.PACKSTATION_MIN, 5);
  assert.strictEqual(leer.code, '');
  assert.strictEqual(leer.name, 'PRINTER_P2S_1_CODE');
  assert.strictEqual(laden({ LOGIN_OFF: 'no' }).LOGIN_AUS, false);
  assert.strictEqual(laden({ SIM_ALL: ' ON ' }).SIM_ALLE, true);
});
