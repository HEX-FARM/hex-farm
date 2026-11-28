# HEX-FARM installieren

[English](../installation.md) · **Deutsch**

Zum ersten Mal dabei? Die [Ersten Schritte](erste-schritte.md) führen gemächlicher durch dasselbe.

HEX-FARM läuft dauerhaft auf einem kleinen Rechner im selben Netz wie deine Drucker – am einfachsten ein Raspberry Pi.
Du öffnest es im Browser auf Mac, iPhone oder PC, über eine sichere https-Adresse in deinem eigenen Tailnet. Angemeldet wird
mit Passkey (Touch ID, Face ID, Windows Hello). HEX-FARM **liest nur**: Es sendet an die Drucker ausschließlich Statusabfragen.

## Was du brauchst

- **Rechner:** Raspberry Pi 4 oder 5 (2 GB RAM reichen) mit *Raspberry Pi OS Lite (64 Bit)* – oder ein anderer Linux-Rechner
  mit systemd. Er läuft rund um die Uhr und hängt im selben LAN wie die Drucker (am besten per Kabel).
- **Node.js 22 oder 24** mit npm (20 läuft noch, bekommt aber seit Ende April 2026 keine Sicherheits-Updates mehr). Raspberry Pi OS bringt über `apt` nur Node 18 mit; eine aktuelle Version gibt es z. B. bei
  NodeSource (siehe unten).
- **Tailscale** (für den privaten Gebrauch kostenlos): Darüber erreichst du HEX-FARM per https von deinen Geräten aus, ohne
  etwas ins Internet zu öffnen. Passkeys und Push-Meldungen brauchen https.
- **Optional ffmpeg** – nur für Kameras, die RTSPS liefern (z. B. Bambu P2S).
- Für jeden Bambu-Drucker: IP-Adresse (im Router fest vergeben), Seriennummer und den **LAN-Zugangscode** vom Display.
  „LAN only“ und Entwicklermodus sind nicht nötig – Bambu Handy und Cloud laufen weiter.

## 1. Rechner vorbereiten

```bash
sudo apt update && sudo apt install -y curl ffmpeg openssh-client
# Node.js 22 (NodeSource)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
# Tailscale – danach im Browser anmelden
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

In der Tailscale-Verwaltung (admin console → DNS) **MagicDNS** und **HTTPS-Zertifikate** einschalten. Der Rechner heißt dann
z. B. `https://hexfarm.<dein-tailnet>.ts.net`.

## 2. Installieren

Den Installer holen, ansehen und starten – als normaler Nutzer, nicht als root (er fragt per `sudo` nach, wo nötig):

```bash
curl -fsSLO https://github.com/HEX-FARM/hex-farm/releases/latest/download/install.sh
less install.sh            # ansehen, was er tut
bash install.sh --dry-run  # zeigt alles, ändert nichts
bash install.sh --tailscale
```

Der Installer prüft zuerst die **Signatur** von `SHA256SUMS` (mit dem in ihm eingebauten öffentlichen Schlüssel von
HEX-FARM, `ssh-keygen -Y verify`) und dann die Prüfsumme des Archivs. Stimmt etwas nicht, installiert er nichts.

