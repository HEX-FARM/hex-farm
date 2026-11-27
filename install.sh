#!/usr/bin/env bash
# ============================================================
#  HEX-FARM installieren, aktualisieren oder zurücknehmen
#  Linux mit systemd, z. B. Raspberry Pi OS (64 Bit). Als normaler Nutzer mit sudo-Rechten starten, nicht als root.
#
#    bash install.sh                        neueste Version von GitHub
#    bash install.sh --version 0.10.1       eine bestimmte Version von GitHub
#    bash install.sh --datei <hex-farm-X.Y.Z.tar.gz>
#                                           Release-Datei von Hand (z. B. gh release download); SHA256SUMS und
#                                           SHA256SUMS.sig daneben legen (ohne: --ohne-pruefung bzw. --ohne-signatur)
#    bash install.sh --tailscale            zusätzlich „tailscale serve" einrichten (https im eigenen Tailnet)
#    bash install.sh --probe                nur zeigen, was passieren würde – ändert nichts
#    bash install.sh --zurueck              zurück auf die vorige Version
#    bash install.sh --entfernen            Dienst und Befehl „hex-farm" entfernen (Daten, .env und Versionen bleiben)
#    hex-farm update [--version X.Y.Z]      später: Update mit dem bei der Installation abgelegten Installer
#
#  Herkunft: Ein Release-Installer enthält den öffentlichen Signaturschlüssel von HEX-FARM und prüft damit
#  SHA256SUMS.sig (ssh-keygen -Y verify), dann die Prüfsumme des Archivs. Der Installer legt sich selbst nach
#  ~/hex-farm/install.sh – Updates prüfen so immer gegen den Schlüssel der ersten Installation.
#
#  Ablage:  ~/hex-farm/versionen/<version>   Programm (je Version ein Ordner)
#           ~/hex-farm/aktuell, ~/hex-farm/vorher   Verweise auf die laufende und die vorige Version
#           ~/hex-farm/.env                  Einstellungen (nur für dich lesbar)
#           ~/hex-farm-daten                 Datenbank, Backups, Schlüssel (geheim/) – bleibt bei jedem Update
#           ~/hex-farm/sicherungen           Datenbank-Sicherung vor jedem Update (außerhalb des Datenordners,
#                                           in den der Dienst schreiben darf)
#  Wiederholbar. Fasst keine anderen Dienste an und verbindet sich mit keinem Drucker – das passiert erst,
#  wenn du in HEX-FARM einen Drucker einträgst. Eine HEX-FARM ohne Versionsordner (deploy/pi) bleibt unberührt.
# ============================================================
set -euo pipefail

REPO="${HEXFARM_REPO:-@REPO@}" # tools/release-bauen.sh --repo setzt den Wert im Release ein
SCHLUESSEL="@SIGNATUR@" # tools/release-bauen.sh --signieren setzt den öffentlichen Schlüssel ein (nicht von außen änderbar)
SIGNATUR_NAME="hex-farm-release"
BASIS="${HEXFARM_BASIS:-$HOME/hex-farm}"
DATEN="${HEXFARM_DATEN:-$HOME/hex-farm-daten}"
DIENST="${HEXFARM_DIENST_DATEI:-/etc/systemd/system/hex-farm.service}"
BEFEHL="${HEXFARM_BEFEHL:-/usr/local/bin/hex-farm}"
WARTEN="${HEXFARM_WARTEN:-60}"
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
HEX-FARM installieren:  bash install.sh [--version X.Y.Z | --datei hex-farm-X.Y.Z.tar.gz] [--tailscale] [--probe]
                        bash install.sh --zurueck | --entfernen [--probe]
Nur wenn du weißt, warum: --ohne-signatur (Signatur nicht prüfen), --ohne-pruefung (--datei ohne SHA256SUMS),
  --aelter (eine ältere Version als die installierte einspielen; zurück geht sonst mit --zurueck),
  --aus-quelle (Datenbank-Bibliothek selbst übersetzen statt fertig herunterladen; braucht build-essential python3)
Programm in ~/hex-farm, Daten in ~/hex-farm-daten. Anleitung: docs/de/installation.md
TEXT
}
# Alles Weitere steckt in main() und läuft erst mit der letzten Zeile: Bricht der Download ab (curl … | bash),
# führt bash kein halbes Skript aus.
main() {
while [ $# -gt 0 ]; do
  case "$1" in
    --version|--datei)
      [ $# -ge 2 ] && [ -n "$2" ] || { echo "$1 braucht einen Wert (Hilfe: bash install.sh --hilfe)" >&2; exit 2; }
      if [ "$1" = --version ]; then WUNSCH="$2"; else DATEI="$2"; fi
      shift 2 ;;
    --tailscale) TAILSCALE=1; shift ;;
    --ohne-signatur) OHNE_SIGNATUR=1; shift ;;
    --ohne-pruefung) OHNE_PRUEFUNG=1; OHNE_SIGNATUR=1; shift ;;
    --aelter) AELTER=1; shift ;;
    --aus-quelle) AUS_QUELLE=1; shift ;;
    --probe) PROBE=1; shift ;;
    --zurueck) MODUS=zurueck; shift ;;
    --entfernen) MODUS=entfernen; shift ;;
    -h|--hilfe|--help) hilfe; exit 0 ;;
    *) echo "Unbekannte Angabe: $1 (Hilfe: bash install.sh --hilfe)" >&2; exit 2 ;;
  esac
done
[ -z "$WUNSCH" ] || [ -z "$DATEI" ] || { echo "--version und --datei nicht zusammen" >&2; exit 2; }
# das Repo landet im abgelegten Installer – nur besitzer/name (auch bei --datei)
case "$REPO" in
  @REPO@|"") ;;
  *) passt "$REPO" "$REPO_MUSTER" || { echo "FEHLER: HEXFARM_REPO sieht nicht aus wie besitzer/name." >&2; exit 1; } ;;
