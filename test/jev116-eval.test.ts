/**
 * The held-out sets of the move to Jev 1.16 (docs/benchmark.md), run once each on the finished build, by hands that had
 * not read the questions, the cut-offs or the other held-out sets: whole turns (eval/turns-heldout-v2.jsonl), attempts
 * told by the reply (eval/attempts-heldout-v2.jsonl), things that work now, next to ones that were dropped or passed on a
 * retry (eval/works-now-heldout.jsonl; tuned on eval/works-now-dev.jsonl), and what the saved line says (eval/lines-heldout-v2.jsonl).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NEW_KINDS } from "../src/types.js";

const read = (f: string) => fs.readFileSync(path.join("eval", f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const SETS: Record<string, any[]> = Object.fromEntries(["turns-heldout-v2.jsonl", "attempts-heldout-v2.jsonl", "lines-heldout-v2.jsonl", "works-now-heldout.jsonl"].map((f) => [f, read(f)]));
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
function shingles(s: string, n: number): string[] {
  const w = words(s);
  return w.slice(n - 1).map((_, i) => w.slice(i, i + n).join(" "));
}

describe("the held-out sets of the move to Jev 1.16", () => {
  it("hold the counts the docs give", () => {
    expect(Object.values(SETS).map((r) => r.length)).toEqual([100, 60, 60, 60]);
  });

  for (const [file, rows] of Object.entries(SETS)) {
    it(`${file}: every row is a whole turn with a usable label`, () => {
      expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
      for (const r of rows) {
        expect(typeof r.user === "string" && r.user.length > 0, r.id).toBe(true);
        expect(r.existing.length, r.id).toBeGreaterThanOrEqual(2);
        if (r.label.save) expect(NEW_KINDS, r.id).toContain(r.label.kind);
        const said = `${r.user}\n${r.assistant ?? ""}`.toLowerCase();
        for (const k of [...(r.factKeys ?? []), ...(r.reasonKeys ?? []), ...(r.ruleKeys ?? [])]) expect(said.includes(k.toLowerCase()), `${r.id} key`).toBe(true);
        if (r.contradicts) expect(r.existing.map((m: any) => m.id), r.id).toContain(r.contradicts);
      }
    });

    it(`${file}: shares no 8-word run with a set that was tuned on or run before`, () => {
      const seen = new Set<string>();
      for (const f of fs.readdirSync("eval").filter((f) => f.endsWith(".jsonl") && !(f in SETS)))
        for (const r of read(f)) for (const t of [r.user, r.assistant, r.text]) if (typeof t === "string") for (const s of shingles(t, 8)) seen.add(s);
      const shared = rows.filter((r) => [r.user, r.assistant ?? ""].some((t) => shingles(t, 8).some((s) => seen.has(s)))).map((r) => r.id);
      expect(shared).toEqual([]);
    });
  }
});
