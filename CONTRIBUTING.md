# Mitmachen

Danke, dass du HEX-FARM besser machen willst! Fehlerberichte, Wünsche und Pull Requests sind willkommen.

## Fehler und Wünsche

Über die Issues auf GitHub – es gibt Vorlagen für **Fehler** und **Wunsch**. Hilfreich sind Version (`hex-farm version`),
Druckermodell und Anbindung, was du erwartet hast und was passiert ist, dazu die passenden Zeilen aus `hex-farm log`.
**Keine** Zugangscodes, Seriennummern, IP-Adressen oder Tailnet-Namen posten – lieber durch `XXX` ersetzen.
Sicherheitslücken bitte privat melden, siehe [SECURITY.md](SECURITY.md).

## Entwickeln

```bash
npm install
npm run dev     # alle Drucker simuliert, ohne Login → http://localhost:3100
npm test        # alle Tests, auch die Veröffentlichungs-Prüfung
node tools/sim-verlauf.js 30   # 30 Tage simulierter Verlauf in data-dev (für Statistik, Protokoll, Wartung)
node tools/ui-pruefung.js      # alle Seiten der laufenden Simulation mit Chrome prüfen (Handy/Desktop, hell/dunkel)
```

Node ab 20, keine Build-Schritte, keine Frameworks: Express, server-gerenderte Seiten, SQLite (better-sqlite3), MQTT.

## Regeln, die nicht verhandelbar sind

1. **Nur lesen.** Nichts darf an einen Drucker gehen außer Statusabfragen. Alles, was hinausgeht, läuft über
   `src/drucker/nurLesen.js`; Tests prüfen das.
2. **Keine fremden Texte oder Daten.** Keine Meldungstexte, Firmware oder Bilder von Herstellern im Repo, kein Code aus anderen
   Projekten mit unverträglicher Lizenz.
3. **Keine echten Daten** in Tests, Beispielen oder Commits: erfundene Seriennummern (`BSP…`), Adressen aus den
   Dokumentationsbereichen (`192.0.2.x`, `100.64.0.x`), `example.org`. `npm test` bricht ab, wenn die
   Veröffentlichungs-Prüfung (`tools/veroeffentlichung-pruefen.js`) etwas findet.
4. **Geheimnisse** nie loggen, nie in eine Seite schreiben, nie in die Datenbank.
5. **Barrierearm:** keine Information nur über Farbe, Text-Kontrast ≥ 4,5:1, Tippflächen ≥ 24 px.

## Pull Requests

- Ein Thema je PR, mit Tests. `npm test` muss grün sein (die CI prüft Node 20, 22 und 24).
- Oberfläche und Doku sind auf Deutsch.
- Mit deinem Beitrag stimmst du zu, dass er unter der Apache License 2.0 steht (siehe LICENSE).

---

**English:** Bug reports and pull requests are welcome. The UI and docs are German; issues in English are fine.
Please never post access codes, serial numbers, IP addresses or tailnet names. `npm test` must pass.
