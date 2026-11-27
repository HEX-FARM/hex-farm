# HEX-FARM – Druckfarm-Manager

HEX-FARM ist eine selbst gehostete Web-App, die alle 3D-Drucker einer Farm an einem Ort zeigt. Entwickelt von HEX-GROW, im Einsatz mit
Bambu Lab P2S, A1, A2L und Creality Ender-5 Max.

- **Nur überwachen:** HEX-FARM sendet an die Drucker ausschließlich Statusabfragen. Bambu Handy und die Cloud laufen weiter, Drucke startest du wie gewohnt.
- **Zugang:** HEX-FARM lauscht ab Werk nur lokal (`127.0.0.1`) und ist über `tailscale serve` per HTTPS im eigenen Tailnet erreichbar. Angemeldet wird mit **Passkey** – den ersten legst du mit einem Einrichtungscode an, ohne die `.env` anzufassen.
- **Push:** Web Push auf Mac und iPhone – Platte abnehmen, Störung, Pause/Rolle leer, offline, Rolle fast leer, nachbestellen.
- **Umfang:** Live-Übersicht mit Kamera, Druckplan nach Bedarf mit Warteschlange, Filament und Spulen, Wartung nach Druckstunden, Protokoll, Statistik.

HEX-FARM ist nicht mit Bambu Lab, Creality, Klipper oder Moonraker verbunden.

## Installation

Auf einem Raspberry Pi (oder einem anderen Linux-Rechner mit systemd), mit Node 22 oder 24 (20 läuft noch) und Tailscale:

```bash
curl -fsSLO https://github.com/HEX-FARM/hex-farm/releases/latest/download/install.sh
bash install.sh --tailscale
```

Der Installer legt Programm, Einstellungen und Daten getrennt ab, richtet den Dienst ein und zeigt am Ende einen
Einrichtungscode für den ersten Passkey. Schritt für Schritt, mit Update, Rückweg und Fehlersuche:
[docs/installation.md](docs/installation.md).

> **English:** HEX-FARM is a self-hosted, read-only monitor for 3D print farms (Bambu Lab via MQTT, Moonraker/Klipper,
> Creality). It runs on a Raspberry Pi, is reached via HTTPS inside your own Tailscale network and uses passkeys only.
> The UI and docs are in German. Install with `install.sh` as shown above; see `docs/installation.md` for details.
> Licensed under the Apache License 2.0.

## Aufbau

```
Drucker im LAN                                   HEX-FARM-Rechner (z. B. Raspberry Pi, Dienst „hex-farm", nur 127.0.0.1:3100)
  Bambu P2S/A1/A2L ── MQTT/TLS 8883 ──────────►   Adapter → Manager → Jobs → Protokoll/Lager/Filament
  Kamera: P2S RTSPS 322 · A1/A2L TLS 6000 ────►   Kamera-Relay (ffmpeg)
  Creality Ender-5 Max ── WebSocket 9999 ─────►   SQLite im Datenordner
Mac / iPhone ── Tailscale ──► https://<rechner>.<tailnet>.ts.net ─ tailscale serve ─► 127.0.0.1:3100
HEX-FARM ── Web Push (verschlüsselt) ──► Push-Dienst von Apple/Google/Mozilla/Microsoft ──► Mac / iPhone
```

