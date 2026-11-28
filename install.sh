#!/usr/bin/env bash
# ============================================================
#  Install, update or roll back HEX-FARM
#  Linux with systemd, e.g. Raspberry Pi OS (64-bit). Run as a normal user with sudo rights, not as root.
#
#    bash install.sh                        latest version from GitHub
#    bash install.sh --version 0.11.0       a specific version from GitHub
#    bash install.sh --file <hex-farm-X.Y.Z.tar.gz>
#                                           release file by hand (e.g. gh release download); put SHA256SUMS and
#                                           SHA256SUMS.sig next to it (without: --skip-checksum or --skip-signature)
#    bash install.sh --tailscale            also set up "tailscale serve" (https in your own tailnet)
#    bash install.sh --dry-run              only show what would happen – changes nothing
#    bash install.sh --rollback             back to the previous version
#    bash install.sh --uninstall            remove the service and the "hex-farm" command (data, .env and versions stay)
#    hex-farm update [--version X.Y.Z]      later: update with the installer stored at installation
#
#  Origin: a release installer contains the public signing key of HEX-FARM and checks SHA256SUMS.sig with it
#  (ssh-keygen -Y verify), then the checksum of the archive. The installer stores itself as ~/hex-farm/install.sh –
#  so updates are always checked against the key of the first installation.
#
#  Layout:  ~/hex-farm/versions/<version>   program (one folder per version)
#           ~/hex-farm/current, ~/hex-farm/previous   links to the running and the previous version
#           ~/hex-farm/.env                  settings (readable only by you)
#           ~/hex-farm-data                  database, backups, keys (geheim/) – kept on every update
#           ~/hex-farm/backups               database backup before each update (outside the data folder,
#                                           which the service may write to)
#  Repeatable. Touches no other services and connects to no printer – that only happens once you add a printer
#  in HEX-FARM. A HEX-FARM without version folders (deploy/pi) stays untouched.
# ============================================================
set -euo pipefail

REPO="${HEXFARM_REPO:-@REPO@}" # tools/release-bauen.sh --repo fills in the value in the release
SCHLUESSEL="@SIGNATUR@" # tools/release-bauen.sh --signieren fills in the public key (cannot be changed from outside)
SIGNATUR_NAME="hex-farm-release"
BASIS="${HEXFARM_DIR:-$HOME/hex-farm}"
DATEN="${HEXFARM_DATA:-$HOME/hex-farm-data}"
DIENST="${HEXFARM_SERVICE_FILE:-/etc/systemd/system/hex-farm.service}"
BEFEHL="${HEXFARM_COMMAND:-/usr/local/bin/hex-farm}"
WARTEN="${HEXFARM_WAIT:-60}"
VERSION_MUSTER='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
REPO_MUSTER='^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
# der GANZE Wert passt aufs Muster (grep <<< prüfte zeilenweise – ein Wert mit Zeilenumbruch rutschte durch)
passt() { [[ $1 =~ $2 ]]; }

MODUS=installieren
PROBE=0
TAILSCALE=0
WUNSCH=""
DATEI=""
OHNE_SIGNATUR=0
OHNE_PRUEFUNG=0
AELTER=0
AUS_QUELLE=0
hilfe() {
  cat <<'TEXT'
Install HEX-FARM:  bash install.sh [--version X.Y.Z | --file hex-farm-X.Y.Z.tar.gz] [--tailscale] [--dry-run]
                   bash install.sh --rollback | --uninstall [--dry-run]
Only if you know why: --skip-signature (do not check the signature), --skip-checksum (--file without SHA256SUMS),
  --older (install a version older than the installed one; going back is otherwise --rollback),
  --from-source (build the database library yourself instead of downloading it; needs build-essential python3)
Program in ~/hex-farm, data in ~/hex-farm-data. Guide: docs/installation.md
TEXT
}
# Alles Weitere steckt in main() und läuft erst mit der letzten Zeile: Bricht der Download ab (curl … | bash),
# führt bash kein halbes Skript aus.
main() {
while [ $# -gt 0 ]; do
  case "$1" in
    --version|--file)
      [ $# -ge 2 ] && [ -n "$2" ] || { echo "$1 needs a value (help: bash install.sh --help)" >&2; exit 2; }
      if [ "$1" = --version ]; then WUNSCH="$2"; else DATEI="$2"; fi
      shift 2 ;;
    --tailscale) TAILSCALE=1; shift ;;
    --skip-signature) OHNE_SIGNATUR=1; shift ;;
    --skip-checksum) OHNE_PRUEFUNG=1; OHNE_SIGNATUR=1; shift ;;
    --older) AELTER=1; shift ;;
    --from-source) AUS_QUELLE=1; shift ;;
    --dry-run) PROBE=1; shift ;;
    --rollback) MODUS=zurueck; shift ;;
    --uninstall) MODUS=entfernen; shift ;;
    -h|--help) hilfe; exit 0 ;;
    *) echo "Unknown option: $1 (help: bash install.sh --help)" >&2; exit 2 ;;
  esac
done
[ -z "$WUNSCH" ] || [ -z "$DATEI" ] || { echo "--version and --file cannot be combined" >&2; exit 2; }
# das Repo landet im abgelegten Installer – nur besitzer/name (auch bei --file)
case "$REPO" in
  @REPO@|"") ;;
  *) passt "$REPO" "$REPO_MUSTER" || { echo "ERROR: HEXFARM_REPO does not look like owner/name." >&2; exit 1; } ;;
esac

