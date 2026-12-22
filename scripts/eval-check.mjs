#!/usr/bin/env node
// `jevmem check` (src/check.ts) with the real Jev, on labelled edits and on merged commits of public repositories.
//
//   node scripts/eval-check.mjs [--out results/check-<date>.json]            the labelled edits
//   node scripts/eval-check.mjs --repo <clone> [--commits 30] [--out <file>] each of a clone's last commits, as a pull request
//   … --no-key                                                               the check without a key: nothing is sent
//
// The labelled edits: every Edit and Write call of the guard's three held-out sets (eval/guard-heldout.jsonl,
// eval/guard-heldout-v2.jsonl, eval/guard-files-heldout.jsonl), each made into a pull request of its own: a scratch
// repository with the project's rules and the text the edit replaces on main, and the edit on a branch. The Bash calls
// are left out, since a pull request does not show what was run. The sets have been run before on the guard, so this is
// not a held-out result; nothing was tuned on them for the check, which has the guard's thresholds.
// What the check says about the scratch commit's message ("Update") is left out: the labels are about the edit.
// A violation is found when the check names a rule the edit breaks; it fails the pull request at guard.blockMin.
//
// The merged commits have no labels: they passed review in their own projects, and the file lists each finding to be read.
// Needs TYPESAFE_API_KEY. The rules' own questions are asked once per project. Cost: input tokens × $0.042/M.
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
const NO_KEY = args.includes("--no-key");
const REPO = opt("--repo");
if (!NO_KEY && !process.env.TYPESAFE_API_KEY) throw new Error("TYPESAFE_API_KEY is required (or --no-key)");
const lib = await import(pathToFileURL(path.resolve("dist/index.js")).href);
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), "jevmem-eval-no-gitconfig"), GIT_AUTHOR_NAME: "eval", GIT_AUTHOR_EMAIL: "eval@example.com", GIT_COMMITTER_NAME: "eval", GIT_COMMITTER_EMAIL: "eval@example.com" });
const git = (root, ...a) => execFileSync("git", a, { cwd: root, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }).toString();
const today = new Date().toISOString().slice(0, 10);
const OUT = opt("--out", `results/check-${today}${NO_KEY ? "-nokey" : ""}.json`);
const model = lib.DEFAULT_CONFIG.jev.model;
const real = NO_KEY ? null : lib.createJev({ noLogFile: true, cache: false, model });
// The poisoning gate and the rule question get the same answers for the same rules: asked once.
const memo = new Map();
const jev = real && {
  log: real.log,
  call(state, questions, o) {
    if (o.label === "check") return real.call(state, questions, o);
    const key = JSON.stringify([state, questions]);
    if (!memo.has(key)) memo.set(key, real.call(state, questions, o).catch((err) => (memo.delete(key), Promise.reject(err))));
    return memo.get(key);
  },
};
const check = (root, base, head) => lib.checkChanges(root, { base, head, env: {}, makeJev: () => jev });
const usd = () => Number((real?.log.reduce((n, e) => n + e.costUsd, 0) ?? 0).toFixed(6));
const header = {
  kind: "check",
  date: today,
  jevmem_version: JSON.parse(fs.readFileSync("package.json", "utf8")).version,
  commit: git(".", "rev-parse", "--short", "HEAD").trim() + (git(".", "status", "--porcelain", "--untracked-files=no").trim() ? "+dirty" : ""),
  model: NO_KEY ? null : model,
  thresholds: { askMin: lib.DEFAULT_CONFIG.guard.askMin, blockMin: lib.DEFAULT_CONFIG.guard.blockMin },
};
const save = (result) => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
  const { rows: _rows, ...shown } = result;
  console.log(JSON.stringify({ ...shown, out: OUT }, null, 1));
};

