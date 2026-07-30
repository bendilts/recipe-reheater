#!/bin/sh
# Build the Chrome Web Store upload zip: only shipped files, no dev cruft.
set -eu
cd "$(dirname "$0")"

VERSION=$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' manifest.json)
OUT="dist/recipe-reheater-$VERSION.zip"

mkdir -p dist
rm -f "$OUT"
zip -X "$OUT" \
  manifest.json \
  background.js \
  content.js \
  sidepanel.html \
  sidepanel.js \
  print.html \
  js/*.js \
  icons/icon16.png icons/icon48.png icons/icon128.png

echo "\nPacked: $OUT"
unzip -l "$OUT"