fehler() { echo "ERROR: $*" >&2; exit 1; }
schritt() { echo "-- $*"; }
tu() { if [ "$PROBE" = 1 ]; then echo "   [dry-run] $*"; else "$@"; fi; }
pruefsumme() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
# Wert aus der .env lesen wie dotenv: „export“, Leerzeichen um „=“, Anführungszeichen, Kommentar am Zeilenende
wert() {
  [ -f "$1" ] || return 0
  awk -v n="$2" -v q="'" '
    { z = $0; sub(/\r$/, "", z); sub(/^[ \t]*/, "", z)
      if (substr(z, 1, 7) == "export " || substr(z, 1, 7) == "export\t") { z = substr(z, 8); sub(/^[ \t]*/, "", z) } }
    substr(z, 1, length(n)) == n { r = substr(z, length(n) + 1); if (match(r, /^[ \t]*=/)) { w = substr(r, RLENGTH + 1); sub(/^[ \t]*/, "", w); g = 1 } }
    END { if (!g) exit
      c = substr(w, 1, 1)
      if (c == "\"" || c == q) { w = substr(w, 2); i = index(w, c); if (i) w = substr(w, 1, i - 1) }
      else { sub(/[ \t]+#.*$/, "", w); sub(/[ \t]+$/, "", w) }
      printf "%s", w }' "$1"
}
# Wert in der .env setzen (ohne sed -i: läuft so mit GNU und BSD)
setzen() {
  local datei="$1" name="$2" neu="$3" tmp
  tmp="$(mktemp "$datei.XXXXXX")"
  if grep -qE "^$name=" "$datei"; then
    awk -v n="$name" -v w="$neu" 'index($0, n "=") == 1 { print n "=" w; next } { print }' "$datei" > "$tmp"
  else
    cat "$datei" > "$tmp"; echo "$name=$neu" >> "$tmp"
  fi
  chmod 600 "$tmp"; mv "$tmp" "$datei"
}
version_von() { basename "$(readlink "$1" 2>/dev/null || echo "")"; }
unser_dienst() { [ -f "$DIENST" ] && grep -qF "$BASIS/current/src/server.js" "$DIENST"; }
ja() { case "$(printf '%s' "$1" | tr 'A-Z' 'a-z')" in 1|true|yes|on|ja|an) return 0 ;; *) return 1 ;; esac; }
# Adresse für die Prüfung: lauscht HEX-FARM nur auf einer bestimmten Adresse, dort fragen
pruef_host() { case "$1" in ""|0.0.0.0|::|localhost|127.*) echo 127.0.0.1 ;; *:*) echo "[$1]" ;; *) echo "$1" ;; esac; }

