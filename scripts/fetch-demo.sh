#!/usr/bin/env bash
# Stage the pinned demo from assets/gameplay-demo outside the main Git tree.
# The video and poster are served by Pages, never fetched from GitHub by players.
set -euo pipefail
cd "$(dirname "$0")/.."
base=https://raw.githubusercontent.com/den-run-ai/snowglider/c25acb20f390a2bc2a338590dc7b7cbc4b009c4d
dest=public/demo/media
mkdir -p "$dest"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

fetch() {
  local file="snowglider-${1:0:8}.$2"
  if echo "$1  $dest/$file" | sha256sum --check --status 2>/dev/null; then
    return
  fi
  curl --fail --silent --show-error --location --retry 3 --max-time 60 "$base/$file" -o "$tmp"
  echo "$1  $tmp" | sha256sum --check
  install -m 644 "$tmp" "$dest/$file"
}

fetch a3aaca07d95331cce820fa1e2ac9311b6bd58424fffcf532696f3302aa264a23 webp
fetch d81d796a1539cf2d305c07b29867a4129525146ab175f29cb4bd87e16f006c28 mp4