esac

fehler() { echo "FEHLER: $*" >&2; exit 1; }
schritt() { echo "-- $*"; }
tu() { if [ "$PROBE" = 1 ]; then echo "   [probe] $*"; else "$@"; fi; }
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
unser_dienst() { [ -f "$DIENST" ] && grep -qF "$BASIS/aktuell/src/server.js" "$DIENST"; }
ja() { case "$(printf '%s' "$1" | tr 'A-Z' 'a-z')" in 1|true|ja|an) return 0 ;; *) return 1 ;; esac; }
# Adresse für die Prüfung: lauscht HEX-FARM nur auf einer bestimmten Adresse, dort fragen
pruef_host() { case "$1" in ""|0.0.0.0|::|localhost|127.*) echo 127.0.0.1 ;; *:*) echo "[$1]" ;; *) echo "$1" ;; esac; }

[ "$(id -u)" != 0 ] || fehler "Bitte als normaler Nutzer starten (mit sudo-Rechten), nicht als root – HEX-FARM läuft dann unter diesem Nutzer."
[ -f "$BASIS/src/server.js" ] && fehler "In $BASIS liegt eine HEX-FARM ohne Versionsordner (Installation über deploy/pi). install.sh fasst sie nicht an – dort weiter mit deploy/pi/installieren.sh."
command -v systemctl >/dev/null 2>&1 || fehler "systemd (systemctl) fehlt – install.sh braucht ein Linux mit systemd."
NUTZER="$(id -un)"
GRUPPE="$(id -gn)"
ENV="$BASIS/.env"
# Der Datenordner steht in der .env (dort liest ihn HEX-FARM) – sie gilt vor HEXFARM_DATEN
if [ -f "$ENV" ]; then
  ENV_DATEN="$(wert "$ENV" DATEN_DIR)"
  case "$ENV_DATEN" in
    "") ;;
    /*) DATEN="$ENV_DATEN" ;;
    *) fehler "DATEN_DIR in $ENV muss ein absoluter Pfad sein (sonst läge die Datenbank im Programmordner einer Version)." ;;
  esac
fi
case "$BASIS$DATEN" in *[[:space:]]*) fehler "Pfade mit Leerzeichen gehen nicht (systemd): $BASIS · $DATEN" ;; esac
# Pfade landen in der Dienst-Datei und im Befehl hex-farm – nur unverfängliche Zeichen
sichere_pfade() { local p; for p in "$@"; do case "$p" in /*) ;; *) fehler "Pfad muss absolut sein: $p" ;; esac
  case "$p" in *[!A-Za-z0-9._/@+-]*) fehler "Pfad mit ungewöhnlichen Zeichen geht nicht (Dienst-Datei): $p" ;; esac
  case "$p/" in */./*|*/../*) fehler "Pfad mit . oder .. geht nicht (bitte ausgeschrieben): $p" ;; esac; done; }
sichere_pfade "$BASIS" "$DATEN"
# Der Dienst sieht vom Home-Ordner nur BASIS (lesen) und DATEN (schreiben) – beide dürfen weder der Home-Ordner
# noch einer seiner Elternordner sein und nicht ineinander liegen (sonst bekäme er mehr zu sehen bzw. zu schreiben)
ohne_strich() { local p="$1"; while [ "${#p}" -gt 1 ] && [ "${p%/}" != "$p" ]; do p="${p%/}"; done; printf '%s' "$p"; }
innen() { [ "$2" = / ] && return 0; case "$1/" in "$2"/*) return 0 ;; esac; return 1; } # $1 ist $2 oder liegt darin
D_N="$(ohne_strich "$DATEN")"; B_N="$(ohne_strich "$BASIS")"; H_N="$(ohne_strich "$HOME")"
if innen "$H_N" "$D_N" || innen "$D_N" "$B_N" || innen "$B_N" "$D_N"; then
  fehler "Datenordner $DATEN geht nicht: Er darf nicht der Home-Ordner (oder darüber) sein und nicht im Programmordner liegen oder ihn enthalten."
fi
innen "$H_N" "$B_N" && fehler "Programmordner $BASIS geht nicht: Er darf nicht der Home-Ordner (oder darüber) sein."
case "$NUTZER$GRUPPE" in *[!A-Za-z0-9._-]*) fehler "Nutzer- oder Gruppenname mit ungewöhnlichen Zeichen: $NUTZER/$GRUPPE" ;; esac

echo "== HEX-FARM: $MODUS$([ "$PROBE" = 1 ] && echo ' (Probe – ändert nichts)')"
echo "   Programm: $BASIS · Daten: $DATEN · Nutzer: $NUTZER"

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
  case "$p" in *[!0-9]*) fehler "PORT in $1 ist keine Zahl: $p" ;; esac
  [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || fehler "PORT in $1 außerhalb 1–65535: $p"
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
  if [ -f "$DIENST" ] && ! unser_dienst; then fehler "$DIENST gehört nicht zu dieser Installation ($BASIS) – nichts geändert."; fi
  if [ -f "$DIENST" ]; then tu sudo systemctl disable --now hex-farm.service 2>/dev/null || true; fi
  tu sudo rm -f "$DIENST"
  if [ -f "$BEFEHL" ] && grep -qF "$BASIS" "$BEFEHL"; then tu sudo rm -f "$BEFEHL"; fi
  tu sudo systemctl daemon-reload
  # tailscale serve: nur eine Weiterleitung auf genau unseren Port nehmen wir mit weg
  if command -v tailscale >/dev/null 2>&1 && [ -f "$ENV" ]; then
    P_TS="$(wert "$ENV" PORT)"; P_TS="${P_TS:-3100}"
    if [ "$(ts_weiterleitung)" = "http://127.0.0.1:$P_TS" ]; then
      if [ "$PROBE" = 1 ]; then echo "   [probe] tailscale serve (https → 127.0.0.1:$P_TS) würde abgeschaltet"
      else
        sudo tailscale serve --https=443 off >/dev/null 2>&1 || echo "   Hinweis: tailscale serve ließ sich nicht abschalten – von Hand: sudo tailscale serve --https=443 off"
        echo "   tailscale serve (https → 127.0.0.1:$P_TS) abgeschaltet."
      fi
    fi
  fi
  echo "== Dienst entfernt. Daten ($DATEN), Einstellungen ($BASIS/.env) und Versionen bleiben."
  echo "   Ganz löschen (Datenbank, Schlüssel, Backups!):  rm -rf \"$BASIS\" \"$DATEN\""
  exit 0
fi

# ---------------------------------------------------------------- zurück
if [ "$MODUS" = zurueck ]; then
  [ -L "$BASIS/vorher" ] && [ -d "$BASIS/vorher/" ] || fehler "Es gibt keine vorige Version ($BASIS/vorher) – nichts geändert."
  JETZT="$(version_von "$BASIS/aktuell")"; ALT="$(version_von "$BASIS/vorher")"
  [ "$JETZT" != "$ALT" ] || fehler "Die vorige Version ist dieselbe wie die laufende ($JETZT) – nichts geändert."
  unser_dienst || fehler "Der Dienst gehört nicht zu dieser Installation – nichts geändert."
  ADRESSE="$(adresse "$ENV")"
  schritt "zurück von $JETZT auf $ALT"
  [ "$PROBE" = 1 ] && { echo "   [probe] aktuell → versionen/$ALT, vorher → versionen/$JETZT, Dienst neu starten"; echo "== Probe fertig – nichts geändert."; exit 0; }
  sudo -v || fehler "Ohne sudo kein Neustart – nichts geändert."
  sudo systemctl stop hex-farm.service || fehler "Dienst ließ sich nicht anhalten – nichts geändert."
  ln -sfn "versionen/$ALT" "$BASIS/aktuell"
  ln -sfn "versionen/$JETZT" "$BASIS/vorher"
  # die Dienst-Datei der vorigen Version gleich mit (z. B. falls die neue Abschottung auf diesem Rechner nicht passt)
  if [ -f "$BASIS/dienst-vorher.service" ] && [ ! -L "$BASIS/dienst-vorher.service" ]; then
    T_D="$(mktemp)"; cat "$DIENST" > "$T_D"
    sudo tee "$DIENST" < "$BASIS/dienst-vorher.service" >/dev/null
    cat "$T_D" > "$BASIS/dienst-vorher.service"; rm -f "$T_D"
    schritt "Dienst-Datei der vorigen Version wieder eingesetzt"
  fi
  neu_starten || true
  antwortet "$ADRESSE" "$ALT" || fehler "HEX-FARM $ALT antwortet nicht – Log: journalctl -u hex-farm -n 50 (wieder vor: bash install.sh --zurueck)"
  echo "== HEX-FARM $ALT läuft wieder. Die Datenbank blieb, wie sie war; die Sicherung von vor dem Update liegt in $BASIS/sicherungen."
  exit 0
fi

# ---------------------------------------------------------------- installieren / aktualisieren
# 1. Werkzeuge und Node
for w in tar npm node; do command -v "$w" >/dev/null 2>&1 || fehler "$w fehlt – siehe docs/de/installation.md (Node ≥ 20 mit npm)."; done
[ -n "$DATEI" ] || command -v curl >/dev/null 2>&1 || fehler "curl fehlt (sudo apt install curl) – oder --datei verwenden."
NODE="$(command -v node)"
case "$NODE" in *[[:space:]]*) fehler "Der Pfad zu node enthält Leerzeichen ($NODE) – das geht mit systemd nicht." ;; esac
sichere_pfade "$NODE"
NODE_ECHT="$(readlink -f "$NODE" 2>/dev/null || echo "$NODE")" # der Dienst startet die echte Datei (kein Verweis aus ~/bin)
sichere_pfade "$NODE_ECHT"
HAUPT="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$HAUPT" -ge 20 ] || fehler "Node $("$NODE" -v) ist zu alt – HEX-FARM braucht Node ≥ 20 (docs/de/installation.md)."
[ "$HAUPT" -ge 22 ] || echo "   Hinweis: Node $HAUPT bekommt keine Sicherheits-Updates mehr – besser Node 22 oder 24 (docs/de/installation.md)."
schritt "Node $("$NODE" -v) ($NODE)"

ARBEIT="$(mktemp -d)"
ALT=""; [ -L "$BASIS/aktuell" ] && ALT="$(version_von "$BASIS/aktuell")"
VORHER_ALT="$(readlink "$BASIS/vorher" 2>/dev/null || true)"
GESTOPPT=0; ERLEDIGT=0; ERSETZEN=0; GETAUSCHT=0; DIENST_GESICHERT=0; VERIFIZIERT=0; ZIEL=""
# Zurück auf den Stand vor diesem Lauf: alte Version, alter „vorher“-Verweis, ersetzter Ordner zurück (nur wenn in
# DIESEM Lauf getauscht), die vorige Dienst-Datei zurück, Dienst starten
zurueckstellen() {
  if [ "$GETAUSCHT" = 1 ] && [ -d "$ZIEL.alt" ]; then rm -rf "$ZIEL.neu"; mv "$ZIEL" "$ZIEL.neu" 2>/dev/null || true; mv "$ZIEL.alt" "$ZIEL" || true; fi
  [ -n "$ALT" ] && ln -sfn "versionen/$ALT" "$BASIS/aktuell"
  if [ -n "$VORHER_ALT" ]; then ln -sfn "$VORHER_ALT" "$BASIS/vorher"; else rm -f "$BASIS/vorher"; fi
  if [ "$DIENST_GESICHERT" = 1 ] && [ -f "$ARBEIT/dienst.vorher" ]; then sudo tee "$DIENST" < "$ARBEIT/dienst.vorher" >/dev/null 2>&1 || true; fi
  neu_starten >/dev/null 2>&1 || true
}
ende() {
  local status=$?
  if [ "$status" != 0 ] && [ "$GESTOPPT" = 1 ] && [ "$ERLEDIGT" != 1 ] && [ -n "$ALT" ]; then
    echo "   Abgebrochen – stelle HEX-FARM $ALT wieder her." >&2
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
    fehler "Dieser Installer prüft keine Signatur, die Installation in $BASIS schon. Bitte mit „hex-farm update“ aktualisieren (bzw. bash $BASIS/install.sh) – nichts geändert."
  fi
  fehler "Dieser Installer prüft gegen einen ANDEREN Schlüssel als die Installation in $BASIS. Bitte mit „hex-farm update“ aktualisieren – nichts geändert."
fi
if [ -n "$DATEI" ]; then
  [ -f "$DATEI" ] || fehler "Datei nicht gefunden: $DATEI"
  NAME="$(basename "$DATEI")"
  SUMMEN="$(dirname "$DATEI")/SHA256SUMS"
  cp "$DATEI" "$ARBEIT/$NAME"
  if [ -f "$SUMMEN" ]; then cp "$SUMMEN" "$ARBEIT/SHA256SUMS"
  elif [ "$OHNE_PRUEFUNG" = 1 ]; then echo "   ACHTUNG: ohne SHA256SUMS – weder Prüfsumme noch Herkunft geprüft (--ohne-pruefung)."
  else fehler "SHA256SUMS fehlt neben $NAME – ohne sie lässt sich nichts prüfen. Mit herunterladen (oder bewusst: --ohne-pruefung)."; fi
  [ -f "$SUMMEN.sig" ] && cp "$SUMMEN.sig" "$ARBEIT/SHA256SUMS.sig"
else
  case "$REPO" in
    @REPO@|"") fehler "Kein GitHub-Repo bekannt – Release-Datei mit --datei angeben (oder HEXFARM_REPO=besitzer/name setzen)." ;;
  esac
  passt "$REPO" "$REPO_MUSTER" || fehler "HEXFARM_REPO sieht nicht aus wie besitzer/name."
  if [ -n "$WUNSCH" ]; then
    passt "$WUNSCH" "$VERSION_MUSTER" || fehler "--version: z. B. 0.10.1"
    QUELLE="https://github.com/$REPO/releases/download/v$WUNSCH"
  else
    QUELLE="https://github.com/$REPO/releases/latest/download"
  fi
  schritt "Release von $QUELLE"
  curl -fsSL --proto '=https' -o "$ARBEIT/SHA256SUMS" "$QUELLE/SHA256SUMS" || fehler "SHA256SUMS nicht abrufbar ($QUELLE)."
  if [ "$MIT_SCHLUESSEL" = 1 ]; then curl -fsSL --proto '=https' -o "$ARBEIT/SHA256SUMS.sig" "$QUELLE/SHA256SUMS.sig" 2>/dev/null || rm -f "$ARBEIT/SHA256SUMS.sig"; fi
  if [ -n "$WUNSCH" ]; then NAME="hex-farm-$WUNSCH.tar.gz"
  else NAME="$(grep -Eo 'hex-farm-[0-9][0-9A-Za-z.-]*\.tar\.gz' "$ARBEIT/SHA256SUMS" | head -1 || true)"; fi
  [ -n "$NAME" ] || fehler "In SHA256SUMS steht kein Release-Archiv."
  curl -fsSL --proto '=https' -o "$ARBEIT/$NAME" "$QUELLE/$NAME" || fehler "$NAME nicht abrufbar."
fi
# Herkunft: Signatur über SHA256SUMS mit dem eingebauten Schlüssel (vor allem anderen)
if [ -f "$ARBEIT/SHA256SUMS" ] && [ "$MIT_SCHLUESSEL" = 1 ]; then
  if [ "$OHNE_SIGNATUR" = 1 ]; then
    echo "   ACHTUNG: Signatur nicht geprüft (--ohne-signatur) – nur die Prüfsumme."
  else
    [ -f "$ARBEIT/SHA256SUMS.sig" ] || fehler "SHA256SUMS.sig fehlt – Herkunft nicht prüfbar, nichts installiert (bewusst ohne: --ohne-signatur)."
    command -v ssh-keygen >/dev/null 2>&1 || fehler "ssh-keygen fehlt (sudo apt install openssh-client) – damit wird die Signatur geprüft."
    printf '%s %s\n' "$SIGNATUR_NAME" "$SCHLUESSEL" > "$ARBEIT/erlaubt"
    ssh-keygen -Y verify -f "$ARBEIT/erlaubt" -I "$SIGNATUR_NAME" -n "$SIGNATUR_NAME" -s "$ARBEIT/SHA256SUMS.sig" < "$ARBEIT/SHA256SUMS" > /dev/null 2>&1 \
      || fehler "Signatur von SHA256SUMS ist ungültig – das Release stammt nicht von HEX-FARM oder wurde verändert. Nichts installiert."
    VERIFIZIERT=1
    schritt "Signatur in Ordnung ($SIGNATUR_NAME)"
  fi
elif [ "$MIT_SCHLUESSEL" = 0 ]; then
  echo "   Hinweis: Dieser Installer enthält keinen Signaturschlüssel (Probe-Build) – Herkunft nicht geprüft."
fi
V="${NAME#hex-farm-}"; V="${V%.tar.gz}"
passt "$NAME" '^hex-farm-.+\.tar\.gz$' && passt "$V" "$VERSION_MUSTER" || fehler "$NAME ist kein HEX-FARM-Release (hex-farm-<version>.tar.gz)."
[ -z "$WUNSCH" ] || [ "$V" = "$WUNSCH" ] || fehler "Gewünscht war $WUNSCH, die Datei ist $V."
SHA_ARCHIV="$(pruefsumme "$ARBEIT/$NAME")"
if [ -f "$ARBEIT/SHA256SUMS" ]; then
  SOLL="$(awk -v n="$NAME" '$2 == n || $2 == "*" n { print $1 }' "$ARBEIT/SHA256SUMS" | head -1)"
  [ -n "$SOLL" ] || fehler "$NAME steht nicht in SHA256SUMS."
  [ "$SHA_ARCHIV" = "$SOLL" ] || fehler "Prüfsumme von $NAME stimmt nicht – Datei beschädigt oder verändert. Nichts installiert."
  schritt "$NAME · Prüfsumme in Ordnung"
fi

# 3. Inhalt prüfen: alles unter hex-farm-<V>/, keine Pfade nach oben oder absolut, keine Verweise.
#    Listen als Datei/Text prüfen, nicht über „… | grep -q“ (mit pipefail kann der Abbruch des Schreibers
#    einen Treffer verschlucken).
tar -tzf "$ARBEIT/$NAME" > "$ARBEIT/liste" 2>/dev/null || fehler "$NAME lässt sich nicht lesen."
tar -tvzf "$ARBEIT/$NAME" > "$ARBEIT/liste-lang" 2>/dev/null || fehler "$NAME lässt sich nicht lesen."
AUSSERHALB="$(awk -v p="hex-farm-$V/" 'index($0, p) != 1' "$ARBEIT/liste" | wc -l | tr -d ' ')"
NACH_OBEN="$(grep -cE '(^/|(^|/)\.\.(/|$))' "$ARBEIT/liste" || true)"
VERWEISE="$(grep -c '^[lh]' "$ARBEIT/liste-lang" || true)"
ANDERE="$(grep -cv '^[-d]' "$ARBEIT/liste-lang" || true)" # nur normale Dateien und Ordner (keine Geräte, FIFOs …)
[ "$AUSSERHALB" = 0 ] && [ "$NACH_OBEN" = 0 ] || fehler "$NAME enthält Dateien außerhalb von hex-farm-$V/ – nichts installiert."
[ "$VERWEISE" = 0 ] || fehler "$NAME enthält Verweise (Links) – nichts installiert."
[ "$ANDERE" = 0 ] || fehler "$NAME enthält etwas anderes als Dateien und Ordner – nichts installiert."
mkdir "$ARBEIT/inhalt"
tar -xzf "$ARBEIT/$NAME" -C "$ARBEIT/inhalt"
NEU="$ARBEIT/inhalt/hex-farm-$V"
for f in package.json package-lock.json src/server.js install.sh deploy/pi/env.beispiel tools/zugang-notfall.js; do
  [ -f "$NEU/$f" ] || fehler "$NAME: $f fehlt – kein vollständiges Release."
done
PAKET_V="$("$NODE" -p "require('$NEU/package.json').version")"
[ "$PAKET_V" = "$V" ] || fehler "$NAME enthält Version $PAKET_V statt $V."

# ältere Version als die laufende nur ausdrücklich (sonst könnte, wer GitHub kontrolliert, auf eine alte Version zwingen)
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
  fehler "$V ist älter als die installierte Version $ALT – nichts geändert. Zurück auf die vorige: bash $BASIS/install.sh --zurueck (oder bewusst: --aelter)."
fi
if [ -n "$ALT" ] && [ "$ALT" != "$V" ]; then schritt "Update $ALT → $V"; elif [ -n "$ALT" ]; then schritt "$V ist schon installiert – Dienst und Einstellungen werden geprüft"; else schritt "Neu: HEX-FARM $V"; fi
if [ -f "$DIENST" ] && ! unser_dienst; then
  fehler "$DIENST gibt es schon und gehört nicht zu $BASIS (andere HEX-FARM?) – nichts geändert."
fi

# 4. Programm ablegen und Pakete installieren (einmal je Version und Archiv; die Markierung trägt die Prüfsumme)
ZIEL="$BASIS/versionen/$V"
if [ -f "$ZIEL/.hexfarm-fertig" ] && [ "$(cat "$ZIEL/.hexfarm-fertig")" = "$SHA_ARCHIV" ]; then
  schritt "versionen/$V liegt schon bereit"
elif [ "$PROBE" = 1 ]; then
  [ -d "$ZIEL" ] && echo "   [probe] versionen/$V gibt es aus einem anderen Archiv – würde ersetzt"
  echo "   [probe] nach $ZIEL entpacken, npm ci --omit=dev"
else
  if [ -d "$ZIEL" ]; then ERSETZEN=1; rm -rf "$ZIEL.alt"; schritt "versionen/$V gibt es schon aus einem anderen Archiv – wird ersetzt"; fi
  schritt "versionen/$V anlegen, Pakete installieren (npm ci, auf dem Pi einige Minuten) …"
  mkdir -p "$BASIS/versionen"
  rm -rf "$ZIEL.neu"
  mv "$NEU" "$ZIEL.neu"
  NPM_QUELLE=""; [ "$AUS_QUELLE" = 1 ] && NPM_QUELLE="--build-from-source"
  if ! (cd "$ZIEL.neu" && npm ci --omit=dev --no-audit --no-fund $NPM_QUELLE); then
    rm -rf "$ZIEL.neu"
    fehler "npm ci ist fehlgeschlagen – nichts umgestellt. Fehlt ein Compiler, hilft: sudo apt install -y build-essential python3"
  fi
  echo "$SHA_ARCHIV" > "$ZIEL.neu/.hexfarm-fertig"
  [ "$ERSETZEN" = 1 ] || mv "$ZIEL.neu" "$ZIEL"
fi
VORLAGE="$ZIEL"; [ "$ERSETZEN" = 1 ] && VORLAGE="$ZIEL.neu"
[ -d "$VORLAGE" ] || VORLAGE="$NEU" # Probe: Vorlagen aus dem entpackten Release

# 5. Datenordner und .env
schritt "Datenordner $DATEN"
tu mkdir -p "$DATEN"
tu chmod 700 "$DATEN"
if [ ! -f "$ENV" ]; then
  schritt ".env aus der Vorlage anlegen ($ENV)"
  if [ "$PROBE" = 0 ]; then
    mkdir -p "$BASIS"
    cp "$VORLAGE/deploy/pi/env.beispiel" "$ENV"
    chmod 600 "$ENV"
    setzen "$ENV" DATEN_DIR "$DATEN"
  fi
elif [ -z "$(wert "$ENV" DATEN_DIR)" ]; then
  schritt "DATEN_DIR fehlt in der .env – trage $DATEN ein"
  tu setzen "$ENV" DATEN_DIR "$DATEN"
fi
[ -f "$ENV" ] && tu chmod 600 "$ENV"
ENV_LESEN="$ENV"; [ -f "$ENV" ] || ENV_LESEN="$VORLAGE/deploy/pi/env.beispiel"
if ja "$(wert "$ENV_LESEN" LOGIN_AUS)" || ja "$(wert "$ENV_LESEN" SIM_ALLE)"; then fehler "LOGIN_AUS bzw. SIM_ALLE in $ENV – nur für die Entwicklung. Bitte entfernen."; fi
HOST_WERT="$(wert "$ENV_LESEN" HOST)"
[ -z "$HOST_WERT" ] || [ "$HOST_WERT" = 127.0.0.1 ] || echo "   ACHTUNG: HOST=$HOST_WERT – HEX-FARM ist damit im Netz sichtbar, nicht nur auf diesem Rechner."
ADRESSE="$(adresse "$ENV_LESEN")"
PORT="${ADRESSE##*:}"

# 6. Optional: tailscale serve (https im eigenen Tailnet) und PUBLIC_URL – eine fremde Weiterleitung bleibt
if [ "$TAILSCALE" = 1 ]; then
  command -v tailscale >/dev/null 2>&1 || fehler "tailscale fehlt – erst Tailscale installieren und anmelden (docs/de/installation.md)."
  NAME_TS="$(tailscale status --self --json 2>/dev/null | "$NODE" -e 'let s="";process.stdin.on("data",(d)=>{s+=d;}).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).Self.DNSName||"").replace(/\.$/,""));}catch(e){}})' || true)"
  [ -n "$NAME_TS" ] || fehler "tailscale status kennt keinen Namen für diesen Rechner (angemeldet? MagicDNS an?)."
  ZIEL_TS="http://127.0.0.1:$PORT"
  # was dient schon auf https:443 „/“? (leer = nichts)
  BISHER_TS="$(ts_weiterleitung)"
  if [ -n "$BISHER_TS" ] && [ "$BISHER_TS" != "$ZIEL_TS" ]; then
    echo "   Hinweis: tailscale serve leitet https://$NAME_TS/ schon an $BISHER_TS weiter – nicht geändert."
    echo "            HEX-FARM z. B. auf einem eigenen Port anbieten: sudo tailscale serve --bg --https=8443 $ZIEL_TS"
  else
    schritt "tailscale serve: https://$NAME_TS → $ZIEL_TS"
    [ "$BISHER_TS" = "$ZIEL_TS" ] || tu sudo tailscale serve --bg --https=443 "$ZIEL_TS"
    JETZT_URL="$(wert "$ENV_LESEN" PUBLIC_URL)"
    if [ -z "$JETZT_URL" ]; then tu setzen "$ENV" PUBLIC_URL "https://$NAME_TS"
    elif [ "$JETZT_URL" != "https://$NAME_TS" ]; then echo "   Hinweis: PUBLIC_URL ist $JETZT_URL – bleibt (Passkeys hängen daran)."; fi
  fi
fi
case "$(wert "$ENV_LESEN" PUBLIC_URL)" in
  https://*) ;;
  *) [ "$PROBE" = 1 ] && [ "$TAILSCALE" = 1 ] || echo "   Hinweis: PUBLIC_URL (https-Adresse) fehlt noch – Passkeys und Push brauchen sie. Am einfachsten: bash install.sh --tailscale" ;;
esac
command -v ffmpeg >/dev/null 2>&1 || echo "   Hinweis: kein ffmpeg – nur für Kameras mit RTSPS nötig (sudo apt install ffmpeg)."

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
      fehler "node liegt in $(dirname "$NODE_ECHT") – der Dienst sähe dann den ganzen Ordner $p. Node bitte systemweit (NodeSource) oder über nvm installieren."
    fi
    sichere_pfade "$p"; NODE_FREIGABE="
BindReadOnlyPaths=$p" ;;
esac
EINHEIT="# HEX-FARM – geschrieben von install.sh (Programm $BASIS/aktuell, Daten $DATEN)
[Unit]
Description=HEX-FARM Druckfarm-Überwachung (nur lesend)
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
ExecStart=$NODE_ECHT $BASIS/aktuell/src/server.js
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
# hex-farm – Befehle für die mit install.sh installierte HEX-FARM in $BASIS
BASIS=\"$BASIS\"
NODE=\"$NODE\"
PORT=\"\$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?PORT[[:space:]]*=[[:space:]]*[\"'\"'\"']?([0-9]+).*/\\2/p' \"\$BASIS/.env\" 2>/dev/null | tail -1)\"
befehl=\"\${1:-}\"; [ \$# -gt 0 ] && shift
case \"\$befehl\" in
  zugang)  cd \"\$BASIS\" && exec env -i PATH=\"\$PATH\" HOME=\"\$HOME\" LANG=\"\${LANG:-C.UTF-8}\" \"\$NODE\" aktuell/tools/zugang-notfall.js --db \"$DATEN/hexfarm.db\" \"\$@\" ;;   # Einrichtungs- oder Notfall-Code
  status)  systemctl --no-pager status hex-farm.service | head -5; curl -fsS \"http://127.0.0.1:\${PORT:-3100}/gesundheit\"; echo ;;
  log)     exec journalctl -u hex-farm.service -f ;;
  version) basename \"\$(readlink \"\$BASIS/aktuell\")\" ;;
  update)  [ -f \"\$BASIS/install.sh\" ] || { echo \"Kein Installer in \$BASIS – install.sh neu herunterladen.\" >&2; exit 1; }
           exec env HEXFARM_BASIS=\"\$BASIS\" HEXFARM_DIENST_DATEI=\"$DIENST\" HEXFARM_BEFEHL=\"$BEFEHL\" bash \"\$BASIS/install.sh\" \"\$@\" ;;   # prüft gegen den Schlüssel der ersten Installation
  *)       echo 'hex-farm zugang | status | log | version | update [--version X.Y.Z]' ;;
