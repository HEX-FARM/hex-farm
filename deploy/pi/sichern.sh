#!/bin/bash
# HEX-FARM vor einem Update sichern: Code (ohne node_modules und .env) und Datenbank (Online-Backup,
# auch während HEX-FARM läuft). Läuft AUF DEM PI als Dienst-Nutzer – automatisch aus uebertragen.sh:
#   ssh <pi> 'bash -s' < deploy/pi/sichern.sh
#   ssh <pi> 'bash -s -- --probe' < deploy/pi/sichern.sh     nur zeigen, was passieren würde
# Ablage: ~/hex-farm-sicherung/<JJJJMMTT-HHMMSS>/ mit code/, hexfarm.db, info.txt – die letzten 3 bleiben.
# Rückweg: ssh -t <pi> bash hex-farm/deploy/pi/zurueck.sh <Stempel> [--mit-db]
set -euo pipefail
PROBE=0
[ "${1:-}" = "--probe" ] && PROBE=1
CODE="${HEXFARM_CODE:-$HOME/hex-farm}"
DATEN="${HEXFARM_DATEN:-$HOME/hex-farm-daten}"
ABLAGE="${HEXFARM_SICHERUNG:-$HOME/hex-farm-sicherung}"
BEHALTEN=3
MUSTER='20[0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]*'

pruefsumme() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

if [ ! -f "$CODE/package.json" ]; then
  echo "-- backup: no HEX-FARM at $CODE – nothing to back up (first installation)."
  exit 0
fi
VERSION="$(cd "$CODE" && node -p "require('./package.json').version" 2>/dev/null || echo '?')"
BASIS="$(date +%Y%m%d-%H%M%S)" # Uhr nur einmal lesen: Namen sortieren nach Alter
STEMPEL="$BASIS"
N=2
while [ -e "$ABLAGE/$STEMPEL" ]; do STEMPEL="$BASIS-$N"; N=$((N + 1)); done
ZIEL="$ABLAGE/$STEMPEL"
ARBEIT="$ABLAGE/.neu-$STEMPEL" # erst am Ende umbenennen: ein Abbruch hinterlässt keinen halben Stand
DB="$DATEN/hexfarm.db"

if [ "$PROBE" = 1 ]; then
  echo "== Backup (dry run – changes nothing): HEX-FARM $VERSION"
  echo "  [dry-run] $CODE → $ZIEL/code (without node_modules, .env)"
  [ -f "$DB" ] && echo "  [dry-run] $DB → $ZIEL/hexfarm.db (online backup)" || echo "  [dry-run] no database at $DB"
  echo "  [dry-run] delete older states beyond $BEHALTEN"
  exit 0
fi

mkdir -p "$ARBEIT"
trap 'rm -rf -- "$ARBEIT"' EXIT
chmod 700 "$ABLAGE"
rsync -a --exclude node_modules --exclude /.env --exclude '/data*/' --exclude .git "$CODE/" "$ARBEIT/code/"
DB_TEXT="keine Datenbank"
if [ -f "$DB" ]; then
  # Online-Backup über better-sqlite3 aus dem App-Ordner (sicher, auch während HEX-FARM schreibt)
  (cd "$CODE" && node -e "
    const Database = require('better-sqlite3');
    const [quelle, ziel] = process.argv.slice(1);
    const db = new Database(quelle, { readonly: true, fileMustExist: true });
    db.backup(ziel).then(() => db.close()).catch((e) => { console.error('Backup failed: ' + e.message); process.exit(1); });
  " "$DB" "$ARBEIT/hexfarm.db")
  DB_TEXT="Datenbank $(( $(wc -c < "$ARBEIT/hexfarm.db") / 1024 )) KB"
fi
{
  echo "Stempel: $STEMPEL"
  echo "Version: $VERSION"
  echo "Lockfile: $( [ -f "$CODE/package-lock.json" ] && pruefsumme "$CODE/package-lock.json" || echo '–')"
  echo "Inhalt: Code, $DB_TEXT"
  echo "Erstellt: $(date '+%d.%m.%Y %H:%M:%S') auf $(hostname)"
} > "$ARBEIT/info.txt"
mv -- "$ARBEIT" "$ZIEL"
trap - EXIT

# nur die letzten Stände behalten
ANZAHL="$(find "$ABLAGE" -mindepth 1 -maxdepth 1 -type d -name "$MUSTER" | wc -l | tr -d ' ')"
if [ "$ANZAHL" -gt "$BEHALTEN" ]; then
  find "$ABLAGE" -mindepth 1 -maxdepth 1 -type d -name "$MUSTER" | sort | head -n "$((ANZAHL - BEHALTEN))" | while IFS= read -r alt; do
    rm -rf -- "$alt"
    echo "   old backup removed: $(basename "$alt")"
  done
fi
echo "== Backup $STEMPEL · HEX-FARM $VERSION · code, $DB_TEXT → $ZIEL"
echo "   Way back (from the Mac): ssh -t <pi> bash hex-farm/deploy/pi/zurueck.sh $STEMPEL"
