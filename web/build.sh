#!/bin/sh
# Puts the web app together in dist/web: the terminal's own pages (extension/), the Mac app's page scripts (shim.js,
# engine.js) and web/host.js in place of the native side, plus the server. Deploy: see README.md.
set -e
cd "$(dirname "$0")/.."
OUT=dist/web
rm -rf "$OUT" && mkdir -p "$OUT/www"
cp -R extension/. "$OUT/www/"
rm -f "$OUT/www/manifest.json"  # the extension's own manifest
cp web/icon-512.png "$OUT/www/icons/512.png"  # the home screen icon (square: iOS rounds it itself)
cp mac/shim.js mac/engine.js web/host.js web/app.webmanifest "$OUT/www/"
HEAD='<link rel="manifest" href="app.webmanifest"><meta name="theme-color" content="#0f0f0f"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black"><link rel="apple-touch-icon" href="icons/512.png">'
for page in app.html options.html; do
  HEAD="$HEAD" perl -0pi -e 's{<meta name="viewport"[^>]*>}{<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no">$ENV{HEAD}}; s{<script src=}{<script src="host.js"></script><script src="shim.js"></script><script src="engine.js"></script>\n<script src=}' "$OUT/www/$page"
  grep -q 'src="host.js"' "$OUT/www/$page"
done
find "$OUT/www" -type f \( -name '*.js' -o -name '*.html' -o -name '*.svg' \) -exec gzip -9kn {} +  # aiohttp sends the .gz to browsers that take it: a third of the size
cp web/serve.py web/test_serve.py web/Dockerfile web/compose.yml "$OUT/"
echo "$OUT"
