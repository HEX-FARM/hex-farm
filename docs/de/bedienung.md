# Bedienung

[English](../using.md) · **Deutsch**

Diese Seite erklärt jeden Bereich der Oberfläche in der deutschen Fassung (neue Installationen starten auf Englisch –
umstellen unter *Settings → Appearance → Language*, danach *Einstellungen → Darstellung*). Alle Bilder zeigen eine
Simulation mit erfundenen Druckern und Produkten.

## Übersicht – *Drucker*

![Übersicht mit fünf Druckern](../bilder/de/uebersicht-desktop.webp)

Jeder Drucker ist eine Karte: Status, Datei, Fortschritt, Restzeit, Temperaturen, Filament und ein Kamerabild. Die Karten
sind nach Dringlichkeit sortiert – was dich braucht, steht vorn.

**Farben („Licht an“).** HEX-FARM kommt ohne Rot und Grün aus – etwa jeder zwölfte Mann unterscheidet die beiden schlecht.
Stattdessen arbeitet es mit Helligkeit:

- **hell** (im hellen Design dunkel): die Karte braucht dich – abnehmen, Pause, frei;
- **dunkel und ruhig:** der Drucker läuft;
- **Bernstein** mit Rahmen und Warnsymbol: Störung oder offline, sonst nur für echte Probleme (Rolle leer, Filament knapp);
- **Gold:** die Marke und gewählte Bedienelemente.

**Filter** oben sind eine Ampel: *Störung* (mit offline) · *Braucht dich* (abnehmen, Pause, frei) · *Druckt*. Dazu Suche,
offline ausblenden, Sortierung, Karten oder Liste und drei Kartengrößen.

**Auf der Karte:** *Platte ist leer* nach dem Abnehmen eines fertigen Drucks – bis dahin gilt der Drucker als „braucht dich“.
Solange das Bett abkühlt, zeigt die Karte *Kühlt ab* und die Temperatur, auf die sie wartet.

## Drucker-Seite – *Drucker › Name*

![Drucker-Seite](../bilder/de/drucker-desktop.webp)

Kamera (mit *Live ansehen* und *Kamera freigeben*, damit z. B. Bambu Studio sie nutzen kann), Live-Werte, Stammdaten, letzte
Drucke, Statusverlauf und Ereignisse eines Druckers.

## Druckplan

![Druckplan](../bilder/de/druckplan-desktop.webp)

Was als Nächstes gedruckt werden sollte.

- **Freie Drucker** zeigen je den Auftrag, den sie bekommen: passendes Modell und Material, zwei Drucker nie denselben Lauf.
  *gestartet an* meldet einen Lauf als gestartet, wenn der Katalog die Datei nicht erkennt.
- **Warteschlange:** geplante Aufträge in Reihenfolge, auf Wunsch für einen bestimmten Drucker. Gestartete Dateien zählen
  die Platten von selbst herunter.
- **Vorschläge** in vier Stufen: 1 Rückstand (Bedarf > Bestand + in Arbeit), 2 unter Mindestbestand, 3 Auffüllen nach
  Deckungsbeitrag je Druckstunde, 4 Bestseller-Vorrat (braucht Verkaufszahlen aus einer Bedarfsquelle).
- **Bedarf je SKU:** von Hand eintragen oder als CSV einfügen (`sku;menge`) – oder aus einem eigenen System lesen, siehe
  [Bedarfsquelle](bedarfsquelle.md).

## Katalog

![Katalog](../bilder/de/katalog-desktop.webp)

- **Teile & Bestand:** was du druckst, mit Bestand, Mindestbestand und Deckungsbeitrag je Stück.
- **Artikel & Sätze:** was du verkaufst (SKU) und die Stückliste – auch Sätze aus mehreren Teilen.
- **Druckdateien:** eine geslicte Platte, mit Minuten und Gramm je Platte, Teilen je Platte, Material, Modellen und
  **Mustern**. Ein Muster ist der normalisierte Dateiname (klein, ohne `.3mf`/`.gcode`, `_` und `-` als Leerzeichen, z. B.
  `regalbox l`) oder ein `/regulärer Ausdruck/`. Im Protokoll zugeordnete Drucke ergänzen Muster von selbst.
- **Import:** Teile, Druckdateien und Artikel aus einer CSV-Datei – Format: [`seed/produktmix.beispiel.csv`](../../seed/produktmix.beispiel.csv)
  (die englischen Spaltennamen aus [`seed/produktmix.example.csv`](../../seed/produktmix.example.csv) gehen auch).

Ein fertiger Druck, dessen Datei zu einer Druckdatei passt, wird ins Lager gebucht, und sein Filament wird von der Rolle im
Drucker abgebucht – jeder Druck nur einmal, auch nach Neustarts.

## Filament

![Filament](../bilder/de/filament-desktop.webp)

Bestand je Material, Verbrauch je Tag, Reichweite samt offener Bestellungen, Rollen in den Druckern und im Lager,
*Wareneingang* und *Bestellungen*. *Rolle leer → neue einsetzen* tauscht die Rolle in einem Schritt. Mit dem Leergewicht
(Tara) lässt sich eine Rolle nachwiegen, dann stimmt der Rest wieder genau.

