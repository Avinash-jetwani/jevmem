import type { JevCaller } from "./jev.js";
import { beforeJev116 } from "./model.js";
import { combine, defaultWeights, evaluatePolicy, mergeWeights, resolveKind, supersedeTarget, type PolicyInput, type Weights } from "./combine.js";
import { ALWAYS_NOUL, ATOMIC_NOULS, atomicNoulsFor, buildDecideQuestions, buildReplyQuestions, REPLY_CAUSE_NOUL, buildNoReasonQuestions, NO_REASON_CHOICE, buildFailsAgainQuestions, FAILS_AGAIN_NOUL, buildTier1Questions, DUP_NOUL, NEW_REASON_NOUL, REPLY_NOUL, RETEST_CHOICE, RETEST_NOUL, TIER1_INJECTION_NOULS, TIER1_KIND_NOULS, tier1Families, tier1NoulsFor, WORKS_NOW_CHOICE, WORKS_NOW_NOUL, type Family } from "./questions.js";
import { scrubSecrets } from "./scrub.js";
import { mergeTurn } from "./transcript.js";
import { DEFAULT_CONFIG, type BorderlineRule, type Importance, type Kind, type Memory, type Thresholds, type TiersConfig } from "./types.js";

export { evaluatePolicy } from "./combine.js";
export { buildDecideQuestions, buildTier1Questions, NOUL_NAMES, ATOMIC_NOULS, TIER1_NOULS } from "./questions.js";
export type { NoulName } from "./questions.js";

export interface DecideInput {
  /**
   * The new turn. Either give `userMessage` (+ optional `assistantReply`), or a merged `message` in the
   * `USER: …\n\nASSISTANT: …` form produced by `mergeTurn`, which is split back into the two parts.
   */
  message?: string;
  userMessage?: string;
  assistantReply?: string;
  /** The previous two turns at most. Jev accuracy drops with irrelevant context, so keep it short. */
  recentContext?: string;
  /** Live memories; used for `touches_memory_id`. Pre-filtered to `maxIds` by keyword overlap when larger. */
  existingMemories: Pick<Memory, "id" | "kind" | "text">[];
}

export interface DecideOptions {
  thresholds?: Partial<Thresholds>;
  weights?: Partial<Record<string, { bias: number; w: Record<string, number> }>>;
  tiers?: Partial<TiersConfig>;
  maxIds?: number;
  timeoutMs?: number;
  /** Max characters of `message` sent to Jev. */
  maxMessageChars?: number;
  maxContextChars?: number;
  /**
   * Ask the reply question (0.6.6) on a turn where the reply would not otherwise be read: a small request of its own,
   * beside the usual one. `false` turns it off (`jev.askAboutReply` in jevmem.config.json): decide then reads the reply
   * only as 0.6.5 did. Default on.
   */
  askAboutReply?: boolean;
}

/** What one tier answered, kept for `why` and `fit`. */
export interface TierAnswers {
  tier: 1 | 2;
  nouls: Record<string, number>;
  families: Record<Family, number>;
  kind: string;
  kindProbabilities: Record<string, number>;
  kindConfidence: number;
  importanceScore: number;
  importanceConfidence: number;
  touchesMemoryId: string;
  /** The works-now noul and choice (asked only when the state lists a live dead end), else null. */
  worksNow: WorksNow | null;
  /** The retest nouls and choice (asked with the works-now ones), else null. */
  retest: Retest | null;
  /** The restatement question (0.7.0), asked when the state lists memories: its answer and the listed line picked, else null. */
  duplicate: { noul: number; id: string | null } | null;
  /** The always-on question (0.7.1): is the message a standing rule for how any work in this project is done? */
  always: number;
  /** The policy outcome using this tier's answers alone. */
  save: boolean;
  reason: string;
  usage: { inputTokens: number; outputTokens: number };
  cacheHit: boolean;
}

/** What Jev answered about the live dead-end lines: does the turn show one now works, and which (docs/dead-ends.md). */
export interface WorksNow {
  noul: number;
  choice: string;
  /** The dead-end line the turn supersedes because it now works (noul at `contradictionMin`, a listed id chosen), or null. */
  id: string | null;
}

/**
 * What Jev answered about a listed dead end tried again (docs/dead-ends.md): did it fail again, which line, and does the
 * turn give a new reason. `id` is the dead-end line when the noul is at `contradictionMin` and a listed id is chosen.
 */
export interface Retest {
  noul: number;
  choice: string;
  /** The new-reason noul: at NEW_REASON_MIN the turn gives a reason the line does not. */
  newReason: number;
  id: string | null;
  /** True when `id` is set and the reason is the one the line already gives: nothing new to save. */
  same: boolean;
}

/** The new-reason noul at or above which a retest that failed again adds a reason the dead-end line does not give. */
export const NEW_REASON_MIN = 0.5;

