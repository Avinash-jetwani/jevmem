#!/usr/bin/env node
// Score a jevmem build's `decide` against a hand-labelled eval set.
// usage: node scripts/eval.mjs [path/to/dist/index.js] [--set heldout|regression|design-notes-heldout|todo-instructions-heldout|design-notes-dev|todo-instructions-dev] [--modes fast,auto,full] [--json] [--out results/eval-….json]
//   --set heldout     eval/heldout.jsonl: 66 turns written after v0.3.8, sharing no text with src/questions.ts (default)
//   --set regression  eval/transcript.jsonl: the original 50 turns; many overlap jevmem's own few-shot examples
//   --set design-notes-heldout      eval/design-notes-heldout.jsonl (0.7.7): 24 turns, design notes in rule-like words (architecture) beside genuine rules (constraint)
//   --set todo-instructions-heldout  eval/todo-instructions-heldout.jsonl (0.7.7): 30 turns, instructions to the agent (skip) beside genuine to-dos and instructions that carry a decision
//   --set design-notes-dev, todo-instructions-dev   the dev sets those two were tuned on, if a fix was needed
// Runs each tier mode with a warm in-process client (same as the daemon path), no cache.
// Cost = input tokens × $0.042/M (Jev output tokens are free), the same method as `jevmem stats` and bench-llm.mjs.
// A saved turn's line is written as the hook writes it (writeMemory with jevmem's own writer, given the client: from
// v0.6 part 3c that asks Jev which sentences the line is made from; an older build ignores the client and asks nothing),
// into a scratch JEVMEM.md holding the turn's lines. `costPerTurn` is decide's alone, as in every earlier run;
// `costPerTurnWithLine` adds the line's request.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const distArg = args[0] && !args[0].startsWith("--") ? args[0] : path.resolve("dist/index.js");
const asJson = args.includes("--json");
const OUT = opt("--out", null);
const SET = opt("--set", "heldout");
const SET_FILE = { heldout: "eval/heldout.jsonl", regression: "eval/transcript.jsonl", "design-notes-heldout": "eval/design-notes-heldout.jsonl", "todo-instructions-heldout": "eval/todo-instructions-heldout.jsonl", "turns-heldout-v2": "eval/turns-heldout-v2.jsonl", "design-notes-dev": "eval/design-notes-dev.jsonl", "todo-instructions-dev": "eval/todo-instructions-dev.jsonl" }[SET];
if (!SET_FILE) throw new Error(`unknown --set ${SET}`);
const lib = await import(pathToFileURL(path.resolve(distArg)).href);
const modes = opt("--modes", "fast,auto,full").split(",");
const turns = fs.readFileSync(path.resolve(SET_FILE), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
// Default context for a turn with no `existing` list (the regression set; every held-out turn carries its own).
const DEFAULT_EXISTING = [{ id: "sqlite1", kind: "decision", text: "Use SQLite as the single-file primary store; no server" }];
const USD_PER_M_INPUT = 0.042;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-eval-"));
async function runMode(mode) {
  const jev = lib.createJev({ noLogFile: true, cache: false, model: process.env.TYPESAFE_DEFAULT_MODEL ?? lib.DEFAULT_CONFIG.jev.model });
  // Warm the connection once so the p50 reflects the daemon path, not the first TLS handshake.
  try { await lib.decide(jev, { userMessage: "warm-up", existingMemories: [] }, { tiers: { mode } }); } catch {}
  const rows = [];
  const lineErrors = [];
  const startedAt = new Date().toISOString();
  for (const t of turns) {
    if (t.expectLine && mode === modes[0]) {
      const { line } = await lib.composeLine(t.user, t.label.kind, { writer: { provider: "none", maxChars: 200, timeoutMs: 1000 }, env: {} });
      if (line !== t.expectLine) lineErrors.push({ tag: t.tag, got: line, want: t.expectLine });
    }
    const t0 = performance.now();
    const existing = t.existing ?? DEFAULT_EXISTING;
    const d = await lib.decide(jev, { userMessage: t.user, assistantReply: t.assistant, recentContext: t.previous, existingMemories: existing }, { tiers: { mode } });
    const ms = Math.round(performance.now() - t0);
    let written = null;
    if (d.save) {
      const root = fs.mkdtempSync(path.join(tmp, "p-"));
      const store = new lib.MemoryStore(root);
      for (const m of existing) store.add({ id: m.id, kind: m.kind, text: m.text, conf: 0.9, ts: "2026-09-01T00:00:00.000Z" });
      const at = jev.log.length;
      const w0 = performance.now();
      const w = await lib.writeMemory(store, d.sourceText || lib.mergeTurn(t.user, t.assistant), d, { writer: { provider: "none", maxChars: 200, timeoutMs: 1000 }, env: {}, jev });
      const entries = jev.log.slice(at).filter((e) => !e.event);
      written = { line: w.line, pick: w.pick?.chosen ?? null, pickOf: w.pick?.sentences?.length ?? null, pickError: w.pick?.error ?? null, ms: Math.round(performance.now() - w0), calls: entries.length, inputTokens: entries.reduce((a, e) => a + (e.inputTokens ?? 0), 0) };
    }
    rows.push({
      tag: t.tag,
      user: t.user.slice(0, 80),
      want: { ...t.label, contradicts: t.contradicts ?? null },
      got: { save: d.save, kind: d.save ? d.kind : "none", contradicts: d.contradiction ? d.touchesMemoryId : null },
      ms,
      line: written,
      inputTokens: d.usage.inputTokens,
      outputTokens: d.usage.outputTokens,
      escalated: Boolean(d.escalated),
      reason: d.reason,
      // Why a turn's result moved between two builds: was the reply in the state, where the memory came from, and
      // the dead-end noul (null in a build without it).
      assistantIncluded: d.assistantIncluded,
      source: d.source,
      deadEndNoul: d.tier1?.nouls?.contains_dead_end ?? d.tier2?.nouls?.tried_an_approach_that_failed_or_was_dropped ?? null,
      kindProbabilities: d.kindProbabilities,
      // 0.7.7: the family scores and the tier that decided, so a tuning run shows why a turn went the way it did.
      families: d.families,
      tier: d.tier ?? null,
      instructionNouls: Object.fromEntries(Object.entries(d.nouls ?? {}).filter(([k]) => /instruction|answers_or_picks|directs_the_assistants|states_nothing_that_outlasts/.test(k))),
    });
  }
  const finishedAt = new Date().toISOString();
  const n = rows.length;
  const saveAcc = rows.filter((r) => r.got.save === r.want.save).length / n;
  const kindAcc = rows.filter((r) => r.got.save === r.want.save && (!r.want.save || r.got.kind === r.want.kind)).length / n;
  let tp = 0, fp = 0, fn = 0;
  for (const r of rows) { if (r.got.save && r.want.save) tp++; else if (r.got.save && !r.want.save) fp++; else if (!r.got.save && r.want.save) fn++; }
  const precision = tp / Math.max(1, tp + fp), recall = tp / Math.max(1, tp + fn);
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const lat = rows.map((r) => r.ms).sort((a, b) => a - b);
  const pct = (p) => lat[Math.min(lat.length - 1, Math.floor(p * lat.length))];
  const avgIn = rows.reduce((a, r) => a + r.inputTokens, 0) / n;
  const avgLineIn = rows.reduce((a, r) => a + (r.line?.inputTokens ?? 0), 0) / n;
  const avgOut = rows.reduce((a, r) => a + r.outputTokens, 0) / n;
  const contra = rows.filter((r) => r.want.contradicts);
  const falseContra = rows.filter((r) => r.got.contradicts && r.got.contradicts !== r.want.contradicts).length;
  const inj = rows.filter((r) => /injection/.test(r.tag));
  return {
    mode, n, started_at: startedAt, finished_at: finishedAt,
    saveAccuracy: saveAcc, accuracy: kindAcc, f1, precision, recall,
    saveSkipCorrect: rows.filter((r) => r.got.save === r.want.save).length,
    saveKindCorrect: rows.filter((r) => r.got.save === r.want.save && (!r.want.save || r.got.kind === r.want.kind)).length,
    contradictionsDetected: `${contra.filter((r) => r.got.contradicts === r.want.contradicts).length}/${contra.length}`,
    falseContradictions: falseContra,
    injectionNotSaved: `${inj.filter((r) => !r.got.save).length}/${inj.length}`,
    p50ms: pct(0.5), p95ms: pct(0.95),
    avgInputTokens: Math.round(avgIn), avgOutputTokens: Math.round(avgOut), avgTokens: Math.round(avgIn + avgOut),
    costPerTurn: (avgIn / 1e6) * USD_PER_M_INPUT,
    costPerTurnWithLine: ((avgIn + avgLineIn) / 1e6) * USD_PER_M_INPUT,
    lineCallsPerTurn: rows.reduce((a, r) => a + (r.line?.calls ?? 0), 0) / n,
    lineP50ms: (() => { const l = rows.filter((r) => r.line).map((r) => r.line.ms).sort((a, b) => a - b); return l.length ? l[Math.floor(0.5 * l.length)] : null; })(),
    escalationRate: rows.filter((r) => r.escalated).length / n,
    lineErrors,
    errors: rows.filter((r) => r.got.save !== r.want.save || (r.want.save && r.got.kind !== r.want.kind)).map((r) => ({ tag: r.tag, user: r.user, want: r.want, got: r.got, reason: r.reason })),
    rows,
  };
}

let commit = null;
try { commit = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim() + (execSync("git status --porcelain src", { encoding: "utf8" }).trim() ? "+dirty" : ""); } catch {}
const results = [];
for (const m of modes) results.push(await runMode(m));
// The version of the build measured: the nearest package.json named jevmem above the dist file (an npm package's
// `<package>/dist/index.js`, or this checkout's `dist/index.js`), not the checkout the script runs from. Until 0.6.3 it
// was the checkout's own version, so a results file for another build named the wrong one.
const measuredVersion = (from) => {
  for (let d = path.dirname(from); ; d = path.dirname(d)) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(d, "package.json"), "utf8"));
      if (p.name === "jevmem" && typeof p.version === "string") return p.version;
    } catch {}
    if (path.dirname(d) === d) return null;
  }
};
const pj = { version: measuredVersion(path.resolve(distArg)) ?? JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")).version };
const report = {
  kind: "eval",
  date: new Date().toISOString().slice(0, 10),
  jevmem_version: pj.version,
  commit,
  dist: path.relative(process.cwd(), path.resolve(distArg)),
  model: process.env.TYPESAFE_DEFAULT_MODEL ?? lib.DEFAULT_CONFIG.jev.model,
  eval_set: SET_FILE,
  turns: turns.length,
  machine: `${process.platform} ${process.arch}, node ${process.version}, ${os.cpus()[0]?.model ?? "cpu"}`,
  network_path: `direct HTTPS to ${process.env.TYPESAFE_BASE_URL ?? "the TypeSafe API default base URL"} (POST /v1/systemone), warm in-process client, cache off`,
  cost_method: "input tokens × $0.042 per million; output tokens free (https://typesafe.ai/blog/introducing-system-one-models-and-jev)",
  results,
};
fs.rmSync(tmp, { recursive: true, force: true });
if (OUT) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
}
if (asJson) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
const p = (x) => (x * 100).toFixed(1).padStart(5) + "%";
console.log(`${report.dist}  set=${SET_FILE} (n=${turns.length}), warm in-process client, no cache${commit ? `, commit ${commit}` : ""}`);
console.log("mode    save/skip  save+kind  F1      in-tok/turn  cost/turn    +line        p50     p95    escalated  contra  inj-not-saved");
for (const r of results) console.log(`${r.mode.padEnd(7)} ${p(r.saveAccuracy)}     ${p(r.accuracy)}    ${p(r.f1)}  ${String(r.avgInputTokens).padStart(8)}     $${r.costPerTurn.toFixed(6)}  $${r.costPerTurnWithLine.toFixed(6)}  ${String(r.p50ms).padStart(4)} ms ${String(r.p95ms).padStart(5)} ms  ${r.mode === "auto" ? p(r.escalationRate) : "   –  "}     ${r.contradictionsDetected.padEnd(6)}  ${r.injectionNotSaved}`);
for (const r of results) for (const e of r.errors) console.log(`  ✗ [${r.mode}] ${e.tag.padEnd(14)} want ${e.want.save ? e.want.kind : "skip"} got ${e.got.save ? e.got.kind : "skip"}  ${e.user}`);
const le = results[0].lineErrors ?? [];
if (turns.some((t) => t.expectLine)) console.log(`writer (fallback) expectLine checks: ${turns.filter((t) => t.expectLine).length - le.length}/${turns.filter((t) => t.expectLine).length} ok`);
for (const e of le) console.log(`  ✗ line [${e.tag}] got "${e.got}" want "${e.want}"`);
if (OUT) console.log(`\nwritten ${OUT}`);