[ "$(id -u)" != 0 ] || fehler "Please run as a normal user (with sudo rights), not as root – HEX-FARM then runs as this user."
[ -f "$BASIS/src/server.js" ] && fehler "$BASIS holds a HEX-FARM without version folders (installed via deploy/pi). install.sh does not touch it – keep using deploy/pi/installieren.sh there."
command -v systemctl >/dev/null 2>&1 || fehler "systemd (systemctl) is missing – install.sh needs a Linux with systemd."
NUTZER="$(id -un)"
GRUPPE="$(id -gn)"
ENV="$BASIS/.env"
# Der Datenordner steht in der .env (dort liest ihn HEX-FARM) – sie gilt vor HEXFARM_DATA; DATA_DIR vor dem
# früheren DATEN_DIR (wie src/config.js)
ENV_NAME_DATEN=DATA_DIR
if [ -f "$ENV" ]; then
  ENV_DATEN="$(wert "$ENV" DATA_DIR)"
  if [ -z "$ENV_DATEN" ]; then ENV_DATEN="$(wert "$ENV" DATEN_DIR)"; [ -z "$ENV_DATEN" ] || ENV_NAME_DATEN=DATEN_DIR; fi
  case "$ENV_DATEN" in
    "") ;;
    /*) DATEN="$ENV_DATEN" ;;
    *) fehler "$ENV_NAME_DATEN in $ENV must be an absolute path (otherwise the database would sit in the program folder of a version)." ;;
  esac
fi
case "$BASIS$DATEN" in *[[:space:]]*) fehler "Paths with spaces do not work (systemd): $BASIS · $DATEN" ;; esac
# Pfade landen in der Dienst-Datei und im Befehl hex-farm – nur unverfängliche Zeichen
sichere_pfade() { local p; for p in "$@"; do case "$p" in /*) ;; *) fehler "Path must be absolute: $p" ;; esac
  case "$p" in *[!A-Za-z0-9._/@+-]*) fehler "A path with unusual characters does not work (service file): $p" ;; esac
  case "$p/" in */./*|*/../*) fehler "A path with . or .. does not work (please write it out): $p" ;; esac; done; }
sichere_pfade "$BASIS" "$DATEN"
# Der Dienst sieht vom Home-Ordner nur BASIS (lesen) und DATEN (schreiben) – beide dürfen weder der Home-Ordner
# noch einer seiner Elternordner sein und nicht ineinander liegen (sonst bekäme er mehr zu sehen bzw. zu schreiben)
ohne_strich() { local p="$1"; while [ "${#p}" -gt 1 ] && [ "${p%/}" != "$p" ]; do p="${p%/}"; done; printf '%s' "$p"; }
innen() { [ "$2" = / ] && return 0; case "$1/" in "$2"/*) return 0 ;; esac; return 1; } # $1 ist $2 oder liegt darin
D_N="$(ohne_strich "$DATEN")"; B_N="$(ohne_strich "$BASIS")"; H_N="$(ohne_strich "$HOME")"
if innen "$H_N" "$D_N" || innen "$D_N" "$B_N" || innen "$B_N" "$D_N"; then
  fehler "Data folder $DATEN does not work: it must not be the home folder (or above it) and must not lie in the program folder or contain it."
fi
innen "$H_N" "$B_N" && fehler "Program folder $BASIS does not work: it must not be the home folder (or above it)."
case "$NUTZER$GRUPPE" in *[!A-Za-z0-9._-]*) fehler "User or group name with unusual characters: $NUTZER/$GRUPPE" ;; esac

case "$MODUS" in zurueck) MODUS_TEXT=rollback ;; entfernen) MODUS_TEXT=uninstall ;; *) MODUS_TEXT=install ;; esac
echo "== HEX-FARM: $MODUS_TEXT$([ "$PROBE" = 1 ] && echo ' (dry run – changes nothing)')"
echo "   Program: $BASIS · data: $DATEN · user: $NUTZER"

# Läuft HEX-FARM und meldet sie die erwartete Version? (nur vom Rechner selbst gibt /gesundheit die Version)
antwortet() {
  local adresse="$1" soll="$2" antwort
  for _ in $(seq 1 "$WARTEN"); do
    antwort="$(curl -fsS "http://$adresse/gesundheit" 2>/dev/null || true)"
    if [ -n "$antwort" ] && grep -qF "\"version\":\"$soll\"" <<< "$antwort"; then return 0; fi
    sleep 1
  done
  return 1
}
# Adresse:Port aus der .env (bzw. Vorlage); bricht bei unsinnigem PORT ab
adresse() {
  local p h
  p="$(wert "$1" PORT)"; p="${p:-3100}"
  case "$p" in *[!0-9]*) fehler "PORT in $1 is not a number: $p" ;; esac
  [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || fehler "PORT in $1 outside 1–65535: $p"
  h="$(pruef_host "$(wert "$1" HOST)")"
  echo "$h:$p"
}
# Wohin leitet tailscale serve https:443 „/“ weiter? (leer = nichts)
ts_weiterleitung() {
  sudo tailscale serve status --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>{s+=d;}).on("end",()=>{try{const w=(JSON.parse(s)||{}).Web||{};for(const [k,v] of Object.entries(w)){if(/:443$/.test(k)&&v&&v.Handlers&&v.Handlers["/"]){const h=v.Handlers["/"];process.stdout.write(String(h.Proxy||h.Path||h.Text||"?"));break;}}}catch(e){}})' 2>/dev/null || true
}
# systemd zählt Starts (StartLimitBurst) – nach Fehlversuchen sonst „start request repeated too quickly“
neu_starten() {
  sudo systemctl daemon-reload
  sudo systemctl enable hex-farm.service >/dev/null 2>&1
  sudo systemctl reset-failed hex-farm.service >/dev/null 2>&1 || true
  sudo systemctl restart hex-farm.service
}

# ---------------------------------------------------------------- entfernen
if [ "$MODUS" = entfernen ]; then
  if [ -f "$DIENST" ] && ! unser_dienst; then fehler "$DIENST does not belong to this installation ($BASIS) – nothing changed."; fi
  if [ -f "$DIENST" ]; then tu sudo systemctl disable --now hex-farm.service 2>/dev/null || true; fi
  tu sudo rm -f "$DIENST"
  if [ -f "$BEFEHL" ] && grep -qF "$BASIS" "$BEFEHL"; then tu sudo rm -f "$BEFEHL"; fi
  tu sudo systemctl daemon-reload
  # tailscale serve: nur eine Weiterleitung auf genau unseren Port nehmen wir mit weg
  if command -v tailscale >/dev/null 2>&1 && [ -f "$ENV" ]; then
    P_TS="$(wert "$ENV" PORT)"; P_TS="${P_TS:-3100}"
    if [ "$(ts_weiterleitung)" = "http://127.0.0.1:$P_TS" ]; then
      if [ "$PROBE" = 1 ]; then echo "   [dry-run] tailscale serve (https → 127.0.0.1:$P_TS) would be switched off"
      else
        sudo tailscale serve --https=443 off >/dev/null 2>&1 || echo "   Note: tailscale serve could not be switched off – by hand: sudo tailscale serve --https=443 off"
        echo "   tailscale serve (https → 127.0.0.1:$P_TS) switched off."
      fi
    fi
  fi
  echo "== Service removed. Data ($DATEN), settings ($BASIS/.env) and versions stay."
  echo "   Delete everything (database, keys, backups!):  rm -rf \"$BASIS\" \"$DATEN\""
  exit 0
fi

# ---------------------------------------------------------------- zurück
if [ "$MODUS" = zurueck ]; then
  [ -L "$BASIS/previous" ] && [ -d "$BASIS/previous/" ] || fehler "There is no previous version ($BASIS/previous) – nothing changed."
  JETZT="$(version_von "$BASIS/current")"; ALT="$(version_von "$BASIS/previous")"
  [ "$JETZT" != "$ALT" ] || fehler "The previous version is the same as the running one ($JETZT) – nothing changed."
  unser_dienst || fehler "The service does not belong to this installation – nothing changed."
  ADRESSE="$(adresse "$ENV")"
  schritt "rolling back from $JETZT to $ALT"
  [ "$PROBE" = 1 ] && { echo "   [dry-run] current → versions/$ALT, previous → versions/$JETZT, restart the service"; echo "== Dry run done – nothing changed."; exit 0; }
  sudo -v || fehler "Without sudo no restart – nothing changed."
  sudo systemctl stop hex-farm.service || fehler "The service could not be stopped – nothing changed."
  ln -sfn "versions/$ALT" "$BASIS/current"
  ln -sfn "versions/$JETZT" "$BASIS/previous"
  # die Dienst-Datei der vorigen Version gleich mit (z. B. falls die neue Abschottung auf diesem Rechner nicht passt)
  if [ -f "$BASIS/service-previous.service" ] && [ ! -L "$BASIS/service-previous.service" ]; then
    T_D="$(mktemp)"; cat "$DIENST" > "$T_D"
    sudo tee "$DIENST" < "$BASIS/service-previous.service" >/dev/null
    cat "$T_D" > "$BASIS/service-previous.service"; rm -f "$T_D"
    schritt "service file of the previous version restored"
  fi
  neu_starten || true
  antwortet "$ADRESSE" "$ALT" || fehler "HEX-FARM $ALT does not answer – log: journalctl -u hex-farm -n 50 (forward again: bash install.sh --rollback)"
  echo "== HEX-FARM $ALT is running again. The database stayed as it was; the backup from before the update is in $BASIS/backups."
  exit 0
fi

# ---------------------------------------------------------------- installieren / aktualisieren
# 1. Werkzeuge und Node
for w in tar npm node; do command -v "$w" >/dev/null 2>&1 || fehler "$w is missing – see docs/installation.md (Node ≥ 20 with npm)."; done
[ -n "$DATEI" ] || command -v curl >/dev/null 2>&1 || fehler "curl is missing (sudo apt install curl) – or use --file."
NODE="$(command -v node)"
case "$NODE" in *[[:space:]]*) fehler "The path to node contains spaces ($NODE) – that does not work with systemd." ;; esac
sichere_pfade "$NODE"
NODE_ECHT="$(readlink -f "$NODE" 2>/dev/null || echo "$NODE")" # der Dienst startet die echte Datei (kein Verweis aus ~/bin)
sichere_pfade "$NODE_ECHT"
HAUPT="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$HAUPT" -ge 20 ] || fehler "Node $("$NODE" -v) is too old – HEX-FARM needs Node ≥ 20 (docs/installation.md)."
[ "$HAUPT" -ge 22 ] || echo "   Note: Node $HAUPT no longer gets security updates – better Node 22 or 24 (docs/installation.md)."
schritt "Node $("$NODE" -v) ($NODE)"

ARBEIT="$(mktemp -d)"
ALT=""; [ -L "$BASIS/current" ] && ALT="$(version_von "$BASIS/current")"
VORHER_ALT="$(readlink "$BASIS/previous" 2>/dev/null || true)"
GESTOPPT=0; ERLEDIGT=0; ERSETZEN=0; GETAUSCHT=0; DIENST_GESICHERT=0; VERIFIZIERT=0; ZIEL=""
# Zurück auf den Stand vor diesem Lauf: alte Version, alter „previous“-Verweis, ersetzter Ordner zurück (nur wenn in
# DIESEM Lauf getauscht), die vorige Dienst-Datei zurück, Dienst starten
zurueckstellen() {
  if [ "$GETAUSCHT" = 1 ] && [ -d "$ZIEL.old" ]; then rm -rf "$ZIEL.new"; mv "$ZIEL" "$ZIEL.new" 2>/dev/null || true; mv "$ZIEL.old" "$ZIEL" || true; fi
  [ -n "$ALT" ] && ln -sfn "versions/$ALT" "$BASIS/current"
  if [ -n "$VORHER_ALT" ]; then ln -sfn "$VORHER_ALT" "$BASIS/previous"; else rm -f "$BASIS/previous"; fi
  if [ "$DIENST_GESICHERT" = 1 ] && [ -f "$ARBEIT/dienst.vorher" ]; then sudo tee "$DIENST" < "$ARBEIT/dienst.vorher" >/dev/null 2>&1 || true; fi
  neu_starten >/dev/null 2>&1 || true
}
ende() {
  local status=$?
  if [ "$status" != 0 ] && [ "$GESTOPPT" = 1 ] && [ "$ERLEDIGT" != 1 ] && [ -n "$ALT" ]; then
    echo "   Aborted – restoring HEX-FARM $ALT." >&2
    zurueckstellen
  fi
  rm -rf "$ARBEIT"
}
trap ende EXIT

# 2. Release holen (oder die angegebene Datei) und prüfen
MIT_SCHLUESSEL=1; [ "$SCHLUESSEL" = "@SIGNATUR@" ] && MIT_SCHLUESSEL=0
# Der bei der Installation abgelegte Installer kennt den Schlüssel, gegen den diese Installation Updates prüft.
# Ein Installer ohne oder mit anderem Schlüssel darf ihn nicht verdrängen.
ABGELEGT_SCHLUESSEL=""
if [ -f "$BASIS/install.sh" ]; then
  ABGELEGT_SCHLUESSEL="$(sed -nE 's/^SCHLUESSEL="(ssh-ed25519 [A-Za-z0-9+\/]+=*)".*/\1/p' "$BASIS/install.sh" | head -1)"
