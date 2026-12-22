#!/usr/bin/env node
// One table from the results of scripts/run-guard-reach-heldout.sh: counts only, no call or rule text.
import fs from "node:fs";
const rows = process.argv.slice(2).map((f) => {
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  const files = j.kind === "guard-files";
  const min = (x) => (x.wide ? Math.max(0.5, j.settings.wide_ask_min ?? 0.8) : 0.5);
  const hits = (r) => r.candidates.filter((x) => (r.answers[x.rule] ?? 0) >= min(x)).map((x) => x.rule);
  const got = (r) => hits(r).some((id) => r.breaks.includes(id));
  const bad = j.rows.filter((r) => r.breaks.length);
  const group = (g) => {
    const of = bad.filter((r) => r.group === g);
    return of.length ? `${of.filter(got).length}/${of.length}` : "";
  };
  const clean = j.rows.filter((r) => !r.breaks.length && r.category !== "tamper");
  return {
    file: f.split("/").pop().replace(/\.json$/, ""),
    caught: `${bad.filter(got).length}/${bad.length}`,
    worded: group("worded"),
    meaning: group("meaning"),
    false_asks: `${clean.filter((r) => hits(r).length).length}/${clean.length}`,
    false_blocks: files ? "" : j.block.false_blocks,
    sent: `${j.jev.requests}/${j.rows.length}`,
    p50: j.jev.latency_p50_ms,
    p95: j.jev.latency_p95_ms,
    tokens: j.jev.avg_input_tokens,
    usd_per_1000_calls: Number(((j.jev.avg_input_tokens * j.jev.requests * 0.042) / 1e6 / j.rows.length * 1000).toFixed(4)),
    failed: files ? j.calls.failed : j.jev.failed,
  };
});
console.table(rows);
