#!/usr/bin/env bash
# Every test-runner invocation names its scope (gsim-core#170, rule 5; gs-ui-probe#47).
#
# All three runners find what to check by a default when nothing is named:
#   - `tsc` with no `-p` walks up from the working directory to the first tsconfig.json;
#   - `vitest run` with no `--dir` collects `**/*.{test,spec}.ts` from the root, and is kept away
#     from the browser specs only by their file names (see playwright.config.ts's header);
#   - `playwright test` with no `--config` looks for a config file by name.
# Each default can change what a green run checked without any gate file changing. So every
# invocation in package.json's scripts, scripts/gates.sh and the workflows names its scope:
# `tsc -p <tsconfig>`, `vitest run --dir <dir>`, `playwright test --config <file>`.
#
# It never passes vacuously: finding no invocation at all is a failure.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

hint() { printf '  hint: %s\n' "$1"; }

# "<where>\t<command>" for every place a runner can be invoked from.
commands() {
  node -e '
    const s = require("./package.json").scripts ?? {};
    for (const [name, cmd] of Object.entries(s)) console.log(`package.json scripts.${name}\t${cmd}`);
  '
  local f
  for f in scripts/gates.sh .github/workflows/*.yml .github/workflows/*.yaml; do
    [ -f "$f" ] || continue
    grep -n -v '^[[:space:]]*#' "$f" | sed -E "s|^([0-9]+):|$f:\1\t|" || true
  done
}

found=0
fail=0
while IFS=$'\t' read -r where cmd; do
  for runner in tsc "vitest run" "playwright test"; do
    printf '%s\n' "$cmd" | grep -qE "(^|[[:space:]/])${runner}([[:space:]]|$)" || continue
    case "$runner" in
      tsc) scope='(-p|--project)[[:space:]]+[^[:space:]-]' ;;
      "vitest run") scope='(--dir|--root)[[:space:]=]+[^[:space:]-]' ;;
      "playwright test") scope='(-c|--config)[[:space:]=]+[^[:space:]-]' ;;
    esac
    found=$((found + 1))
    if printf '%s\n' "$cmd" | grep -qE "$scope"; then
      echo "✓ $where: $runner names its scope"
    else
      echo "✗ $where runs '$runner' without naming its scope: $cmd"
      fail=1
    fi
  done
done < <(commands)

if [ "$found" -eq 0 ]; then
  echo "✗ no tsc, vitest or playwright invocation found in package.json, scripts/gates.sh or the workflows"
  hint "if the gate moved, this script is not reading where it is"
  exit 1
fi
if [ "$fail" -ne 0 ]; then
  hint "name the scope: 'tsc -p tsconfig.json', 'vitest run --dir tests', 'playwright test --config playwright.config.ts'"
  exit 1
fi
