#!/bin/bash
# Vorab-Prüfung für HEX-FARM auf einem Raspberry Pi – NUR LESEN.
# Ändert nichts, installiert nichts, braucht kein sudo, spricht mit keinem Drucker.
# Aufruf am Mac:  ssh <pi> 'bash -s' < deploy/pi/vorab-pruefen.sh
# Andere Dienste, die unberührt weiterlaufen müssen:  ssh <pi> 'ANDERE_DIENSTE="dienst1 dienst2" bash -s' < …
set -u
ok()   { printf '  OK    %s\n' "$*"; }
acht() { printf '  WARN  %s\n' "$*"; }
info() { printf '  ·     %s\n' "$*"; }
gibt() { command -v "$1" >/dev/null 2>&1; }

echo "== HEX-FARM pre-check · $(hostname) · $(date '+%Y-%m-%d %H:%M')"

echo "-- System"
info "Model: $( { tr -d '\0' < /proc/device-tree/model; } 2>/dev/null || echo unknown)"
info "System: $( (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || echo '?') · Kernel $(uname -r) · $(uname -m)"
[ "$(uname -m)" = "aarch64" ] && ok "64-bit (aarch64)" || acht "not aarch64: $(uname -m)"
RAM_MB=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
FREI_MB=$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
SWAP_MB=$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
info "RAM: ${RAM_MB} MB total, ${FREI_MB} MB available right now · swap ${SWAP_MB} MB"
if [ "${RAM_MB:-0}" -ge 3500 ]; then ok "RAM is enough (4 GB or more)"
elif [ "${RAM_MB:-0}" -ge 1800 ]; then acht "2 GB: HEX-FARM without cameras"
else acht "under 2 GB: HEX-FARM needs a box of its own"; fi
info "Load (1/5/15 min): $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null) · cores: $(nproc 2>/dev/null)"
if gibt vcgencmd; then
  info "Temperature: $(vcgencmd measure_temp 2>/dev/null | cut -d= -f2)"
  DROSSEL=$(vcgencmd get_throttled 2>/dev/null | cut -d= -f2)
  [ "$DROSSEL" = "0x0" ] && ok "no undervoltage/throttling" || acht "undervoltage/throttling reported: $DROSSEL (check the power supply)"
fi

echo "-- storage"
WURZEL=$(findmnt -no SOURCE / 2>/dev/null || echo '?')
info "System lives on: $WURZEL"
case "$WURZEL" in
  /dev/mmcblk*) acht "SD card – fine for a test run, better a USB SSD for operation" ;;
  /dev/sd*|/dev/nvme*) ok "SSD/USB drive" ;;
esac
FREI_GB=$(df -BG --output=avail "$HOME" 2>/dev/null | tail -1 | tr -dc '0-9')
[ "${FREI_GB:-0}" -ge 3 ] && ok "${FREI_GB} GB free in $HOME" || acht "little space in $HOME: ${FREI_GB:-?} GB"
lsblk -dno NAME,SIZE,TRAN,MODEL 2>/dev/null | grep -v '^loop\|^zram' | sed 's/^/  ·     Laufwerk: /'

echo "-- Software"
if gibt node; then
  V=$(node -v); H=${V#v}; H=${H%%.*}
  [ "$H" -ge 20 ] && ok "Node $V ($(command -v node))" || acht "Node $V – HEX-FARM needs 20 or newer"
else acht "no Node"; fi
gibt npm && info "npm $(npm -v 2>/dev/null)" || acht "no npm"
gibt ffmpeg && ok "ffmpeg $(ffmpeg -version 2>/dev/null | head -1 | cut -d' ' -f3)" || info "no ffmpeg (only needed for the P2S cameras)"
gibt gcc && gibt make && gibt python3 && info "compiler present" || info "no compiler (usually not needed – better-sqlite3 comes prebuilt)"
gibt rsync && ok "rsync" || acht "no rsync – needed for the transfer: sudo apt install rsync"
gibt curl && ok "curl" || acht "no curl"
gibt openssl && ok "openssl" || acht "no openssl"
[ -e "$HOME/hex-farm" ] && info "~/hex-farm exists already" || info "~/hex-farm not created yet"

echo "-- other services (must keep running untouched)"
[ -n "${ANDERE_DIENSTE:-}" ] || info "none given (ANDERE_DIENSTE)"
for D in ${ANDERE_DIENSTE:-}; do
  S=$(systemctl is-active "$D" 2>/dev/null); [ "$S" = active ] && ok "$D is running" || acht "$D: ${S:-unknown}"
  PID=$(systemctl show -p MainPID --value "$D" 2>/dev/null)
  [ -n "$PID" ] && [ "$PID" != 0 ] && info "$D: $(ps -o rss= -p "$PID" 2>/dev/null | awk '{printf "%d MB", $1/1024}') RAM"
done

echo "-- Ports"
for P in 3100 443; do
  ss -ltnH "sport = :$P" 2>/dev/null | grep -q . && acht "port $P is already in use" || ok "port $P free"
done
info "listening: $(ss -ltnH 2>/dev/null | awk '{print $4}' | sed 's/.*://' | sort -un | tr '\n' ' ')"

echo "-- network"
ip -4 -o addr show scope global 2>/dev/null | awk '{print "  ·     " $2 ": " $4}'
info "Router: $(ip route show default 2>/dev/null | awk '{print $3; exit}')"
WLAN=$(iwgetid -r 2>/dev/null || nmcli -t -f active,ssid dev wifi 2>/dev/null | awk -F: '$1=="yes" {print $2; exit}')
[ -n "$WLAN" ] && info "WLAN: $WLAN"
if gibt tailscale; then
  info "Tailscale name: $(tailscale status --self --json 2>/dev/null | grep -m1 '"DNSName"' | sed 's/.*"DNSName": *"\([^"]*\)\.".*/\1/')"
  info "tailscale serve: $(tailscale serve status 2>&1 | head -2 | tr '\n' ' ')"
else acht "no Tailscale"; fi
curl -fsS --max-time 5 -o /dev/null https://registry.npmjs.org/ 2>/dev/null && ok "internet: npm reachable" || acht "npm not reachable (needed for npm ci)"

echo "== end"
