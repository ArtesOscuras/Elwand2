#!/usr/bin/env bash
# Assemble a Debian package from a prepared PyInstaller onedir build.
# Expected layout of APP_DIR: elwand2 binary + _internal/ (including
# _internal/bin/mitmdump and bundled runtime resources).
set -euo pipefail

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
APP_DIR=${1:-"$ROOT_DIR/dist-linux/elwand2"}
VERSION_DEB=${VERSION_DEB:-0.1.4}
OUT_DIR=${OUT_DIR:-"$ROOT_DIR/dist-linux"}
ROOT=${DEB_ROOT:-"$ROOT_DIR/.deb-build/root"}
ALLOC=$(du -sk "$APP_DIR" | awk '{print $1}')

if [ ! -x "$APP_DIR/elwand2" ]; then
  echo "Missing packaged app at $APP_DIR" >&2
  exit 1
fi
ELF_MACHINE=$(od -An -tx1 -j18 -N2 "$APP_DIR/elwand2" 2>/dev/null | tr -d ' \n')
if [ "$ELF_MACHINE" != "3e00" ]; then
  echo "Refusing to package: $APP_DIR/elwand2 is not an x86-64 ELF binary (e_machine=0x${ELF_MACHINE:-unknown}); the .deb control metadata says Architecture: amd64." >&2
  echo "Build the Linux bundle on x86_64 (or in an amd64 container)." >&2
  exit 1
fi

ICONS_DIR="$ROOT_DIR/packaging/icons/hicolor"
if [ ! -f "$ICONS_DIR/512x512/apps/elwand2.png" ]; then
  echo "Missing Linux app icons in $ICONS_DIR (run packaging/build_linux.sh)" >&2
  exit 1
fi

rm -rf "$ROOT"
mkdir -p "$ROOT/DEBIAN" "$ROOT/opt/elwand2" "$ROOT/usr/bin" \
  "$ROOT/usr/share/applications" "$ROOT/usr/share/icons/hicolor" \
  "$ROOT/usr/share/doc/elwand2" "$OUT_DIR"

cp -a "$APP_DIR/." "$ROOT/opt/elwand2/"
ln -s /opt/elwand2/elwand2 "$ROOT/usr/bin/elwand2"
install -m 644 "$ROOT_DIR/packaging/elwand2.desktop" \
  "$ROOT/usr/share/applications/elwand2.desktop"
for icon in "$ICONS_DIR"/*/apps/elwand2.png; do
  [ -f "$icon" ] || continue
  rel=${icon#"$ICONS_DIR"/}
  install -D -m 644 "$icon" "$ROOT/usr/share/icons/hicolor/$rel"
done
install -m 644 "$ROOT_DIR/README.md" "$ROOT/usr/share/doc/elwand2/README.md"

cat > "$ROOT/DEBIAN/control" <<EOF
Package: elwand2
Version: ${VERSION_DEB}
Section: net
Priority: optional
Architecture: amd64
Maintainer: ArtesOscuras <ArtesOscuras@users.noreply.github.com>
Installed-Size: ${ALLOC}
Depends: libc6 (>= 2.35), libstdc++6, libgcc-s1
Suggests: chromium | google-chrome-stable | microsoft-edge-stable | brave-browser | vivaldi-stable | opera-stable
Homepage: https://github.com/ArtesOscuras/elwand2
Description: Elwand 2.0 - AI-powered security workbench
 Elwand 2.0 is a local-first security workbench with an AI agent,
 inventory, browser tooling, and a recorded traffic proxy.
 .
 This Linux build requires a Chromium-based browser
 (Chrome, Chromium, Edge, Brave, Vivaldi, Opera, etc.).
EOF

(
  cd "$ROOT"
  find opt usr -type f -print0 | xargs -0 md5sum > DEBIAN/md5sums
  chmod 644 DEBIAN/md5sums
)

dpkg-deb --build --root-owner-group "$ROOT" \
  "$OUT_DIR/elwand2_${VERSION_DEB}_amd64.deb"
echo "Built: $OUT_DIR/elwand2_${VERSION_DEB}_amd64.deb"
