#!/usr/bin/env bash
# The gate the documents name is the gate CI runs (gsim-core#170, rule 6; gs-ui-probe#47).
#
# CONTRIBUTING.md, AGENTS.md and README.md each spelled the gate as their own list of pnpm
# commands, with three different test counts between them, and AGENTS.md said "CI runs exactly
# these" over a list that was not what CI ran. So there is one gate, scripts/gates.sh, and this
# checks that:
#   - ci.yml runs it;
#   - AGENTS.md, README.md and CONTRIBUTING.md each name it;
#   - none of their code blocks spells a gate command of its own (`pnpm typecheck`, `pnpm test`,
#     `pnpm check-dist`, `pnpm check-release`, or the tools behind them), which is how the
#     variants would come back.
# `pnpm test:browser` is allowed: the browser suite is its own CI job, outside gates.sh, and the
# header of gates.sh says why.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

hint() { printf '  hint: %s\n' "$1"; }
fail=0

if grep -qE '^[[:space:]]*(-[[:space:]]+)?run:[[:space:]]*\./scripts/gates\.sh[[:space:]]*$' .github/workflows/ci.yml; then
  echo "✓ ci.yml runs scripts/gates.sh"
else
  echo "✗ .github/workflows/ci.yml has no step running ./scripts/gates.sh"
  fail=1
fi

for doc in AGENTS.md README.md CONTRIBUTING.md; do
  if grep -q 'scripts/gates.sh' "$doc"; then
    echo "✓ $doc names scripts/gates.sh"
  else
    echo "✗ $doc does not name scripts/gates.sh"
    fail=1
  fi
  while IFS= read -r line; do
    echo "✗ $doc spells a gate command of its own: $line"
    fail=1
  done < <(awk '/^[[:space:]]*```/ { inside = !inside; next }
                inside && /(^|[[:space:]&;])(pnpm[[:space:]]+(typecheck|test|check-dist|check-release)([[:space:]&;]|$)|tsc[[:space:]]+--noEmit|vitest([[:space:]]|$))/ { print }' "$doc")
done

if [ "$fail" -ne 0 ]; then
  hint "change scripts/gates.sh and point the documents at it, rather than listing commands"
  exit 1
fi
