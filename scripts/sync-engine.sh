#!/usr/bin/env bash
# Salin engine batas harian kanonik (D-07) ke fe-keuangan.
# Pemakaian: scripts/sync-engine.sh [FE_DIR]   (default: ../fe-keuangan dari root repo ini)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/src/shared/budget-engine"
FE_DIR="${1:-$ROOT/../fe-keuangan}"
FILES=(budget-engine.ts fixtures.json ENGINE_SHA256)

# Mencocokkan isi ENGINE_SHA256 di direktori $1 dengan hash budget-engine.ts dan fixtures.json.
verify_hash() {
  node -e '
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const dir = process.argv[1];
const expected = ["budget-engine.ts", "fixtures.json"]
  .map(
    (file) =>
      createHash("sha256").update(readFileSync(join(dir, file))).digest("hex") +
      "  " +
      file,
  )
  .join("\n");
const actual = readFileSync(join(dir, "ENGINE_SHA256"), "utf8").trimEnd();
if (actual !== expected) {
  console.error("ENGINE_SHA256 tidak cocok di " + dir);
  process.exit(1);
}
' "$1"
}

if ! verify_hash "$SRC"; then
  echo "Sumber belum konsisten. Jalankan scripts/update-engine-hash.sh dulu." >&2
  exit 1
fi

if [ ! -f "$FE_DIR/package.json" ]; then
  echo "Tidak menemukan $FE_DIR/package.json" >&2
  exit 1
fi
FE_DIR="$(cd "$FE_DIR" && pwd)"
FE_NAME="$(node -p 'require(process.argv[1]).name' "$FE_DIR/package.json")"
if [ "$FE_NAME" != "fe-keuangan" ]; then
  echo "$FE_DIR bukan repo fe-keuangan (name: $FE_NAME)" >&2
  exit 1
fi

DEST="$FE_DIR/src/shared/budget-engine"
mkdir -p "$DEST"
for file in "${FILES[@]}"; do
  cp "$SRC/$file" "$DEST/$file"
done

verify_hash "$DEST"

echo "Engine disalin ke $DEST dan hash terverifikasi."
echo "Jalankan tes paritas FE:"
echo "  (cd \"$FE_DIR\" && pnpm test -- test/shared/budget-engine)"
