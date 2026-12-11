#!/usr/bin/env bash
# The gate. What AGENTS.md, README.md and CONTRIBUTING.md tell you to run before pushing, and what
# CI's `node` job runs -- the same file, so the documented gate and the green check cannot be two
# things with one name (gsim-core#170, rule 6; gs-ui-probe#47).
#
# It needs `pnpm install --frozen-lockfile` first. Every runner it reaches names its scope through
# package.json's scripts (rule 5); `check-gate-scope.sh` rejects the unscoped forms.
#
# What does not run here, and why -- each runs in CI as its own job:
#   - the browser suite, `pnpm test:browser` (`browser` in ci.yml): it needs a ~200 MB Chromium
#     (`pnpm exec playwright install chromium`, once). Run it before pushing too;
#   - check-skill-copies.sh (`shared-files-match-gsim-core`): it fetches gsim-core's files over
#     the network;
#   - the Conventional Commits check (`commit-lint`): it reads a pull request's commits.
set -euo pipefail

cd "$(dirname "$0")/.."

step() { printf '\n== %s\n' "$*"; }

step "typecheck"
pnpm typecheck

step "unit tests"
pnpm test

# Rebuilds dist/ and fails if the result differs from what is committed: consumers install from
# git, so the committed build is what they load.
step "dist/ matches src/"
pnpm check-dist

step "package.json's version and README's install pin agree"
pnpm check-release

# README's Actions, Options and exports tables are written by this generator from src/index.ts
# and its TSDoc; --check fails, printing the difference, when README.md is behind the code.
step "README's API tables are src/index.ts and its TSDoc"
node scripts/gen-api-reference.mjs --check

step "repository checks"
./scripts/check-licences.sh
./scripts/check-anchored-statements.sh
./scripts/check-advertised-gates-tracked.sh
./scripts/check-gate-scope.sh
./scripts/check-documented-gate-is-ci.sh

printf '\nAll gates passed.\n'
