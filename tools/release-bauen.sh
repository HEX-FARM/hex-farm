#!/usr/bin/env bash
# ============================================================
#  Release bauen – nur lokal, lädt nichts hoch und pusht nichts.
#    bash tools/release-bauen.sh --signieren <privater-schlüssel> [--repo besitzer/name] [--ziel dist]
#    bash tools/release-bauen.sh --arbeitsstand --ziel <ordner> [--signieren …]     Probe aus dem Arbeitsstand
#  Ergebnis in <ziel> (Vorgabe dist/, steht nicht in git):
#    hex-farm-<version>.tar.gz   Programm (alles, was git kennt, ohne test/ und .github/), Ordner hex-farm-<version>/
#    install.sh                  Installer; mit --repo steht das GitHub-Repo darin (für „neueste Version“),
#                                mit --signieren der ÖFFENTLICHE Schlüssel (ohne Kommentar – kein Name, keine Mail)
#    SHA256SUMS                  Prüfsummen beider Dateien (install.sh prüft das Archiv damit)
#    SHA256SUMS.sig              Signatur über SHA256SUMS (ssh-keygen -Y sign, Namensraum hex-farm-release)
#  Schlüssel einmal anlegen (bleibt auf dem eigenen Rechner, nie ins Repo):
#    ssh-keygen -t ed25519 -f ~/.ssh/hex-farm-release -C hex-farm-release
#  Ein Release ohne Signatur nur mit --unsigniert (dann prüft install.sh die Herkunft nicht).
#  Version = package.json. Ohne --arbeitsstand nur aus einem sauberen git-Stand (HEAD, nichts Uncommittetes);
#  --arbeitsstand nimmt die Dateien, wie sie gerade liegen (Probe, Tests) – so gebaut nie veröffentlichen.
#  Vor dem Packen läuft tools/veroeffentlichung-pruefen.js --streng über genau diese Dateien (mit Sperrliste,
#  falls vorhanden) – findet es etwas, entsteht kein Release.
#  Danach (von Hand): gh release create v<version> <ziel>/* …
# ============================================================
set -euo pipefail
WURZEL="$(cd "$(dirname "$0")/.." && pwd)"
ZIEL="$WURZEL/dist"
REPO=""
ARBEITSSTAND=0
SCHLUESSEL_DATEI=""
UNSIGNIERT=0
OHNE_SPERRLISTE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --repo|--ziel|--signieren)
      [ $# -ge 2 ] && [ -n "$2" ] || { echo "$1 braucht einen Wert" >&2; exit 2; }
      case "$1" in --repo) REPO="$2" ;; --ziel) ZIEL="$2" ;; *) SCHLUESSEL_DATEI="$2" ;; esac
      shift 2 ;;
    --arbeitsstand) ARBEITSSTAND=1; shift ;;
    --unsigniert) UNSIGNIERT=1; shift ;;
    --ohne-sperrliste) OHNE_SPERRLISTE=1; shift ;;
    *) echo "Unbekannte Angabe: $1" >&2; exit 2 ;;
  esac
done
fehler() { echo "FEHLER: $*" >&2; exit 1; }
pruefsumme() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
[ -z "$REPO" ] || grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' <<< "$REPO" || fehler "--repo: besitzer/name"
# Ziel als echter, absoluter Pfad (Verweise aufgelöst, ohne den Ordner anzulegen); Probe-Builds nie nach dist/
# oder darunter (dort liegt, was veröffentlicht wird)
case "$(basename "$ZIEL")" in .|..) fehler "--ziel: bitte einen Ordnernamen angeben (nicht . oder ..)." ;; esac
if [ -d "$ZIEL" ]; then ZIEL="$(cd "$ZIEL" && pwd -P)"
else
  ELTERN="$(cd "$(dirname "$ZIEL")" 2>/dev/null && pwd -P)" || fehler "--ziel: Ordner $(dirname "$ZIEL") gibt es nicht."
  ZIEL="$ELTERN/$(basename "$ZIEL")"
