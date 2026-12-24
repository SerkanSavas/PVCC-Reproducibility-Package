#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
exec > >(tee -a "$WORK/01_deploy.log") 2>&1
CC_NAME=pvccbench
CC_VERSION=1.0
CC_SEQUENCE=1
LABEL=pvccbench_1.0
PKG="$WORK/pvccbench_1.0.tar.gz"
echo "=== PVCC CHAINCODE DEPLOY $(date -u) ==="
# Package a clean directory; generated npm files and private data stay OUTSIDE.
STAGE="$WORK/chaincode-src"
mkdir -p "$STAGE"
for f in package.json package-lock.json index.js core.js; do cp "$ROOT/chaincode/$f" "$STAGE/$f"; done
digest=$(cat "$STAGE/package.json" "$STAGE/package-lock.json" "$STAGE/index.js" "$STAGE/core.js" | shasum -a 256 | awk '{print $1}')
if [ -e "$PKG" ]; then
  test "$(cat "$WORK/package.sha256")" = "$digest" || { echo "Existing package source differs; cannot silently change committed sequence." >&2; exit 1; }
else
  peer lifecycle chaincode package "$PKG" --path "$STAGE" --lang node --label "$LABEL"
  printf '%s\n' "$digest" > "$WORK/package.sha256"
fi
PACKAGE_ID=$(peer lifecycle chaincode calculatepackageid "$PKG")
echo "Package ID: $PACKAGE_ID"
printf '%s\n' "$PACKAGE_ID" > "$WORK/package_id.txt"
for n in 1 2 3; do
  setorg "$n"
  if peer lifecycle chaincode queryinstalled --output json | jq -e --arg id "$PACKAGE_ID" '.installed_chaincodes[]? | select(.package_id==$id)' >/dev/null; then
    echo "Org$n already installed"
  else
    peer lifecycle chaincode install "$PKG"
  fi
done
for ch in pvccmembership pvccconstitution pvccvoting; do
  orgs=$(members "$ch")
  policy="AND("
  peerflags=()
  for n in $orgs; do
    policy="${policy}'Org${n}MSP.peer',"
    peerflags+=( --peerAddresses "localhost:$(port "$n")" --tlsRootCertFiles "$(tlscert "$n")" )
  done
  policy="${policy%,})"
  common=(--channelID "$ch" --name "$CC_NAME" --version "$CC_VERSION" --sequence "$CC_SEQUENCE" --signature-policy "$policy")
  setorg $(echo "$orgs" | cut -d' ' -f1)
  if peer lifecycle chaincode querycommitted -C "$ch" -n "$CC_NAME" --output json > "$WORK/$ch.committed.json" 2>/dev/null; then
    jq -e --arg v "$CC_VERSION" --argjson seq "$CC_SEQUENCE" '.version==$v and .sequence==$seq' "$WORK/$ch.committed.json" >/dev/null || { echo "Wrong existing chaincode version"; exit 1; }
    for n in $orgs; do
      setorg "$n"
      peer lifecycle chaincode queryapproved -C "$ch" -n "$CC_NAME" --sequence "$CC_SEQUENCE" --output json > "$WORK/$ch.org$n.approved.json"
      jq -e --arg id "$PACKAGE_ID" '.. | objects | select(.package_id?==$id or .packageId?==$id)' "$WORK/$ch.org$n.approved.json" >/dev/null || { echo "Org$n committed approval package mismatch"; exit 1; }
    done
    echo "$ch already committed; package verified"
  else
    for n in $orgs; do
      setorg "$n"
      peer lifecycle chaincode approveformyorg "${ordererflags[@]}" "${common[@]}" --package-id "$PACKAGE_ID" --waitForEvent --waitForEventTimeout 60s
    done
    peer lifecycle chaincode checkcommitreadiness "${common[@]}" --output json > "$WORK/$ch.readiness.json"
    for n in $orgs; do jq -e --arg msp "Org${n}MSP" '.approvals[$msp]==true' "$WORK/$ch.readiness.json" >/dev/null; done
    peer lifecycle chaincode commit "${ordererflags[@]}" "${common[@]}" "${peerflags[@]}" --waitForEvent --waitForEventTimeout 60s
    peer lifecycle chaincode querycommitted -C "$ch" -n "$CC_NAME" --output json | tee "$WORK/$ch.committed.json"
  fi
  echo "CHAINCODE VERIFIED: $ch policy=$policy"
done
echo "CHAINCODE_DEPLOY_OK"