| Ordner | Inhalt |
|---|---|
| `src/drucker/` | Normalform (Vertrag), Manager, Adapter (bambu, moonraker, creality, sim, manuell), `nurLesen.js` – einzige Stelle, die etwas an Drucker sendet |
| `src/jobs/` | Job-Erkennung (Zustandsautomat), Protokoll, Buchungen ohne Doppelzählung |
| `src/katalog/`, `src/plan/` | Dateinamen-Zuordnung, Bedarf, Druckplan, Warteschlange, Lagerbestand |
| `src/filament/` | Spulen, Slots, Verbrauch, Bestellungen |
| `src/wartung/` | Wartungsprogramm nach Druckstunden, Wartungsbuch |
| `src/kamera/` | Relay je Drucker, ffmpeg-/Port-6000-Quellen |
| `src/statistik/` | Kennzahlen und Diagramme (HTML/CSS) |
| `src/web/` | Seiten (Server-gerendert), SSE, Login/Passkey (`auth.js`, `passkey.js`, `cbor.js`), `public/app.js` |
| `src/push/` | Web Push: `webpush.js` (VAPID, RFC 8291 – einzige Stelle mit ausgehendem `https`), `melder.js` (Regeln), `index.js` (Dienst) |
| `src/packstation/` | Bedarfsquelle (HTTP): `lesen.js` (einzige Stelle, nur GET), `index.js` (Dienst, Abgang). Vertrag: [`docs/bedarfsquelle.md`](docs/bedarfsquelle.md) |
| `seed/` | Demo-Druckerliste für Entwicklung und Tests (erfunden), Produktmix-Import mit Beispiel-CSV |
| `install.sh` | Installer für Releases: Versionsordner, Prüfsumme, Dienst, Befehl `hex-farm`, Update und Rückweg ([Anleitung](docs/installation.md)) |
| `deploy/pi/` | Raspberry Pi aus dem Quellcode: systemd-Dienst (auch Vorlage für `install.sh`), Vorab-Prüfung, Installation, Übertragung vom Mac, Sicherung und Rückweg |
| `tools/` | Mitschnitt, Kamera-Probe, Drucker finden (hört nur zu), Oberflächen-Prüfung, Veröffentlichungs-Prüfung, Release bauen, Einrichtungs-/Notfall-Code, Passwort und VAPID (beide optional) |

## Entwicklung

```bash
npm install          # einmalig
npm run dev          # alle Drucker simuliert (seed/demo-drucker.json), ohne Login → http://localhost:3100
npm test             # alle Tests, auch die Veröffentlichungs-Prüfung (bricht bei Funden ab)
bash tools/release-bauen.sh --arbeitsstand --ziel /tmp/probe   # Release zur Probe bauen (nur lokal)
```

- `SIM_TEMPO=600 npm run dev` spielt die Simulation im Zeitraffer ab: 10 Sim-Minuten pro echter Sekunde.
- **Passkey ausprobieren:** `http://localhost:3100` verwenden, nicht `127.0.0.1` – für Chrome ist localhost ein sicherer Ursprung. Mit `LOGIN_AUS=1` lassen sich Passkeys unter Einstellungen → Zugang & Geräte anlegen. Für den echten Ablauf startest du mit `LOGIN_AUS=0` und holst dir den Einrichtungscode mit `DATEN_DIR=./data-dev node tools/zugang-notfall.js` (er steht nie im Log).
- Die Entwicklungsdaten liegen in `data-dev/` (nicht in git).

## Daten außerhalb des Codes

Im Datenordner (`DATEN_DIR`) liegen Datenbank, tägliche Backups (14 Stände), Bilder – und zwei Dateien, die nicht zum Code gehören:
- **`hms_texte.json`:** Bambus deutsche Meldungstexte. Erzeugen mit `tools/hms-texte.js` (Anleitung im Kopf der Datei) oder per `HMS_TEXTE` auf eine eigene Datei zeigen. Ohne Tabelle zeigt HEX-FARM nur die eigenen Texte und verlinkt zu jedem Code das Bambu-Wiki. Welche Tabelle gilt, steht unter ⚙ Einstellungen → System.
- **`produktmix.csv`:** Produkte, Teile, Druckzeiten und Mengen für den Katalog-Import. Format: [`seed/produktmix.beispiel.csv`](seed/produktmix.beispiel.csv).

Ab Werk legt HEX-FARM keine Drucker an. Drucker trägst du unter ⚙ Einstellungen ein; für eine vorbereitete Liste gibt es `DRUCKER_DATEI` (nur beim allerersten Start).

