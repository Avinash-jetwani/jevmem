#!/usr/bin/env node
// `jevmem lint`'s checks for rules that name something the repository no longer has (src/lint.ts).
//
//   node scripts/eval-lint-gone.mjs [path/to/dist/index.js] --set dev|heldout [--out results/lint-gone-<set>-<date>.json]
//
// eval/lint-gone-<set>.jsonl: projects as two trees, `before` and `after`, and rules written for them, each labelled with
// the names in it that are gone (none for a rule that still holds). A Claude agent wrote both sets from a description of the
// question, without seeing the check. Each project becomes a scratch git repository with the two trees as two commits,
// and its rules one JEVMEM.md. A rule with something gone is caught when lint reports that line as naming something
// missing; the same report on any other rule is a false alarm. Needs no key and sends nothing.
// The held-out set is run once, after the dev set: no change to the check after it is run.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SET = opt("--set", "dev");
const lib = await import(pathToFileURL(path.resolve(args[0] && !args[0].startsWith("--") ? args[0] : "dist/index.js")).href);
const GONE = ["missing-path", "missing-script", "removed-package"];
const byWhat = {};
const missed = [];
const falseAlarms = [];
let fine = 0;
const projects = fs.readFileSync(`eval/lint-gone-${SET}.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
for (const p of projects) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-eval-gone-"));
  const git = (...a) => execFileSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root, stdio: "ignore" });
  const tree = (files) => {
    for (const f of fs.readdirSync(root)) if (f !== ".git") fs.rmSync(path.join(root, f), { recursive: true });
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
    git("add", "-A", "-f");
    git("commit", "-q", "-m", "tree");
  };
  git("init", "-q");
  tree(p.before);
  tree(p.after);
  const memory = p.rules.map((r, i) => `- [${r.kind}] ${r.text.replace(/\s+/g, " ").trim()}  <!-- id:r${i} ts:2026-01-01T00:00:00.000Z conf:1.00 -->`).join("\n");
  const flagged = new Map(lib.lintMemory(root, memory).findings.filter((f) => GONE.includes(f.check)).map((f) => [f.lines[0].id, f.message]));
  p.rules.forEach((r, i) => {
    const hit = flagged.get(`r${i}`);
    if (r.gone.length) {
      const w = (byWhat[r.what] ??= { rules: 0, caught: 0 });
      w.rules++;
      if (hit) w.caught++;
      else missed.push({ project: p.project, text: r.text, gone: r.gone });
    } else {
      fine++;
      if (hit) falseAlarms.push({ project: p.project, text: r.text, said: hit });
    }
  });
  fs.rmSync(root, { recursive: true });
}
const sum = (k) => Object.values(byWhat).reduce((n, w) => n + w[k], 0);
const out = { set: SET, date: new Date().toISOString().slice(0, 10), commit: execFileSync("git", ["rev-parse", "--short", "HEAD"]).toString().trim(), projects: projects.length, gone: { rules: sum("rules"), caught: sum("caught"), byWhat }, fine: { rules: fine, falseAlarms: falseAlarms.length }, missed, falseAlarms };
fs.writeFileSync(opt("--out", `results/lint-gone-${SET}-${out.date}.json`), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(SET === "heldout" ? { ...out, missed: missed.length, falseAlarms: falseAlarms.length } : out, null, 1));