## Wartung

![Wartung](../bilder/de/wartung-desktop.webp)

Ein Wartungsprogramm nach Druckstunden oder Tagen, je nachdem, was zuerst erreicht ist: Riemen prüfen, Düse prüfen, Achsen
reinigen und ölen, Lüfter und Filter reinigen, Düse oder Riemen tauschen. Je Drucker steht da, was fällig ist und was als
Nächstes kommt; *erledigt* trägt es ins **Wartungsbuch** ein. Aufgaben lassen sich ergänzen und ändern.

## Protokoll

![Protokoll](../bilder/de/protokoll-desktop.webp)

Jeder Druck mit Start, Ende, Dauer, Datei, Ergebnis, Platten, Teilen und Gramm. Drucke, die HEX-FARM nicht ganz verfolgen
konnte, sind mit *bitte prüfen* markiert – bestätigen oder korrigieren. *Druck nachtragen* trägt einen Druck von Hand ein,
etwa für einen Drucker ohne Live-Daten. Je Druck stehen auch die Meldungen und Pausen während des Drucks; der Filter
*nur mit Meldungen* zeigt nur diese.

## Statistik

![Statistik](../bilder/de/statistik-desktop.webp)

Druckstunden, Auslastung gegen die Soll-Stunden je Drucker und Tag, Erfolgsquote, gedruckte Teile, verbrauchtes Filament,
Druckstunden je Tag, Filament je Woche und die echte Druckzeit gegen den Katalog (mehr als 15 % Abweichung ist markiert).

## Einstellungen

![Einstellungen](../bilder/de/einstellungen-desktop.webp)

| Bereich | Was du dort einstellst |
|---|---|
| *Drucker* | Drucker anlegen und bearbeiten, Zugangscodes, ein geändertes Zertifikat annehmen |
| *Betrieb* | Soll-Druckstunden, Filament-Lieferzeit und Puffer, Bedarfsquelle, Standard-Material/-Marke/-Farbe/-Gewicht |
| *Platte abnehmen* | Abkühlen vor dem Abnehmen: Temperaturgrenze, Höchstwartezeit, gemessene Dauer je Drucker |
| *Darstellung* | hell, dunkel oder wie das System; die Sprache der Oberfläche (Englisch oder Deutsch) |
| *Zugang & Geräte* | Passkeys und angemeldete Geräte |
| *Push-Meldungen* | Push für dieses Gerät einschalten, Anlässe wählen, Testmeldung |
| *Kameras* | Zustand jeder Kamera-Verbindung (live, Standbilder, freigegeben) |
| *Nur-Lese-Nachweis* | jede Nachricht, die HEX-FARM an einen Drucker geschickt hat |
| *System* | Version, Schlüssel (nur woher sie kommen, nie die Werte), Meldungstexte |

Drucker ändern und Passkeys verwalten verlangt eine frische Passkey-Bestätigung (5 Minuten).

## Push-Meldungen

Push geht auf dem Mac, auf dem iPhone (ab iOS 16.4, nach *Zum Home-Bildschirm*) und in anderen Browsern. Anlässe: Platte
abnehmen, Störung, Pause oder Rolle leer, offline, Filament knapp, nachbestellen. *Störung* (Bernstein) kommt nur, wenn ein
Drucker deswegen wirklich anhält.

## Meldungen der Drucker (HMS)

- **Texte:** zuerst die eigenen von HEX-FARM, sonst Bambus Tabelle `hms_texte.json` je Modell, wenn du sie eingerichtet hast
  (siehe [Konfiguration](konfiguration.md#meldungstexte-der-drucker)). Ohne Text verlinkt die Karte das Bambu-Wiki.
- **Auf der Karte** stehen nur Meldungen, die den Druck betreffen.
- **Im Kasten unter den Karten** (*Meldungen der Drucker*, ohne Alarm und ohne Push): Wartungserinnerungen, Hinweise der
  Systemplatine (Netz, Cloud, Kamera, Speicher – höchstens gelb) und Codes ohne Text.
- **Bernstein** (Störung) nur, solange der Drucker deswegen steht.

## Schnittstellen (nur lesend)

Alle mit Login außer den ersten drei.

| Pfad | Inhalt |
|---|---|
| `/gesundheit` | Status für die Überwachung: vom Rechner selbst mit Version und Drucker-Zahlen, sonst nur `{ "ok": true }` |
| `/sw.js` | Service Worker für Push |
| `/api/passkey/anmelden/start\|ende` | Passkey-Anmeldung (Bremse je IP) |
| `/api/drucker.json` | alle Drucker in Normalform plus Ampel |
| `/api/kachel` | Kachel für ein Dashboard `{titel, ampel, zeilen, hinweise}` |
| `/api/statistik.json?tage=30` | Kennzahlen |
| `/api/ereignisse` | Live-Stream (SSE) für die Übersicht |