fi
DIST_ECHT="$(cd "$WURZEL" && pwd -P)/dist"; [ -d "$WURZEL/dist" ] && DIST_ECHT="$(cd "$WURZEL/dist" && pwd -P)"
case "$ZIEL/" in "$DIST_ECHT"/*)
  [ "$ARBEITSSTAND" = 0 ] || fehler "--arbeitsstand nicht nach dist/ – mit --ziel einen anderen Ordner angeben." ;;
esac
# Sperrliste (eigene Werte, die nie veröffentlicht werden dürfen): für echte Releases Pflicht
SPERR="${SPERRLISTE:-$WURZEL/../hex-farm-intern/sperrliste.txt}"
if [ "$ARBEITSSTAND" = 0 ] && [ ! -f "$SPERR" ] && [ "$OHNE_SPERRLISTE" = 0 ]; then
  fehler "Sperrliste fehlt ($SPERR) – ohne sie prüft die Veröffentlichungs-Prüfung keine eigenen Werte (bewusst ohne: --ohne-sperrliste)."
fi
PUB=""
if [ -n "$SCHLUESSEL_DATEI" ]; then
  [ -f "$SCHLUESSEL_DATEI" ] || fehler "Schlüssel nicht gefunden: $SCHLUESSEL_DATEI"
  command -v ssh-keygen >/dev/null 2>&1 || fehler "ssh-keygen fehlt."
  if [ -f "$SCHLUESSEL_DATEI.pub" ]; then PUB="$(awk 'NR == 1 { print $1 " " $2 }' "$SCHLUESSEL_DATEI.pub")"
  else PUB="$(ssh-keygen -y -f "$SCHLUESSEL_DATEI" | awk 'NR == 1 { print $1 " " $2 }')"; fi
  grep -Eq '^ssh-ed25519 [A-Za-z0-9+/]+=*$' <<< "$PUB" || fehler "Öffentlicher Schlüssel unerwartet (erwartet ssh-ed25519)."
  # ein echtes Release nur mit dem Schlüssel, dessen Fingerabdruck in SECURITY.md steht (dort prüfen ihn die Nutzer nach)
  if [ "$ARBEITSSTAND" = 0 ]; then
    FP="$(ssh-keygen -l -f <(echo "$PUB") | awk '{ print $2 }')"
    grep -qF "$FP" "$WURZEL/SECURITY.md" || fehler "Schlüssel $FP steht nicht in SECURITY.md – falscher Schlüssel? Kein Release."
  fi
elif [ "$UNSIGNIERT" = 0 ] && [ "$ARBEITSSTAND" = 0 ]; then
  fehler "Release ohne Signatur? --signieren <privater-schlüssel> (oder bewusst: --unsigniert)."
fi

cd "$WURZEL"
V="$(node -p "require('./package.json').version")"
echo "$V" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' || fehler "Version in package.json ungültig: $V"
NAME="hex-farm-$V"
ARBEIT="$(mktemp -d)"
trap 'rm -rf "$ARBEIT"' EXIT
mkdir -p "$ARBEIT/$NAME"

# Dateien: was git kennt – ohne Tests, GitHub-Einstellungen und Screenshots (die gehören ins Repo, nicht ins Programm)
ohne() { grep -Ev '^(test/|\.github/|docs/bilder/)'; }
if [ "$ARBEITSSTAND" = 1 ]; then
  echo "== Release $V aus dem ARBEITSSTAND (nur Probe/Tests – so nicht veröffentlichen)"
  git ls-files -co --exclude-standard -z | tr '\0' '\n' | ohne | while IFS= read -r f; do
    [ -f "$f" ] && [ ! -L "$f" ] && printf '%s\0' "$f"
  done | tar --null -T - -cf - | tar -xf - -C "$ARBEIT/$NAME"
else
  [ -z "$(git status --porcelain)" ] || fehler "Uncommittete Änderungen – erst committen (oder --arbeitsstand für eine Probe)."
  echo "== Release $V aus $(git rev-parse --short HEAD)"
  git archive --format=tar HEAD | tar -xf - -C "$ARBEIT/$NAME"
  rm -rf "$ARBEIT/$NAME/test" "$ARBEIT/$NAME/.github" "$ARBEIT/$NAME/docs/bilder"
fi
for f in package.json package-lock.json src/server.js install.sh LICENSE NOTICE deploy/pi/hex-farm.service deploy/pi/env.beispiel tools/zugang-notfall.js; do
  [ -f "$ARBEIT/$NAME/$f" ] || fehler "$f fehlt im Release."
done
[ -z "$(find "$ARBEIT/$NAME" -type l)" ] || fehler "Verweise (Links) im Release – install.sh würde es ablehnen."

# Prüfung über genau diese Dateien – blockierend
echo "-- Veröffentlichungs-Prüfung"
node "$WURZEL/tools/veroeffentlichung-pruefen.js" --ordner "$ARBEIT/$NAME" --streng || fehler "Die Prüfung hat etwas gefunden – kein Release."

# Repo und Schlüssel schon in den Installer IM Archiv (dann ist auch ~/hex-farm/aktuell/install.sh ein prüfender Installer)
I="$ARBEIT/$NAME/install.sh"
if [ -n "$REPO" ]; then
  sed "s#^REPO=\"\${HEXFARM_REPO:-@REPO@}\"#REPO=\"\${HEXFARM_REPO:-$REPO}\"#" "$I" > "$I.neu" && mv "$I.neu" "$I"
  grep -qxF "REPO=\"\${HEXFARM_REPO:-$REPO}\" # tools/release-bauen.sh --repo setzt den Wert im Release ein" "$I" \
    || fehler "Repo ließ sich in install.sh nicht einsetzen."
else
  echo "   Hinweis: ohne --repo kennt install.sh kein GitHub-Repo – dann nur mit --datei nutzbar."
fi
if [ -n "$PUB" ]; then
  awk -v s="$PUB" '/^SCHLUESSEL="@SIGNATUR@"/ { sub(/@SIGNATUR@/, s) } { print }' "$I" > "$I.neu" && mv "$I.neu" "$I"
  grep -qF "SCHLUESSEL=\"$PUB\"" "$I" || fehler "Schlüssel ließ sich in install.sh nicht einsetzen."
fi
chmod 755 "$I"

# Packen ohne Mac-Beiwerk (._-Dateien, erweiterte Attribute); Besitzer neutral
mkdir -p "$ZIEL"
ARCHIV="$ZIEL/$NAME.tar.gz"
rm -f "$ARCHIV" "$ZIEL/install.sh" "$ZIEL/SHA256SUMS" "$ZIEL/SHA256SUMS.sig"
# ältere Archive im Ziel weg – sonst lädt „gh release create … <ziel>/*" sie mit hoch
for alt in "$ZIEL"/hex-farm-*.tar.gz; do [ -f "$alt" ] && { rm -f "$alt"; echo "   altes Archiv entfernt: $(basename "$alt")"; }; done
# scheitert etwas ab hier, bleibt kein halbes Release liegen
halb() { rm -f "$ARCHIV" "$ZIEL/install.sh" "$ZIEL/SHA256SUMS" "$ZIEL/SHA256SUMS.sig"; fehler "$1"; }
# Zeitstempel wie die Dateien aus git (Commit-Zeit), gzip ohne Namen und Zeit: das Archiv verrät nicht, wann es entstand
touch -r "$ARBEIT/$NAME/package.json" "$I" "$ARBEIT/$NAME"
if [[ "$(tar --version 2>/dev/null)" == *bsdtar* ]]; then
  (cd "$ARBEIT" && COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --uid 0 --gid 0 --uname '' --gname '' -cf - "$NAME") | gzip -n -9 > "$ARCHIV"
else
  (cd "$ARBEIT" && tar --owner=0 --group=0 --numeric-owner --sort=name -cf - "$NAME") | gzip -n -9 > "$ARCHIV"
fi
cp "$I" "$ZIEL/install.sh"
chmod 755 "$ZIEL/install.sh"
(cd "$ZIEL" && for f in "$NAME.tar.gz" install.sh; do echo "$(pruefsumme "$f")  $f"; done) > "$ZIEL/SHA256SUMS"
if [ -n "$PUB" ]; then
  ssh-keygen -Y sign -q -f "$SCHLUESSEL_DATEI" -n hex-farm-release "$ZIEL/SHA256SUMS" || halb "Signieren fehlgeschlagen – kein Release."
  printf 'hex-farm-release %s\n' "$PUB" > "$ARBEIT/erlaubt"
  ssh-keygen -Y verify -f "$ARBEIT/erlaubt" -I hex-farm-release -n hex-farm-release -s "$ZIEL/SHA256SUMS.sig" < "$ZIEL/SHA256SUMS" >/dev/null \
    || halb "Gegenprobe der Signatur fehlgeschlagen – kein Release."
  echo "-- signiert: $(ssh-keygen -l -f <(echo "$PUB") | awk '{ print $2 }')"
else
  echo "   Hinweis: ohne Signatur – install.sh prüft die Herkunft dieses Releases nicht."
fi
echo "== fertig in $ZIEL:"
(cd "$ZIEL" && ls -l "$NAME.tar.gz" install.sh SHA256SUMS $( [ -f SHA256SUMS.sig ] && echo SHA256SUMS.sig ) | awk '{ print "   " $5 "\t" $NF }')
echo "   Test auf einem frischen Rechner: install.sh --datei $NAME.tar.gz (SHA256SUMS und SHA256SUMS.sig daneben legen)"