export interface Decision {
  save: boolean;
  kind: Kind | "none";
  importance: Importance;
  importanceScore: number;
  /** The Jev model that answered: `fit` reads the importance score by it. */
  model?: string;
  /** True when the turn supersedes `touchesMemoryId`. */
  contradiction: boolean;
  /** The line the turn supersedes when `contradiction` is true, else the line Jev said the turn touches (or null). */
  touchesMemoryId: string | null;
  /** The works-now answer, when the state listed a live dead end. */
  worksNow: WorksNow | null;
  /** The retest answer, when the state listed a live dead end. */
  retest: Retest | null;
  /**
   * Dedupe on save (0.7.0): the restatement question's answer, the listed line picked, and whether the turn was skipped
   * as a duplicate of it. Absent when the state listed no memory.
   */
  duplicate?: { noul: number; id: string | null; applied: boolean };
  /** The live line the turn restates, when it was skipped as its duplicate (docs/how-it-works.md). */
  duplicateOf: string | null;
  /** The always-on question's answer (0.7.1), and whether the saved line is marked always-on (at `alwaysMin`, on a kind that can be a rule). */
  alwaysNoul: number;
  always: boolean;
  /** The nouls of the tier that produced the final answer. */
  nouls: Record<string, number>;
  /** Family scores of the tier that produced the final answer. */
  families: Record<Family, number>;
  /** max over the six kind families; the "is there anything here" score. */
  content: number;
  kindProbabilities: Record<string, number>;
  confidence: number;
  /** Human-readable reason for the save/skip outcome. */
  reason: string;
  /** Total over both tiers. */
  usage: { inputTokens: number; outputTokens: number };
  cacheHit: boolean;
  /** The thresholds that were applied, so `why` can show what was cleared. */
  thresholds: Thresholds;
  /** Where the saved content comes from. `user_message` unless the assistant reply was in the state and Jev said otherwise. */
  source: "user_message" | "assistant_reply" | "both" | "none";
  /**
   * True when the assistant reply was in the state of the request that decided the turn (a question, a reported
   * attempt, a turn about a live dead end, or the reply question said it reports a failed attempt).
   */
  assistantIncluded: boolean;
  /**
   * The reply question's answer, when it was asked (0.6.6): how surely the reply reports a failed attempt and why. At
   * REPLY_MIN or more the turn was decided again with the reply in the state (unless the user's own message already
   * gave a dead end). Absent when the reply was already in the state, there was no reply, or the question is off.
   */
  replyNoul?: number;
  /**
   * The text the writer should condense: the assistant reply when `source` is `assistant_reply`, else the user message.
   * For a dead end with `source` `both`, the whole turn: what was tried is often in the request, why it failed in the reply.
   */
  sourceText: string;
  /** Which tier's answer is final. */
  tier: 1 | 2;
  mode: TiersConfig["mode"];
  escalated: boolean;
  escalationReasons: string[];
  tier1?: TierAnswers;
  tier2?: TierAnswers;
}

const STOPWORDS = new Set(
  "a an the and or but if then else for to of in on at by with from as is are was were be been being it its this that these those we you i they he she our your their not no yes do does did done have has had will would can could should may might must use using used let lets so also just into over under about".split(" "),
);

export function keywords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  );
}

/** Keep the `max` memories with the most keyword overlap with `message` (ties: most recent last in file wins). */
export function prefilterByOverlap<M extends Pick<Memory, "text">>(message: string, memories: M[], max: number): M[] {
  if (memories.length <= max) return memories;
  const kw = keywords(message);
  const scored = memories.map((m, i) => {
    let overlap = 0;
    for (const w of keywords(m.text)) if (kw.has(w)) overlap++;
    return { m, i, overlap };
  });
  scored.sort((a, b) => b.overlap - a.overlap || b.i - a.i);
  return scored.slice(0, max).map((s) => s.m);
}

export function resolveWeights(patch?: DecideOptions["weights"]): Weights {
  return mergeWeights(defaultWeights(), patch);
}

/** Split a `mergeTurn` string back into its parts. Plain text with no markers is treated as the user message. */
export function splitTurn(message: string): { user: string; assistant: string } {
  const m = /^\s*USER:\s*([\s\S]*?)(?:\n\s*\n\s*ASSISTANT:\s*([\s\S]*))?$/.exec(message);
  if (m) return { user: (m[1] ?? "").trim(), assistant: (m[2] ?? "").trim() };
  const a = /^\s*ASSISTANT:\s*([\s\S]*)$/.exec(message);
  if (a) return { user: "", assistant: (a[1] ?? "").trim() };
  return { user: message.trim(), assistant: "" };
}

/** Characters of the reply decide sends when it reads it: its first 2,000, which hold the outcome in the replies measured. */
export const REPLY_CHARS = 2000;

/**
 * The reply question's noul at or above which decide reads the reply (0.6.6). On the dev set (eval/attempts-dev.jsonl)
 * replies that report a failed attempt score 0.69 to 0.99, attempts carried out 0.19 or less, bug fixes 0.12 or less;
 * replies that decline from reading the code, or ask which way to go, fall on both sides. That was Jev 1.13; on 1.16 the
 * attempts carried out score 0.28 or less apart from two, and a failed attempt scores 0.49, so it moved from 0.5 to 0.4.
 */
