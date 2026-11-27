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
  echo "Kein Ziel: ZIEL=<ssh-ziel> setzen oder in deploy/pi/lokal.env eintragen – nichts übertragen." >&2
  exit 2
fi
PROBE=${PROBE:-0}
RSYNC_PROBE=""
if [ "$PROBE" = 1 ]; then
  echo "-- Probe: Sicherung auf $ZIEL (nur zeigen) …"
  if ! ssh "$ZIEL" 'bash -s -- --probe' < deploy/pi/sichern.sh; then
    echo "Sicherungs-Probe fehlgeschlagen." >&2
    exit 1
  fi
  RSYNC_PROBE="-n"
else
  echo "-- Sicherung auf $ZIEL (Code und Datenbank, die letzten 3 bleiben) …"
  if ! ssh "$ZIEL" 'bash -s' < deploy/pi/sichern.sh; then
    echo "Sicherung fehlgeschlagen – nichts übertragen." >&2
    exit 1
  fi
fi
rsync -av --delete $RSYNC_PROBE \
  --exclude node_modules --exclude '/data*/' --exclude /.env --exclude .git --exclude /test/ --exclude .DS_Store --exclude /.claude/ \
  --exclude /deploy/pi/lokal.env --exclude /dist/ \
  ./ "$ZIEL:hex-farm/"
echo
if [ "$PROBE" = 1 ]; then
  echo "== Probe fertig – nichts übertragen, nichts gesichert."
else
  echo "Übertragen nach $ZIEL:~/hex-farm. Jetzt auf dem Pi installieren bzw. aktualisieren:"
  echo "  ssh -t $ZIEL bash hex-farm/deploy/pi/installieren.sh"
  echo "Rückweg (Stempel siehe Sicherung oben):  ssh -t $ZIEL bash hex-farm/deploy/pi/zurueck.sh <Stempel>"
fi
