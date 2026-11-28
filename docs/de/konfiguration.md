# Konfiguration

[English](../configuration.md) · **Deutsch**

Das meiste stellst du in der Oberfläche unter *Einstellungen* ein. Die `.env` enthält, was HEX-FARM schon vor dem Start
braucht. Mit dem Installer liegt sie in `~/hex-farm/.env` (nur für dich lesbar); die Vorlage mit Erklärungen ist
[`deploy/pi/env.beispiel`](../../deploy/pi/env.beispiel), für die Entwicklung [`.env.example`](../../.env.example).
Nach einer Änderung: `sudo systemctl restart hex-farm`.

## Werte in der `.env`

Seit 0.11.0 sind die Namen englisch. Die früheren deutschen Namen (Spalte *früher*) gelten weiter – eine bestehende `.env`
muss niemand ändern; steht beides da, gilt der englische Name.

| Name | Früher | Vorgabe | Bedeutung |
|---|---|---|---|
| `PORT` | | `3100` | Port, auf dem HEX-FARM lauscht |
| `HOST` | | `127.0.0.1` | Lauschadresse. So lassen – dann ist HEX-FARM nur auf dem Rechner selbst und über `tailscale serve` erreichbar. `0.0.0.0` machte es im LAN sichtbar. |
| `PUBLIC_URL` | | `http://localhost:<PORT>` | die Adresse, unter der du HEX-FARM öffnest, z. B. `https://hexfarm.<tailnet>.ts.net`. Passkeys hängen an diesem Namen; `install.sh --tailscale` setzt sie. |
| `UI_LANGUAGE` | | leer | `en` oder `de` legt die Sprache der Oberfläche fest. Leer = die Wahl unter *Einstellungen → Darstellung* (neue Installationen starten auf Englisch). |
| `BEHIND_PROXY` | `HINTER_PROXY` | `0` | `1` nur, wenn HEX-FARM in einem Container hinter `tailscale serve` läuft: dann gelten weitergereichte Client-Adressen auch aus dem Docker-Netz (Anmelde-Bremse je Gerät). Mit dem Installer nicht nötig. |
| `DATA_DIR` | `DATEN_DIR` | `./data` | Datenordner (Datenbank, Backups, Schlüssel, Bilder); der Installer setzt `~/hex-farm-data` |
| `TZ` | | `Europe/Berlin` | Zeitzone für die Anzeige |
| `SESSION_DAYS` | `SESSION_TAGE` | `30` | wie viele Tage eine Anmeldung gilt |
| `SESSION_SECRET` | | wird erzeugt | Schlüssel für die Anmelde-Cookies. Leer = HEX-FARM legt einen in `<DATA_DIR>/geheim/` an. |
| `LOGIN_HASH` | | leer | optional ein Passwort statt des Einrichtungscodes für den ersten Passkey (`npm run passwort` erzeugt den Hash) |
| `VAPID_PRIVATE` | `VAPID_PRIVAT` | wird erzeugt | Push-Schlüssel. Leer = HEX-FARM legt einen an. Ein neuer Schlüssel heißt: Push auf jedem Gerät neu einschalten. |
| `PUSH_CONTACT` | `PUSH_KONTAKT` | die HTTPS-Adresse | Kontakt für die Push-Dienste (`mailto:` oder `https:`) |
| `PRINTER_<ID>_CODE` | `DRUCKER_<ID>_CODE` | leer | LAN-Zugangscode je Drucker, z. B. `PRINTER_P2S_1_CODE` für die ID `p2s-1`. Einfacher: im Drucker-Formular eintragen. Die `.env` hat Vorrang. |
| `DEMAND_SOURCE_URL` | `PACKSTATION_URL` | leer | Adresse deiner [Bedarfsquelle](bedarfsquelle.md), z. B. `http://127.0.0.1:3000`; leer = aus |
| `DEMAND_SOURCE_MIN` | `PACKSTATION_MIN` | `5` | Minuten zwischen zwei Abrufen der Bedarfsquelle |
| `DEMAND_SOURCE_NAME` | `BEDARFSQUELLE_NAME` | *Bedarfsquelle* | Name der Bedarfsquelle in der Oberfläche (englisch *Demand source*) |
| `PRINTERS_FILE` | `DRUCKER_DATEI` | leer | JSON-Liste mit Druckern, nur für den allerersten Start (solange die Datenbank keine Drucker kennt) |
| `HMS_TEXTS` | `HMS_TEXTE` | `<DATA_DIR>/hms_texte.json` | Bambus Meldungstexte, siehe unten |
| `PUSHALL_MIN` | | `10` | volle Statusabfrage bei Bambu-Druckern höchstens alle N Minuten |
| `CAMERA_MAX_PARALLEL` | `KAMERA_MAX_PARALLEL` | `8` | höchstens so viele Kamera-Verbindungen über `ffmpeg` gleichzeitig |
| `CAMERA_MAX_6000` | `KAMERA_MAX_6000` | `4` | höchstens so viele Port-6000-Kameras (A1/A2L) gleichzeitig |
| `CAMERA_RTSPS_MODE` | `KAMERA_RTSPS_MODUS` | `live` | Kamera des P2S: `live` (2 Bilder/s) oder `still` (nur Schlüsselbilder, weniger CPU; früher `standbild`) |
| `FFMPEG` | | `ffmpeg` | Pfad zu `ffmpeg` |
| `LOGIN_OFF`, `SIM_ALL`, `SIM_SPEED` | `LOGIN_AUS`, `SIM_ALLE`, `SIM_TEMPO` | aus | nur für die Entwicklung, siehe [Entwicklung](entwicklung.md). Mit `LOGIN_OFF=1` startet HEX-FARM nicht hinter einem Proxy und nicht mit einer HTTPS-Adresse. |

