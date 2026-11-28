# Bedarfsquelle (HTTP) → HEX-FARM (Version 1)

[English](../demand-source.md) · **Deutsch**

HEX-FARM kann den Bedarf statt von Hand aus einem eigenen System lesen, zum Beispiel aus einer Versand- oder Lager-App.
Dieses System heißt in HEX-FARM **Bedarfsquelle**. Es liefert offene Bestellungen, Verkaufszahlen und Artikel je SKU über
einen einzigen HTTP-Endpunkt. HEX-FARM liest nur.

Im Code heißt die Anbindung aus historischen Gründen `packstation` (`src/packstation/`); in der `.env` heißt sie
`DEMAND_SOURCE_URL` (früher `PACKSTATION_URL`, gilt weiter). Den Namen in der Oberfläche legt `DEMAND_SOURCE_NAME` fest
(Vorgabe „Bedarfsquelle“, englisch „Demand source“).

## Grundregeln
1. **Nur lesen.** HEX-FARM schickt `GET` auf genau einen Pfad und sonst nichts.
2. **Keine Personendaten.** Die Antwort enthält keine Namen, Adressen, Bestellnummern oder Beträge – nur SKU, Titel und Stückzahlen.
3. **Kein Bestand.** Ein Feld `bestand` gehört nicht zur Schnittstelle; HEX-FARM verwirft es.
4. **Klein:** höchstens 1 MB, Antwort innerhalb von 5 s, keine Weiterleitungen.
5. **Zugang** regelt die Bedarfsquelle selbst, am besten nur vom selben Rechner (`127.0.0.1`) oder aus dem eigenen Tailnet.

## Endpunkt
```
GET /api/druckliste.json
Accept: application/json
```
Antwort `200`, `Content-Type: application/json`:

```json
{
  "version": 1,
  "erzeugt": "2026-10-13T18:00:00.000Z",
  "bestellungen": {
    "stand": "2026-10-13T17:58:12.000Z",
    "fehler": "",
    "je_sku": [
      { "sku": "BSP-HALTER-1", "titel": "Werkzeughalter", "offen": 3, "bestellungen": 2, "seit": "2026-10-10" }
    ]
  },
  "verkauf": {
    "stand": "2026-10-13T17:40:00.000Z",
    "fehler": "",
    "je_sku": [ { "sku": "BSP-HALTER-1", "t7": 2, "t30": 9 } ]
  },
  "einlagerung": {
    "seit": "2026-10-14T08:00:00.000Z",
    "je_sku": [ { "sku": "BSP-HALTER-1", "gesamt": 41 } ]
  },
  "artikel": {
    "stand": "2026-10-13T17:00:00.000Z",
    "je_sku": [ { "sku": "BSP-HALTER-1", "titel": "Werkzeughalter" } ]
  }
}
```
Jeder Teil darf fehlen. `"stand": null` heißt: die Quelle hat (noch) keine Daten, etwa nach einem Neustart.

### Felder
| Feld | Bedeutung |
|---|---|
| `bestellungen.je_sku[].offen` | offene Menge je SKU, die noch nicht versandfertig ist – das ist der Bedarf |
| `bestellungen.je_sku[].bestellungen`, `.seit` | Anzahl der Bestellungen und ältestes Bestelldatum (nur Anzeige) |
| `bestellungen.stand` | wann die offenen Bestellungen zuletzt geladen wurden |
| `verkauf.je_sku[].t7`, `.t30` | verkaufte Stück je SKU in den letzten 7 und 30 Tagen (Bestseller-Vorrat im Druckplan) |
| `einlagerung.je_sku[].gesamt` | dauerhafter Zähler je SKU, wie oft fertige Ware eingelagert wurde (+1 je Vorgang, −1 als Korrektur) |
| `einlagerung.seit` | seit wann der Zähler läuft; ändert er sich, fängt HEX-FARM neu an zu zählen und bucht nichts nach |
| `artikel.je_sku[]` | SKU und Titel; HEX-FARM bietet damit „Artikel übernehmen“ im Katalog an |
| `*.fehler` | Text, wenn die Quelle beim Laden einen Fehler hatte. Dann gilt `stand` nicht als frisch, HEX-FARM warnt im Druckplan |

**Formate:** SKUs groß geschrieben, Muster `^[A-Z0-9._-]{1,40}$` (HEX-FARM vergleicht ohne Rücksicht auf Groß- und
Kleinschreibung). Mengen sind ganze Zahlen. Zeiten im ISO-8601-Format in UTC, `seit` als Datum `JJJJ-MM-TT`. Titel höchstens 120 Zeichen.
Fremde Felder fallen weg.

## So nutzt HEX-FARM die Daten
- **Einstellung** in der `.env`: `DEMAND_SOURCE_URL` (z. B. `http://127.0.0.1:3000`, leer = aus) und `DEMAND_SOURCE_MIN`
  (Abstand der Abrufe in Minuten, Vorgabe 5). Danach unter ⚙ Einstellungen → Betrieb die Bedarfsquelle wählen.
- **Bedarf je SKU** = `bestellungen.je_sku[].offen`. Ist `bestellungen.stand` älter als 24 h, warnt der Druckplan; ohne Stand rechnet er ohne Bedarf.
- **Bestseller-Vorrat:** aus `verkauf` – Verkauf je Tag = max(t7/7, t30/30) über die Stückliste. Zahlen älter als 7 Tage geben einen
  Hinweis, älter als 30 Tage zählen nicht mehr. Kommt einmal nichts, behält HEX-FARM die letzten bekannten Zahlen.
- **Teile-Lager** = „gedruckt, noch nicht versandfertig“: Ein fertiger Druck bucht dazu. Die Differenz von
  `einlagerung.je_sku[].gesamt` seit dem letzten Abruf bucht über die Stückliste der SKU als Abgang; der erste Abruf setzt nur den Ausgangswert.
- **Einzige Stelle im Code**, die die Bedarfsquelle anspricht: `src/packstation/lesen.js`.
