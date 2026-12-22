#!/bin/sh
# Tabby Plus: installs the locally packaged, unsigned macOS build for personal use.
# Copies dist/mac-*/Tabby Plus.app to /Applications, signs it, and removes the build copy:
# macOS lists every .app bundle it finds (Launchpad, Spotlight, "Open With"), so a copy left in
# dist/ shows up as a second "Tabby Plus".
set -eu
cd "$(dirname "$0")/.."
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
TARGET="/Applications/Tabby Plus.app"

SOURCE=$(ls -d dist/mac*/"Tabby Plus.app" 2>/dev/null | head -1)
if [ -z "$SOURCE" ]; then
    echo "No packaged app in dist/. Run: node scripts/prepackage-plugins.mjs && CSC_IDENTITY_AUTO_DISCOVERY=false node scripts/build-macos.mjs" >&2
    exit 1
fi
if pgrep -f "$TARGET/Contents/MacOS/Tabby Plus" >/dev/null; then
    echo "Tabby Plus is running. Quit it first (Cmd+Q)." >&2
    exit 1
fi

# macOS ties privacy permissions (Desktop, Documents, ...) to the signature. An ad hoc one is different
# for every build, so macOS asks again after each install. A certificate keeps the answer: the one
# named in TABBY_SIGN_IDENTITY, else the first "Apple Development" one. TABBY_SIGN_IDENTITY=- is ad hoc.
IDENTITY=${TABBY_SIGN_IDENTITY:-$(security find-identity -v -p codesigning | awk '/"Apple Development: /{print $2; exit}')}
IDENTITY=${IDENTITY:--}

rm -rf "$TARGET"
# ditto without resource forks: codesign refuses bundles copied out of an iCloud-synced folder otherwise
ditto --norsrc --noextattr "$SOURCE" "$TARGET"
codesign --force --deep -s "$IDENTITY" "$TARGET"
codesign -v "$TARGET"
if [ "$IDENTITY" = - ]; then
    echo "Signed ad hoc: macOS will ask for folder access again after every install."
fi

for copy in dist/mac*/*.app; do
    [ -e "$copy" ] || continue
    "$LSREGISTER" -u "$PWD/$copy" >/dev/null 2>&1 || true
    rm -rf "$copy"
done
"$LSREGISTER" -f "$TARGET"
echo "Installed $TARGET"