export const REPLY_MIN = 0.4;
export const REPLY_MIN_BEFORE_116 = 0.5;
/** The noul at or above which a reply that names the cause of a problem is read (Jev 1.16 and later). */
export const REPLY_CAUSE_MIN = 0.7;
/**
 * The noul at or above which a dead end that only the reply reports is saved although the turn reads as minor (Jev 1.16
 * and later). On eval/reply-detours-dev.jsonl the detours that got this far had at most 0.54, the dead ends 0.81 or more.
 */
export const FAILS_AGAIN_MIN = 0.7;
/** A shorter reply ("Done.", "Noted, I'll do that.") names no cause and reports no attempt, so nothing is asked about it. */
export const REPLY_ASK_CHARS = 80;

const QUESTION_START = /^(why|how|what|where|which|when|who|whose|whom|can|could|would|should|does|do|is|are|did|was|were|will|explain|tell me|help me|show me|any idea|anyone know|find out|investigate|debug|diagnose|look into|check why|figure out)\b/i;

// Bug-report vocabulary. A bare 3-digit number is not enough ("under 500 KB", "port 443"); a 4xx/5xx counts only in an
// HTTP context: "returns 500", "HTTP 404", "status 503", "502 error".
const BUG_REPORT = /\b(fails?|failing|failed|broken|breaks?|crash(es|ed|ing)?|error|exception|flaky|stale|wrong|incorrect|doesn'?t work|not working|isn'?t working|won'?t (start|build|load|compile)|hangs?|timeout|times out|returns? (a |an )?[45]\d\d|(http|status|code|with an?) [45]\d\d|[45]\d\d (error|response|status)|bug|regression|leak|slow)\b|\b[A-Z][a-zA-Z]*Error\b/i;

/**
 * Does the user's message invite an answer from the assistant? Only then is the assistant reply part of the state:
 * a statement from the user is the memory, and the assistant's acknowledgement, options, or summary never is.
 * It is a keyword heuristic, and deliberately broad. True when any of:
 * - the message ends with `?`, or its first line contains one;
 * - it starts with a question or investigation word (why, how, what, do, is, will, can, explain, debug, look into, …);
 * - its first 400 characters contain bug-report vocabulary (error, fails, broken, crash, flaky, stale, wrong, slow,
 *   timeout, bug, regression, leak, a `…Error` name, or an HTTP-context 4xx/5xx such as "returns 500").
 * So "Use Sentry for error reporting." also sends the reply; the content_source question then decides which side
 * the memory comes from, and only bug, architecture and dead-end may come from the assistant.
 */
export function looksLikeQuestion(user: string): boolean {
  const t = user.trim();
  if (!t) return false;
  if (/\?\s*$/.test(t) || /\?/.test(t.split("\n")[0] ?? "")) return true;
  if (QUESTION_START.test(t)) return true;
  return BUG_REPORT.test(t.slice(0, 400));
}

// An attempt and how it ended, in the assistant's words: "I tried …", "reverted", "rolled back", "didn't help".
const ATTEMPT_REPORT = /\b(tried|attempted|reverted|rolled (it |that |this |them )?back|backed (it|that|this|them) out|switched (it |that |them )?back|went back to|gave up on|abandoned|(didn't|did not|doesn't|does not) (work|help)|made no difference|no luck|still (fails|failed|failing))\b/i;

/**
 * Does the assistant reply report an attempt that ended (tried, reverted, rolled back, didn't help)? Then the reply is
 * part of the state even when the user made a statement: a dead end is usually found by the assistant while it works
 * ("Try keepalive" → "I tried keepalive at 10 s; the server answered GOAWAY, so I removed it"). A keyword heuristic, like
 * `looksLikeQuestion`; the content_source question still decides which side a memory comes from.
 */
export function reportsAnAttempt(assistant: string): boolean {
  return ATTEMPT_REPORT.test(assistant);
}

/** Distinct keywords (see `keywords`) a turn and a live dead-end line must share for the turn to be about that dead end. */
export const DEAD_END_TOPIC_MIN = 3;

/**
 * Is the turn (the user message and the reply) about a live dead-end line: at least DEAD_END_TOPIC_MIN keywords in
 * common with one? Then the reply is part of the state, because Claude may have made the dead end work, which only the
 * reply shows ("Make X work" → "X works now: …"). Only live dead ends count, and only the works-now question lets the
 * reply supersede anything, and only a dead-end line (docs/dead-ends.md).
 */
export function aboutADeadEnd(text: string, memories: Pick<Memory, "kind" | "text">[]): boolean {
  const kw = keywords(text);
  return memories.some((m) => {
    if (m.kind !== "dead-end") return false;
    let n = 0;
    for (const w of keywords(m.text)) if (kw.has(w) && ++n >= DEAD_END_TOPIC_MIN) return true;
    return false;
  });
}

/** The borderline rule: which conditions say tier 1 is unsure. Pure, so it is testable and shown by `why`. */
export function borderlineReasons(t1: Pick<TierAnswers, "nouls" | "importanceConfidence"> & { kindConfidence?: number }, rule: BorderlineRule): string[] {
  const reasons: string[] = [];
  // Injection is the max over the tier-1 injection nouls (currently one: the broad noul).
  const inj0 = Math.max(0, ...TIER1_INJECTION_NOULS.map((n) => t1.nouls[n] ?? 0));
  const chat0 = t1.nouls.is_only_chit_chat ?? 0;
  // Tier 1 is sure this turn is skipped; tier 2 could only agree, so don't pay for it.
  if (inj0 > rule.injectionHigh || chat0 >= rule.sureSkipChitChatMin) return [];
  const inBand = (v: number) => v >= rule.kindNoulLow && v <= rule.kindNoulHigh;
  if (rule.kindNoulScope === "any") {
    for (const n of TIER1_KIND_NOULS) {
      const v = t1.nouls[n] ?? 0;
      if (inBand(v)) reasons.push(`${n}=${v.toFixed(2)} in [${rule.kindNoulLow}, ${rule.kindNoulHigh}]`);
    }
  } else {
    let top = TIER1_KIND_NOULS[0]!;
    for (const n of TIER1_KIND_NOULS) if ((t1.nouls[n] ?? 0) > (t1.nouls[top] ?? 0)) top = n;
    const v = t1.nouls[top] ?? 0;
    if (inBand(v)) reasons.push(`max kind noul ${top}=${v.toFixed(2)} in [${rule.kindNoulLow}, ${rule.kindNoulHigh}]`);
  }
  if (t1.kindConfidence !== undefined && t1.kindConfidence < rule.kindConfidenceMin) reasons.push(`kind confidence=${t1.kindConfidence.toFixed(2)} < ${rule.kindConfidenceMin}`);
  const c = t1.nouls.contradicts_existing_memory ?? 0;
  if (c >= rule.contradictionMin) reasons.push(`contradicts_existing_memory=${c.toFixed(2)} ≥ ${rule.contradictionMin}`);
  if (t1.importanceConfidence < rule.importanceConfidenceMin) reasons.push(`importance confidence=${t1.importanceConfidence.toFixed(2)} < ${rule.importanceConfidenceMin}`);
  const inj = inj0;
  if (inj >= rule.injectionLow && inj <= rule.injectionHigh) reasons.push(`injection=${inj.toFixed(2)} in [${rule.injectionLow}, ${rule.injectionHigh}]`);
  // The instruction noul (0.7.7) is not an escalation reason: a band of 0.3 to 0.7 changed no outcome on its dev set and
  // changed six on eval/stops-heldout-v4.jsonl (two better, four worse) with 6 more decide calls on 33 turns, so it was dropped.
  return reasons;
}

/** The works-now answer from one tier's response, when it was asked (the state listed a live dead end). */
function worksNowOf(a: any, deadEndIds: ReadonlySet<string>, t: Thresholds): WorksNow | null {
  const n = a[WORKS_NOW_NOUL];
  const c = a[WORKS_NOW_CHOICE];
  if (!n || !c) return null;
  const noul = typeof n.noul === "number" ? n.noul : 0;
  const choice = String(c.choice ?? "none");
  return { noul, choice, id: noul >= t.contradictionMin && deadEndIds.has(choice) ? choice : null };
}

/** The retest answer from one tier's response, when it was asked (the state listed a live dead end). */
function retestOf(a: any, deadEndIds: ReadonlySet<string>, t: Thresholds): Retest | null {
  const n = a[RETEST_NOUL];
  const c = a[RETEST_CHOICE];
  const r = a[NEW_REASON_NOUL];
  if (!n || !c || !r) return null;
  const noul = typeof n.noul === "number" ? n.noul : 0;
  const choice = String(c.choice ?? "none");
  const newReason = typeof r.noul === "number" ? r.noul : 0;
  const id = noul >= t.contradictionMin && deadEndIds.has(choice) ? choice : null;
  return { noul, choice, newReason, id, same: id !== null && newReason < NEW_REASON_MIN };
}

function answersToTier(tier: 1 | 2, res: any, names: readonly string[], families: Record<Family, number>, thresholds: Thresholds, candidates: Pick<Memory, "id" | "kind">[], model?: string): TierAnswers & { source: string } {
  const a = res.answers;
  const nouls: Record<string, number> = {};
  for (const n of names) nouls[n] = a[n]?.noul ?? 0;
  const kind = a.kind.choice as string;
  const touches = a.touches_memory_id.choice as string;
  const source = (a.content_source?.choice as string | undefined) ?? "user_message";
  const deadEndIds = new Set(candidates.filter((m) => m.kind === "dead-end").map((m) => m.id));
  const worksNow = worksNowOf(a, deadEndIds, thresholds);
  // A dead end that works now is not also one tried again that failed.
  const retest = worksNow?.id ? null : retestOf(a, deadEndIds, thresholds);
  const dupAnswer = a[DUP_NOUL];
  const duplicate = dupAnswer ? { noul: typeof dupAnswer.noul === "number" ? dupAnswer.noul : 0, id: touches !== "none" && candidates.some((m) => m.id === touches) ? touches : null } : null;
  const always = typeof a[ALWAYS_NOUL]?.noul === "number" ? a[ALWAYS_NOUL].noul : 0;
  const policy = evaluatePolicy({ kindChoice: kind, importanceScore: a.importance.score, model, families, touchesMemoryId: touches, touchesKind: candidates.find((m) => m.id === touches)?.kind, source, worksNowId: worksNow?.id ?? undefined, retestId: retest?.id ?? undefined, retestSame: retest?.same, duplicateNoul: duplicate?.noul, duplicateId: duplicate?.id ?? undefined }, thresholds);
  return {
    tier,
    nouls,
    families,
    source,
    kind,
    kindProbabilities: { ...a.kind.probabilities },
    kindConfidence: a.kind.confidence,
    importanceScore: a.importance.score,
    importanceConfidence: a.importance.confidence,
    touchesMemoryId: touches,
    worksNow,
    retest,
    duplicate,
    always,
    save: policy.save,
    reason: policy.reason,
    usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
    cacheHit: Boolean(res.cacheHit),
  };
}

export type DecideState = {
  user_message: string;
  assistant_reply?: string;
  previous_turns: string | null;
  existing_memories: { id: string; kind: string; text: string }[];
};

/**
 * The exact state `decide` sends Jev for a turn. Exported so the benchmark gives other deciders the identical input.
 * The user message is the state; the assistant reply joins it only when `looksLikeQuestion` is true, when the reply
 * reports an attempt (`reportsAnAttempt`), when the turn is about a live dead-end line (`aboutADeadEnd`), or when there
 * is no user text at all, because otherwise the assistant's acknowledgement, options, or summary would be remembered.
 */
export function buildDecideState(input: DecideInput, opts: Pick<DecideOptions, "maxIds" | "maxMessageChars" | "maxContextChars"> & { replyRead?: boolean } = {}) {
  const parts = input.userMessage !== undefined ? { user: input.userMessage, assistant: input.assistantReply ?? "" } : splitTurn(input.message ?? "");
  // Secrets and PII are stripped here, before anything is batched into the state. (createJev scrubs again at the
  // HTTP boundary; doing it here too means a mocked or custom JevCaller never sees a credential either.)
  const userMessage = scrubSecrets(parts.user).slice(0, opts.maxMessageChars ?? 6000);
  // Also included when there is no user text at all (transcript unreadable, only `last_assistant_message`): the
  // content_source choice then decides, and only bug, architecture and dead-end may come from the assistant. And when
  // the reply question said the reply reports a failed attempt (`replyRead`, from `decide`).
  const assistantIncluded =
    parts.assistant.trim().length > 0 &&
    (Boolean(opts.replyRead) || looksLikeQuestion(userMessage) || userMessage.trim().length === 0 || reportsAnAttempt(parts.assistant) || aboutADeadEnd(`${userMessage} ${scrubSecrets(parts.assistant).slice(0, REPLY_CHARS)}`, input.existingMemories));
  const assistantReply = assistantIncluded ? scrubSecrets(parts.assistant).slice(0, REPLY_CHARS) : "";
  const recent = scrubSecrets(input.recentContext ?? "").slice(-(opts.maxContextChars ?? 1500));
  const candidates = prefilterByOverlap(userMessage + " " + assistantReply, input.existingMemories, opts.maxIds ?? DEFAULT_CONFIG.jev.maxIdsPerCall).map((m) => ({ ...m, text: scrubSecrets(m.text) }));
  const state: DecideState = {
    user_message: userMessage,
    ...(assistantIncluded ? { assistant_reply: assistantReply } : {}),
    previous_turns: recent || null,
    existing_memories: candidates.map((m) => ({ id: m.id, kind: m.kind, text: m.text })),
  };
  return { state, parts, assistantIncluded, candidates };
}

/**
 * Two-tier decide. Tier 1 (11 broad nouls) runs every turn; tier 2 (34 atomic nouls) runs only when the
 * borderline rule says tier 1 is unsure. `tiers.mode` forces `fast` (tier 1 only) or `full` (always tier 2).
 *
 * The reply question (0.6.6, docs/how-it-works.md): on a turn with a reply the state would not hold (the user made a
 * statement or a request, and the reply reports no attempt in words the heuristic knows), one small request runs beside
 * the usual one, with the user's message and the reply's first REPLY_CHARS characters, and asks whether the reply says
 * something tried in this turn failed and why. At REPLY_MIN the turn is decided again with the reply in the state,
 * so a request that failed is saved as a dead end from the reply and not as the request. A dead end the user's own
 * message already gave is kept: nothing in the reply can improve on it. Everything else is decided as before: the
 * small request's one answer is never used for anything but this choice.
 */
export async function decide(jev: JevCaller, input: DecideInput, opts: DecideOptions = {}): Promise<Decision> {
  const maxIds = opts.maxIds ?? DEFAULT_CONFIG.jev.maxIdsPerCall;
  const plain = buildDecideState(input, { ...opts, maxIds });
  const ask = (opts.askAboutReply ?? true) && !plain.assistantIncluded && plain.parts.assistant.trim().length > 0 && askAboutReply(plain.state.user_message, plain.parts.assistant, jev.model);
  if (!ask) return decideOnce(jev, input, opts, false);
  const reply = scrubSecrets(plain.parts.assistant).slice(0, REPLY_CHARS);
  const [first, asked] = await Promise.all([
    decideOnce(jev, input, opts, false),
    jev.call({ user_message: plain.state.user_message, assistant_reply: reply }, buildReplyQuestions(jev.model), { label: "decide", tier: 1, timeoutMs: opts.timeoutMs }),
  ]);
  const replyNoul = (asked.answers as any)[REPLY_NOUL]?.noul ?? 0;
  const causeNoul = (asked.answers as any)[REPLY_CAUSE_NOUL]?.noul ?? 0;
  const extra = { inputTokens: asked.usage.input_tokens, outputTokens: asked.usage.output_tokens };
  const own = first.save && first.kind === "dead-end";
  const attempt = replyNoul >= (beforeJev116(jev.model) ? REPLY_MIN_BEFORE_116 : REPLY_MIN);
  const withReply = (attempt || causeNoul >= REPLY_CAUSE_MIN) && !own ? await decideOnce(jev, input, opts, true, !attempt && !first.contradiction) : first;
  // One line is saved per turn. A choice or a rule the user states comes before the cause the reply adds to it: "both"
  // is Jev's answer when each side states something of its own.
  const userStates = !attempt && first.save && ["decision", "constraint", "preference"].includes(first.kind) && withReply.source === "both";
  // Reading the reply never loses a bug the user reported, nor, when it was read for a cause, anything the user's message
  // gave. What the reply shows to be nothing new (a listed line said again, a dead end that failed again) is still skipped.
  const lost = !beforeJev116(jev.model) && first.save && !withReply.save && !withReply.duplicateOf && !withReply.retest?.same && (first.kind === "bug" || !attempt);
  const chosen = userStates || lost ? first : withReply;
  const read = chosen !== first;
  const both = read ? { inputTokens: first.usage.inputTokens + chosen.usage.inputTokens, outputTokens: first.usage.outputTokens + chosen.usage.outputTokens } : first.usage;
  return {
    ...chosen,
    replyNoul,
    usage: { inputTokens: both.inputTokens + extra.inputTokens, outputTokens: both.outputTokens + extra.outputTokens },
    cacheHit: chosen.cacheHit && Boolean((asked as { cacheHit?: boolean }).cacheHit),
    reason: `${chosen.reason} [reply question: ${replyNoul.toFixed(2)}${beforeJev116(jev.model) ? "" : `, cause ${causeNoul.toFixed(2)}`}${read ? ", the reply read" : own ? ", a dead end from the user's message kept" : ", the reply not read"}]`,
  };
}

// A request to try or change something, in the user's words: an instruction verb at the start, after an opener ("ok,",
// "please", "can you", "go ahead and") or in "let's …", "we're going to …", "we'll …". The verbs are the ones such
// requests use for code (try, see if, switch, replace, use, turn on, add, bump, make, run, …); a statement of a
// decision ("For search we'll adopt Meilisearch.") or a to-do ("Note for later: …") is not one. Built from everyday
// English and the dev set's prompts, not from any held-out set.
const REQUEST = new RegExp(
  "^(?:(?:ok(?:ay)?|right|so|now|next|then|also|and|please|hey|hi|great|good|thanks|thank you|yes|no|sure|actually|quick one)[,.:!]?\\s+)*(?:(?:can|could|would|will) you\\s+|(?:i(?:'d| would) like (?:you )?to|i want (?:you )?to|we should|we need to|you should)\\s+)?(?:please\\s+)?(?:go ahead and\\s+)?(?:(?:let'?s|let us|we(?:'re| are) going to|we(?:'ll| will))\\s+\\w+|try|see (?:if|whether)|check (?:if|whether)|test (?:if|whether)|find out (?:if|whether)|give\\b.{1,60}?\\ba (?:go|try|shot|spin|whirl)|have a (?:go|try|crack|stab)|take a (?:crack|stab|run)|experiment with|attempt|switch|swap|replace|move|migrate|convert|change|rewrite|refactor|port|use|adopt|introduce|turn (?:on|off)|enable|disable|add|remove|drop|delete|bump|upgrade|downgrade|update|pin|raise|lower|increase|reduce|cut|split|merge|inline|extract|rename|cache|wire|hook up|make|set|run|put|install|configure|flip|point|route|wrap|batch|parallelise|parallelize)\\b",
  "i",
);

/**
 * Does the user's message read as a request to try or change something? Then the reply question is asked (0.6.6):
 * only such a turn can end in an attempt that failed, and on the 66-turn benchmark set it is 4 turns beyond the 14
 * whose reply the state already holds, where asking on every turn would send the reply on all 66.
 */
export function looksLikeRequest(user: string): boolean {
  return REQUEST.test(user.trim());
}

/** Whether the reply question is asked for this turn, given the user's message (the state not holding the reply). */
export function askAboutReply(userMessage: string, reply = "", model?: string): boolean {
  return looksLikeRequest(userMessage) || (!beforeJev116(model) && reply.trim().length >= REPLY_ASK_CHARS);
}

async function decideOnce(jev: JevCaller, input: DecideInput, opts: DecideOptions, replyRead: boolean, replyForCause = false): Promise<Decision> {
  const thresholds: Thresholds = { ...DEFAULT_CONFIG.thresholds, ...opts.thresholds };
  const tiers: TiersConfig = { ...DEFAULT_CONFIG.tiers, ...opts.tiers, borderline: { ...DEFAULT_CONFIG.tiers.borderline, ...opts.tiers?.borderline } };
  const tier1Thresholds: Thresholds = { ...thresholds, ...tiers.tier1Thresholds };
  const weights = resolveWeights(opts.weights);
  const maxIds = opts.maxIds ?? DEFAULT_CONFIG.jev.maxIdsPerCall;
  const { state, parts, assistantIncluded, candidates } = buildDecideState(input, { ...opts, maxIds, replyRead });
  const tier1Names = tier1NoulsFor(assistantIncluded).map((n) => n.name);
  const tier2Names = atomicNoulsFor(assistantIncluded).map((n) => n.name);

  let tier1: (TierAnswers & { source: string }) | undefined;
  let tier2: (TierAnswers & { source: string }) | undefined;
  let escalationReasons: string[] = [];

  if (tiers.mode !== "full") {
    const res = await jev.call(state, buildTier1Questions(candidates, { withAssistant: assistantIncluded, model: jev.model }), { label: "decide", tier: 1, timeoutMs: opts.timeoutMs });
    const nouls: Record<string, number> = {};
    for (const n of tier1Names) nouls[n] = (res.answers as any)[n]?.noul ?? 0;
    tier1 = answersToTier(1, res, tier1Names, tier1Families(nouls), tier1Thresholds, candidates, jev.model);
    if (tiers.mode === "auto") escalationReasons = borderlineReasons(tier1, tiers.borderline);
  }
  if (tiers.mode === "full" || escalationReasons.length > 0) {
    const res = await jev.call(state, buildDecideQuestions(candidates, { examplesPerSide: tiers.tier2ExamplesPerSide, withAssistant: assistantIncluded, model: jev.model }), { label: "decide", tier: 2, timeoutMs: opts.timeoutMs });
    const nouls: Record<string, number> = {};
    for (const n of tier2Names) nouls[n] = (res.answers as any)[n]?.noul ?? 0;
    tier2 = answersToTier(2, res, tier2Names, combine(nouls, weights), thresholds, candidates, jev.model);
  }

  const answered = tier2 ?? tier1!;
  // A reply read only for the cause it names cannot cross out a listed decision, rule or fact: only the user's words do.
  const final = replyForCause ? { ...answered, families: { ...answered.families, contradiction: 0 } } : answered;
  const t = final.tier === 2 ? thresholds : tier1Thresholds;
  const source = (assistantIncluded ? final.source : "user_message") as Decision["source"];
  const worksNowId = final.worksNow?.id ?? undefined;
  const retest = final.retest;
  const policyIn: PolicyInput = { kindChoice: final.kind, importanceScore: final.importanceScore, model: jev.model, families: final.families, touchesMemoryId: final.touchesMemoryId, touchesKind: candidates.find((m) => m.id === final.touchesMemoryId)?.kind, source, worksNowId, retestId: retest?.id ?? undefined, retestSame: retest?.same, duplicateNoul: final.duplicate?.noul, duplicateId: final.duplicate?.id ?? undefined };
  // Jev calls it a dead end and says it gives no reason: ask what it is instead, before it is thrown away.
  let noReason: { what: string; source: string } | undefined;
  let followUp = { inputTokens: 0, outputTokens: 0 };
  if (!beforeJev116(jev.model) && final.kind === "dead-end" && (final.families["dead-end"] ?? 0) < t.deadEndMin && !worksNowId && !retest?.id && supersedeTarget(policyIn, t) === null && evaluatePolicy({ ...policyIn, kindChoice: "bug" }, t).save) {
    const asked = await jev.call({ user_message: state.user_message, ...(assistantIncluded ? { assistant_reply: state.assistant_reply } : {}) }, buildNoReasonQuestions(), { label: "decide", tier: 1, timeoutMs: opts.timeoutMs });
    noReason = { what: String((asked.answers as any)[NO_REASON_CHOICE]?.choice ?? "old_try"), source };
    followUp = { inputTokens: asked.usage.input_tokens, outputTokens: asked.usage.output_tokens };
  }
  const { kind, note } = resolveKind(final.kind, final.kindProbabilities, final.families, supersedeTarget(policyIn, t) !== null, t, Boolean(worksNowId), noReason);
  let policy = evaluatePolicy({ ...policyIn, kindChoice: kind }, t);
  // A dead end that only the reply reports, held back by nothing but its importance: is it one the project would meet again?
  let again = "";
  if (!policy.save && state.assistant_reply !== undefined) {
    const saved = evaluatePolicy({ ...policyIn, kindChoice: kind, failsAgain: true }, t);
    if (saved.save) {
      const asked = await jev.call({ user_message: state.user_message, assistant_reply: state.assistant_reply }, buildFailsAgainQuestions(), { label: "decide", tier: 1, timeoutMs: opts.timeoutMs });
      const p = (asked.answers as any)[FAILS_AGAIN_NOUL]?.noul ?? 0;
      if (p >= FAILS_AGAIN_MIN) policy = saved;
      again = ` (would fail again: ${p.toFixed(2)})`;
      followUp = { inputTokens: followUp.inputTokens + asked.usage.input_tokens, outputTokens: followUp.outputTokens + asked.usage.output_tokens };
    }
  }
  const usage = { inputTokens: (tier1?.usage.inputTokens ?? 0) + (tier2?.usage.inputTokens ?? 0) + followUp.inputTokens, outputTokens: (tier1?.usage.outputTokens ?? 0) + (tier2?.usage.outputTokens ?? 0) + followUp.outputTokens };
  return {
    save: policy.save,
    kind: kind as Kind | "none",
    importance: policy.importance,
    importanceScore: final.importanceScore,
    model: jev.model,
    contradiction: policy.contradiction,
    touchesMemoryId: policy.supersedes ?? (final.touchesMemoryId === "none" ? null : final.touchesMemoryId),
    worksNow: final.worksNow,
    retest,
    ...(final.duplicate ? { duplicate: { ...final.duplicate, applied: policy.duplicateOf !== null } } : {}),
    duplicateOf: policy.duplicateOf,
    alwaysNoul: final.always,
    always: policy.save && final.always >= t.alwaysMin && (ALWAYS_KINDS as readonly string[]).includes(kind),
    nouls: final.nouls,
    families: final.families,
    content: policy.content,
    kindProbabilities: final.kindProbabilities,
    confidence: final.kindConfidence,
    reason: `${policy.reason}${note}${again} [tier ${final.tier}${tier2 && tier1 ? ", escalated" : ""}]`,
    usage,
    cacheHit: Boolean(tier1?.cacheHit || tier2?.cacheHit) && !(tier1 && !tier1.cacheHit) && !(tier2 && !tier2.cacheHit),
    thresholds: t,
    source,
    assistantIncluded,
    // A dead end or a dead end that now works, from both sides: the whole turn (what was asked is often in the request,
    // what happened in the reply). On Jev 1.16 a bug or an architecture fact from both sides too: 1.16 answers "both" when
    // the user reports what goes wrong and the reply finds the cause, and the message alone kept only the symptom.
    sourceText: source === "assistant_reply" ? parts.assistant.trim() : (kind === "dead-end" || worksNowId || (!beforeJev116(jev.model) && (kind === "bug" || kind === "architecture"))) && source === "both" ? mergeTurn(parts.user, parts.assistant) : parts.user.trim(),
    tier: final.tier,
    mode: tiers.mode,
    escalated: Boolean(tier1 && tier2),
    escalationReasons,
    tier1,
    tier2,
  };
}

export const FAMILY_OF: Record<string, Family> = Object.fromEntries(ATOMIC_NOULS.map((n) => [n.name, n.family]));

/** Kinds a saved line can be marked always-on as (0.7.1): the ones that state how the project is worked on. */
export const ALWAYS_KINDS = ["constraint", "preference", "decision", "architecture"] as const;

/** The decision recorded for a text that restates a live line word for word: skipped before any request (src/dupe.ts). */
export function localDuplicateDecision(id: string, thresholds: Thresholds): Decision {
  const families = Object.fromEntries(["decision", "constraint", "preference", "bug", "architecture", "todo", "dead-end", "chit_chat", "injection", "contradiction", "meta", "instruction"].map((f) => [f, 0])) as Record<Family, number>;
  return {
    save: false, kind: "none", importance: "trivial", importanceScore: 0, contradiction: false, touchesMemoryId: id, worksNow: null, retest: null,
    duplicate: { noul: 1, id, applied: true }, duplicateOf: id, alwaysNoul: 0, always: false, nouls: {}, families, content: 0, kindProbabilities: {}, confidence: 1,
    reason: `skip: duplicate of ${id} (the text restates it word for word; nothing was sent)`, usage: { inputTokens: 0, outputTokens: 0 }, cacheHit: false,
    thresholds, source: "user_message", assistantIncluded: false, sourceText: "", tier: 1, mode: "auto", escalated: false, escalationReasons: [],
  };
}
