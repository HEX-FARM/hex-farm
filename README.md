# HEX-FARM

**A self-hosted, read-only dashboard for 3D print farms.** See every printer on one page, get a push message when a
plate is ready, plan what to print next, and keep track of filament and maintenance. It runs on a Raspberry Pi in
your own network.

[![Tests](https://github.com/HEX-FARM/hex-farm/actions/workflows/tests.yml/badge.svg)](https://github.com/HEX-FARM/hex-farm/actions/workflows/tests.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**English** · [Deutsch](README.de.md)

<p>
  <img src="docs/bilder/uebersicht-desktop.webp" alt="HEX-FARM overview: five printers – plate ready, paused, idle and two printing" width="74%">
  <img src="docs/bilder/uebersicht-handy.webp" alt="The same overview on a phone" width="24%">
</p>

> The interface is English; German can be chosen under *Settings → Appearance*. All screenshots show a simulation with
> made-up printers and products.

## What it does

- **One overview for the whole farm.** Status, progress, remaining time, temperatures, filament and camera for every
  printer – sorted by what needs you: a plate to clear, a pause, a fault.
- **Push notifications** on iPhone, Mac and other browsers: plate ready, fault, pause or filament run-out, printer offline,
  filament running low, time to reorder.
- **Print plan and queue.** What should be printed next, based on demand you enter (by hand or as CSV) or read from your
  own system, plus a queue and an optional bestseller stock.
- **Catalog.** Parts, articles with bill of materials and print files. Finished prints are matched by file name and
  booked into stock and filament use automatically.
- **Filament.** Spools per printer, use per print, how long your stock lasts, open orders.
- **Maintenance** by print hours (belts, nozzle, axes …) with a logbook per printer.
- **Log and statistics.** Every print with result and the messages during the print; utilisation, success rate, print
  time compared with the catalog.
- **Read-only by design.** HEX-FARM never starts, stops or changes anything on a printer – it only asks for status.
  Bambu Handy, the slicer and the cloud keep working as before.
- **Private.** Listens only on the computer itself, is reached via HTTPS inside your own Tailscale network, and you sign
  in with a passkey (Face ID, Touch ID, Windows Hello).

## Screenshots

| | |
|---|---|
| ![Printer page with camera, live values and recent prints](docs/bilder/drucker-desktop.webp) | ![Print plan: free printers, queue, suggestions and demand](docs/bilder/druckplan-desktop.webp) |
| **Printer page** – camera, live values, recent prints, status history | **Print plan** – free printers, queue, suggestions by demand |
| ![Filament: stock, range, orders and spools in the printers](docs/bilder/filament-desktop.webp) | ![Maintenance by print hours for every printer](docs/bilder/wartung-desktop.webp) |
| **Filament** – stock, how long it lasts, orders, spools per printer | **Maintenance** – what is due, per printer, with logbook |

<details>
<summary>More screenshots: log, statistics, catalog, settings, phone</summary>

![Log of all prints with result, parts and grams](docs/bilder/protokoll-desktop.webp)
**Log** – every print with result, parts, grams and hints

![Statistics: print hours, utilisation, success rate, parts printed](docs/bilder/statistik-desktop.webp)
**Statistics** – print hours, utilisation per printer, success rate, print time against the catalog

![Catalog: parts, stock, articles with bill of materials, print files](docs/bilder/katalog-desktop.webp)
**Catalog** – parts and stock, articles (SKU) with bill of materials, print files with matching patterns

![Settings: printers, operation, access, push, cameras](docs/bilder/einstellungen-desktop.webp)
**Settings** – printers, operation, access and devices, push, cameras, and the read-only proof

<p>
  <img src="docs/bilder/drucker-handy.webp" alt="Printer page on a phone" width="24%">
  <img src="docs/bilder/druckplan-handy.webp" alt="Print plan on a phone" width="24%">
  <img src="docs/bilder/filament-handy.webp" alt="Filament on a phone" width="24%">
</p>
</details>

## Supported printers

| Printer | Connection | Camera | Status |
|---|---|---|---|
| Bambu Lab **P2S** | LAN, MQTT over TLS, with the LAN access code | RTSPS (needs *LAN Mode Liveview* on the printer and `ffmpeg`) | in daily use |
| Bambu Lab **A1**, **A2L** | LAN, MQTT over TLS, with the LAN access code | built in (port 6000, no `ffmpeg` needed) | in daily use |
| other Bambu Lab models with LAN access | LAN, MQTT over TLS | RTSPS or port 6000, depending on the model | should work, not tested |
| **Klipper** via Moonraker | HTTP (read-only GET) | any camera URL via `ffmpeg` | supported |
| Creality **Ender-5 Max** | WebSocket (port 9999) | – | in daily use |

No developer mode and no “LAN only” mode needed on Bambu printers. PrintFlow3D plate changers are supported.

## Quick start

On a Raspberry Pi 4 or 5 (or another Linux computer with systemd) with Node.js 22 or 24 and Tailscale:

```bash
curl -fsSLO https://github.com/HEX-FARM/hex-farm/releases/latest/download/install.sh
bash install.sh --dry-run     # shows what would happen, changes nothing
bash install.sh --tailscale   # installs, sets up HTTPS in your tailnet, prints a setup code
```

Open the HTTPS address on your phone, enter the setup code and create a passkey. Then add your printers under
*Settings → Printers*.

> **Before you start:** for every Bambu printer you need its IP address, its serial number and the **LAN access code**
> from the printer's display. The installer checks the release signature before it installs anything.

New to all this? The [Getting started guide](docs/getting-started.md) walks you through every step.

## Documentation

| I want to … | Read |
|---|---|
| set up HEX-FARM for the first time, step by step | [Getting started](docs/getting-started.md) |
| know every installer option, update, roll back or uninstall | [Installation](docs/installation.md) |
| understand the pages, colours and push notifications | [Using HEX-FARM](docs/using.md) |
| change settings in `.env`, understand the data folder | [Configuration](docs/configuration.md) |
| feed demand from my own shop or warehouse system | [Demand source](docs/demand-source.md) |
| run it from source, simulate printers, run the tests | [Development](docs/development.md) |
| report a security problem | [Security policy](SECURITY.md) |

All documents also exist in German: [docs/de/](docs/de/).

## How it works

```
Printers in your LAN                           HEX-FARM computer (e.g. Raspberry Pi, service "hex-farm", 127.0.0.1:3100 only)
  Bambu Lab ── MQTT/TLS 8883 ────────────────►   adapters → printer manager → job detection → log, stock, filament
  cameras: RTSPS 322 / port 6000 ────────────►   camera relay
  Moonraker (HTTP) · Creality (WebSocket) ───►   SQLite database in the data folder
Phone / computer ── Tailscale ──► https://<computer>.<tailnet>.ts.net ── tailscale serve ──► 127.0.0.1:3100
HEX-FARM ── Web Push (encrypted) ──► Apple / Google / Mozilla / Microsoft push service ──► your devices
```

Node.js, Express, server-rendered pages, SQLite. No build step, no framework, nothing loaded from other websites.

## Security at a glance

- **Read-only:** only status requests go to printers; a test makes sure nothing else can.
- **Not on the internet:** HEX-FARM listens on `127.0.0.1` only; you reach it through `tailscale serve` (HTTPS).
- **Passkeys only:** the first passkey is created with a one-time setup code from the computer itself.
- **Printer certificates are remembered:** the LAN access code is only sent to the printer HEX-FARM first connected to.
- **Signed releases:** the installer verifies an SSH signature before it touches anything, and the service runs sandboxed.

Details, trust boundaries and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## Development

```bash
npm install
npm run dev      # all printers simulated, no login → http://localhost:3100
npm test
```

More in [docs/development.md](docs/development.md). Contributions are welcome – see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). Developed by HEX-GROW.

HEX-FARM is not affiliated with Bambu Lab, Creality, Klipper or Moonraker. Product names are used only to describe
compatibility.
