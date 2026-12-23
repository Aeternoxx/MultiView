#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml)
target=${CARGO_TARGET_DIR:-"$PWD/target"}
out="$PWD/../../dist"
mkdir -p "$out"
cargo build --locked --release -j 4
stage=$(mktemp -d)
chmod 755 "$stage"
trap 'rm -rf -- "$stage"' EXIT
bin="$stage/usr/lib/multiview"
mkdir -p "$bin" "$stage/usr/bin" "$stage/usr/share/applications" "$stage/usr/share/icons/hicolor/512x512/apps"
install -Dm644 ../../public/fonts/selawik/LICENSE.txt "$stage/usr/share/doc/multiview-native/selawik-LICENSE.txt"
install -m755 "$target/release/multiview" "$bin/"
install -m644 "${WHEP_PLUGIN:-$target/release/libgstwebrtchttp.so}" "$bin/"
ln -s ../lib/multiview/multiview "$stage/usr/bin/multiview-native"
install -m644 ../../build/icon.png "$stage/usr/share/icons/hicolor/512x512/apps/multiview.png"
cat > "$stage/usr/share/applications/multiview.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=MultiView Beta
Exec=multiview-native
Icon=multiview
Categories=AudioVideo;Video;
EOF
tool=${APPIMAGETOOL:-appimagetool}
if command -v "$tool" >/dev/null; then
    cp "$stage/usr/share/applications/multiview.desktop" "$stage/"
    cp ../../build/icon.png "$stage/multiview.png"
    ln -s usr/bin/multiview-native "$stage/AppRun"
    params=()
    if [[ -n ${APPIMAGE_RUNTIME:-} ]]; then
        params+=(--runtime-file "$APPIMAGE_RUNTIME")
    fi
    ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "$tool" "${params[@]}" "$stage" "$out/multiview-$version.AppImage"
    rm -f "$stage/AppRun" "$stage/multiview.desktop" "$stage/multiview.png" "$stage/.DirIcon"
fi
mkdir "$stage/DEBIAN"
cat > "$stage/DEBIAN/control" <<EOF
Package: multiview-native
Version: ${version/-/\~}
Architecture: amd64
Maintainer: MultiView
Depends: curl, gstreamer1.0-plugins-base, gstreamer1.0-plugins-good (>= 1.26), gstreamer1.0-plugins-bad, gstreamer1.0-nice, gstreamer1.0-libav, gstreamer1.0-pulseaudio, libxkbcommon0, libgl1
Description: MultiView native WHEP viewer
EOF
dpkg-deb --root-owner-group --build "$stage" "$out/multiview_${version}_amd64.deb"
