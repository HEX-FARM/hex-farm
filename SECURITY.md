# Sicherheit

HEX-FARM steuert keine Drucker – es liest nur. Trotzdem stehen in einer Installation Zugangscodes der Drucker, Kamerabilder und
die Anmeldung. Wir nehmen Hinweise auf Lücken ernst.

## Eine Lücke melden

Bitte **nicht** als öffentliches Issue. Nutze auf GitHub im Repository *Security → Report a vulnerability*
(<https://github.com/HEX-FARM/hex-farm/security/advisories/new>, private
Meldung). Beschreibe, was passiert, wie es sich nachstellen lässt und welche Version betroffen ist (`hex-farm version`).
Schicke keine echten Zugangscodes, Seriennummern oder Adressen mit.

Wir melden uns in der Regel innerhalb einer Woche, beheben bestätigte Lücken so schnell wie möglich und nennen dich auf
Wunsch im Changelog.

## Unterstützte Versionen

Sicherheitskorrekturen gibt es für die jeweils neueste Version. Aktualisieren: `hex-farm update`.

## Was HEX-FARM selbst absichert

- Nur lesen: An Bambu-Drucker gehen nur `pushall` und `get_version`, an Moonraker nur GET auf eine feste Liste von Pfaden.
- Anmeldung nur per Passkey (WebAuthn, ES256, Nutzerprüfung Pflicht); der erste Passkey per Einmal-Code vom Rechner selbst.
- Lauscht ab Werk nur auf `127.0.0.1`; von außen nur über `tailscale serve` (https).
- Geheimnisse nur auf dem HEX-FARM-Rechner: `.env` oder `<Datenordner>/geheim/` (nur für den Dienst-Nutzer lesbar), nie in der
  Datenbank, im Log oder in einer Seite. Ausnahme: Eine Kamera-Adresse mit Passwort steht so, wie du sie einträgst, in der
  Datenbank; Datenbank, Sicherungen und Bilder sind nur für den Dienst-Nutzer lesbar, die Seite zeigt das Passwort nicht.
- Ausgehend nur Drucker, die eigene Bedarfsquelle (nur GET) und die Push-Dienste von Apple, Google, Mozilla und Microsoft –
  dazu Adressen, die du selbst einträgst (Drucker, Kamera-URL, Moonraker/Creality). Diese gelten als vertrauenswürdig:
  HEX-FARM ruft sie so ab, wie sie eingetragen sind, also nur eigene Geräte eintragen.
- Strenge Content-Security-Policy, nichts wird von außen nachgeladen; Seiten werden nicht zwischengespeichert und lassen sich
  von anderen Seiten (auch von Nachbarn im selben Tailnet) weder einbetten noch als Bild/Stream einbinden.
- Releases sind signiert (`ssh-keygen -Y`, Ed25519); der Installer prüft die Signatur vor allem anderen und legt sich für
  Updates selbst ab, sodass jedes Update gegen den Schlüssel der ersten Installation geprüft wird. Ein Installer ohne oder
  mit anderem Schlüssel kann ihn nicht verdrängen, und eine ältere Version wird nur mit `--aelter` eingespielt.

  Fingerabdruck des Release-Schlüssels zum Gegenprüfen (z. B. `ssh-keygen -l -f <(grep '^SCHLUESSEL=' install.sh | cut -d'"' -f2)`):

  ```
  SHA256:jtVQygAm+YR521bZFBV0nAojIkljAsLNtK/rbS+YMek (ED25519)
  ```

  Der öffentliche Schlüssel selbst (zum Prüfen von Hand, siehe docs/installation.md):

  ```
  ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKI5XSSEqmJaV/LNCzkUO3+zMFif2XdT6rAeGnOSmkjF
  ```
- Der Dienst läuft abgeschottet (systemd): vom Home-Ordner nur Programm (lesen) und Daten (schreiben), keine Geräte, keine
  Capabilities, Systemaufrufe auf `@system-service` begrenzt.

## Vertrauensgrenzen

- **Drucker im LAN:** Bambu-Drucker weisen sich mit selbst signierten Zertifikaten aus. HEX-FARM merkt sich das Zertifikat beim
  ersten Verbinden und sendet den Zugangscode danach nur an genau dieses – für Status und Kamera; die Kamera muss dasselbe
  Zertifikat zeigen wie der Status, sonst steht es unter *Einstellungen → Drucker* zum Annehmen. Wer beim *ersten* Verbinden schon
  die Drucker-Adresse im LAN übernommen hat, wird nicht erkannt – Drucker deshalb in einem Netz betreiben, dem du vertraust.
  Daten, die Drucker schicken, gelten als fremde Eingaben: Größe, Tiefe und Häufigkeit sind begrenzt, Fehler darin beenden den
  Dienst nicht.
- **Moonraker und Creality** sprechen unverschlüsseltes HTTP bzw. WebSocket; dort gibt es keinen Zugangscode, den man abgreifen
  könnte, aber auch keinen Schutz gegen ein Gerät, das sich als Drucker ausgibt.
- **Bedarfsquelle** (*Einstellungen → Betrieb*): HEX-FARM übernimmt Stückzahlen und SKUs von dieser Adresse (nur GET, Werte
  streng geprüft). Nur eine eigene, vertrauenswürdige Quelle eintragen.
- **Katalog-Muster** (`/regex/`): höchstens drei Wiederholungen, davon zwei offene; riskante Muster werden abgelehnt bzw. beim
  Start im Log genannt und ignoriert.
- **Datenbank-Bibliothek:** `npm ci` lädt für `better-sqlite3` eine fertig übersetzte Bibliothek von GitHub nach; deren
  Herkunft deckt die Release-Signatur nicht ab. Wer das nicht möchte, installiert mit `--aus-quelle` (übersetzt sie
  selbst, braucht `build-essential python3`).
- **`LOGIN_AUS=1`** ist nur für die Entwicklung: HEX-FARM startet damit nur, wenn es ausschließlich lokal lauscht, und lehnt
  jede Anfrage über einen Proxy oder aus dem Netz ab.

# Security (English)

Please report vulnerabilities privately via *Security → Report a vulnerability* on GitHub, not as a public issue.
Do not include real access codes, serial numbers or addresses. Fixes are released for the latest version only.
