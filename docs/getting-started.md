# Getting started

**English** · [Deutsch](de/erste-schritte.md)

This guide takes you from nothing to a running HEX-FARM, step by step. You do not need to be a programmer – if you can
copy a command into a terminal, you can do this. Plan about an hour.

HEX-FARM runs day and night on a small computer next to your printers and shows you what they are doing – on your phone,
tablet or computer. It only **reads** from the printers; it never starts or stops a print.

## What you need

| | |
|---|---|
| **A small computer that stays on** | a Raspberry Pi 4 or 5 (2 GB RAM is enough) with a power supply and a microSD card (32 GB), or any other Linux computer with systemd. Connect it to the same network as your printers – a cable is best. |
| **Your printers in the same network** | for every Bambu Lab printer: its **IP address**, its **serial number** and the **LAN access code** (see below). |
| **A free Tailscale account** | <https://tailscale.com> – it lets your phone reach HEX-FARM securely, from home or on the road, without opening anything to the internet. |
| **A phone or computer with passkeys** | iPhone or iPad (iOS 16.4 or newer), a Mac with Touch ID, Windows with Windows Hello, or Android. |

### Words you will meet

- **LAN access code** – an 8-digit code that Bambu Lab printers show on their display. HEX-FARM needs it to read the
  printer's status in your local network. On the printer: *Settings → Network (WLAN/LAN)*. You do **not** need to turn on
  “LAN only” or developer mode; Bambu Handy and the cloud keep working.
- **Tailscale, tailnet** – Tailscale connects your own devices into a private network (your *tailnet*), wherever they are.
  HEX-FARM gets an address like `https://hexfarm.<your-tailnet>.ts.net` that only your devices can open.
- **Passkey** – a login without a password: your phone or computer confirms it is you with Face ID, Touch ID or a PIN.
- **Setup code** – a one-time code the installer prints at the end. You enter it once to create your first passkey.

## Step 1 – Prepare the Raspberry Pi

1. Install the [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Choose **Raspberry Pi OS Lite (64-bit)**. In the settings of the Imager, set a user name and password, your Wi-Fi
   (if you cannot use a cable) and **enable SSH**.
3. Write the card, put it into the Pi, connect power and network, and wait a minute.
4. On your computer, open a terminal (Mac: *Terminal*, Windows: *PowerShell*) and connect:

   ```bash
   ssh <your-user>@<pi-name>.local
   ```

All following commands are typed **on the Pi**, in this SSH window.

## Step 2 – Install the basics

```bash
sudo apt update && sudo apt install -y curl ffmpeg openssh-client
# Node.js 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
# Tailscale – it prints a link; open it and sign in to your Tailscale account
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

In the Tailscale admin console, open **DNS** and switch on **MagicDNS** and **HTTPS certificates**. Install the Tailscale
app on your phone too and sign in with the same account.

## Step 3 – Install HEX-FARM

```bash
curl -fsSLO https://github.com/HEX-FARM/hex-farm/releases/latest/download/install.sh
bash install.sh --probe       # only shows what would happen
bash install.sh --tailscale   # installs and sets up HTTPS in your tailnet
```

The installer

- checks that the download is genuine (signature and checksum) – if anything does not match, it stops;
- puts the program into `~/hex-farm`, your data into `~/hex-farm-daten` and starts the service `hex-farm`;
- sets up `tailscale serve`, so HEX-FARM is reachable at `https://<pi-name>.<your-tailnet>.ts.net`;
- prints a **setup code** at the end (valid for 60 minutes, once).

Lost the code or it expired? `hex-farm zugang` prints a new one.

## Step 4 – Sign in for the first time

1. On your phone (with Tailscale switched on), open the HTTPS address the installer printed.
2. Enter the **setup code**.
3. Create a **passkey** right away. From now on you sign in with it – no password.

More devices (a second phone, the Mac): *Einstellungen → Geräte & Passkeys* (Settings → Devices & passkeys).

## Step 5 – Add your printers

Open *Einstellungen → Drucker → Drucker hinzufügen* (Settings → Printers → Add printer) and fill in:

- an **ID** (short, e.g. `p2s-1`) and a **name** you like,
- the **model** and the **connection** (Bambu, Moonraker, Creality),
- the printer's **IP address** and, for Bambu, the **serial number** and the **LAN access code**,
- the **camera**: `rtsps` for a P2S, `bambu6000` for an A1 or A2L, a camera URL for Klipper, or none.

![Settings: the printer list](bilder/einstellungen-desktop.webp)

HEX-FARM stores the access codes in its data folder, readable only by HEX-FARM, and never shows them again.
The first time it connects, it remembers each Bambu printer's certificate and from then on only sends the code to exactly
that printer.

> **Bambu P2S camera:** switch on *LAN Mode Liveview* on the printer. A1 and A2L cameras work without extra settings.
>
> **Tip:** give your printers a fixed IP address in your router, so they keep the same address.

Within a few seconds the printers appear on the overview.

## Step 6 – Turn on push messages

*Einstellungen → Push-Meldungen → auf diesem Gerät einschalten* (Settings → Push messages → turn on for this device).

On an **iPhone**, first open HEX-FARM in Safari, tap *Share → Add to Home Screen*, open it from the home screen, and turn
on push there. You will get a message when a plate is ready, when a printer stops with an error or runs out of filament,
when a printer goes offline, and when filament is running low.

## Everyday use

![The overview: cards that need you are bright, running printers are dark](bilder/uebersicht-desktop.webp)

- **Bright cards need you:** a plate to clear, a pause, a free printer. **Dark cards** are printing quietly.
  **Amber** means a real problem: an error, offline, a roll running empty.
- After clearing a plate, tap **Platte ist leer** (plate is empty) on the card.
- **Druckplan** (print plan) tells you what to print next; **Filament** shows how long your rolls last;
  **Wartung** (maintenance) shows what is due.

Each page is explained in [Using HEX-FARM](using.md).

## Updates and backups

- **Update:** `hex-farm update`. Your data stays; the installer backs up the database first and switches back by itself if
  the new version does not start.
- **Back to the previous version:** `bash ~/hex-farm/install.sh --zurueck`.
- **Backups:** HEX-FARM saves a copy of its database every day (the last 14) in `~/hex-farm-daten/backup`.

## If something does not work

- `hex-farm status` – is it running?  `hex-farm log` – what does it say?
- *“Passkeys need a secure connection”*: open HEX-FARM through the `https://…ts.net` address, not the IP address.
- A printer stays offline: check IP address, serial number and access code, and that the Pi and the printer are in the
  same network.

More help: [Installation – troubleshooting](installation.md#troubleshooting). Questions and bugs: the project's
[issues](https://github.com/HEX-FARM/hex-farm/issues).
