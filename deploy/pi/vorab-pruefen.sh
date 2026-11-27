#!/bin/bash
# Vorab-Prüfung für HEX-FARM auf einem Raspberry Pi – NUR LESEN.
# Ändert nichts, installiert nichts, braucht kein sudo, spricht mit keinem Drucker.
# Aufruf am Mac:  ssh <pi> 'bash -s' < deploy/pi/vorab-pruefen.sh
# Andere Dienste, die unberührt weiterlaufen müssen:  ssh <pi> 'ANDERE_DIENSTE="dienst1 dienst2" bash -s' < …
set -u
ok()   { printf '  OK    %s\n' "$*"; }
acht() { printf '  ACHT  %s\n' "$*"; }
info() { printf '  ·     %s\n' "$*"; }
gibt() { command -v "$1" >/dev/null 2>&1; }

echo "== HEX-FARM Vorab-Prüfung · $(hostname) · $(date '+%d.%m.%Y %H:%M')"

echo "-- System"
info "Modell: $( { tr -d '\0' < /proc/device-tree/model; } 2>/dev/null || echo unbekannt)"
info "System: $( (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || echo '?') · Kernel $(uname -r) · $(uname -m)"
[ "$(uname -m)" = "aarch64" ] && ok "64-bit (aarch64)" || acht "nicht aarch64: $(uname -m)"
RAM_MB=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
FREI_MB=$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
SWAP_MB=$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
info "RAM: ${RAM_MB} MB gesamt, ${FREI_MB} MB gerade verfügbar · Swap ${SWAP_MB} MB"
if [ "${RAM_MB:-0}" -ge 3500 ]; then ok "RAM reicht (4 GB oder mehr)"
elif [ "${RAM_MB:-0}" -ge 1800 ]; then acht "2 GB: HEX-FARM ohne Kameras"
else acht "unter 2 GB: eigene Kiste für HEX-FARM nötig"; fi
info "Last (1/5/15 min): $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null) · Kerne: $(nproc 2>/dev/null)"
if gibt vcgencmd; then
  info "Temperatur: $(vcgencmd measure_temp 2>/dev/null | cut -d= -f2)"
  DROSSEL=$(vcgencmd get_throttled 2>/dev/null | cut -d= -f2)
  [ "$DROSSEL" = "0x0" ] && ok "keine Unterspannung/Drosselung" || acht "Unterspannung/Drosselung gemeldet: $DROSSEL (Netzteil prüfen)"
fi

echo "-- Speicher"
WURZEL=$(findmnt -no SOURCE / 2>/dev/null || echo '?')
info "System liegt auf: $WURZEL"
case "$WURZEL" in
  /dev/mmcblk*) acht "SD-Karte – für den Testlauf in Ordnung, für den Betrieb besser eine USB-SSD" ;;
  /dev/sd*|/dev/nvme*) ok "SSD/USB-Laufwerk" ;;
esac
FREI_GB=$(df -BG --output=avail "$HOME" 2>/dev/null | tail -1 | tr -dc '0-9')
[ "${FREI_GB:-0}" -ge 3 ] && ok "${FREI_GB} GB frei in $HOME" || acht "wenig Platz in $HOME: ${FREI_GB:-?} GB"
lsblk -dno NAME,SIZE,TRAN,MODEL 2>/dev/null | grep -v '^loop\|^zram' | sed 's/^/  ·     Laufwerk: /'

echo "-- Software"
if gibt node; then
  V=$(node -v); H=${V#v}; H=${H%%.*}
  [ "$H" -ge 20 ] && ok "Node $V ($(command -v node))" || acht "Node $V – HEX-FARM braucht 20 oder neuer"
else acht "kein Node"; fi
gibt npm && info "npm $(npm -v 2>/dev/null)" || acht "kein npm"
gibt ffmpeg && ok "ffmpeg $(ffmpeg -version 2>/dev/null | head -1 | cut -d' ' -f3)" || info "kein ffmpeg (nur für die P2S-Kameras nötig)"
gibt gcc && gibt make && gibt python3 && info "Compiler vorhanden" || info "kein Compiler (meist unnötig – better-sqlite3 kommt fertig gebaut)"
gibt rsync && ok "rsync" || acht "kein rsync – für die Übertragung nötig: sudo apt install rsync"
gibt curl && ok "curl" || acht "kein curl"
gibt openssl && ok "openssl" || acht "kein openssl"
[ -e "$HOME/hex-farm" ] && info "~/hex-farm gibt es schon" || info "~/hex-farm noch nicht angelegt"

echo "-- Andere Dienste (müssen unberührt weiterlaufen)"
[ -n "${ANDERE_DIENSTE:-}" ] || info "keine angegeben (ANDERE_DIENSTE)"
for D in ${ANDERE_DIENSTE:-}; do
  S=$(systemctl is-active "$D" 2>/dev/null); [ "$S" = active ] && ok "$D läuft" || acht "$D: ${S:-unbekannt}"
  PID=$(systemctl show -p MainPID --value "$D" 2>/dev/null)
  [ -n "$PID" ] && [ "$PID" != 0 ] && info "$D: $(ps -o rss= -p "$PID" 2>/dev/null | awk '{printf "%d MB", $1/1024}') RAM"
done

echo "-- Ports"
for P in 3100 443; do
  ss -ltnH "sport = :$P" 2>/dev/null | grep -q . && acht "Port $P ist schon belegt" || ok "Port $P frei"
done
info "lauscht: $(ss -ltnH 2>/dev/null | awk '{print $4}' | sed 's/.*://' | sort -un | tr '\n' ' ')"

echo "-- Netz"
ip -4 -o addr show scope global 2>/dev/null | awk '{print "  ·     " $2 ": " $4}'
info "Router: $(ip route show default 2>/dev/null | awk '{print $3; exit}')"
WLAN=$(iwgetid -r 2>/dev/null || nmcli -t -f active,ssid dev wifi 2>/dev/null | awk -F: '$1=="yes" {print $2; exit}')
[ -n "$WLAN" ] && info "WLAN: $WLAN"
if gibt tailscale; then
  info "Tailscale-Name: $(tailscale status --self --json 2>/dev/null | grep -m1 '"DNSName"' | sed 's/.*"DNSName": *"\([^"]*\)\.".*/\1/')"
  info "tailscale serve: $(tailscale serve status 2>&1 | head -2 | tr '\n' ' ')"
else acht "kein Tailscale"; fi
curl -fsS --max-time 5 -o /dev/null https://registry.npmjs.org/ 2>/dev/null && ok "Internet: npm erreichbar" || acht "npm nicht erreichbar (für npm ci nötig)"

echo "== Ende"
