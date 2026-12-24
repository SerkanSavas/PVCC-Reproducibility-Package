#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
exec > >(tee -a "$WORK/01_channels.log") 2>&1
echo "=== PVCC CHANNEL SETUP $(date -u) ==="
assert_version
python3 "$ROOT/scripts/gen_config.py" "$NET" "$WORK/config"
for pair in pvccmembership:PVCCMembership pvccconstitution:PVCCConstitution pvccvoting:PVCCVoting; do
  ch="${pair%:*}"; profile="${pair#*:}"
  block="$WORK/$ch.block"
  if ! osn list --channelID "$ch" 2>/dev/null | grep -q 'Status: 200'; then
    configtxgen -configPath "$WORK/config" -profile "$profile" -channelID "$ch" -outputBlock "$block"
    osn join --channelID "$ch" --config-block "$block"
  else
    echo "Orderer already has $ch; checking actual config below."
  fi
  for n in $(members "$ch"); do
    setorg "$n"
    if peer channel list 2>&1 | grep -qx "$ch"; then
      echo "Org$n already joined $ch"
    else
      # Fetch the orderer's actual genesis even after interrupted run.
      retry peer channel fetch 0 "$block" -c "$ch" "${ordererflags[@]}"
      retry peer channel join -b "$block"
    fi
  done
  # Check actual committed config; never rely only on requested topology.
  setorg $(echo "$(members "$ch")" | cut -d' ' -f1)
  retry peer channel fetch config "$WORK/$ch.config.block" -c "$ch" "${ordererflags[@]}"
  configtxlator proto_decode --input "$WORK/$ch.config.block" --type common.Block --output "$WORK/$ch.config.json"
  actual=$(jq -r '.data.data[0].payload.data.config.channel_group.groups.Application.groups | keys | join(" ")' "$WORK/$ch.config.json")
  expected=$(for n in $(members "$ch"); do printf 'Org%sMSP\n' "$n"; done | paste -sd ' ' -)
  test "$actual" = "$expected" || { echo "FATAL $ch: expected [$expected], got [$actual]"; exit 1; }
  echo "MEMBERSHIP VERIFIED: $ch -> $actual"
done
echo "=== PEER CHANNEL INVENTORY ==="
for n in 1 2 3; do setorg "$n"; echo "Org$n"; peer channel list; done
osn list
echo "CHANNEL_SETUP_OK"
