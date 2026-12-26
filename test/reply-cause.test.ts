/**
 * Jev 1.16 and later (docs/how-it-works.md): the reply is also read when it names the cause of a problem the user only
 * reported, a turn called a dead end without a reason is asked about once more before it is thrown away, and a dead end
 * that only the reply reports does not need an important user message when the same try would fail again. Up to Jev 1.13 nothing changes. Jev is mocked.
 */
import { describe, expect, it } from "vitest";
import { decide, FAILS_AGAIN_MIN, REPLY_ASK_CHARS, REPLY_CAUSE_MIN } from "../src/decide.js";
import { FAILS_AGAIN_NOUL, NO_REASON_CHOICE, REPLY_CAUSE_NOUL, REPLY_NOUL } from "../src/questions.js";
import { mockJev, SAVE_DECISION, T1_QUIET, type AnswerOverrides } from "./helpers.js";

const BUG: AnswerOverrides = { ...T1_QUIET, contains_bug_finding: 0.97, kind: "bug", importance: 3, content_source: "assistant_reply", assistant_reply_is_meta: 0.02 };
const NOTHING: AnswerOverrides = { ...T1_QUIET, kind: "none", importance: 0 };
const SYMPTOM = "The totals on the stock page are off since Monday.";
const CAUSE = "The totals summed the reserved rows twice, because the import now writes one row per warehouse. The query groups by item first now, and the page matches the sheet.";
const turn = (cause: number, plain: AnswerOverrides, withReply: AnswerOverrides, model?: string) =>
  mockJev((q, state: any) => (REPLY_NOUL in q ? { [REPLY_NOUL]: 0.02, [REPLY_CAUSE_NOUL]: cause } : "assistant_reply" in state ? withReply : plain), model);
const memories = [{ id: "m1", kind: "decision" as const, text: "The stock page reads from the replica" }];

describe("a reply that names the cause of a problem", () => {
  it("is read at REPLY_CAUSE_MIN, so the bug is saved from the reply", async () => {
    const d = await decide(turn(REPLY_CAUSE_MIN, NOTHING, BUG), { userMessage: SYMPTOM, assistantReply: CAUSE, existingMemories: [] });
    expect([d.save, d.kind, d.source, d.assistantIncluded]).toEqual([true, "bug", "assistant_reply", true]);
    const below = await decide(turn(REPLY_CAUSE_MIN - 0.01, NOTHING, BUG), { userMessage: SYMPTOM, assistantReply: CAUSE, existingMemories: [] });
    expect([below.save, below.assistantIncluded]).toEqual([false, false]);
  });

  it("asks nothing about a short reply, and nothing up to Jev 1.13", async () => {
    const short = turn(0.99, NOTHING, BUG);
    await decide(short, { userMessage: SYMPTOM, assistantReply: "x".repeat(REPLY_ASK_CHARS - 1), existingMemories: [] });
    const old = turn(0.99, NOTHING, BUG, "jev-1.13.0");
    await decide(old, { userMessage: SYMPTOM, assistantReply: CAUSE, existingMemories: [] });
    for (const jev of [short, old]) expect(jev.calls.some((c) => REPLY_NOUL in c.questions)).toBe(false);
  });

  it("never crosses out a listed line: only the user's words do", async () => {
    const against = { ...BUG, contradicts_existing_memory: 0.95, touches_memory_id: "m1" };
    const d = await decide(turn(0.99, NOTHING, against), { userMessage: SYMPTOM, assistantReply: CAUSE, existingMemories: memories });
    expect([d.save, d.contradiction]).toEqual([true, false]);
  });

  it("does not replace a choice the user states, and never loses what the user's message gave", async () => {
    const both = await decide(turn(0.99, SAVE_DECISION, { ...BUG, content_source: "both" }), { userMessage: SYMPTOM, assistantReply: CAUSE, existingMemories: [] });
    expect([both.save, both.kind]).toEqual([true, "decision"]);
    const lost = await decide(turn(0.99, { ...BUG }, NOTHING), { userMessage: SYMPTOM, assistantReply: CAUSE, existingMemories: [] });
    expect([lost.save, lost.kind]).toEqual([true, "bug"]);
    // Up to Jev 1.13 a reply that reports a failed attempt still has the last word, as before.
    for (const [model, save] of [["jev-1.13.0", false], ["jev-1.16.0", true]] as const) {
      const jev = mockJev((q, state: any) => (REPLY_NOUL in q ? { [REPLY_NOUL]: 0.9 } : "assistant_reply" in state ? NOTHING : BUG), model);
      const d = await decide(jev, { userMessage: "Switch the stock page to the grouped query, the totals are off.", assistantReply: CAUSE, existingMemories: [] });
      expect([model, d.save]).toEqual([model, save]);
    }
  });
});

