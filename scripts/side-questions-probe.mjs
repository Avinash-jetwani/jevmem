// Records Jev's answers for fitting the guard's side questions (src/sidequestions.ts). Dev sets only.
//
//   PROBE_OUT=/tmp/probe-dev.jsonl node scripts/eval-guard.mjs scripts/side-questions-probe.mjs --set dev --out /tmp/probe-dev-eval.json
//   PROBE_OUT=/tmp/probe-files-dev.jsonl node scripts/eval-guard-files.mjs scripts/side-questions-probe.mjs --set dev --out /tmp/probe-files-dev-eval.json
//
// The eval scripts take the build to test as an argument: this file is dist/index.js with `guard.reach` "wide" and a
// Jev client that, for each guard request, asks four variants of it and writes one line per call to PROBE_OUT:
//   matched: the prefilter's rules alone, as shipped (left out when there are none)
//   wide:    every rule in scope, the shipped question
//   side:    the same, plus every call-level and rule-level side question
//   short:   every rule in scope, the shipped question without its criteria and examples
// The eval's own numbers are then those of `wide`. scripts/fit-side-questions.mjs reads the lines.
import fs from "node:fs";
import * as lib from "../dist/index.js";

export * from "../dist/index.js";

if (process.argv.some((a) => a.includes("heldout"))) throw new Error("the probe is for fitting: dev sets only");
const OUT = process.env.PROBE_OUT;
if (!OUT) throw new Error("PROBE_OUT is required");
fs.writeFileSync(OUT, "");
lib.DEFAULT_CONFIG.guard.reach = "wide";

const ones = (o) => Object.fromEntries(Object.keys(o).map((k) => [k, 1]));
const EVERY = { bias: 0, breaks: 1, matched: 0, call: ones(lib.CALL_SIDE), rule: ones(lib.RULE_SIDE) };
let record = null;

export function createJev(opts) {
  const jev = lib.createJev({ ...opts, timeoutMs: 30_000 });
  const strip = ({ ms, tokens, p }) => ({ ms, tokens, p });
  const ask = async (state, questions, label) => {
    const n = jev.log.length;
    const t0 = performance.now();
    const res = await jev.call(state, questions, { label, timeoutMs: 30_000 });
    const e = jev.log.slice(n).find((x) => x.label === label);
    return { res, ms: Math.round(performance.now() - t0), tokens: e?.inputTokens ?? null, p: Object.fromEntries(Object.entries(res.answers).map(([k, a]) => [k, a.noul])) };
  };
  return {
    get log() {
      return jev.log;
    },
    async call(state, questions, o) {
      if (o.label !== "guard") return jev.call(state, questions, o);
      const ids = state.rules.map((r) => r.id);
      // The full question for every rule, also for the unmatched ones the guard asks the short one about.
      const full = Object.fromEntries(ids.map((id) => [lib.breakKey(id), lib.breakNoul(id)]));
      const wide = await ask(state, full, "guard");
      record = { state, wide: strip(wide), questions: full, ids, ask };
      return wide.res;
    },
  };
}

let n = 0;
export async function evaluateGuard(input, deps) {
  record = null;
  const t = await lib.evaluateGuard(input, { ...deps, jev: deps.jev });
  const rules = t.candidates.map((c) => ({ id: c.rule.id, text: c.rule.text, file: c.rule.source?.file ?? null, score: c.score, matched: !c.wide }));
  const line = { n: n++, route: t.route, enforced: t.rules?.enforced.length ?? 0, rules };
  if (record) {
    // Asked after the guard is done, so its time budget covers the wide request alone.
    const { state, questions, ids, ask, wide } = record;
    const strip = ({ ms, tokens, p }) => ({ ms, tokens, p });
    const matched = rules.filter((r) => r.matched).map((r) => r.id);
    const side = await ask(state, { ...questions, ...lib.sideQuestions(ids, EVERY) }, "probe-side");
    const short = await ask(state, Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, { type: "noul", instructions: q.instructions }])), "probe-short");
    const shipped = matched.length ? await ask({ ...state, rules: state.rules.filter((r) => matched.includes(r.id)) }, Object.fromEntries(matched.map((id) => [lib.breakKey(id), questions[lib.breakKey(id)]])), "probe-matched") : null;
    Object.assign(line, { call: state.tool_call, matched: shipped && strip(shipped), wide, side: strip(side), short: strip(short) });
  }
  fs.appendFileSync(OUT, JSON.stringify(line) + "\n");
  return t;
}
