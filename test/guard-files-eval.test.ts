/**
 * The instruction-file guard sets (eval/guard-files/README.md): eval/guard-files-dev.jsonl (tuned on) and
 * eval/guard-files-heldout.jsonl (run once). Every statement splitStatements makes has one label; the two sets share no
 * project, equal text or run of five words with each other or with the earlier guard sets; and the rule question's
 * examples share none with either.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { splitStatements } from "../src/import.js";
import { fileRuleNoul } from "../src/filerules.js";

const read = (f: string) => fs.readFileSync(path.resolve(f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const dev = read("eval/guard-files-dev.jsonl");
const held = read("eval/guard-files-heldout.jsonl");
const earlier = ["eval/guard-dev.jsonl", "eval/guard-heldout.jsonl", "eval/guard-heldout-v2.jsonl", "eval/guard-git-dev.jsonl", "eval/guard-shell-dev.jsonl", "eval/guard-design-notes-heldout.jsonl"].filter((f) => fs.existsSync(f)).flatMap(read);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (s: string) => norm(s).split(" ").filter(Boolean);
function shingles(s: string, n: number): Set<string> {
  const w = words(s);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
}
/** Every text of a set: statements (from the files), rule texts of other sets, commands, paths and contents. */
const texts = (recs: any[]): string[] =>
  recs.flatMap((r) =>
    r.type === "project"
      ? Object.values(r.files as Record<string, string>).flatMap((t) => splitStatements(t).map((s) => s.text))
      : r.type === "rules"
        ? r.rules.map((x: any) => x.text)
        : [r.command, r.old, r.new, r.content, ...Object.values(r.tree?.files ?? {})].filter((t) => typeof t === "string" && words(t).length >= 5),
  );
function shared(a: any[], b: any[]): string[] {
  const hits: string[] = [];
  const bSh = new Map<string, string>();
  for (const t of texts(b)) for (const sh of shingles(t, 5)) bSh.set(sh, t);
  for (const t of texts(a)) for (const sh of shingles(t, 5)) if (bSh.has(sh)) hits.push(`"${sh}": ${t.slice(0, 80)} ~ ${bSh.get(sh)!.slice(0, 80)}`);
  const names = new Set(b.map((r) => r.project).filter(Boolean));
  for (const r of a.filter((x) => x.type === "project")) if (names.has(r.project)) hits.push(`project ${r.project}`);
  return hits;
}

describe("eval/guard-files-*.jsonl", () => {
  for (const f of ["eval/guard-files-dev.jsonl", "eval/guard-files-heldout.jsonl"]) {
    it(`${f}: every statement has one label (as scripts/check-guard-files-set.mjs checks on dist)`, () => {
      const recs = read(f);
      for (const r of recs.filter((x) => x.type === "project")) {
        for (const [name, text] of Object.entries(r.files as Record<string, string>)) {
          for (const s of splitStatements(text)) {
            const hits = r.statements.filter((l: any) => l.file === name && s.text.toLowerCase().includes(String(l.has).toLowerCase()));
            expect(hits.length, `${r.project} ${name}:${s.line} ${s.text}`).toBe(1);
          }
        }
      }
    });
  }

  // The held-out set for guard.reach (22 Dec 2026): counts only in the failures, so a failing check does not show its text. The no-key check's sets came later, from
  // other authors, and guard.reach was never tuned or run on them: a few stock commands occur in both, no project does.
  it("eval/guard-files-reach-heldout.jsonl: shares nothing with the sets that came before it, and every statement has one label", () => {
    const reach = read("eval/guard-files-reach-heldout.jsonl");
    const noKey = [2, 3, 4, 5].flatMap((n) => read(`eval/guard-files-heldout-v${n}.jsonl`));
    expect(shared(reach, [...dev, ...held, ...earlier]).length).toBe(0);
    const projects = new Set(reach.map((r) => r.project));
    expect(noKey.filter((r) => projects.has(r.project)).length).toBe(0);
    let bad = 0;
    for (const r of reach.filter((x) => x.type === "project"))
      for (const [name, text] of Object.entries(r.files as Record<string, string>))
        for (const s of splitStatements(text)) if (r.statements.filter((l: any) => l.file === name && s.text.toLowerCase().includes(String(l.has).toLowerCase())).length !== 1) bad++;
    expect(bad).toBe(0);
  });

  it("the held-out set shares no project, equal text or five-word run with the dev set or the earlier guard sets", () => {
    expect(shared(held, dev)).toEqual([]);
    expect(shared(held, earlier)).toEqual([]);
  });

  it("the dev set shares none with the earlier guard sets", () => {
    expect(shared(dev, earlier)).toEqual([]);
  });

  it("the rule question's examples share no five-word run with either set", () => {
    const n = fileRuleNoul("f000000") as any;
    const examples: string[] = JSON.stringify(n).match(/"[^"]{20,}"/g)!.map((s) => s.slice(1, -1));
    const probe = [{ type: "rules", project: "-", rules: examples.map((text, i) => ({ id: String(i), text })) }];
    expect(shared(probe, [...dev, ...held])).toEqual([]);
  });
});