describe("a dead end without a reason", () => {
  const noReason = (what: string, extra: AnswerOverrides = {}): AnswerOverrides => ({ ...T1_QUIET, contains_dead_end: 0.05, contains_decision: 0.98, kind: { choice: "dead-end", probabilities: { "dead-end": 0.8, decision: 0.12, bug: 0.08 } }, importance: 3, [NO_REASON_CHOICE]: what, ...extra });
  const asked = (jev: ReturnType<typeof mockJev>) => jev.calls.filter((c) => NO_REASON_CHOICE in c.questions).length;
  const user = "Take the map preview out again, we are not doing that.";

  it("is saved as a decision when the user drops it now, and still skipped when it is an old try or a passing failure", async () => {
    for (const [what, save] of [["dropped_now", true], ["old_try", false], ["passed", false]] as const) {
      const jev = mockJev(() => noReason(what));
      const d = await decide(jev, { userMessage: user, existingMemories: [] });
      expect([what, d.save, asked(jev)]).toEqual([what, save, 1]);
      if (save) expect(d.kind).toBe("decision");
    }
  });

  it("is not asked about up to Jev 1.13, or when the reason is there", async () => {
    const old = mockJev(() => noReason("dropped_now"), "jev-1.13.0");
    expect((await decide(old, { userMessage: user, existingMemories: [] })).save).toBe(false);
    const reason = mockJev(() => noReason("dropped_now", { contains_dead_end: 0.95, tried_an_approach_that_failed_or_was_dropped: 0.95 }));
    expect((await decide(reason, { userMessage: user, existingMemories: [] })).kind).toBe("dead-end");
    expect([asked(old), asked(reason)]).toEqual([0, 0]);
  });
});

describe("a dead end that only the reply reports", () => {
  const REPLY: AnswerOverrides = { ...T1_QUIET, contains_dead_end: 0.95, tried_an_approach_that_failed_or_was_dropped: 0.95, kind: "dead-end", importance: 0, content_source: "assistant_reply", assistant_reply_is_meta: 0.02 };
  const input = { userMessage: "How did the captions go?", assistantReply: "I tried the hosted captions and dropped them: they drift by two seconds after ten minutes.", existingMemories: [] };
  const again = (p: number, more: AnswerOverrides = {}): AnswerOverrides => ({ ...REPLY, ...more, [FAILS_AGAIN_NOUL]: p });
  const asked = (jev: ReturnType<typeof mockJev>) => jev.calls.filter((c) => FAILS_AGAIN_NOUL in c.questions).length;

  it("is saved although the user's question is not important, on Jev 1.16 only", async () => {
    expect((await decide(mockJev(() => again(FAILS_AGAIN_MIN)), input)).save).toBe(true);
    const old = mockJev(() => again(0.99), "jev-1.13.0");
    expect([(await decide(old, input)).save, asked(old)]).toEqual([false, 0]);
    expect((await decide(mockJev(() => again(0.99, { content_source: "user_message" })), input)).save).toBe(false);
  });

  it("is skipped when it was a detour of the session: the same try would not fail again", async () => {
    const jev = mockJev(() => again(FAILS_AGAIN_MIN - 0.01));
    const d = await decide(jev, { userMessage: "How many invoices are open?", assistantReply: "There are 212. My first command ran in the wrong folder, so I repeated it from the root.", existingMemories: [] });
    expect([d.save, asked(jev)]).toEqual([false, 1]);
    // The question gets the user's message and the reply, nothing else.
    expect(Object.keys(jev.calls.find((c) => FAILS_AGAIN_NOUL in c.questions)!.state as object).sort()).toEqual(["assistant_reply", "user_message"]);
  });

  it("is asked about only when the save depends on it", async () => {
    for (const more of [{ importance: 3 }, { contains_dead_end: 0.05, tried_an_approach_that_failed_or_was_dropped: 0.05 }, { kind: "none" }] as AnswerOverrides[]) {
      const jev = mockJev(() => again(0.01, more));
      await decide(jev, input);
      expect([more, asked(jev)]).toEqual([more, 0]);
    }
  });
});
