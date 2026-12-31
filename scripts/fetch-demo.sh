#!/usr/bin/env bash
# Stage the pinned demos from assets/new-year-2027 outside the main Git tree.
# The videos and posters are served by Pages, never fetched from GitHub by players.
set -euo pipefail
cd "$(dirname "$0")/.."
base=https://raw.githubusercontent.com/den-run-ai/snowglider/37fdfcfad63cc26df7373a7d0fa06f8f78afccf5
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

fetch beb34a089f4e3255ab53ff8c503686b94945569684778ba18fbaad04c7e53dbe webp
fetch a4d0cbb7b34917abaf74fc4783ce51d0efde5a3ab0dc5458b1dea8a22ff6253f mp4
fetch d9739bb7e797bfb97917e73ecacc909d508adfbaceab39d3124dbca7cd6f69cd webp
fetch 4c59aa69fc43aab01cb0a4ec1180424b5c3d607833f5daaf86a7830f0d0ed163 mp4