**Startwerte:** Eine neue Installation beginnt neutral – Standard-Material PLA, keine Marke und Farbe, 1000 g je Rolle, 14 Tage Lieferzeit, keine
Mindestmengen. Alles unter ⚙ Einstellungen → Betrieb änderbar. Datenbanken von vor 0.10 behalten ihre bisherigen Werte.

**Geheimnisse im Datenordner:** Fehlt in der `.env` der Sitzungsschlüssel (`SESSION_SECRET`) oder der Push-Schlüssel (`VAPID_PRIVAT`), erzeugt
HEX-FARM ihn beim ersten Start selbst und legt ihn in `<DATEN_DIR>/geheim/` ab (Ordner 0700, Dateien 0600). Dort liegen auch die
LAN-Zugangscodes aus dem Drucker-Formular (`drucker-codes.json`). Was in der `.env` steht, hat immer Vorrang. Den Ordner nicht löschen: ein
neuer Sitzungsschlüssel meldet alle Geräte ab, ein neuer Push-Schlüssel verlangt, Push auf jedem Gerät neu einzuschalten.

## Sicherheitsregeln (fest eingebaut)

1. **Nur lesen.** Bei Bambu erlaubt `src/drucker/nurLesen.js` nur `pushall` und `get_version`. Bei Moonraker sind nur GET-Anfragen auf eine feste Liste von Pfaden erlaubt.
   - Tests prüfen das und stellen sicher, dass `.publish(` nirgends sonst vorkommt.
   - In den Einstellungen steht der **Nur-Lesen-Nachweis**: jede Nachricht, die an einen Drucker ging.
2. **Geheimnisse nur auf dem HEX-FARM-Rechner:** in der `.env` (Pi: `~/hex-farm/.env`) oder, von HEX-FARM selbst angelegt, in `<DATEN_DIR>/geheim/` – beides nur für den Dienst-Nutzer lesbar. Das betrifft Zugangscodes, Passwort-Hash, Sitzungs- und Push-Schlüssel. Sie stehen nie in der Datenbank, nie in git, nie in einem Log und nie in einer Seite.
3. **Anmeldung nur mit Passkey.** Die Kamerabilder sind privat.
   - WebAuthn ist selbst umgesetzt: nur ES256, Nutzerprüfung Pflicht (UV). Origin und rpId kommen fest aus `PUBLIC_URL`. Challenges gelten einmal, der Zähler wird geprüft.
   - Den **ersten Passkey** legt man mit dem **Einrichtungscode** an: Man erzeugt ihn auf dem HEX-FARM-Rechner mit `hex-farm zugang` (bzw. im Programmordner `node tools/zugang-notfall.js`); er gilt 60 min und einmal und steht nie im Log – dort steht beim Start nur ein Hinweis, solange es keinen Passkey gibt. Wer `LOGIN_HASH` setzt, nimmt dafür stattdessen sein Passwort. Danach geht es nur noch mit Passkey.
   - Ausnahme ist der **Notfall-Code** vom HEX-FARM-Rechner (`hex-farm zugang`, bzw. im Programmordner `node tools/zugang-notfall.js`): 15 min gültig, einmalig, mit `LOGIN_HASH` nur zusammen mit dem Passwort. Er erlaubt nur, einen neuen Passkey anzulegen.
   - Eine Sitzung hängt am Passkey. Wird der Passkey entfernt, endet sie sofort.
   - **Drucker ändern** und **Passkeys verwalten** verlangen eine frische Passkey-Bestätigung (5 min).
   - Mit `LOGIN_AUS=1` und einer https-`PUBLIC_URL` startet HEX-FARM nicht: ohne Login nur in der Entwicklung.
