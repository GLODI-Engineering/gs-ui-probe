#!/usr/bin/env bash
#
# The package is consumed from git by tag, so the tag, package.json's version and
# README's install lines must name the same release. v0.4.2 and v0.4.3 shipped a
# manifest saying 0.4.1 while README pinned v0.4.0 (#34). This fails unless every
# README pin is `v` + package.json's version.
#
set -euo pipefail

cd "$(dirname "$0")/.."

version=$(node -p 'require("./package.json").version')
pins=$(grep -o 'gs-ui-probe#v[0-9][^[:space:]`]*' README.md | sed 's/.*#//' || true)

if [ -z "$pins" ]; then
  echo "error: README.md has no gs-ui-probe#vX.Y.Z install line." >&2
  exit 1
fi

status=0
for pin in $pins; do
  if [ "$pin" != "v$version" ]; then
    echo "error: README.md pins $pin, but package.json says $version (expected v$version)." >&2
    status=1
  fi
done
[ $status -eq 0 ] && echo "README pins v$version, matching package.json."
exit $status
