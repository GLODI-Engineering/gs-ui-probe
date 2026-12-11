#!/usr/bin/env bash
# The package declares one licence and the packed package ships its text (gsim-core#170, rule 4;
# gs-ui-probe#47).
#
# Consumers install this package from git, and a git dependency is packed by package.json's
# `files` list before it is installed, so what they receive is the packed file list, not the
# repository. Cargo was found never to look above a crate directory, and fourteen of seventeen
# crates shipped with no licence. npm packs a root file named LICENSE whatever `files` says, so
# the way this package loses it is the file being renamed or removed, which nothing else would
# notice. So this checks what must agree: package.json's `license`, the LICENSE text, and the
# packed file list, read from `npm pack --dry-run` (no network, nothing written).
set -euo pipefail

cd "$(dirname "$0")/.."

readonly EXPECTED="AGPL-3.0-or-later"
readonly HEADER="GNU AFFERO GENERAL PUBLIC LICENSE"

fail=0
note() { printf '  %s\n' "$1"; fail=1; }
hint() { printf '  hint: %s\n' "$1"; }

echo "Licences:"

declared=$(node -p 'require("./package.json").license ?? ""')
if [ "$declared" = "$EXPECTED" ]; then
  echo "  ✓ package.json declares $EXPECTED"
else
  note "✗ package.json declares '${declared:-nothing}', expected '$EXPECTED'"
fi

if head -2 LICENSE 2>/dev/null | grep -q "$HEADER"; then
  echo "  ✓ LICENSE is the $HEADER text"
else
  note "✗ LICENSE does not begin with the $HEADER text"
fi

packed=$(npm pack --dry-run --json --ignore-scripts 2>/dev/null | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    const [p] = JSON.parse(s);
    for (const f of p?.files ?? []) console.log(f.path);
  });') || packed=""
if [ -z "$packed" ]; then
  note "✗ npm pack --dry-run listed no file, so the package could not be checked"
elif printf '%s\n' "$packed" | grep -qx 'LICENSE'; then
  echo "  ✓ the packed package carries LICENSE ($(printf '%s\n' "$packed" | wc -l) files)"
else
  note "✗ the packed package carries no LICENSE, so a consumer installing from git receives none"
fi

if [ "$fail" -ne 0 ]; then
  hint "the licence is declared in package.json and shipped by its 'files' list; fix those, never this check"
  exit 1
fi
