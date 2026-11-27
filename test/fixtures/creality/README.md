# Creality-Testszenarien

Jede `.jsonl`-Datei enthält eine Nachricht je Zeile:
`{ "t": <ms seit Start>, "msg": <JSON-Nachricht vom WebSocket ws://<drucker>:9999/> }`.
Zeilen mit `//` sind Kommentare.

| Datei | Inhalt |
|---|---|
| `ender5max-druck-abbruch.jsonl` | Ablauf nach einem **echten Mitschnitt** eines Ender-5 Max, gekürzt und verfremdet (Zeiten, Zähler, Datei- und Gerätename, Prüfsumme). Er beginnt mit dem Vollstand (`state` 4). Dann folgen: ein Druck `Teil1.stl_PETG_28m24s.gcode` mit 9 min Bett-Abtasten bis `state` 2 (fertig) · ein Start, der nach 4 s abgebrochen wird · ein Start, der während des Abtastens abgebrochen wird (`state` 0 bei `deviceState` 1 für 6 min, dann `state` 4). |

**Gekürzt:**
- Alle Nachrichten mit `state`, `deviceState`, Datei, Startzeit, Schicht, Fortschritt, `err`, Solltemperaturen und `withSelfTest` sind enthalten.
- Reine Positions- und Zeitmeldungen sind höchstens alle 30 s enthalten. Reine Temperaturmeldungen fehlen ganz.
- `retGcodeFileInfo` fehlt. Von `historyList` ist nur der erste Eintrag enthalten.

Aufgenommen mit einem Skript, das nur zuhört: Es sendet nur den WebSocket-Aufbau und keinen Rahmen.
