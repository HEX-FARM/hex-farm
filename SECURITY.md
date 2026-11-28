# Security

**English** · [Deutsch](#deutsch)

HEX-FARM controls no printers – it only reads. Still, an installation holds the printers' access codes, camera pictures and
the sign-in. We take reports about vulnerabilities seriously.

## Reporting a vulnerability

Please **not** as a public issue. Use *Security → Report a vulnerability* in the GitHub repository
(<https://github.com/HEX-FARM/hex-farm/security/advisories/new>, a private report). Describe what happens, how to reproduce
it and which version is affected (`hex-farm version`). Do not send real access codes, serial numbers or addresses.

We usually answer within a week, fix confirmed vulnerabilities as fast as possible and, if you like, credit you in the
changelog.

## Supported versions

Security fixes are released for the latest version only. Update with `hex-farm update`.

## What HEX-FARM secures itself

- **Read-only:** Bambu printers only receive `pushall` and `get_version`, Moonraker only GET requests on a fixed list of
  paths. Everything that goes to a printer passes `src/drucker/nurLesen.js`; tests make sure nothing else can.
- **Sign-in with passkeys only** (WebAuthn, ES256, user verification required); the first passkey via a one-time code
  created on the computer itself. Changing printers and managing passkeys require a fresh passkey confirmation.
- **Listens only on `127.0.0.1`** by default; from outside only through `tailscale serve` (HTTPS).
- **Secrets only on the HEX-FARM computer:** in the `.env` or in `<data folder>/geheim/` (readable only by the service
  user) – never in the database, a log or a page. Exception: a camera address with a password is stored as you enter it in
  the database; database, backups and images are readable only by the service user, and the page does not show the password.
- **Outgoing connections** only to printers, your own demand source (GET only) and the push services of Apple, Google,
  Mozilla and Microsoft – plus addresses you enter yourself (printers, camera URL, Moonraker/Creality). These are trusted:
  HEX-FARM requests them as entered, so only enter your own devices.
- **Strict Content Security Policy**, nothing loaded from outside; pages are not cached and cannot be embedded or included
  as image/stream by other pages (not even by neighbours in the same tailnet).
- **Signed releases** (`ssh-keygen -Y`, Ed25519): the installer verifies the signature before anything else and stores
  itself for updates, so every update is verified against the key of the first installation. An installer without or with
  a different key cannot replace it, and an older version is only installed with `--older`.

  Fingerprint of the release key (check e.g. with `ssh-keygen -l -f <(grep '^SCHLUESSEL=' install.sh | cut -d'"' -f2)`):

  ```
  SHA256:jtVQygAm+YR521bZFBV0nAojIkljAsLNtK/rbS+YMek (ED25519)
  ```

  The public key itself (for verifying by hand, see [docs/installation.md](docs/installation.md#verify-a-release-yourself)):

  ```
  ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKI5XSSEqmJaV/LNCzkUO3+zMFif2XdT6rAeGnOSmkjF
  ```
- **Sandboxed service** (systemd): of the home folder only the program (read) and the data (write), no devices, no
  capabilities, system calls limited to `@system-service`.

## Trust boundaries

- **Printers in the LAN:** Bambu printers identify themselves with self-signed certificates. HEX-FARM remembers the
  certificate on the first connection and afterwards sends the access code only to exactly this one – for status and
  camera; the camera has to present the same certificate as the status connection, otherwise it waits to be accepted under
  *Settings → Printers*. Whoever already took over the printer's address in the LAN at the *first* connection is not
  detected – so run your printers in a network you trust. Data sent by printers is treated as untrusted input: size, depth
  and frequency are limited, and errors in it do not stop the service.
- **Moonraker and Creality** speak unencrypted HTTP or WebSocket; there is no access code to steal, but also no protection
  against a device pretending to be the printer.
- **Demand source** (*Settings → Operation*): HEX-FARM takes quantities and SKUs from this address (GET only, values
  strictly checked). Only enter your own, trusted source.
- **Catalog patterns** (`/regex/`): at most three repetitions, two of them open; risky patterns are refused or named in the
  log at start-up and ignored.
- **Database library:** `npm ci` downloads a prebuilt library for `better-sqlite3` from GitHub; the release signature does
  not cover its origin. If you do not want that, install with `--from-source` (compiles it itself, needs
  `build-essential python3`).
- **`LOGIN_OFF=1`** is for development only: HEX-FARM then only starts if it listens exclusively locally, and refuses every
  request through a proxy or from the network.

---

## Deutsch

HEX-FARM steuert keine Drucker – es liest nur. Trotzdem stehen in einer Installation Zugangscodes der Drucker, Kamerabilder und
die Anmeldung. Wir nehmen Hinweise auf Lücken ernst.

### Eine Lücke melden

Bitte **nicht** als öffentliches Issue. Nutze auf GitHub im Repository *Security → Report a vulnerability*
(<https://github.com/HEX-FARM/hex-farm/security/advisories/new>, private Meldung). Beschreibe, was passiert, wie es sich
nachstellen lässt und welche Version betroffen ist (`hex-farm version`). Schicke keine echten Zugangscodes, Seriennummern oder
Adressen mit.

Wir melden uns in der Regel innerhalb einer Woche, beheben bestätigte Lücken so schnell wie möglich und nennen dich auf
Wunsch im Changelog.

### Unterstützte Versionen

Sicherheitskorrekturen gibt es für die jeweils neueste Version. Aktualisieren: `hex-farm update`.

### Was HEX-FARM selbst absichert

- **Nur lesen:** An Bambu-Drucker gehen nur `pushall` und `get_version`, an Moonraker nur GET auf eine feste Liste von
  Pfaden. Alles, was an einen Drucker geht, läuft über `src/drucker/nurLesen.js`; Tests stellen sicher, dass nichts anderes geht.
- **Anmeldung nur per Passkey** (WebAuthn, ES256, Nutzerprüfung Pflicht); der erste Passkey per Einmal-Code vom Rechner
  selbst. Drucker ändern und Passkeys verwalten verlangt eine frische Passkey-Bestätigung.
- **Lauscht ab Werk nur auf `127.0.0.1`**; von außen nur über `tailscale serve` (HTTPS).
- **Geheimnisse nur auf dem HEX-FARM-Rechner:** `.env` oder `<Datenordner>/geheim/` (nur für den Dienst-Nutzer lesbar), nie
  in der Datenbank, im Log oder in einer Seite. Ausnahme: Eine Kamera-Adresse mit Passwort steht so, wie du sie einträgst, in
  der Datenbank; Datenbank, Sicherungen und Bilder sind nur für den Dienst-Nutzer lesbar, die Seite zeigt das Passwort nicht.
- **Ausgehend** nur Drucker, die eigene Bedarfsquelle (nur GET) und die Push-Dienste von Apple, Google, Mozilla und
  Microsoft – dazu Adressen, die du selbst einträgst (Drucker, Kamera-URL, Moonraker/Creality). Diese gelten als
  vertrauenswürdig: HEX-FARM ruft sie so ab, wie sie eingetragen sind, also nur eigene Geräte eintragen.
- **Strenge Content-Security-Policy**, nichts wird von außen nachgeladen; Seiten werden nicht zwischengespeichert und lassen
  sich von anderen Seiten (auch von Nachbarn im selben Tailnet) weder einbetten noch als Bild/Stream einbinden.
- **Signierte Releases** (`ssh-keygen -Y`, Ed25519): Der Installer prüft die Signatur vor allem anderen und legt sich für
  Updates selbst ab, sodass jedes Update gegen den Schlüssel der ersten Installation geprüft wird. Ein Installer ohne oder
  mit anderem Schlüssel kann ihn nicht verdrängen, und eine ältere Version wird nur mit `--older` eingespielt.
  Fingerabdruck und öffentlicher Schlüssel stehen oben im englischen Teil; prüfen von Hand:
  [docs/de/installation.md](docs/de/installation.md).
- **Abgeschotteter Dienst** (systemd): vom Home-Ordner nur Programm (lesen) und Daten (schreiben), keine Geräte, keine
  Capabilities, Systemaufrufe auf `@system-service` begrenzt.

### Vertrauensgrenzen

- **Drucker im LAN:** Bambu-Drucker weisen sich mit selbst signierten Zertifikaten aus. HEX-FARM merkt sich das Zertifikat
  beim ersten Verbinden und sendet den Zugangscode danach nur an genau dieses – für Status und Kamera; die Kamera muss
  dasselbe Zertifikat zeigen wie der Status, sonst steht es unter *Einstellungen → Drucker* zum Annehmen. Wer beim *ersten*
  Verbinden schon die Drucker-Adresse im LAN übernommen hat, wird nicht erkannt – Drucker deshalb in einem Netz betreiben,
  dem du vertraust. Daten, die Drucker schicken, gelten als fremde Eingaben: Größe, Tiefe und Häufigkeit sind begrenzt,
  Fehler darin beenden den Dienst nicht.
- **Moonraker und Creality** sprechen unverschlüsseltes HTTP bzw. WebSocket; dort gibt es keinen Zugangscode, den man
  abgreifen könnte, aber auch keinen Schutz gegen ein Gerät, das sich als Drucker ausgibt.
- **Bedarfsquelle** (*Einstellungen → Betrieb*): HEX-FARM übernimmt Stückzahlen und SKUs von dieser Adresse (nur GET, Werte
  streng geprüft). Nur eine eigene, vertrauenswürdige Quelle eintragen.
- **Katalog-Muster** (`/regex/`): höchstens drei Wiederholungen, davon zwei offene; riskante Muster werden abgelehnt bzw.
  beim Start im Log genannt und ignoriert.
- **Datenbank-Bibliothek:** `npm ci` lädt für `better-sqlite3` eine fertig übersetzte Bibliothek von GitHub nach; deren
  Herkunft deckt die Release-Signatur nicht ab. Wer das nicht möchte, installiert mit `--from-source` (übersetzt sie selbst,
  braucht `build-essential python3`).
- **`LOGIN_OFF=1`** (früher `LOGIN_AUS=1`) ist nur für die Entwicklung: HEX-FARM startet damit nur, wenn es ausschließlich lokal lauscht, und lehnt
  jede Anfrage über einen Proxy oder aus dem Netz ab.
