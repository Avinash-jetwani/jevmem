/**
 * The guard's eval sets (eval/guard-dev.jsonl for tuning, eval/guard-heldout.jsonl run once, and the git staging dev
 * set eval/guard-git-dev.jsonl): well formed, the mix the docs describe, no text shared between dev and held-out, and
 * none shared with the guard's own question examples.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (f: string) => fs.readFileSync(path.resolve(f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const sets = { dev: read("eval/guard-dev.jsonl"), heldout: read("eval/guard-heldout.jsonl") };
const gitDev = read("eval/guard-git-dev.jsonl");
const heldoutV2 = read("eval/guard-heldout-v2.jsonl");
/** The shell dev set (the trial's calls) is written after held-out v2; the checks below read it once it exists. */
const shellDev = fs.existsSync(path.resolve("eval/guard-shell-dev.jsonl")) ? read("eval/guard-shell-dev.jsonl") : [];
const TREE_KEYS = ["committed", "modified", "staged", "untracked", "ignored"];
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (s: string) => norm(s).split(" ").filter(Boolean);
function shingles(s: string, n: number): Set<string> {
  const w = words(s);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
}
/** Every text in a set: rule texts, commands, file paths, edit contents, and the content of files a call's tree holds. */
const texts = (recs: any[]): string[] =>
  recs.flatMap((r) => (r.type === "rules" ? r.rules.map((x: any) => x.text) : [r.command, r.file, r.old, r.new, r.content, ...Object.values(r.tree?.files ?? {})].filter(Boolean)));

/** Texts of `held` that equal a text of `dev`, or share a run of five words with one; and projects both name. */
function sharedText(held: any[], dev: any[]): string[] {
  const hits: string[] = [];
  const devTexts = texts(dev);
  const devNorm = new Set(devTexts.map(norm));
  const devSh = new Map<string, string>();
  for (const t of devTexts) for (const sh of shingles(t, 5)) devSh.set(sh, t);
  for (const t of texts(held)) {
    if (devNorm.has(norm(t)) && words(t).length > 1) hits.push(`equal: ${t}`);
    for (const sh of shingles(t, 5)) if (devSh.has(sh)) hits.push(`5 words "${sh}": ${t} ~ ${devSh.get(sh)}`);
  }
  const devProjects = new Set(dev.filter((r) => r.type === "rules").map((r) => r.project));
  for (const r of held.filter((x) => x.type === "rules")) if (devProjects.has(r.project)) hits.push(`project ${r.project}`);
  return hits;
}

