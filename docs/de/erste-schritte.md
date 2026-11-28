# Erste Schritte

[English](../getting-started.md) · **Deutsch**

Diese Anleitung führt dich Schritt für Schritt zu einer laufenden HEX-FARM. Programmieren musst du nicht – wenn du einen
Befehl in ein Terminal kopieren kannst, schaffst du das. Plane etwa eine Stunde ein.

HEX-FARM läuft Tag und Nacht auf einem kleinen Rechner bei deinen Druckern und zeigt dir, was sie tun – auf Handy, Tablet
oder Rechner. Es **liest nur** von den Druckern; es startet oder stoppt nie einen Druck.

## Was du brauchst

| | |
|---|---|
| **Einen kleinen Rechner, der an bleibt** | einen Raspberry Pi 4 oder 5 (2 GB RAM reichen) mit Netzteil und microSD-Karte (32 GB) – oder einen anderen Linux-Rechner mit systemd. Er hängt im selben Netz wie die Drucker, am besten per Kabel. |
| **Deine Drucker im selben Netz** | für jeden Bambu-Lab-Drucker: **IP-Adresse**, **Seriennummer** und den **LAN-Zugangscode** (siehe unten). |
| **Ein kostenloses Tailscale-Konto** | <https://tailscale.com> – damit erreicht dein Handy HEX-FARM sicher, zu Hause und unterwegs, ohne dass etwas ins Internet geöffnet wird. |
| **Ein Handy oder Rechner mit Passkeys** | iPhone oder iPad (ab iOS 16.4), ein Mac mit Touch ID, Windows mit Windows Hello oder Android. |

### Begriffe, die dir begegnen

- **LAN-Zugangscode** – ein 8-stelliger Code, den Bambu-Lab-Drucker auf dem Display zeigen. HEX-FARM braucht ihn, um den
  Status im eigenen Netz zu lesen. Am Drucker: *Einstellungen → Netzwerk (WLAN/LAN)*. „LAN only“ und Entwicklermodus musst
  du **nicht** einschalten; Bambu Handy und die Cloud laufen weiter.
- **Tailscale, Tailnet** – Tailscale verbindet deine eigenen Geräte zu einem privaten Netz (deinem *Tailnet*), egal wo sie
  sind. HEX-FARM bekommt eine Adresse wie `https://hexfarm.<dein-tailnet>.ts.net`, die nur deine Geräte öffnen können.
- **Passkey** – eine Anmeldung ohne Passwort: Handy oder Rechner bestätigen mit Face ID, Touch ID oder PIN, dass du es bist.
- **Einrichtungscode** – ein Einmal-Code, den der Installer am Ende zeigt. Du gibst ihn einmal ein, um den ersten Passkey anzulegen.

## Schritt 1 – Den Raspberry Pi vorbereiten

