#!/usr/bin/env bash
# Usage: bash formal/run_tlc.sh /absolute/path/to/tla2tools.jar
set -u
jar="$(realpath "${1:?Supply tla2tools.jar}")"
cd "$(dirname "$0")"
mkdir -p ../results/tlc
for cfg in *_*.cfg; do
 name="${cfg%.cfg}"
 java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -cleanup -workers 2 -config "$cfg" PVCC.tla > "../results/tlc/${name}.log" 2>&1
 echo "$name exit=$?"
done
