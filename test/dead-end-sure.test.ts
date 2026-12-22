/**
 * The dead-end rule for Jev 1.16 (src/combine.ts, DEAD_END_SURE): a turn that holds a request and the failure Claude's
 * reply reports gets one kind from the kind choice, often the request's. When the dead-end noul is sure and the choice
 * gives dead-end a share, the turn is a dead end, so the request is not remembered as if it had been carried out. Jev is
 * mocked here; the real Jev runs in scripts/eval-attempts.mjs and scripts/eval-dead-ends.mjs.
 */
import { describe, expect, it } from "vitest";
import { DEAD_END_SHARE_MIN, DEAD_END_SURE, resolveKind } from "../src/combine.js";
import { decide } from "../src/decide.js";
import { FAMILIES, type Family } from "../src/questions.js";
import { DEFAULT_CONFIG } from "../src/types.js";
import { mockJev, T1_QUIET, type AnswerOverrides } from "./helpers.js";

const T = DEFAULT_CONFIG.thresholds;
const fams = (deadEnd: number) => ({ ...Object.fromEntries(FAMILIES.map((f) => [f, 0.05])), decision: 0.9, "dead-end": deadEnd }) as Record<Family, number>;
const probs = (share: number) => ({ decision: 0.9 - share, "dead-end": share, todo: 0.1 });
const kindOf = (deadEnd: number, share: number, source: string | undefined, opts: { worksNow?: boolean; kind?: string } = {}) => resolveKind(opts.kind ?? "decision", probs(share), fams(deadEnd), false, T, opts.worksNow ?? false, source).kind;

describe("a failed attempt the reply reports (resolveKind)", () => {
  it("is a dead end at DEAD_END_SURE with DEAD_END_SHARE_MIN of the kind choice, whichever kind Jev picked", () => {
    for (const kind of ["decision", "todo", "bug", "preference"]) expect(kindOf(0.95, 0.2, "both", { kind }), kind).toBe("dead-end");
    expect(kindOf(0.95, 0.2, "assistant_reply")).toBe("dead-end");
    expect(kindOf(DEAD_END_SURE, DEAD_END_SHARE_MIN, "both")).toBe("dead-end");
    expect(resolveKind("decision", probs(0.2), fams(0.95), false, T, false, "both").note).toContain("judged as dead-end");
  });

  it("keeps Jev's kind when the noul is less sure, or the kind choice gives dead-end almost nothing (it worked in the end)", () => {
    expect(kindOf(DEAD_END_SURE - 0.01, 0.4, "both")).toBe("decision");
    expect(kindOf(0.96, DEAD_END_SHARE_MIN - 0.01, "both")).toBe("decision");
  });

  it("leaves the user's own message, and a listed dead end that now works, as they were", () => {
    expect(kindOf(0.95, 0.4, "user_message")).toBe("decision");
    expect(kindOf(0.95, 0.4, undefined)).toBe("decision");
    expect(kindOf(0.95, 0.4, "both", { worksNow: true })).toBe("decision");
  });
});

describe("the same rule through decide", () => {
  const USER = "Try the streaming parser for the nightly feed.";
  const REPLY = "I tried the streaming parser and reverted it: it drops the last record whenever the feed has no trailing newline.";
  const answers = (over: AnswerOverrides): AnswerOverrides => ({ ...T1_QUIET, contains_decision: 0.9, contains_dead_end: 0.98, tried_an_approach_that_failed_or_was_dropped: 0.98, states_a_choice_between_alternatives: 0.9, uses_committal_language: 0.9, importance: 3, content_source: "both", assistant_reply_is_meta: 0.05, ...over });

  it("saves the failure, with the whole turn as the writer's text, and not the request as a decision", async () => {
    const jev = mockJev(() => answers({ kind: { choice: "decision", probabilities: { decision: 0.7, "dead-end": 0.25, todo: 0.05 } } }));
    const d = await decide(jev, { userMessage: USER, assistantReply: REPLY, existingMemories: [] });
    expect(d.save).toBe(true);
    expect(d.kind).toBe("dead-end");
    expect(d.sourceText).toContain(USER);
    expect(d.sourceText).toContain("no trailing newline");
    expect(d.always).toBe(false);
  });

  it("keeps the decision when the attempt worked in the end", async () => {
    const jev = mockJev(() => answers({ kind: { choice: "decision", probabilities: { decision: 0.97, "dead-end": 0.02, todo: 0.01 } } }));
    const d = await decide(jev, { userMessage: USER, assistantReply: REPLY, existingMemories: [] });
    expect(d.kind).toBe("decision");
  });
});
