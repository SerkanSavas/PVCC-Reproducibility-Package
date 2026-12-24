#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mode="${1:-all}"
case "$mode" in pilot|full|all) ;; *) echo "Usage: bash scripts/run_benchmark.sh [pilot|full|all]"; exit 2;; esac
bash "$ROOT/scripts/01_deploy.sh"
cd "$ROOT/client"
npm ci --ignore-scripts --no-audit --no-fund
if [ "$mode" = pilot ] || [ "$mode" = all ]; then
  node main.js pilot
  python3 "$ROOT/scripts/analyze.py" "$ROOT/runtime/pilot"
fi
if [ "$mode" = full ] || [ "$mode" = all ]; then
  # A full run is only meaningful after successful pilot.
  test -f "$ROOT/runtime/pilot/complete.json" || { echo 'Pilot must pass before full experiment.'; exit 1; }
  node main.js full
  python3 "$ROOT/scripts/analyze.py" "$ROOT/runtime/full"
fi
echo "BENCHMARK_STAGE_OK"
