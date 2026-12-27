#!/bin/sh
# Zips extension/ as dist/Bracket-v<version>.zip with one top folder "Bracket" (unzip it, then "Load unpacked" that folder).
# Usage: sh tools/package.sh [output dir, default ./dist]
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/dist}"
VER="$(node -p "require('$ROOT/extension/manifest.json').version")"
TMP="$(mktemp -d)"
cp -R "$ROOT/extension" "$TMP/Bracket"
find "$TMP/Bracket" -name .DS_Store -delete
mkdir -p "$OUT"
rm -f "$OUT/Bracket-v$VER.zip"
(cd "$TMP" && zip -qrX "$OUT/Bracket-v$VER.zip" Bracket)
rm -rf "$TMP"
echo "$OUT/Bracket-v$VER.zip"