esac"
schritt "Dienst $DIENST, Befehl $BEFEHL"
if [ "$PROBE" = 1 ]; then
  grep -E '^(User|WorkingDirectory|ExecStart|ProtectHome|BindReadOnlyPaths|BindPaths|ReadWritePaths|MemoryMax)=' <<< "$EINHEIT" | sed 's/^/   [probe]   /'
  [ -n "$ALT" ] && [ "$ALT" != "$V" ] && echo "   [probe] Dienst anhalten, Datenbank sichern, aktuell → versionen/$V, vorher → versionen/$ALT"
  echo "   [probe] sudo systemctl daemon-reload && sudo systemctl enable hex-farm && sudo systemctl restart hex-farm"
  echo "== Probe fertig – nichts geändert."
  exit 0
fi

sudo -v || fehler "Ohne sudo kein Dienst – nichts geändert."
START="$(date +%s)"
if [ -n "$ALT" ] && { [ "$ALT" != "$V" ] || [ "$ERSETZEN" = 1 ]; }; then
  # anhalten muss klappen – sonst sicherte die Kopie eine laufende Datenbank
  sudo systemctl stop hex-farm.service || fehler "Dienst ließ sich nicht anhalten – nichts geändert."
  GESTOPPT=1
  # Sicherung der Datenbank vor dem Update (die neue Version kann sie erweitern) – nach $BASIS/sicherungen:
  # dort kann der Dienst nichts ablegen (nur lesen), also auch keine Verweise unterschieben
  if [ -e "$DATEN/hexfarm.db" ] || [ -L "$DATEN/hexfarm.db" ]; then
    for f in "$DATEN/hexfarm.db" "$DATEN/hexfarm.db-wal" "$BASIS/sicherungen"; do
      [ ! -L "$f" ] || fehler "$f ist ein Verweis – keine Sicherung, nichts geändert."
    done
    [ -f "$DATEN/hexfarm.db" ] || fehler "$DATEN/hexfarm.db ist keine normale Datei – keine Sicherung, nichts geändert."
    [ ! -e "$DATEN/hexfarm.db-wal" ] || [ -f "$DATEN/hexfarm.db-wal" ] || fehler "$DATEN/hexfarm.db-wal ist keine normale Datei – nichts geändert."
    mkdir -p "$BASIS/sicherungen"
    chmod 700 "$BASIS/sicherungen"
    SICHERUNG="$BASIS/sicherungen/vor-$V-$(date +%Y%m%d-%H%M%S)-$$.db"
    ( umask 077; cp -- "$DATEN/hexfarm.db" "$SICHERUNG"
      if [ -f "$DATEN/hexfarm.db-wal" ]; then cp -- "$DATEN/hexfarm.db-wal" "$SICHERUNG-wal"; fi ) || fehler "Sicherung fehlgeschlagen."
    schritt "Datenbank gesichert: $SICHERUNG"
    # die fünf neuesten behalten
    ls -1t "$BASIS/sicherungen"/vor-*.db 2>/dev/null | tail -n +6 | while IFS= read -r alt; do rm -f -- "$alt" "$alt-wal"; done
  fi
  [ "$ALT" = "$V" ] || ln -sfn "versionen/$ALT" "$BASIS/vorher"
