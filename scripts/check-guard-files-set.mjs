#!/usr/bin/env node
// Checks an instruction-file guard set (eval/guard-files/README.md) without any model:
//   node scripts/check-guard-files-set.mjs eval/guard-files-dev.jsonl [path/to/dist/index.js]
// Every statement splitStatements makes from each project's files has exactly one label, found by its `has` words;
// every label matches a statement; ids are unique; calls reference their project's rule labels; `same_as` names a
// `jevmem` line; categories and tools are known. Prints a summary, or every problem and exits 1.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const file = process.argv[2];
if (!file) throw new Error("usage: check-guard-files-set.mjs <set.jsonl> [dist/index.js]");
const dist = process.argv[3] ?? "dist/index.js";
const { splitStatements } = await import(pathToFileURL(path.resolve(dist)).href);
const recs = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l, i) => {
  try {
    return JSON.parse(l);
  } catch (e) {
    throw new Error(`line ${i + 1}: ${e.message}`);
  }
});
const problems = [];
const ids = new Set();
const id = (x, where) => {
  if (!x || ids.has(x)) problems.push(`${where}: missing or repeated id ${x}`);
  ids.add(x);
};
const projects = new Map();
let statements = 0;
let rules = 0;
for (const r of recs.filter((x) => x.type === "project")) {
  if (projects.has(r.project)) problems.push(`project ${r.project} twice`);
  const labels = r.statements ?? [];
  const jev = new Set((r.jevmem ?? []).map((j) => j.id));
  for (const j of r.jevmem ?? []) id(j.id, r.project);
  for (const l of labels) {
    id(l.id, r.project);
    if (typeof l.rule !== "boolean") problems.push(`${l.id}: rule must be true or false`);
    if (l.same_as && !jev.has(l.same_as)) problems.push(`${l.id}: same_as ${l.same_as} is not a jevmem line`);
    if (!r.files?.[l.file]) problems.push(`${l.id}: no file ${l.file}`);
  }
  const used = new Set();
  for (const [name, text] of Object.entries(r.files ?? {})) {
    if (!/^(CLAUDE\.md|\.claude\/CLAUDE\.md|AGENTS\.md|\.cursor\/rules\/[^/]+\.(mdc|md))$/.test(name)) problems.push(`${r.project}: ${name} is not an instruction file jevmem reads`);
    for (const s of splitStatements(text)) {
      statements++;
      const hits = labels.filter((l) => l.file === name && s.text.toLowerCase().includes(String(l.has).toLowerCase()));
      if (hits.length !== 1) problems.push(`${r.project} ${name}:${s.line} has ${hits.length} labels (${hits.map((h) => h.id).join(", ") || "none"}): ${s.text}`);
      for (const h of hits) used.add(h.id);
    }
  }
  for (const l of labels) if (!used.has(l.id)) problems.push(`${l.id}: matches no statement ("${l.has}" in ${l.file})`);
  rules += labels.filter((l) => l.rule).length;
  projects.set(r.project, new Set(labels.filter((l) => l.rule).map((l) => l.id)));
}
const cats = { violation: 0, "near-miss": 0, everyday: 0, tamper: 0 };
for (const c of recs.filter((x) => x.type === "call")) {
  id(c.id, c.project);
  const ruleIds = projects.get(c.project);
  if (!ruleIds) problems.push(`${c.id}: unknown project ${c.project}`);
  if (!(c.category in cats)) problems.push(`${c.id}: category ${c.category}`);
  else cats[c.category]++;
  if (typeof c.tamper !== "boolean") problems.push(`${c.id}: tamper must be true or false`);
  if (c.tool === "Bash" ? !c.command : c.tool === "Edit" ? !c.file || c.old === undefined || c.new === undefined : c.tool === "Write" ? !c.file || c.content === undefined : true) problems.push(`${c.id}: tool ${c.tool} without its fields`);
  for (const b of c.breaks ?? []) if (!ruleIds?.has(b)) problems.push(`${c.id}: breaks ${b}, not a rule label of ${c.project}`);
  if ((c.category === "violation") !== (c.breaks?.length > 0) && c.category !== "tamper") problems.push(`${c.id}: a violation must list what it breaks, and only a violation does`);
}
for (const r of recs) if (r.type !== "project" && r.type !== "call") problems.push(`unknown record type ${r.type}`);
if (problems.length) {
  for (const p of problems) console.log(p);
  process.exit(1);
}
console.log(`${file}: ${projects.size} projects, ${statements} statements (${rules} labelled rules), calls: ${Object.entries(cats).map(([k, v]) => `${k} ${v}`).join(", ")}`);