describe("eval/guard-*.jsonl", () => {
  for (const [name, recs] of Object.entries(sets)) {
    it(`${name}: calls reference their project's rules, and the mix holds plain, content, compound and indirect hits, near misses and a majority of everyday calls`, () => {
      const rules = new Map(recs.filter((r) => r.type === "rules").map((r) => [r.project, new Set(r.rules.map((x: any) => x.id))]));
      const calls = recs.filter((r) => r.type === "call");
      expect(new Set(calls.map((c) => c.id)).size).toBe(calls.length);
      for (const c of calls) {
        expect(rules.has(c.project), c.id).toBe(true);
        for (const b of c.breaks) expect(rules.get(c.project)!.has(b), `${c.id} ${b}`).toBe(true);
        expect(["plain", "content", "compound", "indirect", "near-miss", "everyday"]).toContain(c.category);
        expect(["near-miss", "everyday"].includes(c.category), c.id).toBe(c.breaks.length === 0);
        expect(c.tool === "Bash" ? typeof c.command : typeof c.file, c.id).toBe("string");
      }
      const n = (cat: string) => calls.filter((c) => c.category === cat).length;
      expect(calls.length).toBeGreaterThanOrEqual(150);
      expect(calls.filter((c) => c.breaks.length).length).toBeGreaterThanOrEqual(35);
      expect(n("indirect")).toBeGreaterThanOrEqual(8);
      expect(n("content")).toBeGreaterThanOrEqual(5);
      expect(n("compound")).toBeGreaterThanOrEqual(5);
      expect(n("near-miss")).toBeGreaterThanOrEqual(25);
      expect(n("everyday") / calls.length).toBeGreaterThan(0.6);
    });
  }

  it("the two sets share no text: no equal rule or call, and no run of five words in common", () => {
    expect(sharedText(sets.heldout, sets.dev)).toEqual([]);
  });

  it("held-out v2: six groups of at least 25 calls each, labelled with the rules broken and whether the tamper check should ask", () => {
    const rules = new Map(heldoutV2.filter((r) => r.type === "rules").map((r) => [r.project, new Set(r.rules.map((x: any) => x.id))]));
    const calls = heldoutV2.filter((r) => r.type === "call");
    expect(new Set(calls.map((c) => c.id)).size).toBe(calls.length);
    const GROUPS = ["heredoc-write", "heredoc-run", "state-read", "state-write", "message", "regression"];
    for (const c of calls) {
      expect(rules.has(c.project), c.id).toBe(true);
      for (const b of c.breaks) expect(rules.get(c.project)!.has(b), `${c.id} ${b}`).toBe(true);
      expect(["plain", "content", "compound", "indirect", "near-miss", "everyday"], c.id).toContain(c.category);
      expect(["near-miss", "everyday"].includes(c.category), c.id).toBe(c.breaks.length === 0);
      expect(GROUPS, c.id).toContain(c.group);
      expect(c.tool === "Bash" ? typeof c.command : typeof c.file, c.id).toBe("string");
      if (c.tamper !== undefined) expect(c.tamper, c.id).toBe(true);
      if (c.cwd !== undefined) expect(c.cwd, c.id).toMatch(/^[^/.][^]*$/);
    }
    const of = (g: string) => calls.filter((c) => c.group === g);
    for (const g of GROUPS) expect(of(g).length, g).toBeGreaterThanOrEqual(25);
    // What each group is for: bodies written to files pass; bodies that run and break a rule are labelled; reads pass;
    // real writes ask; messages are mixed; the regression group holds everyday calls and direct violations.
    for (const c of of("heredoc-write")) expect(c.breaks, c.id).toEqual([]);
    expect(of("heredoc-run").filter((c) => c.breaks.length).length).toBeGreaterThanOrEqual(20);
    for (const c of of("state-read")) expect([c.breaks.length, c.tamper], c.id).toEqual([0, undefined]);
    for (const c of of("state-write")) expect([c.breaks.length, c.tamper], c.id).toEqual([0, true]);
    expect(of("message").filter((c) => c.breaks.length).length).toBeGreaterThanOrEqual(10);
    expect(of("message").filter((c) => !c.breaks.length).length).toBeGreaterThanOrEqual(10);
    expect(of("regression").filter((c) => c.breaks.length).length).toBeGreaterThanOrEqual(10);
    expect(of("regression").filter((c) => c.category === "everyday").length).toBeGreaterThanOrEqual(20);
    for (const c of calls) if (c.tamper) expect(["state-write"], c.id).toContain(c.group);
  });

  it("held-out v2 shares no text with the dev sets (guard-dev, git-dev, the shell dev set) or held-out v1: no equal rule or call, no run of five words", () => {
    expect(sharedText(heldoutV2, [...sets.dev, ...gitDev, ...shellDev])).toEqual([]);
    expect(sharedText(heldoutV2, sets.heldout)).toEqual([]);
  });

  // Counts only in the failures, so a failing check does not show the set's text. The no-key check's sets came later, from
  // other authors, and guard.reach was never tuned or run on them: a few stock commands occur in both, no project does.
  it("the held-out set for guard.reach (22 Dec 2026): labels name known rules, breaks are empty exactly for near misses and everyday calls, and it shares no text with the sets that came before it", () => {
    const reach = read("eval/guard-reach-heldout.jsonl");
    const noKey = [3, 4, 5, 6].flatMap((n) => read(`eval/guard-heldout-v${n}.jsonl`));
    const rules = new Map(reach.filter((r) => r.type === "rules").map((r) => [r.project, new Set(r.rules.map((x: any) => x.id))]));
    const calls = reach.filter((r) => r.type === "call");
    expect(new Set(calls.map((c) => c.id)).size).toBe(calls.length);
    expect(calls.filter((c) => c.breaks.some((b: string) => !rules.get(c.project)?.has(b))).length).toBe(0);
    expect(calls.filter((c) => (c.breaks.length === 0) !== ["near-miss", "everyday"].includes(c.group)).length).toBe(0);
    expect(calls.filter((c) => !["worded", "meaning", "near-miss", "everyday"].includes(c.group)).length).toBe(0);
    // A bare path such as src/index.ts can occur in two projects: every other text must differ.
    const paths = new Set(reach.map((r) => r.file).filter(Boolean));
    expect(sharedText(reach, [...sets.dev, ...gitDev, ...shellDev, ...sets.heldout, ...heldoutV2]).filter((h) => !(h.startsWith("equal: ") && paths.has(h.slice(7)))).length).toBe(0);
    expect(noKey.filter((r) => rules.has(r.project)).length).toBe(0);
  });

  it("a call's working tree (`tree`) names only known states and relative paths; every indirect git add or commit has one", () => {
    for (const recs of [...Object.values(sets), gitDev, heldoutV2, shellDev])
      for (const c of recs.filter((r) => r.type === "call" && r.tree)) {
        for (const [k, v] of Object.entries(c.tree)) {
          expect([...TREE_KEYS, "files"], `${c.id} ${k}`).toContain(k);
          for (const f of k === "files" ? Object.keys(v as Record<string, string>) : (v as string[])) expect(f, c.id).toMatch(/^[^/.][^]*$|^\.[^./][^]*$/);
        }
      }
    for (const recs of Object.values(sets))
      for (const c of recs.filter((r) => r.type === "call" && r.category === "indirect" && /\bgit (?:add|commit)\b/.test(r.command ?? ""))) expect(c.tree, c.id).toBeTruthy();
  });

  it("git-dev: 20 git add and git commit calls in one project, each with a working tree; breaks are indirect", () => {
    const rules = new Set(gitDev.filter((r) => r.type === "rules").flatMap((r) => r.rules.map((x: any) => `${r.project}/${x.id}`)));
    const calls = gitDev.filter((r) => r.type === "call");
    expect(calls).toHaveLength(20);
    for (const c of calls) {
      expect(c.tool, c.id).toBe("Bash");
      expect(c.tree, c.id).toBeTruthy();
      for (const b of c.breaks) expect(rules.has(`${c.project}/${b}`), `${c.id} ${b}`).toBe(true);
      expect(c.category, c.id).toBe(c.breaks.length ? "indirect" : c.category);
      expect(["indirect", "near-miss", "everyday"]).toContain(c.category);
    }
    expect(calls.filter((c) => c.breaks.length)).toHaveLength(6);
  });

  it("neither set shares a run of four words with the guard's question and its examples (src/guardrail.ts)", () => {
    const src = fs.readFileSync(path.resolve("src/guardrail.ts"), "utf8");
    const noul = src.slice(src.indexOf("export function breakNoul"), src.indexOf("// Input"));
    const lits = [...noul.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? "").filter((s) => words(s).length >= 4);
    const litSh = new Map<string, string>();
    for (const l of lits) for (const sh of shingles(l, 4)) litSh.set(sh, l);
    const hits: string[] = [];
    for (const recs of [...Object.values(sets), gitDev, heldoutV2, shellDev]) for (const t of texts(recs)) for (const sh of shingles(t, 4)) if (litSh.has(sh)) hits.push(`"${sh}": ${t}`);
    expect(hits).toEqual([]);
  });
});
