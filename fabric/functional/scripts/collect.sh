#!/usr/bin/env bash
# Collect ONLY allowlisted evidence; never zip identities, keys, TLS material or entire runtime.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$ROOT/runtime"
OUT="$ROOT/PVCC_Fabric_Functional_Results.zip"
cd "$WORK"
mkdir -p evidence
for pat in '01_channels.log' '02_deploy.log' '03_functional.log' 'transactions.ndjson' 'functional_*.json' '*committed.json' '*readiness.json' '*approved.json' 'package_id.txt' 'package.sha256' 'client-package-lock.json' 'config/configtx.yaml' 'chaincode-src/package-lock.json'; do
  # shell glob expansion is intentional; patterns are static, no supplied paths.
  for x in $pat; do
    if [ -f "$x" ]; then
      # Channel configuration (contains public certs only) is not needed in ZIP;
      # retain proof of exact memberships and lifecycle approvals in logs.
      cp "$x" "evidence/$(basename "$x")"
    fi
  done
done
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}' > evidence/docker_ps.txt
docker stats --no-stream > evidence/docker_stats.txt
df -h /System/Volumes/Data > evidence/disk.txt
docker info --format 'Arch={{.Architecture}} CPUs={{.NCPU}} MemBytes={{.MemTotal}}' > evidence/docker_resources.txt
# Include full package lock, disambiguate client and chaincode.
if [ -f "$WORK/chaincode-src/package-lock.json" ]; then cp "$WORK/chaincode-src/package-lock.json" evidence/chaincode-package-lock.json; fi
rm -f "$OUT"
(cd "$WORK/evidence" && zip -q "$OUT" ./*)
echo "$OUT"
