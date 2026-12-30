#!/bin/sh
# Run from any directory on macOS with the WebKit 15.4+ SDK and node.
set -eu
cd "$(dirname "$0")/../.."
scratch="$(mktemp -d "${TMPDIR:-/tmp}/radar-webkit-test.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
clang -fobjc-arc -fmodules -framework AppKit -framework WebKit tests/webkit/verify.m \
  -Wl,-sectcreate,__TEXT,__info_plist,tests/webkit/Info.plist -o "$scratch/verify"
if [ "$#" -ge 1 ]; then
  bundle="$1"
else
  bundle="$scratch/webkit"
  node tools/build.mjs safari "$bundle"
fi
for width in 320 375 768 1280; do
  "$scratch/verify" "$bundle" tests/webkit/scenarios.js "$scratch/dashboard-$width.png" "$width"
done
"$scratch/verify" "$bundle" tests/webkit/scenarios.js "$scratch/popup.png" 390 ui/popup.html
