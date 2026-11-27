# Using HEX-FARM

**English** · [Deutsch](de/bedienung.md)

The user interface is German. This page explains every area with the German label first and a translation in brackets.
All screenshots show a simulation with made-up printers and products.

## Overview – *Drucker* (printers)

![Overview with five printers](bilder/uebersicht-desktop.webp)

Every printer is a card: status, file, progress, time left, temperatures, filament and a camera picture. Cards are sorted
by urgency – what needs you comes first.

**Colours (“light on”).** HEX-FARM does without red and green – about one man in twelve can hardly tell them apart. It uses
brightness instead:

- **bright** (dark in the light theme): the card needs you – plate to clear, pause, free printer;
- **dark and calm:** the printer is running;
- **amber** with frame and warning symbol: error or offline, otherwise only for real problems (roll empty, filament low);
- **gold:** the brand and selected controls.

**Filters** at the top work like a traffic light: *Störung* (error, including offline) · *Braucht dich* (needs you: clear
plate, pause, free) · *Druckt* (printing). Further: search, hide offline printers, sort, cards or list, three card sizes.

**Card actions:** *Platte ist leer* (plate is empty) after you cleared a finished print – until then the printer counts as
“needs you”. While the bed cools down, the card shows *Kühlt ab* (cooling down) and the temperature it waits for.

## Printer page – *Drucker › Name*

![Printer page](bilder/drucker-desktop.webp)

Camera (with *Live ansehen*, live view, and *Kamera freigeben*, release the camera so Bambu Studio can use it), live values,
master data, recent prints, status history and events of one printer.

## Print plan – *Druckplan*

![Print plan](bilder/druckplan-desktop.webp)

What should be printed next.

- **Free printers** (*Freie Drucker*) each show the job they would get: matching model and material, and two printers
  never get the same run. *gestartet an* (started on) marks a run as started if the catalog does not recognise the file.
- **Queue** (*Warteschlange*): planned jobs in order, optionally for a specific printer. Started files count down the plates
  by themselves.
- **Suggestions** (*Vorschläge*) in four stages: 1 backlog (demand > stock + in progress), 2 below minimum stock, 3 top-up by
  contribution margin per print hour, 4 bestseller stock (needs sales figures from a demand source).
- **Demand per SKU** (*Bedarf je SKU*): enter by hand or paste as CSV (`sku;menge`), or read it from your own system – see
  [Demand source](demand-source.md).

## Catalog – *Katalog*

![Catalog](bilder/katalog-desktop.webp)

- **Parts and stock** (*Teile & Bestand*): what you print, with stock, minimum stock and contribution margin per piece.
- **Articles** (*Artikel & Sätze*): what you sell (SKU) and its bill of materials – also sets of several parts.
- **Print files** (*Druckdateien*): one sliced plate, with minutes and grams per plate, parts per plate, material, models
  and **patterns**. A pattern is the normalised file name (lower case, without `.3mf`/`.gcode`, `_` and `-` as spaces, e.g.
  `regalbox l`) or a `/regular expression/`. Prints assigned in the log add patterns automatically.
- **Import** (*Import*): parts, print files and articles from a CSV file – format: [`seed/produktmix.beispiel.csv`](../seed/produktmix.beispiel.csv).

A finished print whose file matches a print file is booked into stock and its filament is booked from the roll in the
printer – each print only once, even after restarts.

## Filament

![Filament](bilder/filament-desktop.webp)

Stock per material, use per day, how long it lasts including open orders, rolls in the printers and in storage, incoming
goods (*Wareneingang*) and orders (*Bestellungen*). *Rolle leer → neue einsetzen* (roll empty → insert new one) swaps the
roll in one step. With the empty spool weight (tare) you can weigh a roll to correct its remaining amount.

## Maintenance – *Wartung*

![Maintenance](bilder/wartung-desktop.webp)

A maintenance programme by print hours or days, whichever comes first: check belts, check nozzle, clean and lubricate axes,
clean fans and filters, replace nozzle or belts. Each printer shows what is due and what comes next; *erledigt* (done)
records it in the logbook (*Wartungsbuch*). Tasks can be added and changed.

## Log – *Protokoll*

![Log](bilder/protokoll-desktop.webp)

Every print with start, end, duration, file, result, plates, parts and grams. Prints HEX-FARM could not follow completely
are marked *bitte prüfen* (please check) – confirm or correct them. *Druck nachtragen* adds a print by hand, e.g. for a
printer without live data. Per print you also see the messages and pauses that occurred while it was running; the filter
*nur mit Meldungen* shows only those.

## Statistics – *Statistik*

![Statistics](bilder/statistik-desktop.webp)

Print hours, utilisation against your target hours per printer and day, success rate, parts printed, filament used,
print hours per day, filament per week, and real print time against the catalog (more than 15 % deviation is marked).

## Settings – *Einstellungen*

![Settings](bilder/einstellungen-desktop.webp)

| Section | What you set |
|---|---|
| *Drucker* (printers) | add and edit printers, access codes, accept a changed certificate |
| *Betrieb* (operation) | target print hours, filament lead time and buffer, demand source, default material/brand/colour/weight |
| *Platte abnehmen* | cooling before clearing a plate: temperature limit, maximum wait, measured times per printer |
| *Darstellung* | light, dark or like the system |
| *Zugang & Geräte* | passkeys and signed-in devices |
| *Push-Meldungen* | turn on push for this device, choose categories, send a test |
| *Kameras* | status of every camera connection (live, still images, released) |
| *Nur-Lese-Nachweis* | read-only proof: every message HEX-FARM sent to a printer |
| *System* | version, keys (only where they come from, never the values), message texts |

Changing printers and managing passkeys require a fresh passkey confirmation (5 minutes).

## Push messages

Push works on Mac, iPhone (from iOS 16.4, after *Add to Home Screen*) and in other browsers. Categories: plate ready to
clear, error, pause or roll empty, offline, filament low, reorder. *Störung* (error, amber) is only reported when a printer
actually stops because of it.

## Printer messages (HMS)

- **Texts:** first HEX-FARM's own texts, otherwise Bambu's table `hms_texte.json` per model if you installed it (see
  [Configuration](configuration.md#printer-message-texts)). Without a text the card links to the Bambu wiki.
- **On the card** you only see messages that affect the print.
- **In the box below the cards** (*Meldungen der Drucker*, no alarm, no push): maintenance reminders, hints from the system
  board (network, cloud, camera, storage – at most yellow), and codes without text.
- **Amber** (error) only while the printer stands still because of it.

## Read-only interfaces

All require a login except the first three.

| Path | Content |
|---|---|
| `/gesundheit` | status for monitoring: from the computer itself with version and printer counts, otherwise only `{ "ok": true }` |
| `/sw.js` | service worker for push |
| `/api/passkey/anmelden/start\|ende` | passkey sign-in (rate-limited per IP) |
| `/api/drucker.json` | all printers in normal form plus traffic light |
| `/api/kachel` | a tile for a dashboard `{titel, ampel, zeilen, hinweise}` |
| `/api/statistik.json?tage=30` | key figures |
| `/api/ereignisse` | live stream (server-sent events) for the overview |
