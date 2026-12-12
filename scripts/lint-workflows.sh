#!/usr/bin/env bash
# Reuse the verified release archive across CI runs. Extract only the binary
# into a fresh directory, never execute anything from a failed download.
set -euo pipefail
version=1.7.12
sha256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
archive="actionlint_${version}_linux_amd64.tar.gz"
cache="$HOME/.cache/actionlint"
mkdir -p "$cache"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if ! echo "$sha256  $cache/$archive" | sha256sum --check --status 2>/dev/null; then
  curl --fail --silent --show-error --location --retry 3 --max-time 60 \
    "https://github.com/rhysd/actionlint/releases/download/v$version/$archive" -o "$work/$archive"
  echo "$sha256  $work/$archive" | sha256sum --check
  mv "$work/$archive" "$cache/$archive"
fi
tar -xzf "$cache/$archive" -C "$work" actionlint
"$work/actionlint"
