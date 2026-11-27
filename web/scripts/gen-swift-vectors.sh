#!/usr/bin/env bash

# SPDX-FileCopyrightText: 2026 Christopher De Nicolo
#
# SPDX-License-Identifier: MIT

# Writes what Menial itself makes of each codec vector to <name>.swift.md, using
# `Menial --merge-todos` on three copies of the same file (an identical merge is
# just Menial's parse + serialize). The parity test compares them with the port.
set -euo pipefail
cd "$(dirname "$0")/../.."
swift build -q
MENIAL="$PWD/.build/debug/Menial"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
for input in web/test/vectors/codec/*.md; do
  [[ "$input" == *.swift.md ]] && continue
  for n in 1 2 3; do cp "$input" "$TMP/c$n"; done
  # Without --merge-todos support Menial would start its menu bar UI; don't wait for it.
  perl -e 'alarm 10; exec @ARGV' "$MENIAL" --merge-todos "$TMP/c1" "$TMP/c2" "$TMP/c3"
  cp "$TMP/c2" "${input%.md}.swift.md"
  echo "✓ ${input%.md}.swift.md"
done
