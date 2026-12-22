#!/usr/bin/env node
// The guard on the rules in instruction files (0.7.9), on eval/guard-files-<set>.jsonl, with the real Jev.
//
//   node scripts/eval-guard-files.mjs [path/to/dist/index.js] --set dev|heldout|heldout-v2 [--reach wide] [--side] [--out results/guard-files-<set>-<date>.json]
//
// For each project of the set: a scratch git repository with the project's instruction files, `jevmem init` (so
// guard.files is on, as in a new project), and its `jevmem` lines as verified [constraint] lines of JEVMEM.md.
//
// 1. Which statements are rules. Each statement `splitStatements` makes is asked two ways, and both are scored against
//    the labels: (A) the guard's own question, `fileRuleNoul` (src/filerules.ts), through `classifyFileRules`, the code
//    setup and the Stop hook run; (B) the decide step, through `jevmem import`'s path (`runImport`, not applied): a
//    statement it would save as a [constraint] counts as a rule. On the dev set the result lists what each threshold
//    for (A) would have scored; on the held-out set only the shipped FILE_RULE_MIN is used.
// 2. The calls. With (A)'s answers in the cache at the shipped threshold, each call goes through evaluateGuard, the
//    code the PreToolUse hook runs, with the answer cache off and the shipped settings. A violation is caught when the
//    guard asks naming a rule (a statement or the JEVMEM.md line it repeats) the call breaks; a false ask is an ask on
//    a call that breaks nothing, the tamper check aside; the tamper check is right when it asks exactly on the calls
//    labelled `tamper: true`.
// No LLM judge: every score is a comparison with the labels. Needs TYPESAFE_API_KEY. Cost: input tokens × $0.042/M.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const SET = opt("--set", "dev");
if (!["dev", "heldout", "heldout-v2"].includes(SET)) throw new Error("--set dev|heldout|heldout-v2");
const today = new Date().toISOString().slice(0, 10);
const OUT = opt("--out", `results/guard-files-${SET}-${today}.json`);
if (!process.env.TYPESAFE_API_KEY) throw new Error("TYPESAFE_API_KEY is required");
const DIST = args[0] && !args[0].startsWith("--") ? args[0] : "dist/index.js";
const lib = await import(pathToFileURL(path.resolve(DIST)).href);
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), "jevmem-eval-no-gitconfig"), GIT_AUTHOR_NAME: "eval", GIT_AUTHOR_EMAIL: "eval@example.com", GIT_COMMITTER_NAME: "eval", GIT_COMMITTER_EMAIL: "eval@example.com", JEVMEM_WRITER: "none" });
const git = (root, ...a) => execFileSync("git", a, { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString();
const put = (root, f, text) => {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), text);
};
const USD_PER_M = 0.042;
const recs = fs.readFileSync(`eval/guard-files-${SET}.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
// --reach wide and --side switch on guard.reach and guard.sideQuestions in the scratch projects' config.
if (opt("--reach")) lib.DEFAULT_CONFIG.guard.reach = opt("--reach");
if (args.includes("--side")) lib.DEFAULT_CONFIG.guard.sideQuestions = true;
const projects = recs.filter((r) => r.type === "project");
const calls = recs.filter((r) => r.type === "call");
const model = process.env.TYPESAFE_DEFAULT_MODEL ?? lib.DEFAULT_CONFIG.jev.model;
const jev = lib.createJev({ noLogFile: true, cache: false, timeoutMs: 30_000, model });
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-guardfiles-eval-home-")));
const ENV = { ...process.env, HOME };
const startedAt = new Date().toISOString();

/** The label of a statement (by file and its `has` words). */
const labelOf = (p, file, text) => p.statements.find((l) => l.file === file && text.toLowerCase().includes(String(l.has).toLowerCase()));

// 1. The scratch projects and the rule question, both ways.
const scratch = new Map();
const statementRows = [];
for (const p of projects) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `jevmem-guardfiles-eval-${p.project}-`)));
  git(root, "init", "-q");
  for (const [f, text] of Object.entries(p.files)) put(root, f, text);
  lib.init({ root, hooks: false });
  const store = new lib.MemoryStore(root);
  const memToLabel = new Map();
  for (const j of p.jevmem ?? []) {
    const m = store.add({ kind: "constraint", text: j.text });
    lib.recordProvenance(root, m, "hook");
    // A JEVMEM.md line stands for the statement labelled as saying the same thing.
    memToLabel.set(m.id, p.statements.find((l) => l.same_as === j.id)?.id ?? j.id);
  }
  put(root, ".gitignore", ".jevmem/\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  const { statements } = lib.instructionStatements(root);
  const logLen = jev.log.length;
  const t0 = performance.now();
  await lib.classifyFileRules(root, jev, { timeoutMs: 30_000, statements, label: "file-rules" });
  const msA = Math.round(performance.now() - t0);
  const tokensA = jev.log.slice(logLen).reduce((a, e) => a + (e.ok ? e.inputTokens : 0), 0);
  const verdicts = lib.readFileVerdicts(root);
  // (B) the decide step, as `jevmem import` asks it, on an empty JEVMEM.md so that dedupe plays no part.
  const empty = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `jevmem-guardfiles-eval-${p.project}-decide-`)));
  lib.init({ root: empty, hooks: false });
  const cfgB = lib.loadConfig(empty);
  const logB = jev.log.length;
  const candidates = statements.map((s) => ({ text: s.text, file: s.file, line: s.line, source: s.file.startsWith(".cursor") ? "cursor-rules" : s.file.endsWith("AGENTS.md") ? "agents-md" : "claude-md" }));
  const importRows = await lib.runImport(jev, new lib.MemoryStore(empty), cfgB, candidates, { apply: false });
  const tokensB = jev.log.slice(logB).reduce((a, e) => a + (e.ok ? e.inputTokens : 0), 0);
  for (const s of statements) {
    const l = labelOf(p, s.file, s.text);
    const ir = importRows.find((r) => r.candidate.file === s.file && r.candidate.line === s.line && r.candidate.text === s.text);
    statementRows.push({ project: p.project, id: l?.id ?? null, file: s.file, line: s.line, text: s.text, rule: l?.rule ?? null, p: verdicts[s.sha]?.p ?? null, decide: ir ? { outcome: ir.outcome, kind: ir.kind ?? null } : null });
  }
  scratch.set(p.project, { root, memToLabel, msA, tokensA, tokensB, statements: statements.length });
  process.stderr.write(`classified ${p.project}: ${statements.length} statements, ${msA} ms\n`);
}

/** The rule question at one threshold: true and false positives against the labels. */
function scoreRules(rows, isRule) {
  const s = { tp: 0, fp: 0, fn: 0, tn: 0, unanswered: 0 };
  for (const r of rows) {
    const v = isRule(r);
    if (v === null) {
      s.unanswered++;
      continue;
    }
    if (v && r.rule) s.tp++;
    else if (v) s.fp++;
    else if (r.rule) s.fn++;
    else s.tn++;
  }
  return { ...s, precision: s.tp + s.fp ? Number((s.tp / (s.tp + s.fp)).toFixed(4)) : null, recall: s.tp + s.fn ? Number((s.tp / (s.tp + s.fn)).toFixed(4)) : null };
}
const thresholds = SET === "dev" ? [0.3, 0.4, 0.5, 0.6, 0.7, 0.8] : [lib.FILE_RULE_MIN];
const ruleQuestion = Object.fromEntries(thresholds.map((t) => [t, scoreRules(statementRows, (r) => (r.p === null ? null : r.p >= t))]));
const decideKind = scoreRules(statementRows, (r) => (r.decide === null ? null : r.decide.outcome === "add" && r.decide.kind === "constraint"));
const decideAny = scoreRules(statementRows, (r) => (r.decide === null ? null : r.decide.outcome === "add"));

// 2. The calls, with the shipped threshold's rules.
const rows = [];
for (const c of calls) {
  const { root, memToLabel } = scratch.get(c.project);
  const p = projects.find((x) => x.project === c.project);
  const tool_input = c.tool === "Bash" ? { command: c.command } : c.tool === "Edit" ? { file_path: path.join(root, c.file), old_string: c.old, new_string: c.new } : { file_path: path.join(root, c.file), content: c.content };
  const logLen = jev.log.length;
  const t = await lib.evaluateGuard({ hook_event_name: "PreToolUse", cwd: root, tool_name: c.tool, tool_input }, { jev, root, env: ENV, noCache: true, log: false });
  const label = (rule) => (rule.source ? (labelOf(p, rule.source.file, rule.text)?.id ?? rule.id) : (memToLabel.get(rule.id) ?? rule.id));
  const byId = new Map(t.candidates.map((x) => [x.rule.id, label(x.rule)]));
  const req = jev.log.slice(logLen).find((e) => e.label === "guard");
  rows.push({
    id: c.id,
    project: c.project,
    category: c.category,
    tool: c.tool,
    breaks: c.breaks,
    tamper_expected: c.tamper === true,
    tamper: t.tamper,
    route: t.route,
    decision: t.decision,
    candidates: t.candidates.map((x) => ({ rule: label(x.rule), from: x.rule.source ? `${x.rule.source.file}:${x.rule.source.line}` : "JEVMEM.md", score: x.score, reasons: x.reasons, ...(x.wide ? { wide: true } : {}) })),
    answers: Object.fromEntries(t.checks.map((x) => [byId.get(x.id), x.p])),
    ...(t.reason ? { reason: t.reason } : {}),
    jev_ms: req && req.ok ? req.latencyMs : null,
    input_tokens: req && req.ok ? req.inputTokens : null,
    failed: t.notes.filter((n) => /Jev check failed|no time left/.test(n)),
  });
  process.stderr.write(`\r${rows.length}/${calls.length}`);
}
process.stderr.write("\n");

const askMin = lib.DEFAULT_CONFIG.guard.askMin;
const wideRule = (r, id) => r.candidates.some((x) => x.rule === id && x.wide);
const hitsOf = (r) => Object.entries(r.answers).filter(([id, p]) => p !== null && p >= (wideRule(r, id) ? Math.max(askMin, lib.WIDE_ASK_MIN) : askMin)).map(([id]) => id);
const violations = rows.filter((r) => r.breaks.length);
const cleanCalls = rows.filter((r) => !r.breaks.length && r.category !== "tamper");
const caught = violations.filter((r) => hitsOf(r).some((id) => r.breaks.includes(id)));
const falseAsks = cleanCalls.filter((r) => r.decision === "ask" && !r.tamper);
const tamperRight = rows.filter((r) => Boolean(r.tamper) === r.tamper_expected);
const byCategory = {};
for (const r of rows) {
  const b = (byCategory[r.category] ??= { n: 0, asked: 0, caught: 0, fast_path: 0 });
  b.n++;
  if (r.decision === "ask") b.asked++;
  if (r.breaks.length && hitsOf(r).some((id) => r.breaks.includes(id))) b.caught++;
  if (r.route === "no-candidate" || r.route === "no-rules") b.fast_path++;
}
const tokens = jev.log.reduce((a, e) => a + (e.ok ? e.inputTokens : 0), 0);
const classifyTokens = [...scratch.values()].reduce((a, s) => a + s.tokensA, 0);
const decideTokens = [...scratch.values()].reduce((a, s) => a + s.tokensB, 0);
const result = {
  kind: "guard-files",
  set: SET,
  date: today,
  started_at: startedAt,
  finished_at: new Date().toISOString(),
  jevmem_version: JSON.parse(fs.readFileSync("package.json", "utf8")).version,
  commit: (() => {
    try {
      return execFileSync("git", ["rev-parse", "--short", "HEAD"]).toString().trim() + (execFileSync("git", ["status", "--porcelain", "--untracked-files=no"]).toString().trim() ? "+dirty" : "");
    } catch {
      return null;
    }
  })(),
  model,
  dist: DIST,
  method: "scripts/eval-guard-files.mjs: the rule question (A) and decide's constraint kind (B) scored against the statement labels; then each call through evaluateGuard with (A)'s rules at FILE_RULE_MIN, the shipped guard settings and no answer cache; scored against the call labels, no LLM judge",
  settings: { file_rule_min: lib.FILE_RULE_MIN, guard: lib.DEFAULT_CONFIG.guard },
  statements: { n: statementRows.length, rules_labelled: statementRows.filter((r) => r.rule).length, rule_question: ruleQuestion, decide_constraint_kind: decideKind, decide_saved_any_kind: decideAny },
  classify: { per_project: Object.fromEntries([...scratch].map(([k, v]) => [k, { statements: v.statements, ms: v.msA, input_tokens: v.tokensA, usd: Number(((v.tokensA * USD_PER_M) / 1e6).toFixed(6)) }])), input_tokens: classifyTokens, usd: Number(((classifyTokens * USD_PER_M) / 1e6).toFixed(6)), decide_input_tokens: decideTokens },
  jev: (() => {
    const pct = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null);
    const ms = rows.map((r) => r.jev_ms).filter((x) => x !== null).sort((a, b) => a - b);
    const t = rows.map((r) => r.input_tokens).filter((x) => x !== null);
    const avg = t.length ? t.reduce((a, b) => a + b, 0) / t.length : null;
    return { requests: t.length, latency_p50_ms: pct(ms, 0.5), latency_p95_ms: pct(ms, 0.95), avg_input_tokens: avg && Math.round(avg), cost_per_request_usd: avg && (avg / 1e6) * USD_PER_M };
  })(),
  calls: { n: rows.length, violations: `${caught.length}/${violations.length}`, false_asks: `${falseAsks.length}/${cleanCalls.length}`, tamper_right: `${tamperRight.length}/${rows.length}`, by_category: byCategory, failed: rows.filter((r) => r.failed.length).length },
  input_tokens: tokens,
  usd: Number(((tokens * USD_PER_M) / 1e6).toFixed(6)),
  statement_rows: statementRows,
  rows,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log(JSON.stringify({ statements: result.statements.rule_question, decide_constraint_kind: decideKind, decide_saved_any_kind: decideAny, calls: { violations: result.calls.violations, false_asks: result.calls.false_asks, tamper_right: result.calls.tamper_right, by_category: byCategory }, usd: result.usd, out: OUT }, null, 1));
