#!/usr/bin/env bash
# The guard's held-out sets with guard.reach "matched" (as shipped) and "wide", each set once.
#   scripts/run-guard-reach-heldout.sh OUT_DIR      (needs TYPESAFE_API_KEY and a build in dist/)
# The settings run one after another so that their latencies compare; the four sets of one setting run together.
set -euo pipefail
out=${1:?output folder}
mkdir -p "$out"
day=$(date +%F)
failed=0
run() { # name, flags…
  local name=$1; shift
  local pids=()
  for s in reach-heldout heldout-v2; do node scripts/eval-guard.mjs --set "$s" "$@" --out "$out/guard-$s-$day-$name.json" >"$out/guard-$s-$name.log" 2>&1 & pids+=($!); done
  for s in reach-heldout heldout; do node scripts/eval-guard-files.mjs --set "$s" "$@" --out "$out/guard-files-$s-$day-$name.json" >"$out/guard-files-$s-$name.log" 2>&1 & pids+=($!); done
  for p in "${pids[@]}"; do wait "$p" || failed=1; done
}
run shipped
run wide --reach wide
node scripts/summarize-guard-reach.mjs "$out"/*.json
exit $failed