**Selbst nachprüfen** (beim ersten Mal empfohlen): Der Schlüssel im Installer muss der aus [SECURITY.md](../../SECURITY.md#deutsch) sein.

```bash
ssh-keygen -l -f <(grep '^SCHLUESSEL=' install.sh | cut -d'"' -f2)
# erwartet: 256 SHA256:jtVQygAm+YR521bZFBV0nAojIkljAsLNtK/rbS+YMek no comment (ED25519)
```

Ein heruntergeladenes Release (Archiv, `SHA256SUMS` und `SHA256SUMS.sig` im selben Ordner) prüfst du so:

```bash
echo 'hex-farm-release ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKI5XSSEqmJaV/LNCzkUO3+zMFif2XdT6rAeGnOSmkjF' > erlaubt
ssh-keygen -Y verify -f erlaubt -I hex-farm-release -n hex-farm-release -s SHA256SUMS.sig < SHA256SUMS
sha256sum -c SHA256SUMS
```

Ohne Internet oder für eine bestimmte Datei: Release-Archiv, `SHA256SUMS` und `SHA256SUMS.sig` in denselben Ordner legen und
`bash install.sh --file hex-farm-<version>.tar.gz`.

Was der Installer macht:

| Was | Wo |
|---|---|
| Programm, je Version ein Ordner | `~/hex-farm/versions/<version>`, Verweise `~/hex-farm/current` und `~/hex-farm/previous` |
| Einstellungen (nur für dich lesbar) | `~/hex-farm/.env` (Vorlage mit Erklärungen) |
| Datenbank, Backups, Schlüssel | `~/hex-farm-data` – bleibt bei jedem Update |
| Sicherung der Datenbank vor jedem Update (die fünf neuesten) | `~/hex-farm/backups` |
| der Installer selbst, für spätere Updates | `~/hex-farm/install.sh` |
| Dienst (startet mit dem Rechner, begrenzt auf 512 MB und 1,5 Kerne) | `hex-farm.service` |
| Befehl für die wichtigsten Handgriffe | `hex-farm` |
| mit `--tailscale`: https im Tailnet → `127.0.0.1:3100` | `tailscale serve`, `PUBLIC_URL` in der `.env` |

HEX-FARM lauscht nur auf dem Rechner selbst (`127.0.0.1`); von außen kommt man nur über `tailscale serve` heran.
Der Dienst läuft abgeschottet: Von deinem Home-Ordner sieht er nur das Programm (lesen) und den Datenordner (schreiben),
keine Geräte, keine Rechte für Systemänderungen. Was der Dienst darf, steht im Installer selbst, nicht im Archiv.

## 3. Erste Anmeldung

Am Ende zeigt der Installer einen **Einrichtungscode** (gilt 60 Minuten und nur einmal). Öffne die https-Adresse auf deinem
Mac oder iPhone, gib den Code ein und lege sofort einen **Passkey** an. Ab dann meldest du dich nur noch per Passkey an.
Der Code steht nie im Log – er entsteht direkt in der Datenbank, wenn du `hex-farm access` aufrufst (das macht der Installer
beim ersten Mal für dich).

- Code abgelaufen oder verloren: `hex-farm access` gibt einen neuen.
- Weitere Geräte: *Einstellungen → Geräte & Passkeys*.
- Kein Gerät mit Passkey zur Hand: `hex-farm access` gibt dann einen **Notfall-Code** (15 Minuten), mit dem du auf dem neuen
  Gerät einen Passkey anlegst.

## 4. Drucker eintragen

*Einstellungen → Drucker → Drucker hinzufügen*: ID (z. B. `p2s-1`), Name, Modell, Anbindung (Bambu, Moonraker, Creality),
IP-Adresse, Seriennummer, Kamera und beim Bambu den **Zugangscode**. HEX-FARM verwahrt die Codes im Datenordner
(`geheim/`, nur für HEX-FARM lesbar) und zeigt sie nie wieder an. Wer möchte, trägt sie stattdessen in die `.env` ein
(`PRINTER_<ID>_CODE`, früher `DRUCKER_<ID>_CODE`, hat Vorrang).

Beim ersten Verbinden merkt sich HEX-FARM das **Zertifikat** jedes Bambu-Druckers (Status, Kamera) und prüft es danach jedes
Mal, bevor der Zugangscode gesendet wird. Meldet sich unter der Adresse plötzlich ein Gerät mit anderem Zertifikat, geht der
Code nicht raus; die Karte zeigt „Zertifikat des Druckers hat sich geändert“. Hast du den Drucker zurückgesetzt oder getauscht,
nimmst du das neue Zertifikat unter *Einstellungen → Drucker* an (mit Touch ID). Sonst: nachsehen, was da im Netz hängt.

Welche Bambu-Drucker im Netz sind (hört nur zu, sendet nichts):

```bash
node ~/hex-farm/current/tools/drucker-finden.js --seconds 30
```

## 5. Push-Meldungen

*Einstellungen → Push-Meldungen → auf diesem Gerät einschalten.* Auf dem iPhone (ab iOS 16.4) HEX-FARM vorher in Safari über
*Teilen → Zum Home-Bildschirm* ablegen und von dort öffnen. Den Push-Schlüssel erzeugt HEX-FARM selbst.

## 6. Sprache, Startwerte und Meldungstexte

- Die Oberfläche startet auf Englisch. Auf Deutsch: *Settings → Appearance → Language* → Deutsch (oder `UI_LANGUAGE=de`
  in der `.env`). Danach heißt der Ort *Einstellungen → Darstellung*.
- *Einstellungen → Betrieb:* Standard-Material, Marke, Farbe und Rollengewicht für den Wareneingang, Filament-Lieferzeit,
  Soll-Druckstunden. Eine neue Installation startet mit PLA, 1000 g und 14 Tagen.
- Bambus Meldungstexte (HMS) gehören nicht zu HEX-FARM. Wer sie möchte, erzeugt sie mit `tools/hms-texte.js` und legt
  `hms_texte.json` in den Datenordner (siehe [Konfiguration](konfiguration.md#meldungstexte-der-drucker)). Ohne sie zeigt HEX-FARM eigene Texte und verlinkt das Bambu-Wiki.

## Befehle

| Befehl | Wirkung |
|---|---|
| `hex-farm status` | läuft der Dienst, welche Version, wie viele Drucker |
| `hex-farm log` | Log live ansehen (Strg+C beendet) |
| `hex-farm access` | neuer Einrichtungs- bzw. Notfall-Code |
| `hex-farm version` | installierte Version |
| `hex-farm update` | auf die neueste Version aktualisieren (`--version X.Y.Z` für eine bestimmte) – mit dem abgelegten Installer, geprüft gegen den Schlüssel der ersten Installation |
| `bash ~/hex-farm/install.sh --rollback` | zurück auf die vorige Version |
| `bash ~/hex-farm/install.sh --uninstall` | Dienst, Befehl und die eigene `tailscale serve`-Weiterleitung entfernen – Daten, `.env` und Versionen bleiben |

Vor jedem Update sichert der Installer die Datenbank nach `~/hex-farm/backups/before-<version>-….db`. Startet die neue
Version nicht, schaltet er von selbst auf die vorige zurück. Dazu legt HEX-FARM jeden Tag ein Backup an (14 Stände,
`~/hex-farm-data/backup`).

Nur wenn du genau weißt, warum: `--skip-signature` installiert ohne Signaturprüfung (nur Prüfsumme; der abgelegte Installer
bleibt dann, wie er war), `--skip-checksum` eine Datei ganz ohne `SHA256SUMS`, `--older` eine ältere Version als die
installierte (zurück auf die vorige geht einfacher mit `--rollback`, das nimmt auch die vorige Dienst-Datei mit).
`--from-source` übersetzt die Datenbank-Bibliothek selbst, statt sie fertig herunterzuladen (braucht `build-essential python3`).

Der Daten- und der Programmordner dürfen nicht der Home-Ordner sein und nicht ineinander liegen, und Node sollte systemweit
(NodeSource) oder über nvm installiert sein – sonst sähe der abgeschottete Dienst mehr als nötig; der Installer sagt es dann.

## Wenn etwas nicht geht

- **Log:** `hex-farm log` – die Zeilen beim Start sagen, was fehlt.
- **`npm ci` scheitert:** Für die Datenbank-Bibliothek fehlt ein Compiler: `sudo apt install -y build-essential python3`,
  dann `bash install.sh` noch einmal.
- **„Passkeys brauchen eine sichere Verbindung“:** HEX-FARM über die https-Adresse öffnen, nicht über die IP.
  `PUBLIC_URL` in `~/hex-farm/.env` muss genau diese Adresse sein.
- **Push bleibt aus:** *Einstellungen → Push-Meldungen* nennt den Grund.
- **Ein Drucker bleibt offline:** IP, Seriennummer und Zugangscode prüfen; Rechner und Drucker müssen im selben Netz sein
  (`drucker-finden.js` oben zeigt es).
- **„Zertifikat des Druckers hat sich geändert“:** siehe Abschnitt 4.
- **„Muster … ist ungültig oder zu riskant“ im Log:** Ein Muster im Katalog hat mehr als zwei offene Wiederholungen
  (`.*`, `+`) – im Katalog vereinfachen, z. B. `/teil.*v2/` statt `/.*teil.*v2.*rot.*/`.

Fehler melden und Wünsche: über die Issues des Projekts auf GitHub. Sicherheitslücken bitte nicht öffentlich, sondern wie in
[SECURITY.md](../../SECURITY.md#deutsch) beschrieben.

## Für Entwickler: ohne Installer

`deploy/pi/` enthält den Weg, den Code vom eigenen Rechner per rsync auf einen Pi zu bringen (`uebertragen.sh`,
`installieren.sh`, Sicherung und Rückweg), siehe [Entwicklung](entwicklung.md#auf-einem-raspberry-pi-aus-dem-quellcode).
`install.sh` fasst eine so installierte HEX-FARM nicht an.