fi
# gleiche Version aus anderem Archiv: neuen Ordner einsetzen (auch ohne vorige Installation)
if [ "$ERSETZEN" = 1 ]; then rm -rf "$ZIEL.alt"; mv "$ZIEL" "$ZIEL.alt"; mv "$ZIEL.neu" "$ZIEL"; GETAUSCHT=1; fi
ln -sfn "versionen/$V" "$BASIS/aktuell"
# vorige Dienst-Datei aufheben: für den Rückweg in diesem Lauf und für --zurueck
if [ -f "$DIENST" ]; then cat "$DIENST" > "$ARBEIT/dienst.vorher" && DIENST_GESICHERT=1; fi
echo "$EINHEIT" | sudo tee "$DIENST" >/dev/null
TMP_BEFEHL="$ARBEIT/hex-farm"
echo "$WERKZEUG" > "$TMP_BEFEHL"
sudo install -m 755 "$TMP_BEFEHL" "$BEFEHL"
neu_starten || true # ob sie läuft, sagt die Prüfung gleich

# 8. Läuft sie? Sonst beim Update automatisch zurück.
if ! antwortet "$ADRESSE" "$V"; then
  echo "FEHLER: HEX-FARM $V antwortet nicht. Letzte Zeilen aus dem Log:" >&2
  sudo journalctl -u hex-farm.service -n 25 --no-pager >&2 || true
  if [ -n "$ALT" ] && [ "$GESTOPPT" = 1 ]; then
    zurueckstellen
    ERLEDIGT=1
    if antwortet "$ADRESSE" "$ALT"; then echo "== Zurück auf $ALT – sie läuft wieder. Bitte das Log oben ansehen." >&2
    else echo "== Auch $ALT antwortet nicht – bitte das Log ansehen: journalctl -u hex-farm -n 50" >&2; fi
  fi
  exit 1
