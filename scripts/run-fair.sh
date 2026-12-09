#!/bin/sh
# Fair Gemini-vs-Jev runs: 2 sets x 2 wordings x 2 models x 3 runs, paced for Gemini's free key. Measurement only.
set -u
mkdir -p results/fair
for run in 1 2 3; do
  for wording in shipped plain; do
    for provider in jev gemini; do
      node scripts/bench-gemini-vs-jev.mjs --provider $provider --wording $wording --out results/fair/heldout-v2-$provider-$wording-run$run.json
      [ $provider = gemini ] && sleep 75
      node scripts/fair-guard-files.mjs --provider $provider --wording $wording --out results/fair/files-heldout-$provider-$wording-run$run.json > results/fair/files-heldout-$provider-$wording-run$run.log 2>&1
      tail -c 2000 results/fair/files-heldout-$provider-$wording-run$run.log | grep -E '"violations"|"false_asks"|"failed"|"rate_limited"|"p50_ms"' | tr -s ' ' | tr '\n' ' '; echo " <- files $provider $wording run$run"
      [ $provider = gemini ] && sleep 75
    done
  done
done
node scripts/summarize-fair.mjs
