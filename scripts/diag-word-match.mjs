#!/usr/bin/env node
// What recall's fallback injects when Jev is slow, on the retrieval sets, offline: no Jev call.
//
//   node scripts/diag-word-match.mjs --build now=. [--build before=<package dir>] --set eval/recall-dev.jsonl [--set …] [--out results/<name>.json]
//
// When the prompt hook's Jev call fails or runs past jev.recallTimeoutMs, the prompt gets the lines `wordMatch` picks
// (src/recall.ts). This scores that pick alone, for one or more builds (folders with dist/index.js), as if every prompt
// had fallen back: needed lines found, background lines (`ok` in the set), lines nobody needed, and unrelated prompts
// that got a line. Every live line counts as served (the sets' lines are all verified); superseded lines are never
// candidates. Prints and writes totals only.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const all = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []));
const sets = all("--set");
const builds = [];
for (const b of all("--build")) {
  const i = b.indexOf("=");
  builds.push({ label: b.slice(0, i), lib: await import(pathToFileURL(path.resolve(b.slice(i + 1), "dist/index.js")).href) });
}
if (!sets.length || !builds.length) throw new Error("give at least one --build <label>=<package dir> and one --set <file>");

const empty = () => ({ prompts: 0, needed: 0, found: 0, background: 0, extra: 0, prompts_that_should_get_nothing: 0, of_those_got_a_line: 0 });
const add = (a, b) => Object.keys(a).forEach((k) => (a[k] += b[k]));

function score(lib, file) {
  const rows = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const files = new Map(rows.filter((r) => r.row === "file").map((f) => [f.id, f]));
  const total = empty();
  for (const p of rows.filter((r) => r.row === "prompt")) {
    const f = files.get(p.file);
    const keyOf = new Map(f.lines.map((l) => [l.id, l.key]));
    const live = f.lines.filter((l) => l.kind !== "superseded").map((l) => ({ id: l.id, kind: l.kind, text: l.text, ts: l.ts, conf: l.conf }));
    const keys = lib.wordMatch(p.prompt, live, { topK: lib.DEFAULT_CONFIG.thresholds.recallTopK }).map((r) => keyOf.get(r.memory.id));
    const found = keys.filter((k) => p.want.includes(k)).length;
    const background = keys.filter((k) => !p.want.includes(k) && (p.ok ?? []).includes(k)).length;
    const nothing = p.type === "unrelated" ? 1 : 0;
    add(total, { prompts: 1, needed: p.want.length, found, background, extra: keys.length - found - background, prompts_that_should_get_nothing: nothing, of_those_got_a_line: nothing && keys.length ? 1 : 0 });
  }
  return total;
}

const results = {};
for (const b of builds) {
  const together = empty();
  results[b.label] = {};
  for (const s of sets) {
    const r = score(b.lib, s);
    results[b.label][path.basename(s)] = r;
    add(together, r);
  }
  if (sets.length > 1) results[b.label].together = together;
  for (const [s, r] of Object.entries(results[b.label])) console.log(`${b.label}  ${s}: found ${r.found}/${r.needed}, extra ${r.extra}, background ${r.background}, unrelated ${r.of_those_got_a_line}/${r.prompts_that_should_get_nothing}`);
}
const out = all("--out")[0];
if (out) fs.writeFileSync(out, JSON.stringify({ kind: "word-match", date: new Date().toISOString().slice(0, 10), method: "Offline, no Jev call: each build's wordMatch over the live lines of each prompt's file, scored as if every prompt had fallen back.", results }, null, 1) + "\n");