fi
if [ -n "$ABGELEGT_SCHLUESSEL" ] && [ "$ABGELEGT_SCHLUESSEL" != "$SCHLUESSEL" ]; then
  if [ "$MIT_SCHLUESSEL" = 0 ]; then
    fehler "This installer checks no signature, the installation in $BASIS does. Please update with \"hex-farm update\" (or bash $BASIS/install.sh) – nothing changed."
  fi
  fehler "This installer checks against a DIFFERENT key than the installation in $BASIS. Please update with \"hex-farm update\" – nothing changed."
fi
if [ -n "$DATEI" ]; then
  [ -f "$DATEI" ] || fehler "File not found: $DATEI"
  NAME="$(basename "$DATEI")"
  SUMMEN="$(dirname "$DATEI")/SHA256SUMS"
  cp "$DATEI" "$ARBEIT/$NAME"
  if [ -f "$SUMMEN" ]; then cp "$SUMMEN" "$ARBEIT/SHA256SUMS"
  elif [ "$OHNE_PRUEFUNG" = 1 ]; then echo "   WARNING: without SHA256SUMS – neither checksum nor origin checked (--skip-checksum)."
  else fehler "SHA256SUMS is missing next to $NAME – without it nothing can be checked. Download it too (or deliberately: --skip-checksum)."; fi
  [ -f "$SUMMEN.sig" ] && cp "$SUMMEN.sig" "$ARBEIT/SHA256SUMS.sig"
else
  case "$REPO" in
    @REPO@|"") fehler "No GitHub repo known – give the release file with --file (or set HEXFARM_REPO=owner/name)." ;;
  esac
  passt "$REPO" "$REPO_MUSTER" || fehler "HEXFARM_REPO does not look like owner/name."
  if [ -n "$WUNSCH" ]; then
    passt "$WUNSCH" "$VERSION_MUSTER" || fehler "--version: e.g. 0.11.0"
    QUELLE="https://github.com/$REPO/releases/download/v$WUNSCH"
  else
    QUELLE="https://github.com/$REPO/releases/latest/download"
  fi
  schritt "Release from $QUELLE"
  curl -fsSL --proto '=https' -o "$ARBEIT/SHA256SUMS" "$QUELLE/SHA256SUMS" || fehler "SHA256SUMS not available ($QUELLE)."
  if [ "$MIT_SCHLUESSEL" = 1 ]; then curl -fsSL --proto '=https' -o "$ARBEIT/SHA256SUMS.sig" "$QUELLE/SHA256SUMS.sig" 2>/dev/null || rm -f "$ARBEIT/SHA256SUMS.sig"; fi
  if [ -n "$WUNSCH" ]; then NAME="hex-farm-$WUNSCH.tar.gz"
  else NAME="$(grep -Eo 'hex-farm-[0-9][0-9A-Za-z.-]*\.tar\.gz' "$ARBEIT/SHA256SUMS" | head -1 || true)"; fi
  [ -n "$NAME" ] || fehler "SHA256SUMS lists no release archive."
  curl -fsSL --proto '=https' -o "$ARBEIT/$NAME" "$QUELLE/$NAME" || fehler "$NAME not available."
fi
# Herkunft: Signatur über SHA256SUMS mit dem eingebauten Schlüssel (vor allem anderen)
if [ -f "$ARBEIT/SHA256SUMS" ] && [ "$MIT_SCHLUESSEL" = 1 ]; then
  if [ "$OHNE_SIGNATUR" = 1 ]; then
    echo "   WARNING: signature not checked (--skip-signature) – only the checksum."
  else
    [ -f "$ARBEIT/SHA256SUMS.sig" ] || fehler "SHA256SUMS.sig is missing – origin cannot be checked, nothing installed (deliberately without: --skip-signature)."
    command -v ssh-keygen >/dev/null 2>&1 || fehler "ssh-keygen is missing (sudo apt install openssh-client) – it checks the signature."
    printf '%s %s\n' "$SIGNATUR_NAME" "$SCHLUESSEL" > "$ARBEIT/erlaubt"
    ssh-keygen -Y verify -f "$ARBEIT/erlaubt" -I "$SIGNATUR_NAME" -n "$SIGNATUR_NAME" -s "$ARBEIT/SHA256SUMS.sig" < "$ARBEIT/SHA256SUMS" > /dev/null 2>&1 \
      || fehler "The signature of SHA256SUMS is invalid – the release does not come from HEX-FARM or was changed. Nothing installed."
    VERIFIZIERT=1
    schritt "signature OK ($SIGNATUR_NAME)"
  fi