4. **Ausgehend nur Drucker, Bedarfsquelle und Push.**
   - **Drucker:** nur Statusabfragen (MQTT/TLS, RTSPS/Port 6000 für Kameras, Moonraker-GET, Creality-WebSocket).
   - **Bedarfsquelle:** nur `GET /api/druckliste.json` unter `PACKSTATION_URL` (`src/packstation/lesen.js`), ohne Weiterleitungen, 5 s Zeitlimit, höchstens 1 MB. `fetch(` steht in `src/` nur dort und in `nurLesen.js` (Test).
   - **Internet:** nur Web Push. `https` kommt in `src/` nur in `src/push/webpush.js` vor (Test). Erlaubt sind nur die Push-Dienste von Apple, Google, Mozilla und Microsoft, ohne Weiterleitungen, mit 10 s Timeout.
5. **Die Oberfläche lädt nichts von außen.** Jeder Text ist escapt, und die CSP lässt nur eigene Skripte zu.

## Auf einem Raspberry Pi aus dem Quellcode

Der normale Weg ist der Installer (oben, [docs/installation.md](docs/installation.md)). Für Entwickler gibt es den Weg vom eigenen
Rechner per rsync – `install.sh` fasst eine so installierte HEX-FARM nicht an.
HEX-FARM läuft als systemd-Dienst `hex-farm`, lauscht nur auf `127.0.0.1` und hat feste Grenzen (512 MB, 1,5 Kerne, niedrige Priorität).
1. **Vorab-Prüfung**, nur lesend: `ssh <pi> 'bash -s' < deploy/pi/vorab-pruefen.sh`
2. **Ziel eintragen** (einmal, am Mac): `echo 'ZIEL=<ssh-ziel>' > deploy/pi/lokal.env` – die Datei steht nicht in git.
3. **Übertragen und installieren:** `bash deploy/pi/uebertragen.sh` (vorher `PROBE=1` zum Ansehen), dann `ssh -t <pi> bash hex-farm/deploy/pi/installieren.sh`.
   `uebertragen.sh` sichert vorher Code und Datenbank auf dem Pi; zurück geht es mit `deploy/pi/zurueck.sh <Stempel>`.
4. **Zugang:** in `~/hex-farm/.env` (Vorlage `deploy/pi/env.beispiel`) die `PUBLIC_URL` eintragen, `tailscale serve --bg --https=443 http://127.0.0.1:3100`,
   dann einen Einrichtungscode holen (`ssh -t <pi> 'cd ~/hex-farm && node tools/zugang-notfall.js'`), damit anmelden, sofort einen Passkey anlegen und Push einschalten.
5. **Drucker** unter ⚙ Einstellungen anlegen: IP, Seriennummer und beim Bambu den LAN-Zugangscode im Formular. Kein „LAN only“, kein Entwicklermodus; beim P2S für die Kamera „LAN Mode Liveview“ einschalten.

Drucker im LAN finden (hört nur zu): `ssh <pi> 'node - --sekunden 30' < tools/drucker-finden.js`

## Meldungen der Drucker (HMS)

- **Texte:** zuerst die eigenen aus `src/drucker/hms.js`, sonst Bambus Tabelle `hms_texte.json` je Modell (siehe oben). Ohne Text verlinkt die Kachel das Bambu-Wiki.
- **Auf der Kachel** stehen nur Meldungen, die den Druck betreffen.
- **Im Kasten „Meldungen der Drucker“** unter den Kacheln, ohne Alarm und ohne Push:
  - **Wartung** (`0501_0400_0003_…`: schmieren, reinigen, Filter). Sie verschwindet, wenn die Wartung am Drucker bestätigt ist.
  - **Hinweise der Systemplatine** (Modul `05`: Netz, Cloud, Kamera, Speicher). Höchstens gelb, denn hält so etwas den Druck an, meldet der Drucker ohnehin Pause oder Fehler.
  - **Codes ohne Text:** Bambu kennt die Nummer, hat aber keine Beschreibung dafür (`src/drucker/hms_ohne_text.js`, nur Nummern).