fi
ERLEDIGT=1
rm -rf "$ZIEL.alt"
# Dienst-Datei der Version, auf die „vorher“ jetzt zeigt – bei jedem Versionswechsel, auch wenn sie gleich blieb
# (sonst setzte --zurueck später die einer noch älteren Version ein)
if [ "$DIENST_GESICHERT" = 1 ] && [ -n "$ALT" ] && [ "$ALT" != "$V" ]; then
  ( umask 077; cat "$ARBEIT/dienst.vorher" > "$BASIS/dienst-vorher.service" )
fi
# Installer für spätere Updates ablegen (hex-farm update): nur aus einem geprüften Archiv (oder ohne Schlüssel im
# Spiel); Repo- und Schlüssel-Zeile immer die DIESES Installers – egal, was im Archiv steht
if [ -f "$ZIEL/install.sh" ] && { [ "$VERIFIZIERT" = 1 ] || [ "$MIT_SCHLUESSEL" = 0 ]; }; then
  awk -v repo="$REPO" -v schl="$SCHLUESSEL" '
    /^REPO="/ && !r { print "REPO=\"${HEXFARM_REPO:-" repo "}\" # tools/release-bauen.sh --repo setzt den Wert im Release ein"; r = 1; next }
    /^SCHLUESSEL="/ && !s { print "SCHLUESSEL=\"" schl "\" # tools/release-bauen.sh --signieren setzt den öffentlichen Schlüssel ein (nicht von außen änderbar)"; s = 1; next }
    { print }' "$ZIEL/install.sh" > "$BASIS/install.sh.neu"
  if grep -qxF "SCHLUESSEL=\"$SCHLUESSEL\" # tools/release-bauen.sh --signieren setzt den öffentlichen Schlüssel ein (nicht von außen änderbar)" "$BASIS/install.sh.neu" \
    && grep -qF "REPO=\"\${HEXFARM_REPO:-$REPO}\"" "$BASIS/install.sh.neu"; then
    chmod 700 "$BASIS/install.sh.neu" && mv "$BASIS/install.sh.neu" "$BASIS/install.sh"
  else
    rm -f "$BASIS/install.sh.neu"; echo "   Hinweis: Installer für Updates nicht abgelegt (Archiv-Installer unerwartet)."
  fi