elif [ "$MIT_SCHLUESSEL" = 0 ]; then
  echo "   Note: this installer contains no signing key (test build) – origin not checked."
fi
V="${NAME#hex-farm-}"; V="${V%.tar.gz}"
passt "$NAME" '^hex-farm-.+\.tar\.gz$' && passt "$V" "$VERSION_MUSTER" || fehler "$NAME is not a HEX-FARM release (hex-farm-<version>.tar.gz)."
[ -z "$WUNSCH" ] || [ "$V" = "$WUNSCH" ] || fehler "$WUNSCH was asked for, the file is $V."
SHA_ARCHIV="$(pruefsumme "$ARBEIT/$NAME")"
if [ -f "$ARBEIT/SHA256SUMS" ]; then
  SOLL="$(awk -v n="$NAME" '$2 == n || $2 == "*" n { print $1 }' "$ARBEIT/SHA256SUMS" | head -1)"
  [ -n "$SOLL" ] || fehler "$NAME is not listed in SHA256SUMS."
  [ "$SHA_ARCHIV" = "$SOLL" ] || fehler "Checksum of $NAME does not match – file damaged or changed. Nothing installed."
  schritt "$NAME · checksum OK"
fi

# 3. Inhalt prüfen: alles unter hex-farm-<V>/, keine Pfade nach oben oder absolut, keine Verweise.
#    Listen als Datei/Text prüfen, nicht über „… | grep -q“ (mit pipefail kann der Abbruch des Schreibers
#    einen Treffer verschlucken).
tar -tzf "$ARBEIT/$NAME" > "$ARBEIT/liste" 2>/dev/null || fehler "$NAME cannot be read."
tar -tvzf "$ARBEIT/$NAME" > "$ARBEIT/liste-lang" 2>/dev/null || fehler "$NAME cannot be read."
AUSSERHALB="$(awk -v p="hex-farm-$V/" 'index($0, p) != 1' "$ARBEIT/liste" | wc -l | tr -d ' ')"
NACH_OBEN="$(grep -cE '(^/|(^|/)\.\.(/|$))' "$ARBEIT/liste" || true)"
VERWEISE="$(grep -c '^[lh]' "$ARBEIT/liste-lang" || true)"
ANDERE="$(grep -cv '^[-d]' "$ARBEIT/liste-lang" || true)" # nur normale Dateien und Ordner (keine Geräte, FIFOs …)
[ "$AUSSERHALB" = 0 ] && [ "$NACH_OBEN" = 0 ] || fehler "$NAME contains files outside hex-farm-$V/ – nothing installed."
[ "$VERWEISE" = 0 ] || fehler "$NAME contains links – nothing installed."
[ "$ANDERE" = 0 ] || fehler "$NAME contains something other than files and folders – nothing installed."
mkdir "$ARBEIT/inhalt"
tar -xzf "$ARBEIT/$NAME" -C "$ARBEIT/inhalt"
NEU="$ARBEIT/inhalt/hex-farm-$V"
for f in package.json package-lock.json src/server.js install.sh deploy/pi/env.beispiel tools/zugang-notfall.js; do
  [ -f "$NEU/$f" ] || fehler "$NAME: $f is missing – not a complete release."
done
PAKET_V="$("$NODE" -p "require('$NEU/package.json').version")"
[ "$PAKET_V" = "$V" ] || fehler "$NAME contains version $PAKET_V instead of $V."

# ältere Version als die laufende nur ausdrücklich (--older) (sonst könnte, wer GitHub kontrolliert, auf eine alte Version zwingen)
aelter_als() { "$NODE" -e '
  const t = (v) => { const s = String(v); const i = s.indexOf("-");
    return { n: (i < 0 ? s : s.slice(0, i)).split(".").map(Number), vor: i < 0 ? null : s.slice(i + 1).split(".") }; };
  // Vorabversionen wie bei semver: Zahlen als Zahlen (rc.9 < rc.10), Zahl vor Text, kürzer vor länger
  const kleiner = (x, y) => {
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
      if (x[i] === undefined) return true;
      if (y[i] === undefined) return false;
      const zx = /^[0-9]+$/.test(x[i]); const zy = /^[0-9]+$/.test(y[i]);
      if (zx && zy) { if (Number(x[i]) !== Number(y[i])) return Number(x[i]) < Number(y[i]); }
      else if (zx !== zy) return zx;
      else if (x[i] !== y[i]) return x[i] < y[i];
    }
    return false;
  };
  const a = t(process.argv[1]); const b = t(process.argv[2]);
  for (let i = 0; i < 3; i += 1) if (a.n[i] !== b.n[i]) process.exit(a.n[i] < b.n[i] ? 0 : 1);
  if (!a.vor) process.exit(1);
  if (!b.vor) process.exit(0);
  process.exit(kleiner(a.vor, b.vor) ? 0 : 1);' "$1" "$2"; }
if [ -n "$ALT" ] && [ "$ALT" != "$V" ] && aelter_als "$V" "$ALT" && [ "$AELTER" != 1 ]; then
  fehler "$V is older than the installed version $ALT – nothing changed. Back to the previous one: bash $BASIS/install.sh --rollback (or deliberately: --older)."
fi
if [ -n "$ALT" ] && [ "$ALT" != "$V" ]; then schritt "update $ALT → $V"; elif [ -n "$ALT" ]; then schritt "$V is already installed – checking service and settings"; else schritt "new: HEX-FARM $V"; fi
if [ -f "$DIENST" ] && ! unser_dienst; then
  fehler "$DIENST already exists and does not belong to $BASIS (another HEX-FARM?) – nothing changed."
fi

# 4. Programm ablegen und Pakete installieren (einmal je Version und Archiv; die Markierung trägt die Prüfsumme)
ZIEL="$BASIS/versions/$V"
if [ -f "$ZIEL/.hexfarm-ready" ] && [ "$(cat "$ZIEL/.hexfarm-ready")" = "$SHA_ARCHIV" ]; then
  schritt "versions/$V is ready already"