- **Unbekannte Codes** bleiben vorsichtig so schwer, wie der Drucker sie meldet.
- **Bernstein** (Störung) wird eine Meldung nur, solange der Drucker deswegen steht.
- **Im Protokoll** steht je Druck, was währenddessen kam (ohne Wartung, Codes ohne Text und Systemhinweise), dazu Pausen mit Dauer. Filter „nur mit Meldungen“.

## Farben („Licht an“)

Ohne Rot und Grün – etwa jeder zwölfte Mann unterscheidet die beiden schlecht. Die Übersicht arbeitet mit Helligkeit:
- **hell** (im hellen Design dunkel): die Karte braucht dich – abnehmen, Pause, frei;
- **dunkel und ruhig**: der Drucker läuft;
- **Bernstein** mit Rahmen und Warnsymbol: Störung oder offline, sonst nur für echte Probleme (Rolle leer, Filament knapp);
- **Gold**: die Marke und gewählte Bedienelemente.

Die Filter oben sind eine Ampel: Störung · Braucht dich · Druckt.

## Bedarfsquelle (HTTP)

Statt den Bedarf von Hand einzutragen, kann HEX-FARM offene Bestellungen, Verkaufszahlen und Einlagerungen aus einem eigenen System lesen.
Vertrag: [`docs/bedarfsquelle.md`](docs/bedarfsquelle.md). Adresse in der `.env` (`PACKSTATION_URL`), Auswahl unter ⚙ Einstellungen → Betrieb,
eigener Name in der Oberfläche mit `BEDARFSQUELLE_NAME`. **Bestand wird nicht übertragen**, in keine Richtung.

## Schnittstellen (nur lesend, mit Login)

| Pfad | Inhalt |
|---|---|
| `/gesundheit` | Status für Überwachung (ohne Login): vom Rechner selbst mit Version und Drucker-Zahlen, sonst nur `{ "ok": true }` |
| `/sw.js` | Service Worker für Push (ohne Login) |
| `/api/passkey/anmelden/start\|ende` | Passkey-Anmeldung (ohne Login, Bremse je IP) |
| `/api/passkey/registrieren/…`, `/bestaetigen/…` | Passkey anlegen und Step-up (mit Login) |
| `/api/push/abo`, `/abo/loeschen`, `/test` | Push-Abo dieses Geräts, Testmeldung (mit Login) |
| `/api/drucker.json` | alle Drucker in Normalform plus Ampel |
| `/api/kachel` | Kachel für ein Dashboard `{titel, ampel, zeilen, hinweise}` |
| `/api/statistik.json?tage=30` | Kennzahlen |
| `/api/ereignisse` | Live-Stream (SSE) für die Übersicht |

## Vor einer Veröffentlichung

`node tools/veroeffentlichung-pruefen.js` sucht private IP-Adressen, Tailnet-Namen, Seriennummern, E-Mail-Adressen, private Schlüssel,
Pfade vom Mac und fremde Tabellen – plus die Einträge einer eigenen Sperrliste (`--sperrliste`). Der Bericht nennt nur Datei:Zeile und Art, nie den Wert.
`npm test` läuft sie über das ganze Repo und schlägt bei jedem Fund fehl; `tools/release-bauen.sh` prüft zusätzlich genau die Dateien
des Releases (`--streng`) und baut bei einem Fund kein Archiv.

## Mitmachen, Sicherheit, Lizenz

- Fehler und Wünsche über die Issues, Beiträge nach [CONTRIBUTING.md](CONTRIBUTING.md). Sicherheitslücken privat: [SECURITY.md](SECURITY.md).
- Änderungen je Version: [CHANGELOG.md](CHANGELOG.md).
- Lizenz: [Apache License 2.0](LICENSE), Hinweise in [NOTICE](NOTICE).