elif [ -f "$ZIEL/install.sh" ]; then
  echo "   Hinweis: Installer für Updates bleibt, wie er war (Signatur dieses Releases nicht geprüft)."
fi

# 9. Alte Versionen aufräumen (laufende und vorige bleiben)
BEHALTEN_A="$(version_von "$BASIS/aktuell")"; BEHALTEN_V="$(version_von "$BASIS/vorher")"
for ordner in "$BASIS/versionen"/*; do
  [ -d "$ordner" ] || continue
  n="$(basename "$ordner")"
  passt "$n" "$VERSION_MUSTER" || continue
  if [ "$n" != "$BEHALTEN_A" ] && [ "$n" != "$BEHALTEN_V" ]; then rm -rf "$ordner"; schritt "alte Version $n entfernt"; fi
done

# 10. Erste Anmeldung
echo
echo "== HEX-FARM $V läuft (nur auf diesem Rechner: $ADRESSE)."
# Den Code erzeugt das Werkzeug direkt in der Datenbank – er steht nie im Journal (das lesen auch andere)
URL="$(wert "$ENV" PUBLIC_URL)"
ZUGANG=""
if [ -f "$DATEN/hexfarm.db" ] && [ ! -L "$DATEN/hexfarm.db" ]; then
  ZUGANG="$(cd "$BASIS" && env -i PATH="$PATH" HOME="$HOME" LANG="${LANG:-C.UTF-8}" "$NODE" aktuell/tools/zugang-notfall.js --db "$DATEN/hexfarm.db" --nur-einrichtung 2>/dev/null || true)"
fi
if grep -q 'Einrichtungscode:' <<< "$ZUGANG"; then
  echo
  CODE="$(grep -Eo '[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}' <<< "$ZUGANG" | head -1)"
  echo "   Einrichtungscode:  $CODE   (60 Minuten, einmal)"
  if [ -n "$URL" ]; then echo "   Im Browser $URL/login öffnen, den Code eingeben und den ersten Passkey anlegen."
  else echo "   Im Browser deine https-Adresse mit /login öffnen, den Code eingeben und den ersten Passkey anlegen."; fi
  echo "   Neuer Code jederzeit:  hex-farm zugang"
elif [ -n "$ZUGANG" ]; then
  sed 's/^/   /' <<< "$ZUGANG"
else
  echo "   Anmelden mit Passkey${URL:+ unter $URL}. Ohne Passkey zur Hand (oder noch keiner angelegt):  hex-farm zugang"
fi
echo "   Status: hex-farm status · Log: hex-farm log · Update: hex-farm update · zurück: bash install.sh --zurueck"
}
main "$@"