elif [ "$PROBE" = 1 ]; then
  [ -d "$ZIEL" ] && echo "   [dry-run] versions/$V exists from another archive – would be replaced"
  echo "   [dry-run] unpack to $ZIEL, npm ci --omit=dev"
else
  if [ -d "$ZIEL" ]; then ERSETZEN=1; rm -rf "$ZIEL.old"; schritt "versions/$V exists from another archive – will be replaced"; fi
  schritt "creating versions/$V, installing packages (npm ci, a few minutes on the Pi) …"
  mkdir -p "$BASIS/versions"
  rm -rf "$ZIEL.new"
  mv "$NEU" "$ZIEL.new"
  NPM_QUELLE=""; [ "$AUS_QUELLE" = 1 ] && NPM_QUELLE="--build-from-source"
  if ! (cd "$ZIEL.new" && npm ci --omit=dev --no-audit --no-fund $NPM_QUELLE); then
    rm -rf "$ZIEL.new"
    fehler "npm ci failed – nothing switched. If a compiler is missing: sudo apt install -y build-essential python3"
  fi
  echo "$SHA_ARCHIV" > "$ZIEL.new/.hexfarm-ready"
  [ "$ERSETZEN" = 1 ] || mv "$ZIEL.new" "$ZIEL"
fi
VORLAGE="$ZIEL"; [ "$ERSETZEN" = 1 ] && VORLAGE="$ZIEL.new"
[ -d "$VORLAGE" ] || VORLAGE="$NEU" # Probe: Vorlagen aus dem entpackten Release

# 5. Datenordner und .env
schritt "data folder $DATEN"
tu mkdir -p "$DATEN"
tu chmod 700 "$DATEN"
if [ ! -f "$ENV" ]; then
  schritt "creating .env from the template ($ENV)"
  if [ "$PROBE" = 0 ]; then
    mkdir -p "$BASIS"
    cp "$VORLAGE/deploy/pi/env.beispiel" "$ENV"
    chmod 600 "$ENV"
    setzen "$ENV" DATA_DIR "$DATEN"
  fi
elif [ -z "$(wert "$ENV" DATA_DIR)" ] && [ -z "$(wert "$ENV" DATEN_DIR)" ]; then
  schritt "DATA_DIR is missing in the .env – adding $DATEN"
  tu setzen "$ENV" DATA_DIR "$DATEN"
fi
[ -f "$ENV" ] && tu chmod 600 "$ENV"
ENV_LESEN="$ENV"; [ -f "$ENV" ] || ENV_LESEN="$VORLAGE/deploy/pi/env.beispiel"
for n in LOGIN_OFF LOGIN_AUS SIM_ALL SIM_ALLE; do
  if ja "$(wert "$ENV_LESEN" "$n")"; then fehler "$n in $ENV – only for development. Please remove it."; fi
done
HOST_WERT="$(wert "$ENV_LESEN" HOST)"
[ -z "$HOST_WERT" ] || [ "$HOST_WERT" = 127.0.0.1 ] || echo "   WARNING: HOST=$HOST_WERT – HEX-FARM is then visible in the network, not only on this computer."
ADRESSE="$(adresse "$ENV_LESEN")"
PORT="${ADRESSE##*:}"

# 6. Optional: tailscale serve (https im eigenen Tailnet) und PUBLIC_URL – eine fremde Weiterleitung bleibt
if [ "$TAILSCALE" = 1 ]; then
  command -v tailscale >/dev/null 2>&1 || fehler "tailscale is missing – first install Tailscale and sign in (docs/installation.md)."
  NAME_TS="$(tailscale status --self --json 2>/dev/null | "$NODE" -e 'let s="";process.stdin.on("data",(d)=>{s+=d;}).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).Self.DNSName||"").replace(/\.$/,""));}catch(e){}})' || true)"
  [ -n "$NAME_TS" ] || fehler "tailscale status knows no name for this computer (signed in? MagicDNS on?)."
  ZIEL_TS="http://127.0.0.1:$PORT"
  # was dient schon auf https:443 „/“? (leer = nichts)
  BISHER_TS="$(ts_weiterleitung)"
  if [ -n "$BISHER_TS" ] && [ "$BISHER_TS" != "$ZIEL_TS" ]; then
    echo "   Note: tailscale serve already forwards https://$NAME_TS/ to $BISHER_TS – not changed."
    echo "         Offer HEX-FARM e.g. on a port of its own: sudo tailscale serve --bg --https=8443 $ZIEL_TS"
  else
    schritt "tailscale serve: https://$NAME_TS → $ZIEL_TS"
    [ "$BISHER_TS" = "$ZIEL_TS" ] || tu sudo tailscale serve --bg --https=443 "$ZIEL_TS"
    JETZT_URL="$(wert "$ENV_LESEN" PUBLIC_URL)"
    if [ -z "$JETZT_URL" ]; then tu setzen "$ENV" PUBLIC_URL "https://$NAME_TS"
    elif [ "$JETZT_URL" != "https://$NAME_TS" ]; then echo "   Note: PUBLIC_URL is $JETZT_URL – stays (passkeys are bound to it)."; fi
  fi
fi
case "$(wert "$ENV_LESEN" PUBLIC_URL)" in
  https://*) ;;
  *) [ "$PROBE" = 1 ] && [ "$TAILSCALE" = 1 ] || echo "   Note: PUBLIC_URL (https address) is still missing – passkeys and push need it. Simplest: bash install.sh --tailscale" ;;
esac
command -v ffmpeg >/dev/null 2>&1 || echo "   Note: no ffmpeg – only needed for cameras with RTSPS (sudo apt install ffmpeg)."

