# HEX-FARM

**Selbst gehostete Übersicht für 3D-Druckfarmen, die nur liest.** Alle Drucker auf einer Seite, eine Push-Meldung, wenn
eine Platte fertig ist, ein Plan, was als Nächstes gedruckt wird, dazu Filament und Wartung im Blick. Läuft auf einem
Raspberry Pi im eigenen Netz.

[![Tests](https://github.com/HEX-FARM/hex-farm/actions/workflows/tests.yml/badge.svg)](https://github.com/HEX-FARM/hex-farm/actions/workflows/tests.yml)
[![Lizenz: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

[English](README.md) · **Deutsch**

<p>
  <img src="docs/bilder/de/uebersicht-desktop.webp" alt="HEX-FARM-Übersicht: fünf Drucker – Platte abnehmen, Pause, frei und zwei drucken" width="74%">
  <img src="docs/bilder/de/uebersicht-handy.webp" alt="Dieselbe Übersicht am Handy" width="24%">
</p>

> Die Oberfläche gibt es auf Englisch und Deutsch: Neue Installationen starten auf Englisch, umstellen unter
> *Settings → Appearance → Language*. Alle Bilder zeigen eine Simulation mit erfundenen Druckern und Produkten.

## Was HEX-FARM kann

- **Eine Übersicht für die ganze Farm.** Status, Fortschritt, Restzeit, Temperaturen, Filament und Kamera jedes Druckers –
  sortiert danach, was dich braucht: Platte abnehmen, Pause, Störung.
- **Push-Meldungen** auf iPhone, Mac und in anderen Browsern: Platte abnehmen, Störung, Pause oder Rolle leer, Drucker
  offline, Filament knapp, nachbestellen.
- **Druckplan und Warteschlange.** Was als Nächstes gedruckt werden sollte – nach Bedarf, den du von Hand oder als CSV
  einträgst oder aus einem eigenen System liest, dazu eine Warteschlange und auf Wunsch ein Bestseller-Vorrat.
- **Katalog.** Teile, Artikel mit Stückliste und Druckdateien. Fertige Drucke werden am Dateinamen erkannt und von selbst
  im Lager und beim Filament gebucht.
- **Filament.** Rollen je Drucker, Verbrauch je Druck, wie lange der Vorrat reicht, offene Bestellungen.
- **Wartung** nach Druckstunden (Riemen, Düse, Achsen …) mit Wartungsbuch je Drucker.
- **Protokoll und Statistik.** Jeder Druck mit Ergebnis und den Meldungen während des Drucks; Auslastung, Erfolgsquote,
  Druckzeit im Vergleich zum Katalog.
- **Liest nur – mit Absicht.** HEX-FARM startet, stoppt und ändert nichts an einem Drucker, es fragt nur den Status ab.
  Bambu Handy, Slicer und Cloud laufen weiter wie bisher.
- **Privat.** Lauscht nur auf dem Rechner selbst, erreichbar per HTTPS im eigenen Tailscale-Netz, Anmeldung per Passkey
  (Face ID, Touch ID, Windows Hello).

## Bilder

| | |
|---|---|
| ![Drucker-Seite mit Kamera, Live-Werten und letzten Drucken](docs/bilder/de/drucker-desktop.webp) | ![Druckplan: freie Drucker, Warteschlange, Vorschläge und Bedarf](docs/bilder/de/druckplan-desktop.webp) |
| **Drucker-Seite** – Kamera, Live-Werte, letzte Drucke, Statusverlauf | **Druckplan** – freie Drucker, Warteschlange, Vorschläge nach Bedarf |
| ![Filament: Bestand, Reichweite, Bestellungen und Rollen in den Druckern](docs/bilder/de/filament-desktop.webp) | ![Wartung nach Druckstunden je Drucker](docs/bilder/de/wartung-desktop.webp) |
| **Filament** – Bestand, Reichweite, Bestellungen, Rollen je Drucker | **Wartung** – was fällig ist, je Drucker, mit Wartungsbuch |

<details>
<summary>Weitere Bilder: Protokoll, Statistik, Katalog, Einstellungen, Handy</summary>

![Protokoll aller Drucke mit Ergebnis, Teilen und Gramm](docs/bilder/de/protokoll-desktop.webp)
**Protokoll** – jeder Druck mit Ergebnis, Teilen, Gramm und Hinweisen

![Statistik: Druckstunden, Auslastung, Erfolgsquote, gedruckte Teile](docs/bilder/de/statistik-desktop.webp)
**Statistik** – Druckstunden, Auslastung je Drucker, Erfolgsquote, Druckzeit gegen Katalog

![Katalog: Teile, Bestand, Artikel mit Stückliste, Druckdateien](docs/bilder/de/katalog-desktop.webp)
**Katalog** – Teile und Bestand, Artikel (SKU) mit Stückliste, Druckdateien mit Mustern

![Einstellungen: Drucker, Betrieb, Zugang, Push, Kameras](docs/bilder/de/einstellungen-desktop.webp)
**Einstellungen** – Drucker, Betrieb, Zugang und Geräte, Push, Kameras und der Nur-Lese-Nachweis

<p>
  <img src="docs/bilder/de/drucker-handy.webp" alt="Drucker-Seite am Handy" width="24%">
  <img src="docs/bilder/de/druckplan-handy.webp" alt="Druckplan am Handy" width="24%">
  <img src="docs/bilder/de/filament-handy.webp" alt="Filament am Handy" width="24%">
</p>
</details>

## Unterstützte Drucker

| Drucker | Anbindung | Kamera | Stand |
|---|---|---|---|
| Bambu Lab **P2S** | LAN, MQTT über TLS, mit LAN-Zugangscode | RTSPS (am Drucker *LAN Mode Liveview* einschalten, braucht `ffmpeg`) | täglich im Einsatz |
| Bambu Lab **A1**, **A2L** | LAN, MQTT über TLS, mit LAN-Zugangscode | eingebaut (Port 6000, ohne `ffmpeg`) | täglich im Einsatz |
| andere Bambu-Lab-Modelle mit LAN-Zugang | LAN, MQTT über TLS | RTSPS oder Port 6000, je nach Modell | sollte gehen, nicht getestet |
| **Klipper** über Moonraker | HTTP (nur lesendes GET) | beliebige Kamera-Adresse über `ffmpeg` | unterstützt |
| Creality **Ender-5 Max** | WebSocket (Port 9999) | – | täglich im Einsatz |

Bei Bambu-Druckern sind weder Entwicklermodus noch „LAN only“ nötig. PrintFlow3D-Plattenwechsler werden unterstützt.

## Schnellstart

Auf einem Raspberry Pi 4 oder 5 (oder einem anderen Linux-Rechner mit systemd) mit Node.js 22 oder 24 und Tailscale:

```bash
curl -fsSLO https://github.com/HEX-FARM/hex-farm/releases/latest/download/install.sh
bash install.sh --dry-run     # zeigt, was passieren würde – ändert nichts
bash install.sh --tailscale   # installiert, richtet HTTPS im Tailnet ein, zeigt einen Einrichtungscode
```

Die HTTPS-Adresse auf dem Handy öffnen, den Einrichtungscode eingeben und einen Passkey anlegen. Danach die Drucker unter
*Einstellungen → Drucker* eintragen.

> **Vorher bereitlegen:** Für jeden Bambu-Drucker brauchst du IP-Adresse, Seriennummer und den **LAN-Zugangscode** vom
> Display des Druckers. Der Installer prüft die Signatur des Releases, bevor er irgendetwas installiert.

Zum ersten Mal dabei? [Erste Schritte](docs/de/erste-schritte.md) führt durch jeden Schritt.

## Anleitungen

| Ich möchte … | Lies |
|---|---|
| HEX-FARM zum ersten Mal einrichten, Schritt für Schritt | [Erste Schritte](docs/de/erste-schritte.md) |
| alle Optionen des Installers kennen, aktualisieren, zurück, entfernen | [Installation](docs/de/installation.md) |
| Seiten, Farben und Push-Meldungen verstehen | [Bedienung](docs/de/bedienung.md) |
| Werte in der `.env` ändern, den Datenordner verstehen | [Konfiguration](docs/de/konfiguration.md) |
| den Bedarf aus meinem Shop- oder Lagersystem lesen | [Bedarfsquelle](docs/de/bedarfsquelle.md) |
| aus dem Quellcode starten, Drucker simulieren, Tests laufen lassen | [Entwicklung](docs/de/entwicklung.md) |
| eine Sicherheitslücke melden | [Sicherheit](SECURITY.md#deutsch) |

## So funktioniert es

```
Drucker im LAN                                  HEX-FARM-Rechner (z. B. Raspberry Pi, Dienst „hex-farm“, nur 127.0.0.1:3100)
  Bambu Lab ── MQTT/TLS 8883 ────────────────►   Adapter → Drucker-Manager → Job-Erkennung → Protokoll, Lager, Filament
  Kameras: RTSPS 322 / Port 6000 ────────────►   Kamera-Relay
  Moonraker (HTTP) · Creality (WebSocket) ───►   SQLite im Datenordner
Handy / Rechner ── Tailscale ──► https://<rechner>.<tailnet>.ts.net ── tailscale serve ──► 127.0.0.1:3100
HEX-FARM ── Web Push (verschlüsselt) ──► Push-Dienst von Apple / Google / Mozilla / Microsoft ──► deine Geräte
```

Node.js, Express, auf dem Server erzeugte Seiten, SQLite. Kein Build-Schritt, kein Framework, nichts wird von anderen
Websites nachgeladen.

## Sicherheit in Kürze

- **Liest nur:** An Drucker gehen nur Statusabfragen; ein Test stellt sicher, dass nichts anderes möglich ist.
- **Nicht im Internet:** HEX-FARM lauscht nur auf `127.0.0.1`; erreichbar ist es über `tailscale serve` (HTTPS).
- **Nur Passkeys:** Den ersten Passkey legst du mit einem Einmal-Code vom Rechner selbst an.
- **Drucker-Zertifikate werden gemerkt:** Der LAN-Zugangscode geht nur an den Drucker, mit dem HEX-FARM sich zuerst verbunden hat.
- **Signierte Releases:** Der Installer prüft eine SSH-Signatur, bevor er etwas anfasst; der Dienst läuft abgeschottet.

Einzelheiten, Vertrauensgrenzen und wie du eine Lücke meldest: [SECURITY.md](SECURITY.md#deutsch).

## Entwicklung

```bash
npm install
npm run dev      # alle Drucker simuliert, ohne Login → http://localhost:3100
npm test
```

Mehr in [docs/de/entwicklung.md](docs/de/entwicklung.md). Beiträge sind willkommen – siehe [CONTRIBUTING.md](CONTRIBUTING.md#deutsch).

## Lizenz

[Apache License 2.0](LICENSE), siehe auch [NOTICE](NOTICE). Entwickelt von HEX-GROW.

HEX-FARM ist nicht mit Bambu Lab, Creality, Klipper oder Moonraker verbunden. Produktnamen dienen nur zur Beschreibung,
womit HEX-FARM zusammenarbeitet.
