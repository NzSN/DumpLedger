#!/bin/bash
# Run TLC on the LRU retention model.
#
# Usage:
#   ./run-tlc.sh                      # default: LRURetention.cfg (enforce/enforce)
#   ./run-tlc.sh LRURetention-off.cfg
#   ./run-tlc.sh --all                # all five mode configurations
#
# Environment:
#   WORKERS  number of TLC worker threads (default: nproc)
#   MEM      JVM heap (default: 3G)
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
JAR="${DIR}/tla2tools.jar"
WORKERS="${WORKERS:-$(nproc)}"
MEM="${MEM:-3G}"
cd "$DIR"

run_one() {
  local cfg="$1"
  echo "===== TLC  ${cfg}  ====="
  java -Xmx"${MEM}" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
    -config "$cfg" \
    -workers "$WORKERS" \
    -checkpoint 0 \
    -cleanup \
    LRURetention.tla
}

if [ "${1:-}" = "--all" ]; then
  for cfg in LRURetention.cfg \
             LRURetention-preview.cfg \
             LRURetention-off.cfg \
             LRURetention-mixed.cfg \
             LRURetention-preview-enforce.cfg; do
    run_one "$cfg"
  done
else
  run_one "${1:-LRURetention.cfg}"
fi
