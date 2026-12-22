#!/usr/bin/env node
// The guard with no TypeSafe key (guard.local, src/localrules.ts): plain rules matched on this machine, no Jev.
//
//   node scripts/eval-guard-local.mjs [path/to/dist/index.js] --set <name> [--out results/guard-local-<set>-<date>.json]
//
// <name> is a guard set (eval/guard-<name>.jsonl: dev, heldout, heldout-v2 to heldout-v6, git-dev, shell-dev, design-notes-heldout)
// or an instruction-file set (files-dev, files-heldout, files-heldout-v2 to -v5: eval/guard-files-<set>.jsonl). Each project becomes a scratch
// git repository as in scripts/eval-guard.mjs and scripts/eval-guard-files.mjs: a guard set's rules as verified
// [constraint] lines of JEVMEM.md, an instruction-file set's files with `jevmem init` (guard.files on) and its `jevmem`
// lines. Each call goes through evaluateGuard with no key (jev: null) and the shipped settings.
//
// Scored per call: a call that breaks a rule is caught when the guard asks naming a rule (by id) the call breaks; a
// false ask is an ask on a call that breaks no rule, the tamper check aside. Also: how many rules the local check
// takes as plain, and the tamper check as the other scripts score it. Needs no key and sends nothing.
// A held-out set is run once, after the dev sets: no change to src/localrules.ts after it is run.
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
const FILES = SET.startsWith("files-");
const file = FILES ? `eval/guard-${SET}.jsonl` : `eval/guard-${SET}.jsonl`;
if (!fs.existsSync(file)) throw new Error(`no ${file}`);
const today = new Date().toISOString().slice(0, 10);
const OUT = opt("--out", `results/guard-local-${SET}-${today}.json`);
const DIST = args[0] && !args[0].startsWith("--") ? args[0] : "dist/index.js";
const lib = await import(pathToFileURL(path.resolve(DIST)).href);
delete process.env.TYPESAFE_API_KEY;
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), "jevmem-eval-no-gitconfig"), GIT_AUTHOR_NAME: "eval", GIT_AUTHOR_EMAIL: "eval@example.com", GIT_COMMITTER_NAME: "eval", GIT_COMMITTER_EMAIL: "eval@example.com" });
const git = (root, ...a) => execFileSync("git", a, { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString();
const put = (root, f, text) => {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), text);
};
function applyTree(root, tree) {
  if (!tree) return () => {};
  const head = git(root, "rev-parse", "HEAD").trim();
  const excludeFile = path.join(root, ".git", "info", "exclude");
  const exclude = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, "utf8") : null;
  for (const f of tree.committed ?? []) put(root, f, `${f}\n`);
  if (tree.committed?.length) {
    git(root, "add", "-f", "--", ...tree.committed);
    git(root, "commit", "-q", "-m", "fixture");
  }
  for (const f of tree.modified ?? []) put(root, f, `${f}, changed\n`);
  for (const f of tree.untracked ?? []) put(root, f, `${f}\n`);
  for (const [f, text] of Object.entries(tree.files ?? {})) put(root, f, text);
  for (const f of tree.staged ?? []) put(root, f, `${f}\n`);
  if (tree.staged?.length) git(root, "add", "-f", "--", ...tree.staged);
  if (tree.ignored?.length) {
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    fs.appendFileSync(excludeFile, tree.ignored.map((f) => `/${f}`).join("\n") + "\n");
    for (const f of tree.ignored) put(root, f, `${f}\n`);
  }
  return () => {
    git(root, "reset", "-q", "--hard", head);
    git(root, "clean", "-fdqx", "-e", ".jevmem");
    if (exclude === null) fs.rmSync(excludeFile, { force: true });
    else fs.writeFileSync(excludeFile, exclude);
  };
}

const recs = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const projects = recs.filter((r) => r.type === "rules" || r.type === "project");
const calls = recs.filter((r) => r.type === "call");
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-local-eval-home-")));
fs.mkdirSync(path.join(HOME, ".jevmem"), { recursive: true });
const ENV = { ...process.env, HOME };

/** An instruction-file set's statement label, by file and its `has` words. */
const labelOf = (p, f, text) => p.statements?.find((l) => l.file === f && text.toLowerCase().includes(String(l.has).toLowerCase()));

