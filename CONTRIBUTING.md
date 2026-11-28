# Contributing

**English** · [Deutsch](#deutsch)

Thank you for helping to make HEX-FARM better! Bug reports, ideas and pull requests are welcome.

## Bugs and ideas

Use the GitHub issues – there are templates for **bugs** and **ideas**. Helpful are the version (`hex-farm version`), printer
model and connection, what you expected and what happened, plus the matching lines from `hex-farm log`.
**Never** post access codes, serial numbers, IP addresses or tailnet names – replace them with `XXX`.
Please report security problems privately, see [SECURITY.md](SECURITY.md).

## Developing

```bash
npm install
npm run dev                    # all printers simulated, no login → http://localhost:3100
npm test                       # all tests, including the publication check
node tools/sim-verlauf.js 30   # 30 days of simulated history in data-dev (statistics, log, maintenance)
node tools/ui-pruefung.js      # checks every page of the running simulation in Chrome (phone/desktop, light/dark)
npm run screenshots            # regenerates docs/bilder from the simulation
```

Node 20 or newer, no build step, no frameworks: Express, server-rendered pages, SQLite (better-sqlite3), MQTT.
More in [docs/development.md](docs/development.md).

## Rules that are not negotiable

1. **Read-only.** Nothing may go to a printer except status requests. Everything outgoing passes
   `src/drucker/nurLesen.js`; tests check this.
2. **No foreign texts or data.** No message texts, firmware or images from manufacturers in the repository, no code from
   other projects with an incompatible license.
3. **No real data** in tests, examples or commits: made-up serial numbers (`BSP…`), addresses from the documentation ranges
   (`192.0.2.x`, `100.64.0.x`), `example.org`. `npm test` fails if the publication check
   (`tools/veroeffentlichung-pruefen.js`) finds anything.
4. **Secrets** are never logged, never written into a page, never into the database.
5. **Accessible:** no information by colour alone, text contrast ≥ 4.5:1, touch targets ≥ 24 px.

## Pull requests

- One topic per PR, with tests. `npm test` must pass (CI checks Node 20, 22 and 24).
- The interface is English with German as a choice: write new texts in English inside `t('…')` and add the German wording
  to `src/sprache/de.json` (`npm test` tells you what is missing). Documentation exists in English and German (`docs/` and
  `docs/de/`). Issues and PRs in English or German are fine.
- By contributing you agree that your contribution is licensed under the Apache License 2.0 (see LICENSE).

---

## Deutsch

Danke, dass du HEX-FARM besser machen willst! Fehlerberichte, Wünsche und Pull Requests sind willkommen.

### Fehler und Wünsche

Über die Issues auf GitHub – es gibt Vorlagen für **Fehler** und **Wunsch**. Hilfreich sind Version (`hex-farm version`),
Druckermodell und Anbindung, was du erwartet hast und was passiert ist, dazu die passenden Zeilen aus `hex-farm log`.
**Keine** Zugangscodes, Seriennummern, IP-Adressen oder Tailnet-Namen posten – lieber durch `XXX` ersetzen.
Sicherheitslücken bitte privat melden, siehe [SECURITY.md](SECURITY.md#deutsch).

### Entwickeln

Befehle wie oben im englischen Teil; ausführlich in [docs/de/entwicklung.md](docs/de/entwicklung.md).
Node ab 20, keine Build-Schritte, keine Frameworks: Express, server-gerenderte Seiten, SQLite (better-sqlite3), MQTT.

### Regeln, die nicht verhandelbar sind

1. **Nur lesen.** Nichts darf an einen Drucker gehen außer Statusabfragen. Alles, was hinausgeht, läuft über
   `src/drucker/nurLesen.js`; Tests prüfen das.
2. **Keine fremden Texte oder Daten.** Keine Meldungstexte, Firmware oder Bilder von Herstellern im Repo, kein Code aus
   anderen Projekten mit unverträglicher Lizenz.
3. **Keine echten Daten** in Tests, Beispielen oder Commits: erfundene Seriennummern (`BSP…`), Adressen aus den
   Dokumentationsbereichen (`192.0.2.x`, `100.64.0.x`), `example.org`. `npm test` bricht ab, wenn die
   Veröffentlichungs-Prüfung (`tools/veroeffentlichung-pruefen.js`) etwas findet.
4. **Geheimnisse** nie loggen, nie in eine Seite schreiben, nie in die Datenbank.
5. **Barrierearm:** keine Information nur über Farbe, Text-Kontrast ≥ 4,5:1, Tippflächen ≥ 24 px.

### Pull Requests

- Ein Thema je PR, mit Tests. `npm test` muss grün sein (die CI prüft Node 20, 22 und 24).
- Die Oberfläche ist englisch, Deutsch ist wählbar: neue Texte englisch in `t('…')` schreiben und den deutschen Wortlaut in
  `src/sprache/de.json` eintragen (`npm test` sagt, was fehlt). Die Doku gibt es auf Englisch und Deutsch (`docs/` und
  `docs/de/`). Issues und PRs auf Deutsch oder Englisch sind willkommen.
- Mit deinem Beitrag stimmst du zu, dass er unter der Apache License 2.0 steht (siehe LICENSE).
