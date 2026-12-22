/**
 * A project whose jevmem.config.json names an older Jev keeps the kind question and the cut-offs tuned on it; 1.16 and
 * later get the new ones (src/model.ts). Jev is mocked here; the evals in scripts/ run the real one.
 */
import { describe, expect, it } from "vitest";
import { evaluatePolicy } from "../src/combine.js";
import { parseConfig } from "../src/config.js";
import { decide, REPLY_MIN, REPLY_MIN_BEFORE_116 } from "../src/decide.js";
import { createJev } from "../src/jev.js";
import { examplesByTier } from "../src/labels.js";
import { beforeJev116 } from "../src/model.js";
import { buildDecideQuestions, buildTier1Questions, FAMILIES, REPLY_NOUL } from "../src/questions.js";
import { RELEVANCE_SURE, RELEVANCE_SURE_BEFORE_116, selectForPrompt } from "../src/recall.js";
import { DEFAULT_CONFIG } from "../src/types.js";
import { mockJev, SAVE_DECISION } from "./helpers.js";

const kindQuestions = (model?: string, withAssistant = true) =>
  [buildTier1Questions([], { withAssistant, model }), buildDecideQuestions([], { withAssistant, model })].map((q) => JSON.stringify((q as any).kind));

describe("which Jev a project names", () => {
  it("tells 1.13 and 1.14 from 1.16, later releases, aliases and no name", () => {
    for (const m of ["jev-1.13.0", "jev-1.14.0", "jev-1.9.2", "jev-0.30.0"]) expect(beforeJev116(m), m).toBe(true);
    for (const m of [DEFAULT_CONFIG.jev.model, "jev-1.16.0", "jev-1.20.1", "jev-2.0.0", "jev-latest", "", undefined]) expect(beforeJev116(m), String(m)).toBe(false);
  });

  it("is on the caller createJev makes, as the config names it", () => {
    expect(createJev({ apiKey: "test", model: "jev-1.13.0" }).model).toBe("jev-1.13.0");
  });

  it("changes the kind question only when Claude's reply is in the request", () => {
    for (const q of kindQuestions("jev-1.16.0")) expect(q).toContain("does this turn leave");
    for (const q of kindQuestions("jev-1.13.0")) expect(q).not.toContain("does this turn leave");
    for (const q of kindQuestions("jev-1.16.0", false)) expect(q).not.toContain("does this turn leave");
    // The compact criteria say that something that works now is no dead end; the full ones always did.
    expect(kindQuestions("jev-1.16.0", false)[0]).toContain("works now that it was changed");
    expect(kindQuestions("jev-1.13.0", false)[0]).not.toContain("works now");
  });

  it("asks importance about the user message on both", () => {
    for (const model of ["jev-1.13.0", "jev-1.16.0"]) expect(JSON.stringify((buildTier1Questions([], { withAssistant: true, model }) as any).importance)).toContain("remember the user message");
  });

  it("sets when decide reads the reply: 0.4 on 1.16, 0.5 before", async () => {
    const readAt = async (noul: number, model: string) => {
      const jev = mockJev((q) => (REPLY_NOUL in q ? { [REPLY_NOUL]: noul } : SAVE_DECISION), model);
      const d = await decide(jev, { userMessage: "Switch the thumbnail decoder to the new library on the detail screen.", assistantReply: "I switched it and scrolled the gallery once, and frames dropped badly because it decoded the originals at full size, so the old decoder is back.", existingMemories: [] });
      expect(d.replyNoul).toBe(noul);
      return d.assistantIncluded;
    };
    expect([REPLY_MIN, REPLY_MIN_BEFORE_116]).toEqual([0.4, 0.5]);
    expect(await readAt(0.45, "jev-1.16.0")).toBe(true);
    expect(await readAt(0.45, "jev-1.13.0")).toBe(false);
    expect(await readAt(0.5, "jev-1.13.0")).toBe(true);
  });

  it("sets how sure recall must be of a line the choice gave nothing: 0.99 on 1.16, 0.97 before", () => {
    const row = { memory: { id: "m" }, choiceProbability: 0, relevance: 0.98, injection: null } as any;
    const opts = { topK: 5, min: 0.03, relevanceMin: 0.8 };
    expect([RELEVANCE_SURE, RELEVANCE_SURE_BEFORE_116]).toEqual([0.99, 0.97]);
    expect(selectForPrompt([row], { ...opts, model: "jev-1.16.0" })).toEqual([]);
    expect(selectForPrompt([row], { ...opts, model: "jev-1.13.0" })).toEqual([row]);
  });

  it("counts a turn as useful from importance 1.25 on 1.16, from 1.5 before", () => {
    const families = Object.fromEntries(FAMILIES.map((f) => [f, f === "decision" ? 0.9 : 0])) as any;
    const saves = (importanceScore: number, model?: string) => evaluatePolicy({ kindChoice: "decision", importanceScore, model, families, touchesMemoryId: "none" }, DEFAULT_CONFIG.thresholds);
    expect(saves(1.25, "jev-1.16.0")).toMatchObject({ save: true, importance: "useful" });
    expect(saves(1.24, "jev-1.16.0")).toMatchObject({ save: false, importance: "minor" });
    expect(saves(1.5, "jev-1.13.0").save).toBe(true);
    expect(saves(1.49, "jev-1.13.0").save).toBe(false);
  });

  it("is recorded with a decision, so fit reads old labels as 1.13's", async () => {
    const d = await decide(mockJev(() => SAVE_DECISION, "jev-1.16.0"), { userMessage: "We use pnpm here.", existingMemories: [] });
    expect(d.model).toBe("jev-1.16.0");
    const label = (model?: string) => ({ ts: "", source: "right", hash: "h", message: "m", label: { save: true, kind: "decision" }, answers: { tier: 1, nouls: {}, kindChoice: "decision", importanceScore: 1.3, touchesMemoryId: "none", families: {}, model } }) as any;
    expect(examplesByTier([label(), label("jev-1.16.0")]).tier1.map((e) => e.model)).toEqual(["jev-1.13.0", "jev-1.16.0"]);
  });

  it("sets the defaults a config file leaves out", () => {
    const of = (jev: object, thresholds = {}) => parseConfig(JSON.stringify({ jev, thresholds })).thresholds;
    expect(of({ model: "jev-1.13.0" })).toMatchObject({ alwaysMin: 0.5, recallChoiceMin: 0.03 });
    expect(of({ model: "jev-1.13.0" }, { alwaysMin: 0.6 }).alwaysMin).toBe(0.6);
    expect(of({ model: "jev-1.16.0" })).toEqual(DEFAULT_CONFIG.thresholds);
    expect(of({})).toEqual(DEFAULT_CONFIG.thresholds);
    const blockMin = (file: object) => parseConfig(JSON.stringify(file)).guard.blockMin;
    expect([blockMin({}), blockMin({ jev: { model: "jev-1.13.0" } })]).toEqual([0.97, 0.9]);
    expect(blockMin({ jev: { model: "jev-1.16.0" }, guard: { blockMin: 0.9 } })).toBe(0.9);
  });
});
