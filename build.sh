#!/usr/bin/env bash

# SPDX-FileCopyrightText: 2026 Christopher De Nicolo
#
# SPDX-License-Identifier: MIT

# Builds Menial.app from source.
#   ./build.sh            → build/Menial.app
#   ./build.sh --install  → also copies it to /Applications and launches it
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v swift >/dev/null 2>&1; then
  echo "Swift isn't installed. Install the Xcode Command Line Tools first:" >&2
  echo "    xcode-select --install" >&2
  exit 1
fi

echo "→ Compiling Menial (release)…"
swift build -c release
BIN_DIR="$(swift build -c release --show-bin-path)"

APP="build/Menial.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN_DIR/Menial" "$APP/Contents/MacOS/Menial"
cp Resources/Info.plist "$APP/Contents/Info.plist"

# Stamp the build: commit count as build number, plus the commit and the build time.
PLIST="$APP/Contents/Info.plist"
BUILD_NUMBER="$(git rev-list --count HEAD 2>/dev/null || echo 0)"
COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
if [[ -n "$(git status --porcelain 2>/dev/null)" ]]; then COMMIT="$COMMIT-dirty"; fi
BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_NUMBER" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :MenialCommit string $COMMIT" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :MenialBuildDate string $BUILD_DATE" "$PLIST"
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
VERSION="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$PLIST")"
echo "✓ Built $APP — version $VERSION ($BUILD_NUMBER, $COMMIT), $BUILD_DATE"

if [[ "${1:-}" == "--install" ]]; then
  pkill -x Menial 2>/dev/null || true
  rm -rf /Applications/Menial.app
  # The app used to be called TodoBar; remove that copy so only one runs.
  if [[ -d /Applications/TodoBar.app ]]; then
    pkill -x TodoBar 2>/dev/null || true
    rm -rf /Applications/TodoBar.app
    echo "→ Removed the old /Applications/TodoBar.app"
  fi
  cp -R "$APP" /Applications/
  open /Applications/Menial.app
  echo "✓ Installed to /Applications and launched. Look for the checklist icon in your menu bar."
else
  echo "Launch it with:  open $APP"
  echo "Or install it:   ./build.sh --install"
fi
