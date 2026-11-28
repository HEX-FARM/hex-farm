# Entwicklung

[English](../development.md) · **Deutsch**

Node.js (ab 20, empfohlen 22/24), Express, auf dem Server erzeugte Seiten, SQLite (better-sqlite3), MQTT. Kein Build-Schritt,
kein Framework, nichts wird von anderen Websites nachgeladen.

## Starten

```bash
npm install                    # einmalig
npm run dev                    # alle Drucker simuliert (seed/demo-drucker.json), ohne Login → http://localhost:3100
npm test                       # alle Tests, auch die Veröffentlichungs-Prüfung (bricht bei Funden ab)
```

- `SIM_SPEED=600 npm run dev` spielt die Simulation im Zeitraffer ab: 10 Sim-Minuten pro echter Sekunde.
- `node tools/sim-verlauf.js 30` schreibt 30 Tage simulierten Verlauf nach `data-dev` (für Statistik, Protokoll, Wartung).
- **Passkey ausprobieren:** `http://localhost:3100` verwenden, nicht `127.0.0.1` – für Chrome ist localhost ein sicherer
  Ursprung. Mit `LOGIN_OFF=1` lassen sich Passkeys unter *Einstellungen → Zugang & Geräte* anlegen. Für den echten Ablauf
  mit `LOGIN_OFF=0` starten und den Einrichtungscode mit `DATA_DIR=./data-dev node tools/zugang-notfall.js` holen (er steht
  nie im Log).
- `UI_LANGUAGE=de npm run dev` zeigt die deutsche Oberfläche (sonst gilt die Wahl unter *Settings → Appearance*).
- Die Entwicklungsdaten liegen in `data-dev/` (nicht in git).

## Screenshots und Oberflächen-Prüfung

```bash
npm run screenshots            # docs/bilder/*.webp – Desktop und Handy, dunkles Design, englisch
npm run screenshots -- --sprache de   # dasselbe auf Deutsch → docs/bilder/de/
node tools/ui-pruefung.js      # prüft alle Seiten einer laufenden Simulation in Chrome (Handy/Desktop, hell/dunkel)
```

`tools/screenshots.js` startet HEX-FARM im selben Prozess auf `127.0.0.1` mit eigenem tmp-Datenordner und legt erfundene
Demo-Daten an (`tools/demo-daten.js`: Demo-Drucker, Beispiel-Katalog, 30 Tage Verlauf, Rollen, Warteschlange, Wartung).
Dann friert es die fünf Demo-Drucker in festen Zuständen ein und fotografiert die Seiten mit Chrome headless. Chrome läuft
mit eigenem, leerem Profil, das danach gelöscht wird, und wird über das DevTools-Protokoll per Pipe gesteuert – ohne
Zusatzpakete.

## Aufbau

| Ordner | Inhalt |
|---|---|
| `src/drucker/` | Normalform (Vertrag), Manager, Adapter (bambu, moonraker, creality, sim, manuell), Zertifikats-Prüfung, `nurLesen.js` – einzige Stelle, die etwas an Drucker sendet |
| `src/jobs/` | Job-Erkennung (Zustandsautomat), Protokoll, Buchungen ohne Doppelzählung |
| `src/katalog/`, `src/plan/` | Dateinamen-Zuordnung, Bedarf, Druckplan, Warteschlange, Lagerbestand |
| `src/filament/` | Spulen, Slots, Verbrauch, Bestellungen |
| `src/wartung/` | Wartungsprogramm nach Druckstunden, Wartungsbuch |
| `src/kamera/` | Relay je Drucker, ffmpeg- und Port-6000-Quellen, TLS-Proxy |
| `src/statistik/` | Kennzahlen und Diagramme (HTML/CSS) |
| `src/web/` | Seiten (Server-gerendert), SSE, Login/Passkey (`auth.js`, `passkey.js`, `cbor.js`), `public/app.js` |
| `src/push/` | Web Push: `webpush.js` (VAPID, RFC 8291 – einzige Stelle mit ausgehendem `https`), `melder.js` (Regeln), `index.js` (Dienst) |
| `src/packstation/` | Bedarfsquelle (HTTP): `lesen.js` (einzige Stelle, nur GET), `index.js` (Dienst) – Vertrag: [bedarfsquelle.md](bedarfsquelle.md) |
| `seed/` | Demo-Druckerliste und Beispiel-Katalog (erfunden), Katalog-Import |
| `install.sh` | Installer für Releases, siehe [Installation](installation.md) |
| `deploy/pi/` | Raspberry Pi aus dem Quellcode: systemd-Dienst, Vorab-Prüfung, Installation, Übertragung, Sicherung und Rückweg |
| `tools/` | Mitschnitt, Kamera-Probe, Drucker finden (hört nur zu), Oberflächen-Prüfung, Screenshots, Veröffentlichungs-Prüfung, Release bauen, Einrichtungs-/Notfall-Code, Passwort und VAPID (beide optional) |

