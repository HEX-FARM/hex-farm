# Installing HEX-FARM

**English** · [Deutsch](de/installation.md)

First time? [Getting started](getting-started.md) covers the same ground at a slower pace. This page is the reference.

HEX-FARM runs permanently on a small computer in the same network as your printers – a Raspberry Pi is easiest. You open
it in the browser on your Mac, iPhone or PC through a secure HTTPS address in your own tailnet and sign in with a passkey
(Touch ID, Face ID, Windows Hello). HEX-FARM **only reads**: it sends nothing but status requests to the printers.

## Requirements

- **Computer:** Raspberry Pi 4 or 5 (2 GB RAM is enough) with *Raspberry Pi OS Lite (64-bit)* – or another Linux computer
  with systemd. It runs around the clock in the same LAN as the printers (preferably wired).
- **Node.js 22 or 24** with npm (20 still runs but has had no security updates since the end of April 2026). Raspberry Pi
  OS only ships Node 18 via `apt`; get a current version from NodeSource, for example (see below).
- **Tailscale** (free for personal use): you reach HEX-FARM over HTTPS from your devices without opening anything to the
  internet. Passkeys and push messages need HTTPS.
- **ffmpeg (optional)** – only for cameras that deliver RTSPS (e.g. Bambu P2S) or for camera URLs.
- For every Bambu printer: IP address (fixed in your router), serial number and the **LAN access code** from the display.
  “LAN only” and developer mode are not needed – Bambu Handy and the cloud keep working.

## 1. Prepare the computer

```bash
sudo apt update && sudo apt install -y curl ffmpeg openssh-client
# Node.js 22 (NodeSource)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
# Tailscale – then sign in in the browser
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

In the Tailscale admin console (DNS) switch on **MagicDNS** and **HTTPS certificates**. The computer is then reachable as
e.g. `https://hexfarm.<your-tailnet>.ts.net`.

## 2. Install

Download the installer, look at it and run it – as a normal user, not as root (it asks for `sudo` where needed):

```bash
curl -fsSLO https://github.com/HEX-FARM/hex-farm/releases/latest/download/install.sh
less install.sh            # see what it does
bash install.sh --probe    # shows everything, changes nothing
bash install.sh --tailscale
```

The installer first verifies the **signature** of `SHA256SUMS` (with the HEX-FARM public key built into it,
`ssh-keygen -Y verify`) and then the checksum of the archive. If anything does not match, it installs nothing.

### Verify a release yourself

Recommended the first time: the key in the installer must be the one from [SECURITY.md](../SECURITY.md).

```bash
ssh-keygen -l -f <(grep '^SCHLUESSEL=' install.sh | cut -d'"' -f2)
# expected: 256 SHA256:jtVQygAm+YR521bZFBV0nAojIkljAsLNtK/rbS+YMek no comment (ED25519)
```

A downloaded release (archive, `SHA256SUMS` and `SHA256SUMS.sig` in the same folder):

```bash
echo 'hex-farm-release ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKI5XSSEqmJaV/LNCzkUO3+zMFif2XdT6rAeGnOSmkjF' > allowed
ssh-keygen -Y verify -f allowed -I hex-farm-release -n hex-farm-release -s SHA256SUMS.sig < SHA256SUMS
sha256sum -c SHA256SUMS
```

Offline or for a specific file: put the release archive, `SHA256SUMS` and `SHA256SUMS.sig` into the same folder and run
`bash install.sh --datei hex-farm-<version>.tar.gz`.

### What goes where

| What | Where |
|---|---|
| program, one folder per version | `~/hex-farm/versionen/<version>`, link `~/hex-farm/aktuell` |
| settings (readable only by you) | `~/hex-farm/.env` (template with explanations) |
| database, backups, keys | `~/hex-farm-daten` – kept on every update |
| database backup before every update (the five newest) | `~/hex-farm/sicherungen` |
| the installer itself, for later updates | `~/hex-farm/install.sh` |
| service (starts with the computer, limited to 512 MB and 1.5 cores) | `hex-farm.service` |
| command for the most common tasks | `hex-farm` |
| with `--tailscale`: HTTPS in the tailnet → `127.0.0.1:3100` | `tailscale serve`, `PUBLIC_URL` in the `.env` |

HEX-FARM listens only on the computer itself (`127.0.0.1`); from outside it is only reachable through `tailscale serve`.
The service runs sandboxed: of your home folder it sees only the program (read) and the data folder (write), no devices,
no rights to change the system. What the service may do is defined in the installer itself, not in the archive.

## 3. First sign-in

At the end the installer prints a **setup code** (valid for 60 minutes, once). Open the HTTPS address on your Mac or
iPhone, enter the code and create a **passkey** right away. From then on you sign in with the passkey only. The code never
appears in the log – it is created directly in the database when you run `hex-farm zugang` (the installer does this for
you the first time).

