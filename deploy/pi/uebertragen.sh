#!/bin/bash
# Code vom Mac auf den HEX-FARM-Rechner (Pi) kopieren, über SSH. Läuft AM MAC.
# Ziel (SSH-Kurzname oder nutzer@adresse): ZIEL=… beim Aufruf oder einmal in deploy/pi/lokal.env eintragen –
#   echo 'ZIEL=<ssh-ziel>' > deploy/pi/lokal.env      (steht nicht in git und geht nicht mit auf den Pi)
# Überträgt nur Quellcode – nie node_modules, Daten, .env, .git, Tests oder lokal.env.
# Auf dem Pi bleiben .env, node_modules und ~/hex-farm-daten unangetastet.
# Vorher sichert sichern.sh auf dem Pi Code und Datenbank (Rückweg: zurueck.sh) – ohne Sicherung keine Übertragung.
# Aufruf:  bash deploy/pi/uebertragen.sh            PROBE=1 bash deploy/pi/uebertragen.sh   (zeigt nur, was ginge)
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ -z "${ZIEL:-}" ] && [ -f deploy/pi/lokal.env ]; then
  ZIEL="$(grep -E '^ZIEL=' deploy/pi/lokal.env | tail -1 | cut -d= -f2- || true)"
fi
if [ -z "${ZIEL:-}" ]; then
  echo "No target: set ZIEL=<ssh-target> or enter it in deploy/pi/lokal.env – nothing transferred." >&2
  exit 2
fi
PROBE=${PROBE:-0}
RSYNC_PROBE=""
if [ "$PROBE" = 1 ]; then
  echo "-- dry run: backup on $ZIEL (show only) …"
  if ! ssh "$ZIEL" 'bash -s -- --probe' < deploy/pi/sichern.sh; then
    echo "Backup dry run failed." >&2
    exit 1
  fi
  RSYNC_PROBE="-n"
else
  echo "-- backup on $ZIEL (code and database, the last 3 are kept) …"
  if ! ssh "$ZIEL" 'bash -s' < deploy/pi/sichern.sh; then
    echo "Backup failed – nothing transferred." >&2
    exit 1
  fi
fi
rsync -av --delete $RSYNC_PROBE \
  --exclude node_modules --exclude '/data*/' --exclude /.env --exclude .git --exclude /test/ --exclude .DS_Store --exclude /.claude/ \
  --exclude /deploy/pi/lokal.env --exclude /dist/ \
  ./ "$ZIEL:hex-farm/"
echo
if [ "$PROBE" = 1 ]; then
  echo "== Dry run done – nothing transferred, nothing backed up."
else
  echo "Transferred to $ZIEL:~/hex-farm. Now install or update on the Pi:"
  echo "  ssh -t $ZIEL bash hex-farm/deploy/pi/installieren.sh"
  echo "Way back (stamp: see the backup above):  ssh -t $ZIEL bash hex-farm/deploy/pi/zurueck.sh <stamp>"
fi
