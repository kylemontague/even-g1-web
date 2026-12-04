#!/usr/bin/env sh
#
# Rebuilds the vendored liblc3 wasm module (src/lc3/lc3.wasm) and the embedded
# base64 copy (src/lc3/lc3WasmBase64.ts) from a pinned google/liblc3 source tree.
#
# Requirements:
#   - clang with the wasm32-unknown-unknown target (verified with
#     wasi-sdk 25.0 / clang 19.1.5: https://github.com/WebAssembly/wasi-sdk)
#   - $LIBLC3_SRC pointing at a google/liblc3 checkout (verified at v1.1.1)
#
# Usage: LIBLC3_SRC=/path/to/liblc3 ./scripts/build-lc3-wasm.sh
#
set -eu

SRC_DIR="${LIBLC3_SRC:?Set LIBLC3_SRC to a google/liblc3 checkout}"
OUT_DIR="$(cd "$(dirname "$0")/.." && pwd)/src/lc3"
BUILD_DIR="$(mktemp -d)"

CC="${CC:-clang}"
CFLAGS="-Oz -std=c11 -ffast-math -I$SRC_DIR/include -I$SRC_DIR/wasm -I$SRC_DIR/src -mbulk-memory"

for f in attdet bits bwdet energy lc3 ltpf mdct plc sns spec tables tns; do
  "$CC" --target=wasm32 $CFLAGS -c "$SRC_DIR/src/$f.c" -o "$BUILD_DIR/$f.o"
done

# Freestanding module: no imports, no entry point, all public lc3_* symbols
# exported. __heap_base / __stack_pointer are exported so the JS side can
# manage linear memory without a libc allocator.
"$CC" --target=wasm32 -Oz -nostdlib \
  -Wl,--no-entry \
  -Wl,--export-dynamic \
  -Wl,--export=__heap_base,--export=__stack_pointer \
  -Wl,--gc-sections \
  -Wl,--strip-all \
  "$BUILD_DIR"/*.o -o "$OUT_DIR/lc3.wasm"

base64 -w0 "$OUT_DIR/lc3.wasm" > "$BUILD_DIR/lc3.b64"

{
  cat <<'HEADER'
/**
 * Vendored liblc3 (https://github.com/google/liblc3, Apache-2.0) compiled to a
 * freestanding wasm32 module (clang -Oz, decoder + encoder exported).
 * GENERATED FILE - regenerate with scripts/build-lc3-wasm.sh. Do not edit.
 */

export const LC3_WASM_BASE64 =
HEADER
  sed 's/.*/  "&" +/' "$BUILD_DIR/lc3.b64" | sed '$ s/ +$//'
  printf ';\n'
} > "$OUT_DIR/lc3WasmBase64.ts"

echo "Wrote $OUT_DIR/lc3.wasm ($(wc -c < "$OUT_DIR/lc3.wasm") bytes)"
echo "Wrote $OUT_DIR/lc3WasmBase64.ts"
