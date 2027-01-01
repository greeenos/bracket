#!/bin/sh
# Builds the Windows app, on Windows (Git Bash, Python 3.13, Inno Setup 6): dist/win/Bracket-Setup.exe.
# First: pip install -r win/requirements.txt
set -e
cd "$(dirname "$0")/.."
OUT=dist/win
DLL=lighter-signer-windows-amd64.dll
VER="$(python -c "import json;print(json.load(open('extension/manifest.json'))['version'])")"
sh web/build.sh
rm -rf "$OUT" && mkdir -p "$OUT/sdk"
cp -R dist/web/www "$OUT/www"
find "$OUT/www" -name '*.gz' -delete  # made before the changes below, and nothing here crosses a network
sed -i '1i globalThis.bracketPC = true;' "$OUT/www/host.js"
sed -i 's/⇧⌘/Ctrl+Shift+/g; s/⌘/Ctrl+/g; s/⇧⌥/Alt+Shift+/g; s/⌥⇧/Alt+Shift+/g; s/⌥/Alt+/g' "$OUT/www/app.js" "$OUT/www/app.html"
# Lighter's own signer library, from the same SDK version as the Mac and the phone app.
pip download -q --no-deps --only-binary :all: -d "$OUT/sdk" lighter-sdk==1.3.2
python -c "import glob,zipfile; open('$OUT/$DLL','wb').write(zipfile.ZipFile(glob.glob('$OUT/sdk/*.whl')[0]).read('lighter/signers/$DLL'))"
echo "c1c04ae3559c2c809792c310e0324359f76bb8601b566018d4cb4c05e356504e  $OUT/$DLL" | sha256sum -c
python -c "from PIL import Image; Image.open('extension/icons/128.png').save('$OUT/Bracket.ico', sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128)])"
ROOT="$(pwd -W)"
python -m PyInstaller --noconfirm --clean --windowed --name Bracket --icon "$ROOT/$OUT/Bracket.ico" --paths web --collect-all winrt \
  --add-data "$ROOT/$OUT/www;www" --add-data "$ROOT/mac/vendor/LICENSE-lighter-python;." --add-binary "$ROOT/$OUT/$DLL;." \
  --distpath "$OUT" --workpath "$OUT/work" --specpath "$OUT" win/bracket.py
MSYS_NO_PATHCONV=1 "/c/Program Files (x86)/Inno Setup 6/ISCC.exe" /Q "/DBracketVersion=$VER" win/Bracket.iss
echo "$OUT/Bracket-Setup.exe"
