#!/bin/bash
# HEX-FARM auf einem Raspberry Pi installieren oder aktualisieren (nur lesend).
# Läuft AUF DEM PI als Dienst-Nutzer (nicht root) – vorher am Mac:  bash deploy/pi/uebertragen.sh
#   bash ~/hex-farm/deploy/pi/installieren.sh           installieren / aktualisieren
#   bash ~/hex-farm/deploy/pi/installieren.sh --probe   nur zeigen, was passieren würde (ändert nichts)
# Wiederholbar. Fasst andere Dienste nicht an. Verbindet sich mit keinem Drucker – das passiert erst,
# wenn bei einem Drucker IP, Seriennummer und Zugangscode eingetragen sind.
set -euo pipefail
PROBE=0
[ "${1:-}" = "--probe" ] && PROBE=1
CODE="$(cd "$(dirname "$0")/../.." && pwd)"
DATEN="${HEXFARM_DATEN:-$HOME/hex-farm-daten}"
NUTZER="$(id -un)"
DIENST=/etc/systemd/system/hex-farm.service

tu() { if [ "$PROBE" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }
pruefsumme() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
ENVDATEI="$CODE/.env"
wert() { grep -E "^$1=" "$ENVDATEI" 2>/dev/null | tail -1 | cut -d= -f2- || true; }

echo "== Installing HEX-FARM$([ "$PROBE" = 1 ] && echo ' (dry run – changes nothing)')"
echo "   Code: $CODE · data: $DATEN · user: $NUTZER"

# 1. Node ≥ 20
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then echo "MISSING: node ≥ 20 – e.g. sudo apt install nodejs (docs/installation.md)" >&2; exit 1; fi
HAUPT="$("$NODE" -p 'process.versions.node.split(".")[0]')"
if [ "$HAUPT" -lt 20 ]; then echo "Node $("$NODE" -v) is too old – HEX-FARM needs ≥ 20 (docs/installation.md)" >&2; exit 1; fi
echo "-- Node $("$NODE" -v) ($NODE)"

# 2. Pakete nur neu installieren, wenn sich package-lock.json geändert hat
cd "$CODE"
STEMPEL=node_modules/.hexfarm-lock
if [ -f "$STEMPEL" ] && [ "$(cat "$STEMPEL")" = "$(pruefsumme package-lock.json)" ]; then
  echo "-- packages unchanged"
else
  echo "-- installing packages (npm ci --omit=dev, takes a few minutes on the Pi) …"
  tu npm ci --omit=dev --no-audit --no-fund
  [ "$PROBE" = 1 ] || pruefsumme package-lock.json > "$STEMPEL"
fi

# 3. Datenordner (Datenbank, tägliche Backups, Bilder, Mitschnitte)
echo "-- data folder $DATEN"
tu mkdir -p "$DATEN/mitschnitte"
tu chmod 700 "$DATEN"

# 4. .env (Geheimnisse nur hier, nur für den Dienst-Nutzer lesbar)
if [ ! -f "$CODE/.env" ]; then
  echo "-- .env is missing – creating it from deploy/pi/env.beispiel"
  tu cp deploy/pi/env.beispiel .env
  tu sed -i "s#^DATA_DIR=.*#DATA_DIR=$DATEN#" .env
fi
tu chmod 600 .env
[ -f "$ENVDATEI" ] || ENVDATEI="$CODE/deploy/pi/env.beispiel" # Probe ohne .env: so würde sie aussehen
if grep -Eiq '^(LOGIN_OFF|LOGIN_AUS|SIM_ALL|SIM_ALLE)=(1|true|yes|on|ja|an)' "$ENVDATEI" 2>/dev/null; then
  echo "ERROR: LOGIN_OFF or SIM_ALL (or LOGIN_AUS, SIM_ALLE) in the .env – they do not belong on the Pi. Please remove them." >&2
  exit 1
fi
[ -n "$(wert DEMAND_SOURCE_URL)$(wert PACKSTATION_URL)" ] && echo "   Demand source: read-only (open orders, sales, stock-ins per SKU)."
[ "$(wert HOST)" = "127.0.0.1" ] || echo "   WARNING: HOST is not 127.0.0.1 – HEX-FARM would be visible in the LAN."
[ -n "$(wert LOGIN_HASH)" ] || echo "   First sign-in: get a setup code with  cd $CODE && node tools/zugang-notfall.js  – and create the first passkey with it."
case "$(wert PUBLIC_URL)" in https://*) ;; *) echo "   Note: PUBLIC_URL (https://<computer>.<tailnet>.ts.net) is still missing – passkeys only after that." ;; esac
command -v ffmpeg >/dev/null || echo "   Note: no ffmpeg – only needed for the P2S cameras (sudo apt install ffmpeg)."

# 5. systemd-Dienst schreiben und (neu) starten
EINHEIT="$(sed -e "s#@NUTZER@#$NUTZER#g" -e "s#@CODE@#$CODE#g" -e "s#@DATEN@#$DATEN#g" -e "s#@NODE@#$NODE#g" deploy/pi/hex-farm.service)"
echo "-- service $DIENST"
if [ "$PROBE" = 1 ]; then
  echo "$EINHEIT" | grep -E '^(User|WorkingDirectory|ExecStart|ReadWritePaths|MemoryMax|CPUQuota)=' | sed 's/^/  [dry-run]   /'
  echo "  [dry-run] sudo systemctl daemon-reload && sudo systemctl enable hex-farm && sudo systemctl restart hex-farm"
  echo "== Dry run done – nothing changed."
  exit 0
fi
echo "$EINHEIT" | sudo tee "$DIENST" >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable hex-farm.service >/dev/null 2>&1
sudo systemctl restart hex-farm.service

# 6. Läuft er?
PORT="$(wert PORT)"; PORT="${PORT:-3100}"
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PORT/gesundheit" 2>/dev/null; then echo; break; fi
  sleep 1
done
if ! curl -fsS -o /dev/null "http://127.0.0.1:$PORT/gesundheit" 2>/dev/null; then
  echo "ERROR: HEX-FARM does not answer. Last lines from the log:" >&2
  sudo journalctl -u hex-farm.service -n 25 --no-pager >&2 || true
  exit 1
fi
systemctl --no-pager status hex-farm.service | sed -n '1,12p'
echo
echo "== HEX-FARM is running (only 127.0.0.1:$PORT). Log: journalctl -u hex-farm -f"
echo "   Back to before: sudo systemctl disable --now hex-farm  (printers and other services stay untouched)"
