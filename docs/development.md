# Development

**English** · [Deutsch](de/entwicklung.md)

Node.js (20 or newer, 22/24 recommended), Express, server-rendered pages, SQLite (better-sqlite3), MQTT. No build step,
no framework, nothing loaded from other websites.

## Run it

```bash
npm install                    # once
npm run dev                    # all printers simulated (seed/demo-drucker.json), no login → http://localhost:3100
npm test                       # all tests, including the publication check (fails on any finding)
```

- `SIM_SPEED=600 npm run dev` plays the simulation in fast motion: 10 simulated minutes per real second.
- `node tools/sim-verlauf.js 30` writes 30 days of simulated history into `data-dev` (for statistics, log, maintenance).
- **Try passkeys:** use `http://localhost:3100`, not `127.0.0.1` – Chrome treats localhost as a secure origin. With
  `LOGIN_OFF=1` you can add passkeys under *Settings → Access & devices*. For the real flow start with `LOGIN_OFF=0` and
  get a setup code with `DATA_DIR=./data-dev node tools/zugang-notfall.js` (it never appears in the log).
- `UI_LANGUAGE=de npm run dev` shows the German interface (otherwise the choice under *Settings → Appearance*).
- Development data lives in `data-dev/` (not in git).

## Screenshots and UI check

```bash
npm run screenshots            # docs/bilder/*.webp – desktop and phone, dark theme, English
npm run screenshots -- --sprache de   # the same in German → docs/bilder/de/
node tools/ui-pruefung.js      # checks every page of a running simulation in Chrome (phone/desktop, light/dark)
```

`tools/screenshots.js` starts HEX-FARM in-process on `127.0.0.1` with its own temporary data folder, creates made-up demo
data (`tools/demo-daten.js`: demo printers, the example catalog, 30 days of history, spools, queue, maintenance), freezes the
five demo printers in fixed states and photographs the pages with headless Chrome. Chrome runs with its own empty profile
that is deleted afterwards; it is controlled through the DevTools protocol over a pipe – no extra packages.

## Project layout

| Folder | Content |
|---|---|
| `src/drucker/` | normal form (contract), manager, adapters (bambu, moonraker, creality, sim, manuell), certificate pinning, `nurLesen.js` – the only place that sends anything to printers |
| `src/jobs/` | job detection (state machine), log, bookings without double counting |
| `src/katalog/`, `src/plan/` | file name matching, demand, print plan, queue, stock |
| `src/filament/` | spools, slots, consumption, orders |
| `src/wartung/` | maintenance programme by print hours, logbook |
| `src/kamera/` | relay per printer, ffmpeg and port-6000 sources, TLS proxy |
| `src/statistik/` | key figures and charts (HTML/CSS) |
| `src/web/` | pages (server-rendered), SSE, sign-in/passkeys (`auth.js`, `passkey.js`, `cbor.js`), `public/app.js` |
| `src/sprache/` | interface languages: `t()` and friends, `de.json` (English text → German) |
| `src/push/` | Web Push: `webpush.js` (VAPID, RFC 8291 – the only place with outgoing `https`), `melder.js` (rules), `index.js` (service) |
| `src/packstation/` | demand source (HTTP): `lesen.js` (the only place, GET only), `index.js` (service) – contract: [demand-source.md](demand-source.md) |
| `seed/` | demo printer list and example catalog (made up), catalog import |
| `install.sh` | installer for releases, see [installation](installation.md) |
| `deploy/pi/` | Raspberry Pi from source: systemd service, pre-check, installation, transfer, backup and rollback |
| `tools/` | capture, camera probe, printer discovery (listens only), UI check, screenshots, publication check, release build, setup/emergency code, password and VAPID (both optional) |

## Rules built into the code

1. **Read-only.** For Bambu, `src/drucker/nurLesen.js` allows only `pushall` and `get_version`; for Moonraker only GET on a
   fixed list of paths. Tests make sure `.publish(` appears nowhere else. *Settings → Read-only record* lists every
   message that went to a printer.
