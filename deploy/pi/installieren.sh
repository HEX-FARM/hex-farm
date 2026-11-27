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

tu() { if [ "$PROBE" = 1 ]; then echo "  [probe] $*"; else "$@"; fi; }
pruefsumme() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
ENVDATEI="$CODE/.env"
wert() { grep -E "^$1=" "$ENVDATEI" 2>/dev/null | tail -1 | cut -d= -f2- || true; }

echo "== HEX-FARM installieren$([ "$PROBE" = 1 ] && echo ' (Probe – ändert nichts)')"
echo "   Code: $CODE · Daten: $DATEN · Nutzer: $NUTZER"

# 1. Node ≥ 20
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then echo "FEHLT: node ≥ 20 – z. B. sudo apt install nodejs (README: Auf einem Raspberry Pi)" >&2; exit 1; fi
HAUPT="$("$NODE" -p 'process.versions.node.split(".")[0]')"
if [ "$HAUPT" -lt 20 ]; then echo "Node $("$NODE" -v) ist zu alt – HEX-FARM braucht ≥ 20 (README: Auf einem Raspberry Pi)" >&2; exit 1; fi
echo "-- Node $("$NODE" -v) ($NODE)"

# 2. Pakete nur neu installieren, wenn sich package-lock.json geändert hat
cd "$CODE"
STEMPEL=node_modules/.hexfarm-lock
if [ -f "$STEMPEL" ] && [ "$(cat "$STEMPEL")" = "$(pruefsumme package-lock.json)" ]; then
  echo "-- Pakete unverändert"
else
  echo "-- Pakete installieren (npm ci --omit=dev, dauert auf dem Pi einige Minuten) …"
  tu npm ci --omit=dev --no-audit --no-fund
  [ "$PROBE" = 1 ] || pruefsumme package-lock.json > "$STEMPEL"
fi

# 3. Datenordner (Datenbank, tägliche Backups, Bilder, Mitschnitte)
echo "-- Datenordner $DATEN"
tu mkdir -p "$DATEN/mitschnitte"
tu chmod 700 "$DATEN"

# 4. .env (Geheimnisse nur hier, nur für den Dienst-Nutzer lesbar)
if [ ! -f "$CODE/.env" ]; then
  echo "-- .env fehlt – lege sie aus deploy/pi/env.beispiel an"
  tu cp deploy/pi/env.beispiel .env
  tu sed -i "s#^DATEN_DIR=.*#DATEN_DIR=$DATEN#" .env
fi
tu chmod 600 .env
[ -f "$ENVDATEI" ] || ENVDATEI="$CODE/deploy/pi/env.beispiel" # Probe ohne .env: so würde sie aussehen
if grep -Eiq '^(LOGIN_AUS|SIM_ALLE)=(1|true|ja|an)' "$ENVDATEI" 2>/dev/null; then
  echo "FEHLER: LOGIN_AUS bzw. SIM_ALLE in der .env – gehören nicht auf den Pi. Bitte entfernen." >&2
  exit 1
fi
[ -n "$(wert PACKSTATION_URL)" ] && echo "   Bedarfsquelle: nur lesend (offene Bestellungen, Verkäufe, Einlagerungen je SKU)."
[ "$(wert HOST)" = "127.0.0.1" ] || echo "   ACHTUNG: HOST ist nicht 127.0.0.1 – HEX-FARM wäre im LAN sichtbar."
[ -n "$(wert LOGIN_HASH)" ] || echo "   Erste Anmeldung: Einrichtungscode holen mit  cd $CODE && node tools/zugang-notfall.js  – damit den ersten Passkey anlegen."
case "$(wert PUBLIC_URL)" in https://*) ;; *) echo "   Hinweis: PUBLIC_URL (https://<rechner>.<tailnet>.ts.net) fehlt noch – Passkeys erst danach." ;; esac
command -v ffmpeg >/dev/null || echo "   Hinweis: kein ffmpeg – nur für die P2S-Kameras nötig (sudo apt install ffmpeg)."

# 5. systemd-Dienst schreiben und (neu) starten
EINHEIT="$(sed -e "s#@NUTZER@#$NUTZER#g" -e "s#@CODE@#$CODE#g" -e "s#@DATEN@#$DATEN#g" -e "s#@NODE@#$NODE#g" deploy/pi/hex-farm.service)"
echo "-- Dienst $DIENST"
if [ "$PROBE" = 1 ]; then
  echo "$EINHEIT" | grep -E '^(User|WorkingDirectory|ExecStart|ReadWritePaths|MemoryMax|CPUQuota)=' | sed 's/^/  [probe]   /'
  echo "  [probe] sudo systemctl daemon-reload && sudo systemctl enable hex-farm && sudo systemctl restart hex-farm"
  echo "== Probe fertig – nichts geändert."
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
  echo "FEHLER: HEX-FARM antwortet nicht. Letzte Zeilen aus dem Log:" >&2
  sudo journalctl -u hex-farm.service -n 25 --no-pager >&2 || true
  exit 1
fi
systemctl --no-pager status hex-farm.service | sed -n '1,12p'
echo
echo "== HEX-FARM läuft (nur 127.0.0.1:$PORT). Log: journalctl -u hex-farm -f"
echo "   Zurück auf vorher: sudo systemctl disable --now hex-farm  (Drucker und andere Dienste bleiben unberührt)"