## Regeln im Code

1. **Nur lesen.** Bei Bambu erlaubt `src/drucker/nurLesen.js` nur `pushall` und `get_version`, bei Moonraker nur GET auf eine
   feste Liste von Pfaden. Tests stellen sicher, dass `.publish(` nirgends sonst vorkommt. *Einstellungen → Nur-Lese-Nachweis*
   zeigt jede Nachricht, die an einen Drucker ging.
2. **Geheimnisse nur auf dem HEX-FARM-Rechner**, in der `.env` oder in `<DATA_DIR>/geheim/` – nie in Datenbank, git, Log oder Seite.
3. **Ausgehend nur Drucker, Bedarfsquelle und Push.** `fetch(` steht in `src/` nur in `src/packstation/lesen.js` und
   `nurLesen.js`, `https` nur in `src/push/webpush.js` (beides prüfen Tests).
4. **Die Oberfläche lädt nichts von außen.** Jeder Text ist escapt, die CSP lässt nur eigene Skripte zu.
5. **Keine echten Daten** in Tests, Beispielen oder Commits und **keine fremden Texte** (z. B. Meldungstabellen von Herstellern).

## Veröffentlichungs-Prüfung

`node tools/veroeffentlichung-pruefen.js` sucht private IP-Adressen, Tailnet-Namen, Seriennummern, E-Mail-Adressen, private
Schlüssel, Geheimnisse mit Wert, Pfade vom Mac, fremde Tabellen und die Einträge einer eigenen Sperrliste (`--sperrliste`,
auch in Dateinamen), dazu Wortfolgen aus fremden Texten (`--fremdtexte`). Der Bericht nennt nur Datei:Zeile und Art, nie den
Wert. `npm test` lässt sie über das ganze Repo laufen und schlägt bei jedem Fund fehl; `tools/release-bauen.sh` prüft
zusätzlich genau die Dateien des Releases (`--streng`) und baut bei einem Fund kein Archiv.

## Releases

```bash
bash tools/release-bauen.sh --arbeitsstand --ziel /tmp/probe              # Probe aus dem Arbeitsstand (nie veröffentlichen)
bash tools/release-bauen.sh --signieren <privater-schlüssel> --repo besitzer/name   # echtes Release aus sauberem HEAD
```

Ein echtes Release braucht die Sperrliste, einen sauberen git-Stand und den Signaturschlüssel, dessen Fingerabdruck in
[SECURITY.md](../../SECURITY.md#deutsch) steht. Das Archiv enthält keine Tests, kein `.github` und keine Screenshots, hat
neutrale Besitzer und keine Bauzeit.

## Auf einem Raspberry Pi aus dem Quellcode

Der normale Weg ist der [Installer](installation.md). Für Entwickler gibt es den Weg vom eigenen Rechner per rsync –
`install.sh` fasst eine so installierte HEX-FARM nicht an. Sie läuft als systemd-Dienst `hex-farm`, lauscht nur auf
`127.0.0.1` und hat feste Grenzen (512 MB, 1,5 Kerne, niedrige Priorität).

1. **Vorab-Prüfung**, nur lesend: `ssh <pi> 'bash -s' < deploy/pi/vorab-pruefen.sh`
2. **Ziel eintragen** (einmal, am eigenen Rechner): `echo 'ZIEL=<ssh-ziel>' > deploy/pi/lokal.env` – die Datei steht nicht in git.
3. **Übertragen und installieren:** `bash deploy/pi/uebertragen.sh` (vorher `PROBE=1` zum Ansehen), dann
   `ssh -t <pi> bash hex-farm/deploy/pi/installieren.sh`. `uebertragen.sh` sichert vorher Code und Datenbank auf dem Pi;
   zurück geht es mit `deploy/pi/zurueck.sh <Stempel>`.
4. **Zugang:** in `~/hex-farm/.env` (Vorlage `deploy/pi/env.beispiel`) die `PUBLIC_URL` eintragen,
   `tailscale serve --bg --https=443 http://127.0.0.1:3100`, dann einen Einrichtungscode holen
   (`ssh -t <pi> 'cd ~/hex-farm && node tools/zugang-notfall.js'`), damit anmelden, sofort einen Passkey anlegen und Push einschalten.
5. **Drucker** unter *Einstellungen → Drucker* anlegen.

Drucker im LAN finden (hört nur zu): `ssh <pi> 'node - --sekunden 30' < tools/drucker-finden.js`

## Mitmachen

Siehe [CONTRIBUTING.md](../../CONTRIBUTING.md#deutsch).
