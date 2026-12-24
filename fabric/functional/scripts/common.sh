#!/usr/bin/env bash
# Sourced by scripts. Do not export these into the user's login shell.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FABRIC_SAMPLES="${FABRIC_SAMPLES:-$HOME/research/pvcc/fabric-samples}"
NET="$FABRIC_SAMPLES/test-network"
BIN="$FABRIC_SAMPLES/bin"
WORK="$ROOT/runtime"
mkdir -p "$WORK"
export PATH="$BIN:$PATH"
export FABRIC_CFG_PATH="$FABRIC_SAMPLES/config"
ORDERER_DIR="$NET/organizations/ordererOrganizations/example.com/orderers/orderer.example.com"
ORDERER_CA="$ORDERER_DIR/msp/tlscacerts/tlsca.example.com-cert.pem"
ADMIN_CERT="$ORDERER_DIR/tls/server.crt"
ADMIN_KEY="$ORDERER_DIR/tls/server.key"
test -f "$ORDERER_CA" || { echo "Orderer certificate missing. Start original test-network with CA first." >&2; exit 1; }
test -x "$BIN/peer" || { echo "Fabric CLI missing in $BIN" >&2; exit 1; }
# Exact sample endpoints, not invented new ports.
port() { case "$1" in 1) echo 7051;; 2) echo 9051;; 3) echo 11051;; *) return 1;; esac; }
orgdir() { echo "$NET/organizations/peerOrganizations/org$1.example.com"; }
tlscert() { echo "$(orgdir "$1")/peers/peer0.org$1.example.com/tls/ca.crt"; }
setorg() {
  export CORE_PEER_TLS_ENABLED=true
  export CORE_PEER_LOCALMSPID="Org${1}MSP"
  export CORE_PEER_ADDRESS="localhost:$(port "$1")"
  export CORE_PEER_TLS_ROOTCERT_FILE="$(tlscert "$1")"
  export CORE_PEER_MSPCONFIGPATH="$(orgdir "$1")/users/Admin@org$1.example.com/msp"
}
members() { case "$1" in pvccmembership) echo '1 3';; pvccconstitution) echo '2 3';; pvccvoting) echo '1 2 3';; *) return 1;; esac; }
osn() { osnadmin channel "$@" -o localhost:7053 --ca-file "$ORDERER_CA" --client-cert "$ADMIN_CERT" --client-key "$ADMIN_KEY"; }
ordererflags=(-o localhost:7050 --ordererTLSHostnameOverride orderer.example.com --tls --cafile "$ORDERER_CA")
retry() {
  local i=1
  until "$@"; do
    if [ "$i" -ge 5 ]; then echo "Failed after five attempts: $1" >&2; return 1; fi
    i=$((i+1)); sleep 2
  done
}
assert_version() {
  local sample_commit
  sample_commit=$(git -C "$FABRIC_SAMPLES" rev-parse HEAD)
  echo "Fabric samples: $sample_commit"
  test "$sample_commit" = c691cf94a99372e0225927d7927b1bc367018029 || { echo "Unexpected samples revision."; exit 1; }
  peer version
  peer version | grep -q 'Version: v2.5.17' || { echo "Unexpected Fabric peer version."; exit 1; }
  for n in 1 2 3; do
    test -f "$(tlscert "$n")"
    setorg "$n"
    peer channel list
  done
}
