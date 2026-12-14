#!/bin/sh
# Builds the Chromium (Chrome, Helium, Edge, Brave…) flavour of the extension
# into build/chrome/, from the same sources the Safari target ships.
#
# The Safari manifest is the source of truth; only the two keys Chromium
# reads differently are rewritten:
#   - background: Chromium MV3 wants a service worker, not background.scripts
#   - action.default_icon: Chromium cannot use the SVG template icon
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC="$ROOT/Shared (Extension)/Resources"
OUT="$ROOT/build/chrome"

command -v jq >/dev/null || { echo "build-chrome: jq is required" >&2; exit 1; }

mkdir -p "$OUT"
# --delete rather than wiping the folder, so the directory a browser has
# loaded unpacked stays put between builds.
rsync -a --delete --exclude manifest.json --exclude .DS_Store "$SRC/" "$OUT/"

jq '
  .background = { service_worker: "background.js", type: "module" }
  | .action.default_icon = {
      "48": "images/icon-48.png",
      "96": "images/icon-96.png",
      "128": "images/icon-128.png"
    }
' "$SRC/manifest.json" > "$OUT/manifest.json"

echo "Built $OUT"
