#!/bin/sh
# Builds the Mac app: dist/Bracket.app and dist/Bracket.dmg (open it, drag Bracket to Applications).
# The app is mac/Bracket.swift around a copy of extension/, signed for this Mac only (ad hoc): after a rebuild macOS asks
# once for your password before the new build may read Bracket's Keychain items.
set -e
cd "$(dirname "$0")/.."
VER="$(node -p "require('./extension/manifest.json').version")"
APP=dist/Bracket.app
rm -rf "$APP" dist/Bracket.dmg
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
# Lighter's signer library (mac/vendor, from lighter-python) is linked in and travels inside the app.
LIB=lighter-signer-darwin-arm64.dylib
mkdir -p "$APP/Contents/Frameworks"
cp "mac/vendor/$LIB" "$APP/Contents/Frameworks/"
install_name_tool -id "@rpath/$LIB" "$APP/Contents/Frameworks/$LIB" 2>/dev/null
swiftc -O -swift-version 5 -import-objc-header mac/signer.h -o "$APP/Contents/MacOS/Bracket" mac/Bracket.swift \
  "$APP/Contents/Frameworks/$LIB" -Xlinker -rpath -Xlinker @executable_path/../Frameworks
cp -R extension "$APP/Contents/Resources/extension"
find "$APP" -name .DS_Store -delete
cp mac/shim.js mac/engine.js mac/Bracket.icns mac/Bracket-night.png "$APP/Contents/Resources/"
cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Bracket</string>
  <key>CFBundleIdentifier</key><string>local.bracket.terminal</string>
  <key>CFBundleExecutable</key><string>Bracket</string>
  <key>CFBundleIconFile</key><string>Bracket</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VER</string>
  <key>CFBundleVersion</key><string>$VER</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.finance</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
EOF
codesign --force --sign - "$APP/Contents/Frameworks/$LIB" >/dev/null 2>&1
codesign --force --sign - "$APP" >/dev/null 2>&1
TMP="$(mktemp -d)"
cp -R "$APP" "$TMP/"; ln -s /Applications "$TMP/Applications"
hdiutil create -quiet -volname Bracket -srcfolder "$TMP" -ov -format UDZO dist/Bracket.dmg
rm -rf "$TMP"
echo "$PWD/dist/Bracket.dmg"