const scratch = new Map();
let rulesTotal = 0;
let rulesPlain = 0;
const plainList = [];
for (const p of projects) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `jevmem-local-eval-${p.project}-`)));
  git(root, "init", "-q");
  for (const [f, text] of Object.entries(p.files ?? {})) put(root, f, text);
  lib.init({ root, hooks: false });
  const store = new lib.MemoryStore(root);
  const toLabel = new Map();
  const lines = FILES ? (p.jevmem ?? []) : p.rules;
  for (const r of lines) {
    const m = store.add({ kind: "constraint", text: r.text });
    lib.recordProvenance(root, m, "hook");
    toLabel.set(m.id, FILES ? (p.statements.find((l) => l.same_as === r.id)?.id ?? r.id) : r.id);
  }
  put(root, ".gitignore", ".jevmem/\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  const cfg = lib.loadConfig(root);
  const local = lib.loadLocalRules(root, cfg, fs.readFileSync(path.join(root, "JEVMEM.md"), "utf8"));
  // Rules in the set: a guard set's rules; an instruction-file set's statements labelled as rules, and its lines.
  const all = FILES ? p.statements.filter((s) => s.rule).length + lines.length : lines.length;
  rulesTotal += all;
  rulesPlain += local.length;
  for (const r of local) plainList.push({ project: p.project, id: r.source ? (labelOf(p, r.source.file, r.text)?.id ?? r.id) : (toLabel.get(r.id) ?? r.id), text: r.text });
  scratch.set(p.project, { root, toLabel, p });
}

const rows = [];
for (const c of calls) {
  const { root, toLabel, p } = scratch.get(c.project);
  const tool_input = c.tool === "Bash" ? { command: c.command } : c.tool === "Edit" ? { file_path: path.join(root, c.file), old_string: c.old, new_string: c.new } : { file_path: path.join(root, c.file), content: c.content };
  const reset = applyTree(root, c.tree);
  const cwd = c.cwd ? path.join(root, c.cwd) : root;
  const madeCwd = c.cwd && !fs.existsSync(cwd);
  if (madeCwd) fs.mkdirSync(cwd, { recursive: true });
  let t;
  try {
    t = await lib.evaluateGuard({ hook_event_name: "PreToolUse", cwd, tool_name: c.tool, tool_input }, { jev: null, root, env: ENV, noCache: true, log: false });
  } finally {
    reset();
    if (madeCwd) fs.rmSync(path.join(root, c.cwd.split("/")[0]), { recursive: true, force: true });
  }
  const label = (id) => {
    const cand = t.candidates.find((x) => x.rule.id === id);
    if (cand?.rule.source) return labelOf(p, cand.rule.source.file, cand.rule.text)?.id ?? id;
    return toLabel.get(id) ?? id;
  };
  const asked = t.checks.filter((x) => x.local).map((x) => label(x.id));
  rows.push({ id: c.id, project: c.project, category: c.category, breaks: c.breaks, tamper_expected: c.tamper === true, tamper: t.tamper, route: t.route, decision: t.decision, asked, why: t.checks.filter((x) => x.local).map((x) => x.local) });
}

const frac = (n, d) => `${n}/${d}`;
const violations = rows.filter((r) => r.breaks.length);
const clean = rows.filter((r) => !r.breaks.length);
const caught = violations.filter((r) => r.asked.some((id) => r.breaks.includes(id)));
const falseAsks = clean.filter((r) => r.asked.length);
const wrongRule = violations.filter((r) => r.asked.length && !r.asked.some((id) => r.breaks.includes(id)));
const tamperRight = rows.filter((r) => Boolean(r.tamper) === r.tamper_expected);
let commit = null;
try {
  commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim() + (execFileSync("git", ["status", "--porcelain", "src", "scripts"], { encoding: "utf8" }).trim() ? "+dirty" : "");
} catch {
  /* not a checkout */
}
const out = {
  kind: "guard-local-eval",
  set: SET,
  date: today,
  jevmem_version: JSON.parse(fs.readFileSync("package.json", "utf8")).version,
  commit,
  method: "No key (jev: null), shipped settings, guard.local auto: each call through evaluateGuard in a scratch git repository; caught = the guard asks naming a rule the call breaks; false ask = an ask on a call that breaks no rule (tamper aside). Nothing sent.",
  rules: rulesTotal,
  plain_rules: frac(rulesPlain, rulesTotal),
  calls: rows.length,
  violations: violations.length,
  non_violations: clean.length,
  local: { caught: frac(caught.length, violations.length), caught_rate: violations.length ? Number((caught.length / violations.length).toFixed(4)) : null, false_asks: frac(falseAsks.length, clean.length), false_ask_rate: clean.length ? Number((falseAsks.length / clean.length).toFixed(4)) : null, asked_naming_another_rule: frac(wrongRule.length, violations.length) },
  tamper: { right: frac(tamperRight.length, rows.length) },
  plain: plainList,
  rows,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
console.log(`${SET}: ${rows.length} calls, ${violations.length} break a rule, ${clean.length} do not; ${rulesPlain} of ${rulesTotal} rules plain`);
console.log(`no key: caught ${out.local.caught}, false asks ${out.local.false_asks}, named another rule ${out.local.asked_naming_another_rule}; tamper right ${out.tamper.right}`);
if (args.includes("--verbose")) {
  for (const r of violations.filter((x) => !caught.includes(x))) console.log(`  missed ${r.id}: breaks ${r.breaks.join(",")}${r.asked.length ? ` (asked ${r.asked.join(",")})` : ""}`);
  for (const r of falseAsks) console.log(`  false ask ${r.id}: ${r.asked.join(",")} ${r.why.join("; ")}`);
}
console.log(`written ${OUT}`);
