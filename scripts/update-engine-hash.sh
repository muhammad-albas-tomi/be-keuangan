#!/usr/bin/env bash
# Format budget-engine.ts lalu tulis ulang ENGINE_SHA256 (D-07).
# Prettier dijalankan lebih dulu agar hash dihitung dari byte final yang juga
# lolos `pnpm format` di pre-commit. Hash dihitung dengan node:crypto supaya
# hasilnya sama di macOS dan Linux (format keluaran `sha256sum`).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE_DIR="$ROOT/src/shared/budget-engine"

cd "$ROOT"
pnpm exec prettier --write --log-level warn "$ENGINE_DIR/budget-engine.ts"

node -e '
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const dir = process.argv[1];
const lines = ["budget-engine.ts", "fixtures.json"].map(
  (file) =>
    createHash("sha256").update(readFileSync(join(dir, file))).digest("hex") +
    "  " +
    file,
);
writeFileSync(join(dir, "ENGINE_SHA256"), lines.join("\n") + "\n");
' "$ENGINE_DIR"

echo "ENGINE_SHA256 diperbarui:"
cat "$ENGINE_DIR/ENGINE_SHA256"