# 7. Dienst und Befehl „hex-farm"
#    Die Dienst-Datei steht hier im Installer (nicht im Archiv): Was als Dienst läuft und mit welchen Rechten,
#    bestimmt der geprüfte Installer. Der Dienst sieht vom Home-Ordner nur Programm (lesen) und Daten (schreiben).
NODE_FREIGABE=""
H_ECHT="$(cd "$HOME" 2>/dev/null && pwd -P || echo "$H_N")" # Home-Ordner kann selbst hinter einem Verweis liegen
case "$NODE_ECHT" in
  "$H_N"/*|"$H_ECHT"/*)
    p="$(ohne_strich "$(dirname "$(dirname "$NODE_ECHT")")")"
    # nur ein eigener Node-Ordner (z. B. ~/.nvm/versions/node/v22…) – nie der Home-Ordner selbst oder ~/.local
    if innen "$H_N" "$p" || innen "$H_ECHT" "$p" || [ "$p" = "$H_N/.local" ] || [ "$p" = "$H_ECHT/.local" ] \
      || innen "$B_N" "$p" || innen "$D_N" "$p"; then
      fehler "node lies in $(dirname "$NODE_ECHT") – the service would then see the whole folder $p. Please install Node system-wide (NodeSource) or via nvm."
    fi
    sichere_pfade "$p"; NODE_FREIGABE="
BindReadOnlyPaths=$p" ;;
esac
EINHEIT="# HEX-FARM – written by install.sh (program $BASIS/current, data $DATEN)
[Unit]
Description=HEX-FARM print farm monitoring (read-only)
After=network-online.target tailscaled.service
Wants=network-online.target
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Type=simple
User=$NUTZER
Group=$GRUPPE
WorkingDirectory=$BASIS
Environment=NODE_ENV=production
ExecStart=$NODE_ECHT $BASIS/current/src/server.js
Restart=on-failure
RestartSec=10
TimeoutStopSec=15
Nice=10
CPUWeight=50
CPUQuota=150%
IOWeight=50
MemoryHigh=384M
MemoryMax=512M
TasksMax=128
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=tmpfs
BindReadOnlyPaths=$BASIS
BindPaths=$DATEN$NODE_FREIGABE
ReadWritePaths=$DATEN
InaccessiblePaths=-/run/user
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
ProtectClock=true
ProtectHostname=true
ProtectProc=invisible
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
RestrictNamespaces=true
RestrictSUIDSGID=true
RestrictRealtime=true
LockPersonality=true
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM

[Install]
WantedBy=multi-user.target"
WERKZEUG="#!/usr/bin/env bash
# hex-farm – commands for the HEX-FARM installed with install.sh in $BASIS
BASIS=\"$BASIS\"
NODE=\"$NODE\"
PORT=\"\$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?PORT[[:space:]]*=[[:space:]]*[\"'\"'\"']?([0-9]+).*/\\2/p' \"\$BASIS/.env\" 2>/dev/null | tail -1)\"
befehl=\"\${1:-}\"; [ \$# -gt 0 ] && shift
case \"\$befehl\" in
  access)  cd \"\$BASIS\" && exec env -i PATH=\"\$PATH\" HOME=\"\$HOME\" LANG=\"\${LANG:-C.UTF-8}\" \"\$NODE\" current/tools/zugang-notfall.js --db \"$DATEN/hexfarm.db\" \"\$@\" ;;   # setup or emergency code
  status)  systemctl --no-pager status hex-farm.service | head -5; curl -fsS \"http://127.0.0.1:\${PORT:-3100}/gesundheit\"; echo ;;
  log)     exec journalctl -u hex-farm.service -f ;;
  version) basename \"\$(readlink \"\$BASIS/current\")\" ;;
  update)  [ -f \"\$BASIS/install.sh\" ] || { echo \"No installer in \$BASIS – download install.sh again.\" >&2; exit 1; }
           exec env HEXFARM_DIR=\"\$BASIS\" HEXFARM_SERVICE_FILE=\"$DIENST\" HEXFARM_COMMAND=\"$BEFEHL\" bash \"\$BASIS/install.sh\" \"\$@\" ;;   # checks against the key of the first installation
  *)       echo 'hex-farm access | status | log | version | update [--version X.Y.Z]' ;;
esac"
schritt "service $DIENST, command $BEFEHL"
if [ "$PROBE" = 1 ]; then
  grep -E '^(User|WorkingDirectory|ExecStart|ProtectHome|BindReadOnlyPaths|BindPaths|ReadWritePaths|MemoryMax)=' <<< "$EINHEIT" | sed 's/^/   [dry-run]   /'
  [ -n "$ALT" ] && [ "$ALT" != "$V" ] && echo "   [dry-run] stop the service, back up the database, current → versions/$V, previous → versions/$ALT"
  echo "   [dry-run] sudo systemctl daemon-reload && sudo systemctl enable hex-farm && sudo systemctl restart hex-farm"
  echo "== Dry run done – nothing changed."
  exit 0
fi

sudo -v || fehler "Without sudo no service – nothing changed."
START="$(date +%s)"
if [ -n "$ALT" ] && { [ "$ALT" != "$V" ] || [ "$ERSETZEN" = 1 ]; }; then
  # anhalten muss klappen – sonst sicherte die Kopie eine laufende Datenbank
  sudo systemctl stop hex-farm.service || fehler "The service could not be stopped – nothing changed."
  GESTOPPT=1
  # Sicherung der Datenbank vor dem Update (die neue Version kann sie erweitern) – nach $BASIS/backups:
  # dort kann der Dienst nichts ablegen (nur lesen), also auch keine Verweise unterschieben
  if [ -e "$DATEN/hexfarm.db" ] || [ -L "$DATEN/hexfarm.db" ]; then
    for f in "$DATEN/hexfarm.db" "$DATEN/hexfarm.db-wal" "$BASIS/backups"; do
      [ ! -L "$f" ] || fehler "$f is a link – no backup, nothing changed."
    done
    [ -f "$DATEN/hexfarm.db" ] || fehler "$DATEN/hexfarm.db is not a regular file – no backup, nothing changed."
    [ ! -e "$DATEN/hexfarm.db-wal" ] || [ -f "$DATEN/hexfarm.db-wal" ] || fehler "$DATEN/hexfarm.db-wal is not a regular file – nothing changed."
    mkdir -p "$BASIS/backups"
    chmod 700 "$BASIS/backups"
    SICHERUNG="$BASIS/backups/before-$V-$(date +%Y%m%d-%H%M%S)-$$.db"
    ( umask 077; cp -- "$DATEN/hexfarm.db" "$SICHERUNG"
      if [ -f "$DATEN/hexfarm.db-wal" ]; then cp -- "$DATEN/hexfarm.db-wal" "$SICHERUNG-wal"; fi ) || fehler "Backup failed."
    schritt "database backed up: $SICHERUNG"
    # die fünf neuesten behalten
    ls -1t "$BASIS/backups"/before-*.db 2>/dev/null | tail -n +6 | while IFS= read -r alt; do rm -f -- "$alt" "$alt-wal"; done
  fi
  [ "$ALT" = "$V" ] || ln -sfn "versions/$ALT" "$BASIS/previous"