- Code expired or lost: `hex-farm zugang` prints a new one.
- More devices: *Einstellungen → Geräte & Passkeys* (Settings → Devices & passkeys).
- No device with a passkey at hand: `hex-farm zugang` then prints an **emergency code** (15 minutes) to create a passkey on
  the new device.

## 4. Add printers

*Einstellungen → Drucker → Drucker hinzufügen* (Settings → Printers → Add printer): ID (e.g. `p2s-1`), name, model,
connection (Bambu, Moonraker, Creality), IP address, serial number, camera and, for Bambu, the **access code**. HEX-FARM
keeps the codes in the data folder (`geheim/`, readable only by HEX-FARM) and never shows them again. If you prefer, put
them into the `.env` instead (`DRUCKER_<ID>_CODE`, takes precedence).

On the first connection HEX-FARM remembers the **certificate** of every Bambu printer and checks it every time before the
access code is sent. The camera has to present the same certificate as the status connection. If a device with a different
certificate suddenly answers at the address, the code is not sent and the card shows “Zertifikat des Druckers hat sich
geändert” (the printer's certificate has changed). If you reset or replaced the printer, accept the new certificate under
*Einstellungen → Drucker* (with Touch ID). Otherwise: check what is connected to your network.

Which Bambu printers are in the network (only listens, sends nothing):

```bash
node ~/hex-farm/aktuell/tools/drucker-finden.js --sekunden 30
```

## 5. Push messages

*Einstellungen → Push-Meldungen → auf diesem Gerät einschalten* (turn on for this device). On an iPhone (iOS 16.4 or newer)
first add HEX-FARM to the home screen in Safari (*Share → Add to Home Screen*) and open it from there. HEX-FARM creates the
push key itself.

## 6. Start values and printer messages

- *Einstellungen → Betrieb* (Settings → Operation): default material, brand, colour and roll weight for incoming rolls,
  filament lead time, target print hours. A new installation starts with PLA, 1000 g and 14 days.
- Bambu's German message texts (HMS) are not part of HEX-FARM. If you want them, create them with `tools/hms-texte.js` and
  put `hms_texte.json` into the data folder (see [Configuration](configuration.md#printer-message-texts)). Without them
  HEX-FARM shows its own texts and links to the Bambu wiki.

## Commands

| Command | Effect |
|---|---|
| `hex-farm status` | is the service running, which version, how many printers |
| `hex-farm log` | follow the log (Ctrl+C ends) |
| `hex-farm zugang` | new setup or emergency code |
| `hex-farm version` | installed version |
| `hex-farm update` | update to the newest version (`--version X.Y.Z` for a specific one) – with the stored installer, verified against the key of the first installation |
| `bash ~/hex-farm/install.sh --zurueck` | back to the previous version |
| `bash ~/hex-farm/install.sh --entfernen` | remove service, command and its own `tailscale serve` rule – data, `.env` and versions stay |

Before every update the installer backs up the database to `~/hex-farm/sicherungen/vor-<version>-….db`. If the new version
does not start, it switches back to the previous one by itself. In addition HEX-FARM makes a backup every day (14 copies,
`~/hex-farm-daten/backup`).

Only if you know exactly why: `--ohne-signatur` installs without signature check (checksum only; the stored installer then
stays as it was), `--ohne-pruefung` a file without any `SHA256SUMS`, `--aelter` a version older than the installed one
(going back to the previous one is easier with `--zurueck`, which also restores the previous service file).
`--aus-quelle` compiles the database library itself instead of downloading a prebuilt one (needs `build-essential python3`).

The data and program folders must not be your home folder and must not lie inside each other, and Node should be installed
system-wide (NodeSource) or via nvm – otherwise the sandboxed service would see more than necessary; the installer tells you.

## Troubleshooting

- **Log:** `hex-farm log` – the lines at start-up say what is missing.
- **`npm ci` fails:** the database library needs a compiler: `sudo apt install -y build-essential python3`, then run
  `bash install.sh` again.
- **“Passkeys need a secure connection”:** open HEX-FARM via the HTTPS address, not the IP. `PUBLIC_URL` in
  `~/hex-farm/.env` must be exactly that address.
- **Push stays off:** *Einstellungen → Push-Meldungen* names the reason.
- **A printer stays offline:** check IP, serial number and access code; computer and printer must be in the same network
  (`drucker-finden.js` above shows it).
- **“Zertifikat des Druckers hat sich geändert”:** see section 4.
- **“Muster … ist ungültig oder zu riskant” in the log:** a catalog pattern has more than two open repetitions (`.*`, `+`) –
  simplify it in the catalog, e.g. `/part.*v2/` instead of `/.*part.*v2.*red.*/`.

Bugs and wishes: the project's issues on GitHub. Security problems please not in public, but as described in
[SECURITY.md](../SECURITY.md).

## For developers: without the installer

`deploy/pi/` contains the way to copy the code from your own computer to a Pi with rsync (`uebertragen.sh`,
`installieren.sh`, backup and rollback), see [Development](development.md#raspberry-pi-from-source). `install.sh` does not
touch a HEX-FARM installed this way.
