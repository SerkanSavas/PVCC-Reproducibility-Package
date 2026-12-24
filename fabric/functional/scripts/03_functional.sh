#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
exec > >(tee -a "$WORK/03_functional.log") 2>&1
echo "=== REAL FABRIC FUNCTIONAL TESTS $(date -u) ==="
cd "$ROOT/client"
if [ -f package-lock.json ]; then
  npm ci --ignore-scripts --no-audit --no-fund
else
  npm install --ignore-scripts --no-audit --no-fund
fi
# Freeze transitive dependency versions for reproduction. No private keys in reports.
cp package-lock.json "$WORK/client-package-lock.json"
node --version
npm --version
npm run functional
echo "FUNCTIONAL_STAGE_OK"