1. Den [Raspberry Pi Imager](https://www.raspberrypi.com/software/) auf deinem Rechner installieren.
2. **Raspberry Pi OS Lite (64-bit)** wählen. In den Einstellungen des Imagers Benutzername und Passwort festlegen, dein
   WLAN (falls kein Kabel geht) und **SSH einschalten**.
3. Karte beschreiben, in den Pi stecken, Strom und Netz anschließen, eine Minute warten.
4. Auf deinem Rechner ein Terminal öffnen (Mac: *Terminal*, Windows: *PowerShell*) und verbinden:

   ```bash
   ssh <dein-nutzer>@<pi-name>.local
   ```

Alle folgenden Befehle tippst du **auf dem Pi** ein, in diesem SSH-Fenster.

## Schritt 2 – Das Nötigste installieren

```bash
sudo apt update && sudo apt install -y curl ffmpeg openssh-client
# Node.js 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
# Tailscale – zeigt einen Link; öffnen und mit deinem Tailscale-Konto anmelden
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

In der Tailscale-Verwaltung unter **DNS** die Schalter **MagicDNS** und **HTTPS-Zertifikate** einschalten. Die
Tailscale-App auch aufs Handy laden und mit demselben Konto anmelden.

## Schritt 3 – HEX-FARM installieren

```bash
curl -fsSLO https://github.com/HEX-FARM/hex-farm/releases/latest/download/install.sh
bash install.sh --dry-run     # zeigt nur, was passieren würde
bash install.sh --tailscale   # installiert und richtet HTTPS im Tailnet ein
```

Der Installer

- prüft, ob der Download echt ist (Signatur und Prüfsumme) – passt etwas nicht, hört er auf;
- legt das Programm nach `~/hex-farm`, deine Daten nach `~/hex-farm-data` und startet den Dienst `hex-farm`;
- richtet `tailscale serve` ein, sodass HEX-FARM unter `https://<pi-name>.<dein-tailnet>.ts.net` erreichbar ist;
- zeigt am Ende einen **Einrichtungscode** (60 Minuten, einmal).

Code verloren oder abgelaufen? `hex-farm access` gibt einen neuen.

## Schritt 4 – Zum ersten Mal anmelden

1. Auf dem Handy (Tailscale eingeschaltet) die HTTPS-Adresse öffnen, die der Installer gezeigt hat.
2. Den **Einrichtungscode** eingeben.
3. Gleich einen **Passkey** anlegen. Ab jetzt meldest du dich damit an – ohne Passwort.
4. Die Oberfläche ist zuerst englisch. Auf Deutsch umstellen: *Settings → Appearance → Language* → *Deutsch*.

Weitere Geräte (zweites Handy, der Mac): *Einstellungen → Geräte & Passkeys*.

## Schritt 5 – Drucker eintragen

*Einstellungen → Drucker → Drucker hinzufügen* öffnen und ausfüllen:

- eine **ID** (kurz, z. B. `p2s-1`) und einen **Namen** nach Wahl,
- **Modell** und **Anbindung** (Bambu, Moonraker, Creality),
- die **IP-Adresse** des Druckers und beim Bambu **Seriennummer** und **LAN-Zugangscode**,
- die **Kamera**: `rtsps` beim P2S, `bambu6000` bei A1 und A2L, eine Kamera-Adresse bei Klipper, sonst keine.

![Einstellungen: die Druckerliste](../bilder/de/einstellungen-desktop.webp)

HEX-FARM verwahrt die Zugangscodes im Datenordner, nur für HEX-FARM lesbar, und zeigt sie nie wieder an. Beim ersten
Verbinden merkt es sich das Zertifikat jedes Bambu-Druckers und schickt den Code danach nur noch an genau diesen Drucker.

> **Kamera am Bambu P2S:** am Drucker *LAN Mode Liveview* einschalten. Die Kameras von A1 und A2L gehen ohne weitere Einstellung.
>
> **Tipp:** Gib den Druckern im Router feste IP-Adressen, dann bleiben sie gleich.

Nach ein paar Sekunden erscheinen die Drucker in der Übersicht.

## Schritt 6 – Push-Meldungen einschalten

*Einstellungen → Push-Meldungen → auf diesem Gerät einschalten.*

Auf dem **iPhone** HEX-FARM zuerst in Safari öffnen, *Teilen → Zum Home-Bildschirm* tippen, vom Home-Bildschirm aus öffnen
und dort Push einschalten. Du bekommst eine Meldung, wenn eine Platte fertig ist, wenn ein Drucker mit einer Störung anhält
oder die Rolle leer ist, wenn ein Drucker offline geht und wenn das Filament knapp wird.

## Im Alltag

![Die Übersicht: Karten, die dich brauchen, sind hell, laufende Drucker dunkel](../bilder/de/uebersicht-desktop.webp)

- **Helle Karten brauchen dich:** Platte abnehmen, Pause, freier Drucker. **Dunkle Karten** drucken in Ruhe.
  **Bernstein** heißt echtes Problem: Störung, offline, Rolle fast leer.
- Nach dem Abnehmen auf der Karte **Platte ist leer** tippen.
- Der **Druckplan** sagt, was als Nächstes dran ist; **Filament** zeigt, wie lange die Rollen reichen; **Wartung**, was fällig ist.

Jede Seite ist in der [Bedienung](bedienung.md) erklärt.

## Updates und Sicherungen

- **Update:** `hex-farm update`. Deine Daten bleiben; der Installer sichert vorher die Datenbank und schaltet von selbst
  zurück, wenn die neue Version nicht startet.
- **Zurück auf die vorige Version:** `bash ~/hex-farm/install.sh --rollback`.
- **Sicherungen:** HEX-FARM legt jeden Tag eine Kopie der Datenbank an (die letzten 14) in `~/hex-farm-data/backup`.

## Wenn etwas nicht geht

- `hex-farm status` – läuft es?  `hex-farm log` – was steht im Log?
- *„Passkeys brauchen eine sichere Verbindung“*: HEX-FARM über die `https://…ts.net`-Adresse öffnen, nicht über die IP.
- Ein Drucker bleibt offline: IP-Adresse, Seriennummer und Zugangscode prüfen, und ob Pi und Drucker im selben Netz sind.

Mehr Hilfe: [Installation – Wenn etwas nicht geht](installation.md#wenn-etwas-nicht-geht). Fragen und Fehler: die
[Issues](https://github.com/HEX-FARM/hex-farm/issues) des Projekts.
