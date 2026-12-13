#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."

node -e '
const fs = require("node:fs");
const o = JSON.parse(fs.readFileSync("editor/toolchain/objects.json", "utf8"));
for (const [name, b64] of Object.entries(o)) fs.writeFileSync(`editor/toolchain/${name}`, Buffer.from(b64, "base64"));
'

docker run --rm -v "$PWD":/app -w /app "${EMSDK_IMAGE:-emscripten/emsdk:latest}" sh -c '
set -e
emcc -c scripts/glue-superset.c -I blackbox-os-base -O2 -o /tmp/glue.o -Wno-everything
emcc editor/toolchain/api_impl.o editor/toolchain/executor.o \
     editor/toolchain/plat_hal.o editor/toolchain/plat_main.o \
     editor/toolchain/stub_main.o editor/toolchain/stub_user.o /tmp/glue.o \
     --js-library blackbox-os-wasm/jslib.js -O2 \
     -sWASM=1 -sMODULARIZE=1 -sEXPORT_ES6=1 \
     -sEXPORTED_RUNTIME_METHODS=HEAP8,UTF8ToString \
     -sEXPORTED_FUNCTIONS="[\"_plat_init\",\"_plat_tick\",\"_malloc\",\"_free\"]" \
     -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16777216 -sSTACK_SIZE=65536 \
     -o editor/toolchain/user.js
'

rm -f editor/toolchain/*.o