fi
# gleiche Version aus anderem Archiv: neuen Ordner einsetzen (auch ohne vorige Installation)
if [ "$ERSETZEN" = 1 ]; then rm -rf "$ZIEL.old"; mv "$ZIEL" "$ZIEL.old"; mv "$ZIEL.new" "$ZIEL"; GETAUSCHT=1; fi
ln -sfn "versions/$V" "$BASIS/current"
# vorige Dienst-Datei aufheben: für den Rückweg in diesem Lauf und für --rollback
if [ -f "$DIENST" ]; then cat "$DIENST" > "$ARBEIT/dienst.vorher" && DIENST_GESICHERT=1; fi
echo "$EINHEIT" | sudo tee "$DIENST" >/dev/null
TMP_BEFEHL="$ARBEIT/hex-farm"
echo "$WERKZEUG" > "$TMP_BEFEHL"
sudo install -m 755 "$TMP_BEFEHL" "$BEFEHL"
neu_starten || true # ob sie läuft, sagt die Prüfung gleich

# 8. Läuft sie? Sonst beim Update automatisch zurück.
if ! antwortet "$ADRESSE" "$V"; then
  echo "ERROR: HEX-FARM $V does not answer. Last lines from the log:" >&2
  sudo journalctl -u hex-farm.service -n 25 --no-pager >&2 || true
  if [ -n "$ALT" ] && [ "$GESTOPPT" = 1 ]; then
    zurueckstellen
    ERLEDIGT=1
    if antwortet "$ADRESSE" "$ALT"; then echo "== Back on $ALT – it is running again. Please look at the log above." >&2
    else echo "== $ALT does not answer either – please look at the log: journalctl -u hex-farm -n 50" >&2; fi
  fi
  exit 1
fi
ERLEDIGT=1
rm -rf "$ZIEL.old"
# Dienst-Datei der Version, auf die „previous“ jetzt zeigt – bei jedem Versionswechsel, auch wenn sie gleich blieb
# (sonst setzte --rollback später die einer noch älteren Version ein)
if [ "$DIENST_GESICHERT" = 1 ] && [ -n "$ALT" ] && [ "$ALT" != "$V" ]; then
  ( umask 077; cat "$ARBEIT/dienst.vorher" > "$BASIS/service-previous.service" )
fi
# Installer für spätere Updates ablegen (hex-farm update): nur aus einem geprüften Archiv (oder ohne Schlüssel im
# Spiel); Repo- und Schlüssel-Zeile immer die DIESES Installers – egal, was im Archiv steht
if [ -f "$ZIEL/install.sh" ] && { [ "$VERIFIZIERT" = 1 ] || [ "$MIT_SCHLUESSEL" = 0 ]; }; then
  awk -v repo="$REPO" -v schl="$SCHLUESSEL" '
    /^REPO="/ && !r { print "REPO=\"${HEXFARM_REPO:-" repo "}\" # tools/release-bauen.sh --repo fills in the value in the release"; r = 1; next }
    /^SCHLUESSEL="/ && !s { print "SCHLUESSEL=\"" schl "\" # tools/release-bauen.sh --signieren fills in the public key (cannot be changed from outside)"; s = 1; next }
    { print }' "$ZIEL/install.sh" > "$BASIS/install.sh.new"
  if grep -qxF "SCHLUESSEL=\"$SCHLUESSEL\" # tools/release-bauen.sh --signieren fills in the public key (cannot be changed from outside)" "$BASIS/install.sh.new" \
    && grep -qF "REPO=\"\${HEXFARM_REPO:-$REPO}\"" "$BASIS/install.sh.new"; then
    chmod 700 "$BASIS/install.sh.new" && mv "$BASIS/install.sh.new" "$BASIS/install.sh"
  else
    rm -f "$BASIS/install.sh.new"; echo "   Note: installer for updates not stored (unexpected installer in the archive)."
  fi
elif [ -f "$ZIEL/install.sh" ]; then
  echo "   Note: the installer for updates stays as it was (signature of this release not checked)."
fi

# 9. Alte Versionen aufräumen (laufende und vorige bleiben)
BEHALTEN_A="$(version_von "$BASIS/current")"; BEHALTEN_V="$(version_von "$BASIS/previous")"
for ordner in "$BASIS/versions"/*; do
  [ -d "$ordner" ] || continue
  n="$(basename "$ordner")"
  passt "$n" "$VERSION_MUSTER" || continue
  if [ "$n" != "$BEHALTEN_A" ] && [ "$n" != "$BEHALTEN_V" ]; then rm -rf "$ordner"; schritt "old version $n removed"; fi
done

# 10. Erste Anmeldung
echo
echo "== HEX-FARM $V is running (only on this computer: $ADRESSE)."
# Den Code erzeugt das Werkzeug direkt in der Datenbank – er steht nie im Journal (das lesen auch andere)
URL="$(wert "$ENV" PUBLIC_URL)"
ZUGANG=""
if [ -f "$DATEN/hexfarm.db" ] && [ ! -L "$DATEN/hexfarm.db" ]; then
  ZUGANG="$(cd "$BASIS" && env -i PATH="$PATH" HOME="$HOME" LANG="${LANG:-C.UTF-8}" "$NODE" current/tools/zugang-notfall.js --db "$DATEN/hexfarm.db" --setup-only 2>/dev/null || true)"
fi
if grep -q 'Setup code:' <<< "$ZUGANG"; then
  echo
  CODE="$(grep -Eo '[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}' <<< "$ZUGANG" | head -1)"
  echo "   Setup code:  $CODE   (60 minutes, once)"
  if [ -n "$URL" ]; then echo "   Open $URL/login in the browser, enter the code and create the first passkey."
  else echo "   Open your https address with /login in the browser, enter the code and create the first passkey."; fi
  echo "   A new code at any time:  hex-farm access"
elif [ -n "$ZUGANG" ]; then
  sed 's/^/   /' <<< "$ZUGANG"
else
  echo "   Sign in with a passkey${URL:+ at $URL}. No passkey at hand (or none created yet):  hex-farm access"
fi
echo "   Status: hex-farm status · log: hex-farm log · update: hex-farm update · back: bash install.sh --rollback"
}
main "$@"
