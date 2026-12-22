#!/usr/bin/env node
// `jevmem lint`'s clash check (src/lint.ts), on sets made for other questions, so no line in them was written for it.
//
//   node scripts/eval-lint.mjs [path/to/dist/index.js] --set dev|heldout [--jev] [--files-only] [--model jev-1.13.0] [--out results/lint-<set>-<date>.json]
//
// Reversals: rows of the contradiction and supersede sets, where a message reverses one labelled saved line and leaves
// the others standing. Each saved line is paired with the message, dated after it: the labelled pair is a clash, every
// other pair is not. These are chat messages, looser than the lines JEVMEM.md keeps, so they are the hard case.
//   dev: contradictions-dev, supersede-dev. heldout: supersede-heldout and heldout.jsonl.
// Clean files: every list of saved lines or rules in eval/*.jsonl, each as one JEVMEM.md. They were written as sets that
// stand together, so a clash reported in one is counted as a false alarm. Local check only.
//
// Instruction files: the projects of eval/guard-files-<set>.jsonl, each with its CLAUDE.md, AGENTS.md, Cursor rules and
// JEVMEM.md lines, written to stand together, so every clash reported is counted as a false alarm (all are listed).
//
// Without --jev nothing is sent. With --jev the same reversal pairs are asked of Jev (a TypeSafe key is needed).
// --files-only leaves the reversals out of what Jev is asked, for a run on the instruction files alone.
// A held-out set is run once, after the dev set: no change to the check after it is run.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const SET = opt("--set", "dev");
const JEV = args.includes("--jev");
const FILES = { dev: ["contradictions-dev", "supersede-dev"], heldout: ["supersede-heldout", "heldout"] }[SET];
if (!FILES) throw new Error("--set dev or heldout");
const lib = await import(pathToFileURL(path.resolve(args[0] && !args[0].startsWith("--") ? args[0] : "dist/index.js")).href);
const rows = (f) => fs.readFileSync(`eval/${f}.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const empty = fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-eval-lint-"));
const one = (s) => s.replace(/\s+/g, " ").trim();
const file = (ls) => ls.map((l, i) => `- [${l.kind ?? "constraint"}] ${one(l.text)}  <!-- id:l${i} ts:2026-01-${String(1 + (i % 28)).padStart(2, "0")}T00:00:00.000Z conf:1.00 -->`).join("\n");

// The reversal pairs.
const cases = FILES.flatMap((f) =>
  rows(f)
    .filter((r) => Array.isArray(r.existing) && r.existing.length && r.user)
    .map((r) => ({ set: f, user: one(r.user), existing: r.existing, target: r.contradicts ?? r.supersedes ?? r.label?.supersedes ?? null })),
);
const local = { clashes: 0, caught: 0, others: 0, falseAlarms: 0 };
const missedAlarms = [];
for (const c of cases)
  for (const e of c.existing) {
    const hit = lib.lintMemory(empty, file([e, { kind: "decision", text: c.user }])).findings.some((x) => x.check === "clash");
    if (e.id === c.target) (local.clashes++, (local.caught += hit));
    else (local.others++, (local.falseAlarms += hit), hit && missedAlarms.push(`${e.text} || ${c.user}`));
  }

// The clean files.
const clean = { files: 0, lines: 0, falseAlarms: [] };
const seen = new Set();
for (const f of fs.readdirSync("eval").filter((f) => f.endsWith(".jsonl")))
  for (const r of rows(f.replace(/\.jsonl$/, "")))
    for (const l of [r.existing, Array.isArray(r.lines) ? r.lines.filter((x) => !x.by) : null, r.type === "rules" ? r.rules : null]) {
      if (!Array.isArray(l) || l.length < 2 || !l[0]?.text) continue;
      const text = file(l);
      if (seen.has(text)) continue;
      seen.add(text);
      clean.files++;
      clean.lines += l.length;
      for (const x of lib.lintMemory(empty, text).findings) if (x.check === "clash") clean.falseAlarms.push(x.lines.map((y) => y.text).join(" || "));
    }

// The instruction files.
const projects = rows(`guard-files-${SET}`)
  .filter((r) => r.type === "project")
  .map((r) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-eval-lint-files-"));
    for (const [f, text] of Object.entries(r.files)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
    return { project: r.project, result: lib.lintMemory(root, file(r.jevmem ?? [])) };
  });
const files = { projects: projects.length, statements: projects.reduce((n, p) => n + p.result.memories.length, 0), clashes: projects.flatMap((p) => p.result.findings.filter((f) => f.check === "clash").map((f) => ({ project: p.project, lines: f.lines.map((l) => l.text) }))) };

const out = { set: SET, sources: FILES, date: new Date().toISOString().slice(0, 10), commit: execFileSync("git", ["rev-parse", "--short", "HEAD"]).toString().trim(), local: { ...local, falseAlarmPairs: missedAlarms }, clean, files };

if (JEV) {
  lib.loadEnvFallbacks?.(process.cwd());
  const model = opt("--model", "jev-1.13.0");
  const jev = lib.createJev({ model, usdPerMillionTokens: 0.042, cache: false, noLogFile: true, timeoutMs: 20_000 });
  const pairs = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (!args.includes("--files-only") && next < cases.length) {
        const c = cases[next++];
        const { memories } = lib.readNumbered(file([...c.existing, { kind: "decision", text: c.user }]));
        for (const m of memories) m.kind = "decision"; // every line is asked about, whatever its kind
        const last = memories.at(-1).id;
        const r = await lib.jevClashes(jev, memories, { min: 0, skip: (a, b) => a !== last && b !== last });
        for (const f of r.findings) {
          const e = c.existing[Number(f.lines.find((l) => l.id !== last).id.slice(1))];
          pairs.push({ clash: e.id === c.target, p: f.p, saved: e.text, message: c.user });
        }
      }
    }),
  );
  const asked = { pairs: 0, leftOut: 0, clashes: [] };
  await Promise.all(
    projects.map(async (p) => {
      const r = await lib.jevClashes(jev, p.result.memories, {});
      asked.pairs += r.asked;
      asked.leftOut += r.left;
      asked.clashes.push(...r.findings.map((f) => ({ project: p.project, p: f.p, lines: f.lines.map((l) => l.text) })));
    }),
  );
  files.jev = asked;
  const at = (min) => ({ min, caught: pairs.filter((p) => p.clash && p.p >= min).length, falseAlarms: pairs.filter((p) => !p.clash && p.p >= min).length });
  const log = jev.log.filter((l) => l.ok);
  out.jev = { model, clashes: pairs.filter((p) => p.clash).length, others: pairs.filter((p) => !p.clash).length, shipped: at(lib.CLASH_MIN), sweep: [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map(at), costUsd: log.reduce((n, l) => n + l.costUsd, 0), calls: log.length, wrong: pairs.filter((p) => p.clash !== p.p >= lib.CLASH_MIN).sort((a, b) => b.p - a.p) };
}
const target = opt("--out", `results/lint-${SET}-${out.date}${JEV ? "-jev" : ""}.json`);
fs.writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify({ ...out, jev: out.jev && { ...out.jev, wrong: out.jev.wrong.length } }, null, 2));
