# Changelog

**English** · [Deutsch](#deutsch)

## 0.10.1 – first public pre-release

HEX-FARM monitors a 3D print farm – read-only – and runs self-hosted, e.g. on a Raspberry Pi.

- **Overview:** all printers live (Bambu Lab via MQTT, Moonraker/Klipper, Creality WebSocket), camera, progress, roll,
  messages; filters as a traffic light (error · needs you · printing); light and dark, without red and green.
- **Print plan:** demand by hand or from your own demand source (HTTP), queue, suggestions per free printer, bestseller stock.
- **Filament:** rolls, incoming goods, roll change, use per print, range, orders.
- **Maintenance** by print hours with logbook, **log** with the messages during each print, **statistics**.
- **Push messages** (Web Push) on Mac and iPhone: plate ready, error, pause, offline, filament.
- **Access:** passkeys only; the first via a setup code from the computer itself. Listens only on `127.0.0.1` by default,
  reachable from outside through `tailscale serve`.
- **Set-up without manual work:** HEX-FARM creates its keys itself, access codes in the printer form, neutral start values.
- **Installer** (`install.sh`) with version folders, signature and checksum check, database backup before every update and
  automatic rollback.

**Security review before publication** (sign-in, web interface, printer data, installer), an independent re-check of the
fixes and a final review before the first push:

- printer certificates remembered and checked before every access code is sent – status and camera must match;
- printer data treated as untrusted input: packet, list and text sizes limited, processing errors never stop the service,
  at most 30 new prints per printer and hour;
- sign-in hardened (`__Host-` cookies, sessions bound to the passkey, global brake on code attempts, setup code never logged);
- web interface: no embedding by other pages, no caching, signed in-page messages, strict CSP;
- installer: signed releases verified before anything else, pinned key for updates, sandboxed service, safe backups,
  rollback that also restores the service file, protection against truncated downloads;
- release builds only with the key published in SECURITY.md, without build time, checked for private data and foreign texts.

**Documentation:** new README and guides in English and German (`docs/`, `docs/de/`) with screenshots from the simulation
(`npm run screenshots`).

---

## Deutsch

### 0.10.1 – erste öffentliche Vorabversion

HEX-FARM überwacht eine 3D-Druckfarm – nur lesend – und läuft selbst gehostet, z. B. auf einem Raspberry Pi.

- **Übersicht:** alle Drucker live (Bambu Lab per MQTT, Moonraker/Klipper, Creality-WebSocket), Kamera, Fortschritt, Rolle,
  Meldungen; Filter als Ampel (Störung · Braucht dich · Druckt); hell und dunkel, ohne Rot und Grün.
- **Druckplan:** Bedarf von Hand oder aus einer eigenen Bedarfsquelle (HTTP), Warteschlange, Vorschläge je freiem Drucker,
  Bestseller-Vorrat.
- **Filament:** Rollen, Wareneingang, Rollenwechsel, Verbrauch je Druck, Reichweite, Bestellungen.
- **Wartung** nach Druckstunden mit Wartungsbuch, **Protokoll** mit Meldungen während des Drucks, **Statistik**.
- **Push-Meldungen** (Web Push) auf Mac und iPhone: Platte abnehmen, Störung, Pause, offline, Filament.
- **Zugang:** nur per Passkey; der erste über einen Einrichtungscode vom Rechner selbst. Lauscht ab Werk nur auf `127.0.0.1`,
  von außen über `tailscale serve`.
- **Einrichten ohne Handarbeit:** Schlüssel erzeugt HEX-FARM selbst, Zugangscodes im Drucker-Formular, neutrale Startwerte.
- **Installer** (`install.sh`) mit Versionsordnern, Prüfsumme, Datenbank-Sicherung vor jedem Update und Rückweg.

**Sicherheitsprüfung vor der Veröffentlichung** (Anmeldung, Weboberfläche, Druckerdaten, Installer):

- **Drucker-Zertifikate** (Bambu): beim ersten Verbinden gemerkt, danach vor jedem Senden des Zugangscodes geprüft – für
  Status, Kamera (Port 6000) und RTSPS. Abweichungen zeigt *Einstellungen → Drucker*; annehmen nur mit Touch ID.
- **Druckerdaten als fremde Eingaben:** MQTT-Pakete bis 1 MB, Moonraker-Antworten bis 2 MB, Gesamtstand, Tiefe, Texte und
  Fehlerlisten begrenzt; Fehler beim Verarbeiten beenden den Dienst nicht mehr; höchstens 200 Status-/Fehlerwechsel je Drucker
  und Stunde in der Datenbank.
- **Katalog-Muster:** höchstens zwei offene Wiederholungen (Schutz vor langsamen regulären Ausdrücken), Ergebnisse gemerkt;
  nicht mehr gültige Muster nennt das Log beim Start.
- **Anmeldung:** Cookies unter https mit `__Host-`, doppelte Cookies gelten nicht; Einrichtungs- und Notfall-Sitzungen gelten
  nur bis zum ersten Passkey bzw. bis zum Abmelden; Code- und Passwort-Versuche zusätzlich über alle Adressen gebremst;
  Push-Abos an die Sitzung gebunden; der Einrichtungscode steht nie mehr im Log (`hex-farm zugang`); `LOGIN_AUS` nur lokal.
- **Weboberfläche:** keine Einbettung durch andere Seiten (auch nicht aus dem eigenen Tailnet), `Cache-Control: no-store`,
  Meldungen in der Adresse nur von HEX-FARM selbst (signiert), POST ohne Herkunft mit Sitzung abgelehnt, Passwort einer
  Kamera-URL wird nicht mehr angezeigt.
- **Installer:** Releases signiert (`SHA256SUMS.sig`), Prüfung vor allem anderen; Installer legt sich für `hex-farm update` ab;
  Dienst-Datei steht im Installer und schottet den Dienst ab; Sicherungen nach `~/hex-farm/sicherungen`; `--datei` nur mit
  `SHA256SUMS`; `--entfernen` nimmt die eigene `tailscale serve`-Weiterleitung mit.
- ffmpeg startet ohne die Umgebung von HEX-FARM und nur mit Netzwerk-Protokollen; `drucker-finden.js` zeigt keine
  Steuerzeichen aus dem Netz mehr.

**Nachprüfung der Korrekturen** (unabhängig):

- Creality: fremde Werte können den Dienst auch beim Trennen nicht mehr beenden; Gesamtstand bleibt klein.
- Zertifikat annehmen gilt nur für genau das angezeigte, je Dienst; Job-Kennungen (Moonraker, Bambu) begrenzt.
- Installer: ein Installer ohne oder mit anderem Schlüssel verdrängt den abgelegten nicht; ältere Versionen nur mit
  `--aelter`; der Rückweg nimmt die vorige Dienst-Datei mit; Daten- und Programmordner nie der Home-Ordner; das
  Zugangs-Werkzeug fasst nur die eigene Datenbank an; `--aus-quelle`.
- Release: Sperrliste Pflicht, Probe-Builds nie nach `dist/`, kein halbes Release bei Signaturfehlern.

**Endprüfung vor dem ersten Push:**

- Druckerdaten: Listen in Bambu-Meldungen gekappt und über eine Map zusammengeführt (eine präparierte Meldung legte den
  Dienst sonst sekundenlang lahm), Bitmasken und Rollen begrenzt, fremde Objekte als Schlüssel blockieren nichts mehr;
  höchstens 30 neue Drucke je Drucker und Stunde aus der Erkennung.
- Zertifikat: Die Kamera muss dasselbe Zertifikat zeigen wie der Status – sonst kein Zugangscode, sondern zum Annehmen
  unter *Einstellungen → Drucker*.
- Datenbank, Sicherungen und Bilder nur für den Dienst-Nutzer, auch ohne die Dienst-Datei von install.sh; Passwörter in
  Kamera-Adressen vollständiger verdeckt (bis zum letzten `@`, Token- und Signatur-Parameter).
- Installer: läuft erst mit der letzten Zeile (ein abgebrochener Download führt nichts aus); Repo und Version werden als
  ganzer Wert geprüft; `--zurueck` nimmt auch nach mehreren Updates die Dienst-Datei der vorigen Version;
  `hex-farm update` bleibt im eigenen Programmordner; Vorabversionen werden richtig verglichen (rc.9 < rc.10);
  Hinweis bei Node 20 (keine Sicherheits-Updates mehr).
- Zugangs-Werkzeug: nie als root; fasst eine Datenbank mit Triggern oder Views nicht an. Ist die Datenbank neuer als
  die Version (nach `--zurueck`), steht das im Log.
- Release: nur mit dem Schlüssel aus `SECURITY.md` (dort jetzt auch der ganze öffentliche Schlüssel und in der Anleitung
  die Prüfung von Hand); das Archiv verrät die Bauzeit nicht.
- Veröffentlichungs-Prüfung: Sperrliste auch für Dateinamen, Abgleich mit fremden Texten (Wortfolgen ab sechs Wörtern).
- Keine fremden Meldungstexte mehr in Tests und Kommentaren; Doku zum Einrichtungscode angeglichen (steht nie im Log);
  Lizenztext von ha-bambulab vollständig; CI mit `actions/checkout@v5` und `actions/setup-node@v5`.
- Test- und Simulationsdaten mit erfundenem Katalog, Demo-Flotte (`seed/demo-drucker.json`) mit fünf Druckern.
- README und Anleitungen neu, auf Englisch und Deutsch (`docs/`, `docs/de/`), mit Screenshots aus der Simulation
  (`npm run screenshots`, `tools/screenshots.js`).
