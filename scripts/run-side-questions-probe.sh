#!/usr/bin/env bash
# Records Jev's answers on the four guard dev sets, at the same time, for scripts/fit-side-questions.mjs.
#   scripts/run-side-questions-probe.sh OUT_DIR      (needs TYPESAFE_API_KEY and a build in dist/)
set -euo pipefail
out=${1:?output folder}
mkdir -p "$out"
pids=()
for s in dev git-dev shell-dev; do
  PROBE_OUT="$out/probe-$s.jsonl" node scripts/eval-guard.mjs scripts/side-questions-probe.mjs --set "$s" --out "$out/eval-$s.json" >"$out/$s.log" 2>&1 & pids+=($!)
done
PROBE_OUT="$out/probe-files-dev.jsonl" node scripts/eval-guard-files.mjs scripts/side-questions-probe.mjs --set dev --out "$out/eval-files-dev.json" >"$out/files-dev.log" 2>&1 & pids+=($!)
failed=0
for p in "${pids[@]}"; do wait "$p" || failed=1; done
wc -l "$out"/probe-*.jsonl
exit $failed
