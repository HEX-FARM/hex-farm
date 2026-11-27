#!/bin/bash
# HEX-FARM auf eine Sicherung aus sichern.sh zurücksetzen. Läuft AUF DEM PI als Dienst-Nutzer:
#   ssh -t <pi> bash hex-farm/deploy/pi/zurueck.sh                        Sicherungen anzeigen
#   ssh -t <pi> bash hex-farm/deploy/pi/zurueck.sh <Stempel>              Code zurück, Neustart
#   ssh -t <pi> bash hex-farm/deploy/pi/zurueck.sh <Stempel> --mit-db     dazu die Datenbank –
#        alles, was seit der Sicherung gebucht wurde, geht verloren. Die aktuelle DB wird vorher nach
#        ~/hex-farm-sicherung/vor-zurueck-<Zeit>/ gelegt (wird nie automatisch gelöscht).
#   … --probe                                                                    nur zeigen, was passieren würde
# .env, node_modules, ~/hex-farm-daten (außer bei --mit-db) sowie sichern.sh/zurueck.sh bleiben unberührt.
set -euo pipefail
CODE="${HEXFARM_CODE:-$HOME/hex-farm}"
DATEN="${HEXFARM_DATEN:-$HOME/hex-farm-daten}"
ABLAGE="${HEXFARM_SICHERUNG:-$HOME/hex-farm-sicherung}"

# Aus einer Datei gestartet: eine Kopie aus /tmp ausführen (rsync --delete ersetzt den Code-Ordner).
# Über stdin (ssh … 'bash -s' < zurueck.sh) ist das nicht nötig.
if [ -z "${HEXFARM_ZURUECK_KOPIE:-}" ] && [ -f "${BASH_SOURCE[0]:-}" ]; then
  KOPIE="$(mktemp /tmp/hexfarm-zurueck.XXXXXX)"
  cp "${BASH_SOURCE[0]}" "$KOPIE"
  HEXFARM_ZURUECK_KOPIE="$KOPIE" exec bash "$KOPIE" "$@"
fi
if [ -n "${HEXFARM_ZURUECK_KOPIE:-}" ]; then trap 'rm -f "$HEXFARM_ZURUECK_KOPIE"' EXIT; fi

STEMPEL=""
MITDB=0
PROBE=0
for a in "$@"; do
  case "$a" in
    --mit-db) MITDB=1 ;;
    --probe) PROBE=1 ;;
    -*) echo "Unbekannte Option: $a" >&2; exit 2 ;;
    *) STEMPEL="$a" ;;
  esac
done
version() { grep -E '^Version:' "$1/info.txt" 2>/dev/null | cut -d' ' -f2- || true; }

if [ -z "$STEMPEL" ]; then
  echo "Sicherungen in $ABLAGE (neueste zuletzt):"
  for d in "$ABLAGE"/*/; do
    if [ -d "${d}code" ]; then
      echo "  $(basename "$d")  HEX-FARM $(version "$d")  $(grep -E '^Inhalt:' "${d}info.txt" 2>/dev/null | cut -d' ' -f2-)"
    fi
  done
  echo "Aufruf: bash ~/hex-farm/deploy/pi/zurueck.sh <Stempel> [--mit-db] [--probe]"
  exit 2
fi
QUELLE="$ABLAGE/$STEMPEL"
[ -d "$QUELLE/code" ] || { echo "Sicherung $STEMPEL nicht gefunden ($QUELLE)." >&2; exit 2; }
if [ "$MITDB" = 1 ] && [ ! -f "$QUELLE/hexfarm.db" ]; then echo "In $STEMPEL liegt keine Datenbank." >&2; exit 2; fi

tu() { if [ "$PROBE" = 1 ]; then echo "  [probe] $*"; else "$@"; fi; }
echo "== HEX-FARM zurück auf $STEMPEL (Version $(version "$QUELLE"))$([ "$PROBE" = 1 ] && echo ' – Probe, ändert nichts')"

if [ "$MITDB" = 1 ]; then
  # außerhalb der Stempel-Ordner: sichern.sh rotiert nur diese
  BEISEITE="$ABLAGE/vor-zurueck-$(date +%Y%m%d-%H%M%S)"
  echo "-- Datenbank: Dienst stoppen, aktuelle DB nach $BEISEITE, Sicherung einspielen"
  tu sudo systemctl stop hex-farm.service
  tu mkdir -p "$BEISEITE"
  for f in hexfarm.db hexfarm.db-wal hexfarm.db-shm; do
    if [ -f "$DATEN/$f" ]; then tu cp -p "$DATEN/$f" "$BEISEITE/$f"; fi
  done
  tu rm -f "$DATEN/hexfarm.db-wal" "$DATEN/hexfarm.db-shm"
  tu cp "$QUELLE/hexfarm.db" "$DATEN/hexfarm.db"
fi

echo "-- Code zurückspielen (.env, node_modules und die Rückweg-Werkzeuge bleiben)"
# --checksum: Inhalt vergleichen, nicht Größe+Zeit (gleich große Datei in derselben Sekunde geändert)
tu rsync -a --checksum --delete --exclude /deploy/pi/zurueck.sh --exclude /deploy/pi/sichern.sh \
  --exclude node_modules --exclude /.env --exclude '/data*/' "$QUELLE/code/" "$CODE/"

echo "-- installieren: Pakete nur bei anderem package-lock.json, Neustart, Gesundheitsprüfung"
if [ "$PROBE" = 1 ]; then
  echo "  [probe] bash $CODE/deploy/pi/installieren.sh"
  echo "== Probe fertig – nichts geändert."
  exit 0
fi
bash "$CODE/deploy/pi/installieren.sh"
echo "== Zurück auf $STEMPEL.$([ "$MITDB" = 1 ] && echo " Die vorherige Datenbank liegt in $BEISEITE.")"
