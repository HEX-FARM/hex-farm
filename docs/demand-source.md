# Demand source (HTTP) → HEX-FARM (version 1)

**English** · [Deutsch](de/bedarfsquelle.md)

Instead of entering demand by hand, HEX-FARM can read it from your own system – for example a shipping or warehouse app.
In HEX-FARM this system is called the **demand source**. It provides open orders, sales figures and
articles per SKU through a single HTTP endpoint. HEX-FARM only reads.

For historical reasons the connection is called `packstation` in the code (`src/packstation/`); in the `.env` it is
`DEMAND_SOURCE_URL` (formerly `PACKSTATION_URL`, still works). `DEMAND_SOURCE_NAME` sets the name shown in the interface
(default “Demand source”, in German “Bedarfsquelle”).

## Ground rules
1. **Read-only.** HEX-FARM sends `GET` to exactly one path and nothing else.
2. **No personal data.** The response contains no names, addresses, order numbers or amounts – only SKU, title and quantities.
3. **No stock.** A field `bestand` is not part of the interface; HEX-FARM discards it.
4. **Small:** at most 1 MB, answer within 5 s, no redirects.
5. **Access** is controlled by the demand source itself – ideally only from the same computer (`127.0.0.1`) or your own tailnet.

## Endpoint
```
GET /api/druckliste.json
Accept: application/json
```
Response `200`, `Content-Type: application/json`:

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
Every part may be missing. `"stand": null` means the source has no data (yet), e.g. after a restart.

### Fields
| Field | Meaning |
|---|---|
| `bestellungen.je_sku[].offen` | open quantity per SKU that is not ready to ship yet – this is the demand |
| `bestellungen.je_sku[].bestellungen`, `.seit` | number of orders and oldest order date (display only) |
| `bestellungen.stand` | when the open orders were last loaded |
| `verkauf.je_sku[].t7`, `.t30` | pieces sold per SKU in the last 7 and 30 days (bestseller stock in the print plan) |
| `einlagerung.je_sku[].gesamt` | permanent counter per SKU of how often finished goods were put into storage (+1 per event, −1 as correction) |
| `einlagerung.seit` | since when the counter runs; if it changes, HEX-FARM starts counting anew and books nothing retroactively |
| `artikel.je_sku[]` | SKU and title; HEX-FARM offers “take over articles” in the catalog with it |
| `*.fehler` | text if the source had an error while loading. Then `stand` is not considered fresh and the print plan warns |

**Formats:** SKUs in upper case, pattern `^[A-Z0-9._-]{1,40}$` (HEX-FARM compares case-insensitively). Quantities are
integers. Times in ISO 8601 in UTC, `seit` as a date `YYYY-MM-DD`. Titles at most 120 characters. Unknown fields are dropped.

## How HEX-FARM uses the data
- **Setting** in the `.env`: `DEMAND_SOURCE_URL` (e.g. `http://127.0.0.1:3000`, empty = off) and `DEMAND_SOURCE_MIN`
  (minutes between requests, default 5). Then choose the demand source under *Settings → Operation*.
- **Demand per SKU** = `bestellungen.je_sku[].offen`. If `bestellungen.stand` is older than 24 h, the print plan warns;
  without a `stand` it calculates without demand.
- **Bestseller stock:** from `verkauf` – sales per day = max(t7/7, t30/30) via the bill of materials. Figures older than 7
  days give a hint, older than 30 days no longer count. If nothing arrives once, HEX-FARM keeps the last known figures.
- **Parts stock** = “printed, not yet ready to ship”: a finished print adds to it. The difference of
  `einlagerung.je_sku[].gesamt` since the last request is booked out via the SKU's bill of materials; the first request
  only sets the starting value.
- **The only place in the code** that talks to the demand source: `src/packstation/lesen.js`.
