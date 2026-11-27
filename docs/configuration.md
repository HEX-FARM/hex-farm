# Configuration

**English** · [Deutsch](de/konfiguration.md)

Most things are set in the user interface under *Einstellungen* (settings). The `.env` file holds what HEX-FARM needs
before it starts. With the installer it lives in `~/hex-farm/.env` (readable only by you); the template with explanations
is [`deploy/pi/env.beispiel`](../deploy/pi/env.beispiel), for development [`.env.example`](../.env.example).
After a change: `sudo systemctl restart hex-farm`.

## `.env` values

| Name | Default | Meaning |
|---|---|---|
| `PORT` | `3100` | port HEX-FARM listens on |
| `HOST` | `127.0.0.1` | listening address. Leave it – HEX-FARM is then only reachable on the computer itself and through `tailscale serve`. `0.0.0.0` would make it visible in your LAN. |
| `PUBLIC_URL` | `http://localhost:<PORT>` | the address you open HEX-FARM with, e.g. `https://hexfarm.<tailnet>.ts.net`. Passkeys are bound to this name; set by `install.sh --tailscale`. |
| `HINTER_PROXY` | `0` | `1` only if HEX-FARM runs in a container behind `tailscale serve`: then forwarded client addresses are also trusted from the Docker bridge network (sign-in brake per device). Not needed with the installer. |
| `DATEN_DIR` | `./data` | data folder (database, backups, keys, images); the installer sets it to `~/hex-farm-daten` |
| `TZ` | `Europe/Berlin` | time zone for the display |
| `SESSION_TAGE` | `30` | how many days a sign-in lasts |
| `SESSION_SECRET` | created automatically | key for sign-in cookies. Empty = HEX-FARM creates one in `<DATEN_DIR>/geheim/`. |
| `LOGIN_HASH` | empty | optional password instead of the setup code for the first passkey (`npm run passwort` creates the hash) |
| `VAPID_PRIVAT` | created automatically | push key. Empty = HEX-FARM creates one. A new key means every device has to turn push on again. |
| `PUSH_KONTAKT` | the HTTPS address | contact for the push services (`mailto:` or `https:`) |
| `DRUCKER_<ID>_CODE` | empty | LAN access code per printer, e.g. `DRUCKER_P2S_1_CODE` for the ID `p2s-1`. Easier: enter it in the printer form. The `.env` takes precedence. |
| `PACKSTATION_URL` | empty | address of your [demand source](demand-source.md), e.g. `http://127.0.0.1:3000`; empty = off |
| `PACKSTATION_MIN` | `5` | minutes between two requests to the demand source |
| `BEDARFSQUELLE_NAME` | `Bedarfsquelle` | name of the demand source in the user interface |
| `DRUCKER_DATEI` | empty | JSON list of printers for the very first start only (while the database has no printers) |
| `HMS_TEXTE` | `<DATEN_DIR>/hms_texte.json` | Bambu's message texts, see below |
| `PUSHALL_MIN` | `10` | full status request to Bambu printers at most every N minutes |
| `KAMERA_MAX_PARALLEL` | `8` | at most this many camera connections via `ffmpeg` at the same time |
| `KAMERA_MAX_6000` | `4` | at most this many port-6000 cameras (A1/A2L) at the same time |
| `KAMERA_RTSPS_MODUS` | `live` | P2S camera: `live` (2 frames/s) or `standbild` (key frames only, less CPU) |
| `FFMPEG` | `ffmpeg` | path to `ffmpeg` |
| `LOGIN_AUS`, `SIM_ALLE`, `SIM_TEMPO` | off | development only, see [Development](development.md). HEX-FARM refuses to start with `LOGIN_AUS=1` behind a proxy or with an HTTPS address. |

## The data folder

| Content | |
|---|---|
| `hexfarm.db` | the database (SQLite) – printers, log, catalog, filament, maintenance |
| `backup/` | a copy of the database every day, the last 14 |
| `geheim/` | keys created by HEX-FARM and the access codes from the printer form (folder 0700, files 0600). Do not delete: a new sign-in key signs out every device, a new push key requires turning on push again on every device. |
| `bilder/` | pictures of print files you uploaded in the catalog |
| `hms_texte.json` | optional, Bambu's message texts |
| `produktmix.csv` | optional, your catalog for the import |

The installer additionally backs up the database before every update to `~/hex-farm/sicherungen` (outside the data folder,
which the service may write to).

**Never put the data folder into a sync folder** (Nextcloud, Dropbox …): the database's WAL files and syncing do not mix.

## Start values

A new installation starts neutral: default material PLA, no brand and colour, 1000 g per roll, 14 days filament lead time,
no minimum quantities. Everything can be changed under *Einstellungen → Betrieb* (operation).

## Printers

HEX-FARM creates no printers on its own. Add them under *Einstellungen → Drucker* (settings → printers). For a prepared list
there is `DRUCKER_DATEI` – it is used only on the very first start. Example with made-up values:
[`seed/demo-drucker.json`](../seed/demo-drucker.json).

## Printer message texts

Bambu printers report errors and hints as codes (HMS). HEX-FARM has its own short texts for the frequent ones. Bambu's full
German table is Bambu's property and therefore not part of HEX-FARM: if you want it, create `hms_texte.json` with
[`tools/hms-texte.js`](../tools/hms-texte.js) (instructions at the top of the file) and put it into the data folder, or point
`HMS_TEXTE` to it. *Einstellungen → System* shows which table is in use. Without the table, each code links to the Bambu wiki.

## Catalog import

Parts, print files and articles can be imported from a CSV file (`produktmix.csv` in the data folder or via
*Katalog → Import*). Format with made-up products: [`seed/produktmix.beispiel.csv`](../seed/produktmix.beispiel.csv).
The import can be repeated: filled fields overwrite, empty ones leave the catalog unchanged; patterns learned in the log
are kept.
