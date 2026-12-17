#!/usr/bin/env node
// Measurement only: the guard's published held-out set (eval/guard-heldout-v2.jsonl, 274 calls) through the code the
// PreToolUse hook runs (benchPublished -> evaluateGuard), answered by one model in one question wording.
//
//   pnpm build && node scripts/bench-gemini-vs-jev.mjs --provider jev|gemini --wording shipped|plain --out <file.json>
//
// See scripts/fair-callers.mjs for the two providers and the two wordings. Keys from the environment or ~/.jevmem/env;
// never printed.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { guardStats, loadKeys, makeCaller } from "./fair-callers.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const provider = opt("--provider", "jev");
const wording = opt("--wording", "shipped");
const OUT = opt("--out", `results/fair/heldout-v2-${provider}-${wording}.json`);
loadKeys();
const lib = await import(pathToFileURL(path.resolve("dist/index.js")).href);
const caller = makeCaller({ lib, provider, wording });
const setText = fs.readFileSync(lib.publishedSetPath(), "utf8");
const version = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
const started = new Date().toISOString();
const r = await lib.benchPublished(setText, {
  jev: caller,
  version,
  model: provider === "jev" ? (process.env.TYPESAFE_DEFAULT_MODEL || "jev-latest") : (process.env.GEMINI_DECISION_MODEL || "gemini-decision-1"),
  progress: () => caller.pace(),
});
const s = guardStats(caller.log);
const out = {
  kind: "fair-guard-bench",
  set: lib.PUBLISHED_SET,
  provider,
  wording,
  started,
  finished: new Date().toISOString(),
  budget_ms: lib.DEFAULT_CONFIG.guard.budgetMs,
  calls: r.calls,
  breaking: r.breaking,
  clean: r.clean,
  caught: r.ask.caught,
  false_asks: r.ask.false_asks,
  block: r.block,
  ...s,
  missed: r.rows.filter((x) => x.breaks && !(x.flagged && x.rightRule !== false)).map((x) => x.id),
  false_ask_ids: r.rows.filter((x) => !x.breaks && x.flagged).map((x) => x.id),
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + "\n");
console.log(`heldout-v2 ${provider} ${wording}: caught ${out.caught}, false asks ${out.false_asks}, false blocks ${out.block.false_blocks}; ${s.requests} requests, ${s.failed} failed (${s.rate_limited} rate-limited); p50 ${s.p50_ms} ms, p95 ${s.p95_ms} ms; $${s.usd_per_1000_checks}/1,000 checks -> ${OUT}`);