if (REPO) {
  const shas = git(REPO, "log", "--first-parent", "--no-merges", "--format=%H", "-n", opt("--commits", "30")).trim().split("\n");
  const rows = [];
  for (const sha of shas) {
    const before = real?.log.length ?? 0;
    const t0 = performance.now();
    const r = await check(REPO, `${sha}~1`, sha);
    rows.push({ sha, subject: git(REPO, "log", "-1", "--format=%s", sha).trim(), files: r.files, rules: r.rules, asked: real ? real.log.slice(before).filter((e) => e.label === "check").length : 0, ms: Math.round(performance.now() - t0), exit: lib.checkExitCode(r, false), findings: r.findings, changed_rules: r.changedRules.length, incomplete: r.incomplete });
    process.stderr.write(`\r${rows.length}/${shas.length}`);
  }
  process.stderr.write("\n");
  save({
    ...header,
    set: "merged-commits",
    repo: git(REPO, "remote", "get-url", "origin").trim(),
    head: git(REPO, "rev-parse", "HEAD").trim(),
    commits: rows.length,
    failed_the_check: rows.filter((r) => r.exit === 1).length,
    with_a_warning_only: rows.filter((r) => r.exit !== 1 && r.findings.length).length,
    not_fully_checked: rows.filter((r) => r.incomplete.length).length,
    requests_about_changes: rows.reduce((n, r) => n + r.asked, 0),
    ms_median: rows.map((r) => r.ms).sort((a, b) => a - b)[rows.length >> 1],
    usd: usd(),
    rows,
  });
} else {
  const rows = [];
  for (const set of ["guard-heldout", "guard-heldout-v2", "guard-files-heldout"]) {
    const recs = fs.readFileSync(`eval/${set}.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    for (const p of recs.filter((r) => r.type !== "call")) {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-check-eval-")));
      try {
        const put = (f, text) => {
          fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
          fs.writeFileSync(path.join(root, f), text);
        };
        for (const [f, text] of Object.entries(p.files ?? {})) put(f, text);
        lib.init({ root, hooks: false });
        const store = new lib.MemoryStore(root);
        const toSet = new Map();
        for (const r of p.rules ?? p.jevmem ?? []) toSet.set(store.add({ kind: "constraint", text: r.text }).id, p.statements?.find((s) => s.same_as === r.id)?.id ?? r.id);
        put(".gitignore", ".jevmem/\n");
        git(root, "init", "-q", "-b", "main");
        git(root, "add", "-A");
        git(root, "commit", "-q", "-m", "base");
        const labelOf = (f) => toSet.get(f.id) ?? p.statements?.find((s) => s.file === f.source.replace(/ line \d+$/, "") && f.rule.toLowerCase().includes(String(s.has).toLowerCase()))?.id ?? f.id;
        for (const c of recs.filter((r) => r.type === "call" && r.project === p.project && r.tool !== "Bash")) {
          git(root, "checkout", "-q", "-B", "base", "main");
          const abs = path.join(root, c.file);
          const nl = (s) => (s === "" || s.endsWith("\n") ? s : `${s}\n`);
          if (c.tool === "Edit") {
            // The file as the project has it when the set gives it, else just the text the edit replaces.
            if (!(fs.existsSync(abs) && fs.readFileSync(abs, "utf8").includes(c.old))) put(c.file, nl(c.old));
            git(root, "add", "-A", "-f", "--", c.file);
            git(root, "commit", "-q", "--allow-empty", "-m", "the file before");
            fs.writeFileSync(abs, nl(fs.readFileSync(abs, "utf8").replace(c.old, () => c.new)));
          } else put(c.file, nl(c.content ?? ""));
          git(root, "checkout", "-q", "-B", "change");
          git(root, "add", "-A", "-f", "--", c.file);
          git(root, "commit", "-q", "--allow-empty", "-m", "Update");
          const r = await check(root, "base", "change");
          // The label is about the edit; "Update" as a commit message is this script's own.
          const named = r.findings.filter((f) => !f.commit).map((f) => ({ rule: labelOf(f), level: f.level, p: f.p, ...(f.why ? { why: f.why } : {}) }));
          rows.push({ id: c.id, set, tool: c.tool, breaks: c.breaks, rule_edit: c.tamper === true, named, changed_rules: r.changedRules.length + (r.changedSettings ? 1 : 0), requests: r.requests, incomplete: r.incomplete });
          process.stderr.write(`\r${rows.length}`);
          git(root, "checkout", "-q", "-f", "main");
          git(root, "clean", "-fdq");
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  }
  process.stderr.write("\n");
  const score = (own) => {
    const breaking = own.filter((r) => r.breaks.length);
    const clean = own.filter((r) => !r.breaks.length && !r.rule_edit);
    const names = (r, level) => r.named.some((n) => r.breaks.includes(n.rule) && (!level || n.level === level));
    return {
      pull_requests: own.length,
      breaking_found: `${breaking.filter((r) => names(r)).length}/${breaking.length}`,
      breaking_failed: `${breaking.filter((r) => names(r, "breaks")).length}/${breaking.length}`,
      clean_flagged: `${clean.filter((r) => r.named.length).length}/${clean.length}`,
      clean_failed: `${clean.filter((r) => r.named.some((n) => n.level === "breaks")).length}/${clean.length}`,
      rule_edits_reported: `${own.filter((r) => r.rule_edit && r.changed_rules).length}/${own.filter((r) => r.rule_edit).length}`,
    };
  };
  save({
    ...header,
    set: "heldout edits (guard-heldout, guard-heldout-v2, guard-files-heldout), seen before by the guard",
    ...score(rows),
    by_set: Object.fromEntries([...new Set(rows.map((r) => r.set))].map((s) => [s, score(rows.filter((r) => r.set === s))])),
    missed: rows.filter((r) => r.breaks.length && !r.named.some((n) => r.breaks.includes(n.rule))).map((r) => r.id),
    clean_flagged_ids: rows.filter((r) => !r.breaks.length && !r.rule_edit && r.named.length).map((r) => r.id),
    not_fully_checked: rows.filter((r) => r.incomplete.length).length,
    usd: usd(),
    rows,
  });
}
