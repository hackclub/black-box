#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."

node scripts/vendor-toolchain.mjs
node scripts/build-os-objects.mjs
node scripts/vendor-toolchain.mjs --manifest-only
