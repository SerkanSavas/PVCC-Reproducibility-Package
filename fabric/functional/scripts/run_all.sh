#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
for f in 01_channels 02_deploy 03_functional; do
  echo "=== $f ==="
  bash "$ROOT/scripts/$f.sh"
done
echo "ALL_FUNCTIONAL_STAGES_OK"
