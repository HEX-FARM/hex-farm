# Bambu-Testszenarien

Jede `.jsonl`-Datei enthält eine Nachricht je Zeile im Format von `tools/mitschnitt.js`:
`{ "t": <ms seit Start>, "msg": <MQTT-Nachricht von device/<SN>/report> }`.
`SERIAL` wird beim Abspielen (`test/helfer/fakeBambu.js`) durch die Seriennummer ersetzt.

## synthetisch/

Von Hand gebaut, keine echten Mitschnitte.

| Datei | Inhalt |
|---|---|
| `voll-und-delta.jsonl` | P1 mit AMS: Vollstand, Deltas, fremde Echos, `info` |
| `druck-normal.jsonl` | P1 mit AMS: normaler Druck mit `gcode_start_time` |
| `abbruch.jsonl` | P1 mit AMS: Abbruch-Code in derselben Nachricht wie FAILED |
| `p2s-vir-slot.jsonl` | P2S ohne AMS: `vir_slot` (id 255), `device.extruder.info[].snow`, kein `vt_tray`, kein `gcode_start_time`, `task_id` gesetzt, `subtask_name` kommt nach `gcode_file` und endet auf ein Leerzeichen |
| `a2l-normal.jsonl` | A2L ohne AMS: `chamber_temper` 5 (Platzhalter), `vir_slot` ohne Material, `snow` 0xFFFF im Leerlauf |
| `a1-vt-tray.jsonl` | A1 ohne AMS: `vt_tray` (id 254) mit Werksvorgabe PLA, `tray_now` 254 |
| `abbruch-spaet.jsonl` | P2S: Abbruch-Code 0500_400E im RUNNING, nach 2 s wieder 0, FAILED erst danach |
| `runout.jsonl` | A1: print_error 07FF_8011 + `stg_cur` 6 (Pause, Rolle leer), neue Rolle, weiter bis FINISH |
| `nachdruck-taskid-0.jsonl` | A1: Druck vom Display (`task_id` "0"), danach Nachdruck mit veralteter `gcode_start_time` |
| `rolle-wechsel.jsonl` | A1 ohne AMS: externe Rolle umgestellt, entladen, neu geladen |
| `rolle-entfernt.jsonl` | P2S ohne AMS: Filament gezogen (`snow` 0xFFFF + HMS 07FF_2000_0002_0002), wieder eingelegt, dann HMS 07FF_6000_0002_0001 |

Die No-AMS-Szenarien entstehen aus einem kleinen Erzeugungsskript und sind
bewusst lesbar gehalten; beim ersten echten Mitschnitt je Modell
(`test/fixtures/aufgezeichnet/`, nicht in git) sind Feldnamen, Takt und
Reihenfolge daran zu prüfen.

## Quelle und Lizenz

Aufbau und Feldnamen der P2S-, A2L-, A1- und P1P-Nachrichten (z. B. `vir_slot`,
`device.extruder.info[].snow`, fehlendes `gcode_start_time`, Leerzeichen am Ende von
`subtask_name`) folgen den Beispiel-Payloads `MOCK-P2S.json`, `MOCK-A2L.json`,
`MOCK-A1.json` und `MOCK-P1PNOAMS.json` aus
[greghesp/ha-bambulab](https://github.com/greghesp/ha-bambulab)
(`custom_components/bambu_lab/pybambu/mock_data/`),
MIT-Lizenz, „Copyright (c) 2023 ha-bambulab contributors“. Werte (Temperaturen,
IDs, Namen, Zeitverläufe) sind angepasst bzw. erfunden; Seriennummern sind entfernt.

Lizenztext von ha-bambulab (MIT):

```
MIT License

Copyright (c) 2023 ha-bambulab contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