2. **Secrets only on the HEX-FARM computer**, in the `.env` or in `<DATA_DIR>/geheim/` – never in the database, git, a log or a page.
3. **Outgoing only printers, demand source and push.** `fetch(` appears in `src/` only in `src/packstation/lesen.js` and
   `nurLesen.js`, `https` only in `src/push/webpush.js` (tests check both).
4. **The user interface loads nothing from outside.** Every text is escaped; the CSP allows only HEX-FARM's own scripts.
5. **No real data** in tests, examples or commits, and **no foreign texts** (e.g. manufacturers' message tables).

## Languages

The interface is English with German as a choice (one language per installation, setting `sprache`; `UI_LANGUAGE` in the
`.env` wins). Every visible text is written in English in the code and wrapped: `t('Plate is clear')`,
`t('{n} to clear', { n })`, `tn(n, 'one plate', '{n} plates')`; `tx`/`th` escape for HTML, `T()` only marks a text that is
translated when shown. [`src/sprache/de.json`](../src/sprache/de.json) maps each English text to its German wording.
`test/sprache.test.js` fails if a text has no German entry, an entry is unused or the placeholders differ, and
`test/englisch.test.js` renders every page in English and looks for German leftovers. The tests themselves run in German
(`test/helfer/deutsch.js`). Log messages, the installer and the tools are always English; names in the code stay German.

## Publication check

`node tools/veroeffentlichung-pruefen.js` looks for private IP addresses, tailnet names, serial numbers, e-mail addresses,
private keys, secrets with values, Mac paths, foreign tables and the entries of your own blocklist (`--sperrliste`, also in
file names), and for word sequences from foreign texts (`--fremdtexte`). The report names only file:line and kind, never the
value. `npm test` runs it over the whole repository and fails on any finding; `tools/release-bauen.sh` additionally checks
exactly the files of the release (`--streng`) and builds no archive if anything is found.

## Releases

```bash
bash tools/release-bauen.sh --arbeitsstand --ziel /tmp/probe            # test build from the working tree (never publish)
bash tools/release-bauen.sh --signieren <private-key> --repo owner/name  # real release from a clean HEAD
```

A real release needs the blocklist, a clean git state and the signing key whose fingerprint is in [SECURITY.md](../SECURITY.md).
The archive contains no tests, no `.github` and no screenshots, has neutral owners and no build time.

## Raspberry Pi from source

The normal way is the [installer](installation.md). For developers there is the way from your own computer via rsync –
`install.sh` does not touch a HEX-FARM installed like this. It runs as systemd service `hex-farm`, listens only on
`127.0.0.1` and has fixed limits (512 MB, 1.5 cores, low priority).

1. **Pre-check**, read-only: `ssh <pi> 'bash -s' < deploy/pi/vorab-pruefen.sh`
2. **Target** (once, on your computer): `echo 'ZIEL=<ssh-target>' > deploy/pi/lokal.env` – the file is not in git.
3. **Transfer and install:** `bash deploy/pi/uebertragen.sh` (first with `PROBE=1` to look), then
   `ssh -t <pi> bash hex-farm/deploy/pi/installieren.sh`. `uebertragen.sh` backs up code and database on the Pi first;
   roll back with `deploy/pi/zurueck.sh <stamp>`.
4. **Access:** put `PUBLIC_URL` into `~/hex-farm/.env` (template `deploy/pi/env.beispiel`), run
   `tailscale serve --bg --https=443 http://127.0.0.1:3100`, get a setup code
   (`ssh -t <pi> 'cd ~/hex-farm && node tools/zugang-notfall.js'`), sign in, create a passkey and turn on push.
5. **Printers** under *Settings → Printers*.

Find printers in the LAN (only listens): `ssh <pi> 'node - --seconds 30' < tools/drucker-finden.js`

## Contributing

See [CONTRIBUTING.md](../CONTRIBUTING.md).
