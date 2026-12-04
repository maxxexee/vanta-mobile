#!/bin/sh
# The build Brimble runs, from the repo root.
#
# The marketing site lives in its own repository now. This repo serves the
# wallet, so a deploy from here cannot fall back to the retired landing page:
# there is no landing build and no landing output to publish.
#
# Vite is invoked through node_modules/.bin rather than `pnpm build`: pnpm's
# verify-deps-before-run re-runs an install before any package script and aborts
# on a node_modules tree it did not create, which is how a stale dist/ once
# looked like a successful build here.
set -eu

cd "$(dirname "$0")/.."   # repo root
CI=true pnpm install --frozen-lockfile
node scripts/assert-no-legacy.mjs  # one app entry, no remote assets
./node_modules/.bin/vite build     # the wallet, into dist/

test -f dist/index.html || { echo "app build produced no dist/index.html" >&2; exit 1; }
echo "wallet built into dist/"
