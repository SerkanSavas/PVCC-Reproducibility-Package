#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$ROOT/runtime"
OUT="$ROOT/PVCC_Fabric_Benchmark_Results.zip"
cd "$WORK";mkdir -p evidence
for name in 01_deploy.log package_id.txt package.sha256 pvccmembership.committed.json pvccconstitution.committed.json pvccvoting.committed.json pvccmembership.readiness.json pvccconstitution.readiness.json pvccvoting.readiness.json; do
 if [ -f "$name" ]; then cp "$name" evidence/; fi
done
cp "$ROOT/chaincode/package-lock.json" evidence/chaincode-package-lock.json
cp "$ROOT/client/package-lock.json" evidence/client-package-lock.json
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}' > evidence/docker_ps.txt
docker info --format 'Arch={{.Architecture}} CPUs={{.NCPU}} MemBytes={{.MemTotal}}' > evidence/docker_resources.txt
df -h /System/Volumes/Data > evidence/disk.txt
rm -f "$OUT"
include=(evidence)
for d in pilot full; do if [ -d "$d" ]; then include+=("$d"); fi; done
# Explicit whitelist: never include private-attestors, TLS keys or sample identities.
zip -qr "$OUT" "${include[@]}"
echo "$OUT"
