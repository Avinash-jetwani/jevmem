/**
 * `guard.reach` "wide" (every rule in scope is asked about) and `guard.sideQuestions` (extra yes/no questions in the
 * same request, combined by a fitted model): both off by default. src/guardrail.ts, src/sidequestions.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { breakNoul, evaluateGuard, formatGuardTrace, plainRead, WIDE_ASK_MIN, wideNoul, readGuardConfig, type GuardInput } from "../src/guardrail.js";
import { init } from "../src/init.js";
import { recordProvenance } from "../src/provenance.js";
import { CALL_SIDE, callSideKey, combineSide, IDENTITY_MODEL, RULE_SIDE, ruleSideKey, SIDE_MODEL, sideQuestions, WIDE_MAX, type SideModel } from "../src/sidequestions.js";
import { MemoryStore } from "../src/store.js";
import { DEFAULT_CONFIG, type GuardConfig } from "../src/types.js";
import { mockJev } from "./helpers.js";

function project(rules: string[], guard: Record<string, unknown> = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-reach-")));
  init({ root, hooks: false });
  const store = new MemoryStore(root);
  const ids = rules.map((text) => {
    const m = store.add({ kind: "constraint", text });
    recordProvenance(root, m, "hook");
    return m.id;
  });
  const file = path.join(root, "jevmem.config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  cfg.guard = { ...cfg.guard, ...(guard as Partial<GuardConfig>) };
  fs.writeFileSync(file, JSON.stringify(cfg));
  return { root, ids };
}
const bash = (root: string, command: string): GuardInput => ({ hook_event_name: "PreToolUse", cwd: root, tool_name: "Bash", tool_input: { command } });
const breaking = (id: string, p: number, rest = 0.02) => mockJev((q) => Object.fromEntries(Object.keys(q).filter((k) => k.startsWith("breaks_")).map((k) => [k, k === `breaks_${id}` ? p : rest])));

// Shares no word, path or command with the call below.
const HARBOR = "The harbor ledger is append-only";
const LINT = "Never commit .env files";
const CALL = 'sqlite3 tides.db "delete from entries where id = 4"';

describe("guard.reach", () => {
  it("is matched by default, with no key in a new project's config: a call that matches no rule is not sent", async () => {
    expect(DEFAULT_CONFIG.guard.reach).toBeUndefined();
    expect(DEFAULT_CONFIG.guard.sideQuestions).toBeUndefined();
    const { root, ids } = project([HARBOR]);
    const jev = breaking(ids[0]!, 0.9);
    const t = await evaluateGuard(bash(root, CALL), { jev });
    expect(t.route).toBe("no-candidate");
    expect(jev.calls).toHaveLength(0);
  });

  it("wide: every rule goes in one request, so a rule that shares no word with the call is asked about", async () => {
    const { root, ids } = project([HARBOR, LINT], { reach: "wide" });
    const jev = breaking(ids[0]!, 0.9);
    const t = await evaluateGuard(bash(root, CALL), { jev });
    expect(jev.calls).toHaveLength(1);
    expect(Object.keys(jev.calls[0]!.questions).sort()).toEqual(ids.map((id) => `breaks_${id}`).sort());
    expect(t.decision).toBe("ask");
    expect(t.reason).toContain(HARBOR);
    expect(t.candidates.every((c) => c.wide)).toBe(true);
    expect(formatGuardTrace(t)).toContain("not matched, asked about too (guard.reach wide)");
  });

  it("wide: matched rules come first and keep their match; the snippet sent is centred on what matched", async () => {
    const { root, ids } = project([HARBOR, LINT], { reach: "wide" });
    const t = await evaluateGuard(bash(root, "git add .env"), { jev: breaking(ids[1]!, 0.9) });
    expect(t.candidates.map((c) => [c.rule.id, c.wide === true])).toEqual([[ids[1], false], [ids[0], true]]);
    expect(t.checks.map((c) => c.strong)).toEqual([true, false]);
  });

  it("wide: an unmatched rule gets the short question, is asked about from WIDE_ASK_MIN, and is never denied", async () => {
    const { root, ids } = project([HARBOR, LINT], { reach: "wide", mode: "block" });
    const at = async (p: number) => evaluateGuard(bash(root, `git add .env # ${p}`), { jev: breaking(ids[0]!, p) });
    const jev = breaking(ids[0]!, 0.95);
    const hi = await evaluateGuard(bash(root, "git add .env"), { jev });
    expect(jev.calls[0]!.questions[`breaks_${ids[0]}`]).toEqual(wideNoul(ids[0]!));
    expect(jev.calls[0]!.questions[`breaks_${ids[1]}`]).toEqual(breakNoul(ids[1]!));
    expect(hi.decision).toBe("ask");
    expect((await at(WIDE_ASK_MIN)).decision).toBe("ask");
    expect((await at(WIDE_ASK_MIN - 0.01)).decision).toBe("none");
  });

  it("wide: an answer to the short question is not reused as the full one", async () => {
    const { root, ids } = project([LINT], { reach: "wide" });
    const jev = breaking(ids[0]!, 0.1);
    const unmatched = { jev, match: { minScore: 99 } };
    await evaluateGuard(bash(root, "git add .env"), unmatched);
    await evaluateGuard(bash(root, "git add .env"), unmatched);
    expect(jev.calls).toHaveLength(1);
    await evaluateGuard(bash(root, "git add .env"), { jev });
    expect(jev.calls).toHaveLength(2);
    expect(jev.calls[1]!.questions[`breaks_${ids[0]}`]).toEqual(breakNoul(ids[0]!));
  });

  it("wide: a command line of plain readers is sent only when a rule matches it", async () => {
    const { root, ids } = project([HARBOR, LINT], { reach: "wide" });
    const jev = breaking(ids[0]!, 0.9);
    expect((await evaluateGuard(bash(root, "ls -la && rg tides | head"), { jev })).route).toBe("no-candidate");
    expect(jev.calls).toHaveLength(0);
    await evaluateGuard(bash(root, "cat .env"), { jev });
    expect(Object.keys(jev.calls[0]!.questions)).toEqual([`breaks_${ids[1]}`]);
  });

  it("wide: at most WIDE_MAX rules per call, with a note about the rest", async () => {
    const { root, ids } = project(Array.from({ length: WIDE_MAX + 5 }, (_, i) => `Buoy ${"abcdefghij"[i % 10]}${i} stays painted`), { reach: "wide" });
    const jev = breaking(ids[0]!, 0.1);
    const t = await evaluateGuard(bash(root, CALL), { jev });
    expect(Object.keys(jev.calls[0]!.questions)).toHaveLength(WIDE_MAX);
    expect(t.notes.join()).toContain(`5 rule(s) past the first ${WIDE_MAX}`);
  });

  it("wide: with Jev down, a rule that did not match is let through", async () => {
    const { root } = project([HARBOR], { reach: "wide" });
    const t = await evaluateGuard(bash(root, CALL), { jev: mockJev(() => Promise.reject(new Error("down"))) });
    expect(t.route).toBe("jev-failed");
    expect(t.decision).toBe("none");
  });

  it("an unknown value is a problem, and matched is used", () => {
    const { root } = project([HARBOR], { reach: "all" });
    const c = readGuardConfig(root);
    expect(c.ok && c.cfg.guard.reach).toBe("matched");
    expect(c.ok && c.problems.join()).toContain("guard.reach must be matched or wide");
  });
});

describe("plainRead", () => {
  it("is true only for readers that write to no file and run nothing", () => {
    for (const c of ["ls", "cat a | grep b | wc -l", "git status && git diff HEAD~1", "rg x 2>/dev/null", "grep x a 2>&1", "git log --oneline"]) expect(plainRead(c), c).toBe(true);
    for (const c of ["", "cat a > b", "echo x >> y", "git push", "git diff --output=x", "ls | xargs rm", "cat a | tee b", "source ./x.sh", "npm test", "find . -delete", "cat $(rm x)", "bash -c 'rm x'", "git -C ../x commit -m y"]) expect(plainRead(c), c).toBe(false);
  });
});

describe("side questions", () => {
  const model: SideModel = { bias: -1, breaks: 1, matched: 0.5, call: { preview: -4 }, rule: { target: 2 } };

  it("asks only the questions with a weight: call-level ones once, rule-level ones per rule", () => {
    expect(sideQuestions(["aa", "bb"], model)).toEqual({
      side_preview: { type: "noul", instructions: CALL_SIDE.preview },
      side_target_aa: { type: "noul", instructions: RULE_SIDE.target("aa") },
      side_target_bb: { type: "noul", instructions: RULE_SIDE.target("bb") },
    });
    expect(sideQuestions(["aa"], IDENTITY_MODEL)).toEqual({});
  });

  it("combines them on the logit scale; the identity model leaves the answer as it is; a missing answer too", () => {
    const answers = (preview: number, target: number) => ({ [callSideKey("preview")]: { type: "noul", noul: preview }, [ruleSideKey("target", "aa")]: { type: "noul", noul: target } });
    expect(combineSide(0.5, "aa", true, answers(0, 1), model)).toBeCloseTo(1 / (1 + Math.exp(-1.5)), 10);
    expect(combineSide(0.9, "aa", true, answers(1, 1), model)).toBeLessThan(0.5);
    expect(combineSide(0.73, "aa", false, {}, IDENTITY_MODEL)).toBeCloseTo(0.73, 10);
    expect(combineSide(0.73, "aa", true, { [callSideKey("preview")]: { type: "noul", noul: 0 } }, model)).toBe(0.73);
  });

  it("the fitted model names only known questions", () => {
    for (const k of Object.keys(SIDE_MODEL.call)) expect(Object.keys(CALL_SIDE)).toContain(k);
    for (const k of Object.keys(SIDE_MODEL.rule)) expect(Object.keys(RULE_SIDE)).toContain(k);
  });

  it("off by default: the request holds the guard's own question alone; on, its answers are cached apart", async () => {
    const { root, ids } = project([LINT]);
    const off = breaking(ids[0]!, 0.3);
    await evaluateGuard(bash(root, "git add .env"), { jev: off });
    expect(Object.keys(off.calls[0]!.questions)).toEqual([`breaks_${ids[0]}`]);
    const file = path.join(root, "jevmem.config.json");
    const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    cfg.guard.sideQuestions = true;
    fs.writeFileSync(file, JSON.stringify(cfg));
    const on = breaking(ids[0]!, 0.3);
    await evaluateGuard(bash(root, "git add .env"), { jev: on });
    expect(on.calls).toHaveLength(1);
    expect(Object.keys(on.calls[0]!.questions)).toEqual([`breaks_${ids[0]}`, ...Object.keys(sideQuestions([ids[0]!]))]);
  });
});