Schalter verstehen `1`, `true`, `yes` und `on` (und wie bisher `ja`, `an`).

## Der Datenordner

| Inhalt | |
|---|---|
| `hexfarm.db` | die Datenbank (SQLite) – Drucker, Protokoll, Katalog, Filament, Wartung |
| `backup/` | jeden Tag eine Kopie der Datenbank, die letzten 14 |
| `geheim/` | von HEX-FARM erzeugte Schlüssel und die Zugangscodes aus dem Drucker-Formular (Ordner 0700, Dateien 0600). Nicht löschen: Ein neuer Anmelde-Schlüssel meldet alle Geräte ab, ein neuer Push-Schlüssel verlangt, Push auf jedem Gerät neu einzuschalten. |
| `bilder/` | Bilder zu Druckdateien, die du im Katalog hochgeladen hast |
| `hms_texte.json` | optional, Bambus Meldungstexte |
| `produktmix.csv` | optional, dein Katalog für den Import |

Der Installer sichert die Datenbank zusätzlich vor jedem Update nach `~/hex-farm/backups` (außerhalb des Datenordners,
in den der Dienst schreiben darf).

**Den Datenordner nie in einen Sync-Ordner legen** (Nextcloud, Dropbox …): Die WAL-Dateien der Datenbank und Synchronisieren
vertragen sich nicht.

## Startwerte

Eine neue Installation beginnt neutral und auf Englisch: Standard-Material PLA, keine Marke und Farbe, 1000 g je Rolle,
14 Tage Filament-Lieferzeit, keine Mindestmengen, Wartungsaufgaben mit englischen Namen. Auf Deutsch umstellen:
*Settings → Appearance → Language*. Alles Weitere unter *Einstellungen → Betrieb*. Datenbanken von vor 0.10 behalten ihre
bisherigen Werte, Installationen von vor 0.11.0 bleiben deutsch.

## Drucker

Von selbst legt HEX-FARM keine Drucker an. Du trägst sie unter *Einstellungen → Drucker* ein. Für eine vorbereitete Liste
gibt es `PRINTERS_FILE` – sie gilt nur beim allerersten Start. Beispiel mit erfundenen Werten:
[`seed/demo-drucker.json`](../../seed/demo-drucker.json).

## Meldungstexte der Drucker

Bambu-Drucker melden Fehler und Hinweise als Codes (HMS). Für die häufigen hat HEX-FARM eigene kurze Texte. Bambus
vollständige deutsche Tabelle gehört Bambu und ist deshalb nicht Teil von HEX-FARM: Wer sie möchte, erzeugt `hms_texte.json`
mit [`tools/hms-texte.js`](../../tools/hms-texte.js) (Anleitung im Kopf der Datei) und legt sie in den Datenordner oder zeigt
mit `HMS_TEXTS` darauf. *Einstellungen → System* zeigt, welche Tabelle gilt. Ohne Tabelle verlinkt jeder Code das Bambu-Wiki.

## Katalog-Import

Teile, Druckdateien und Artikel lassen sich aus einer CSV-Datei übernehmen (`produktmix.csv` im Datenordner, dann
*Katalog → Produktmix importieren*). Format mit erfundenen Produkten: [`seed/produktmix.beispiel.csv`](../../seed/produktmix.beispiel.csv)
(deutsche Spaltennamen; die englischen aus [`seed/produktmix.example.csv`](../../seed/produktmix.example.csv) gehen auch).
Der Import ist wiederholbar: Gefüllte Felder überschreiben, leere lassen den Katalog unverändert; im Protokoll gelernte
Muster bleiben.
