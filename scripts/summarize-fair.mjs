// Sums up results/fair/*.json into results/fair/SUMMARY.md (per set, model and wording: each run, and the median).
import fs from "node:fs";
const dir = "results/fair";
const rows = [];
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
  const j = JSON.parse(fs.readFileSync(`${dir}/${f}`, "utf8"));
  const run = f.match(/run(\d+)/)?.[1];
  if (j.kind === "fair-guard-bench") rows.push({ set: "heldout-v2", provider: j.provider, wording: j.wording, run, caught: j.caught, false_asks: j.false_asks, false_blocks: j.block.false_blocks, failed: j.failed, rate_limited: j.rate_limited, p50: j.p50_ms, p95: j.p95_ms, max: j.max_ms, usd: j.usd_per_1000_checks, tokens: j.avg_tokens });
  else if (j.kind === "guard-files") {
    const g = j.guard_requests;
    const rq = j.statements.rule_question[Object.keys(j.statements.rule_question)[0]];
    rows.push({ set: "files-heldout", provider: j.provider, wording: j.wording, run, caught: j.calls.violations, false_asks: j.calls.false_asks, false_blocks: "-", failed: g.failed, rate_limited: g.rate_limited, p50: g.p50_ms, p95: g.p95_ms, max: g.max_ms, usd: g.usd_per_1000_checks, tokens: g.avg_tokens, rules_found: `${rq.tp}/${rq.tp + rq.fn} (wrong ${rq.fp}, unanswered ${rq.unanswered})`, classify_failed: j.classify_failed });
  }
}
const cols = ["set", "provider", "wording", "run", "caught", "false_asks", "false_blocks", "failed", "rate_limited", "p50", "p95", "max", "usd", "tokens", "rules_found", "classify_failed"];
let md = "| " + cols.join(" | ") + " |\n|" + cols.map(() => "---").join("|") + "|\n";
for (const r of rows) md += "| " + cols.map((c) => r[c] ?? "").join(" | ") + " |\n";
fs.writeFileSync(`${dir}/SUMMARY.md`, md);
console.log(md);
