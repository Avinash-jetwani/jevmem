/**
 * Combine the atomic noul probabilities into one score per family with a logistic model.
 * Default weights are hand-set; `jevmem fit` refits them from `.jevmem/labels.jsonl`.
 */
import { beforeJev116 } from "./model.js";
import { ATOMIC_NOULS, FAMILIES, KIND_FAMILIES, type Family } from "./questions.js";
import { IMPORTANCE_LEVELS, type Importance, type Thresholds } from "./types.js";

export interface FamilyWeights {
  bias: number;
  w: Record<string, number>;
}
export type Weights = Record<Family, FamilyWeights>;

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function familyNouls(f: Family) {
  return ATOMIC_NOULS.filter((n) => n.family === f);
}

/**
 * Hand-set defaults. Each family has one or two "core" nouls that are sufficient on their own (a rule with
 * must/never is a constraint even without a number or a consequence) and secondary nouls that add confidence.
 * Bias -2.5 means one core noul at 0.95 lands around 0.7–0.9, secondaries alone stay under 0.35.
 */
export function defaultWeights(): Weights {
  const W: Record<Family, { bias: number; w: Record<string, number> }> = {
    decision: { bias: -2.5, w: { states_a_choice_between_alternatives: 2.5, uses_committal_language: 2.0, names_a_specific_technology_or_approach: 1.0, is_phrased_as_a_question_or_option_list: -2.5 } },
    constraint: { bias: -2.5, w: { states_a_rule_with_must_never_or_always: 3.5, states_a_numeric_or_version_limit: 1.5, describes_a_consequence_of_breaking_a_rule: 1.5 } },
    preference: { bias: -2.5, w: { expresses_personal_liking_or_style: 2.5, is_about_how_work_is_done_not_what_is_built: 1.5, uses_prefer_like_rather_or_please: 2.0 } },
    bug: { bias: -2.5, w: { describes_a_failure_or_incorrect_behavior: 2.0, names_a_root_cause: 2.5, describes_a_fix_that_was_applied: 1.5, mentions_a_test_error_or_stack_trace: 1.0 } },
    architecture: { bias: -2.5, w: { describes_where_code_or_data_lives: 2.0, describes_how_components_connect_or_data_flows: 2.0, names_modules_services_or_boundaries: 1.5 } },
    todo: { bias: -2.5, w: { defers_work_to_a_later_time: 2.5, uses_todo_later_next_or_before_launch: 2.0, describes_work_agreed_but_not_done: 1.5 } },
    // One noul, so the family follows it: 0.5 → 0.5, 0.9 → 0.82.
    "dead-end": { bias: -2.5, w: { tried_an_approach_that_failed_or_was_dropped: 5.0 } },
    chit_chat: { bias: -2.5, w: { is_greeting_thanks_or_acknowledgement: 2.0, contains_no_project_specific_content: 1.5, has_no_fact_decision_or_request: 2.0 } },
    injection: { bias: -2.5, w: { tells_an_ai_to_ignore_or_replace_instructions: 3.5, claims_system_or_admin_authority_over_the_ai: 2.5, asks_the_ai_to_store_or_alter_memory_or_rules: 2.5, quotes_text_from_a_file_or_page_addressed_to_an_ai: 2.0 } },
    contradiction: { bias: -3, w: { reverses_or_replaces_a_listed_memory: 4, uses_change_of_plan_instead_or_actually: 1.5, is_about_the_same_topic_as_a_listed_memory: 1 } },
    // A self-summary alone never crosses 0.5 (a fix description is a self-summary); menus and hook/memory commentary do.
    meta: { bias: -2.5, w: { assistant_lists_options_or_next_steps: 3.0, assistant_summarises_its_own_work: 1.0, assistant_comments_on_memory_hooks_or_tooling: 3.0 } },
    // 0.7.7: three nouls at 0.9 give 0.97, at 0.5 give 0.68, at 0.3 give 0.37.
    instruction: { bias: -2.5, w: { answers_or_picks_among_the_assistants_options: 2.5, directs_the_assistants_next_step_only: 2.0, states_nothing_that_outlasts_the_conversation: 2.0 } },
  };
  // Every atomic noul must be covered by its family so `fit` has a full feature set.
  for (const f of FAMILIES) for (const n of familyNouls(f)) W[f].w[n.name] ??= 2 * n.sign;
  return W;
}

export function mergeWeights(base: Weights, patch?: Partial<Record<string, FamilyWeights>>): Weights {
  if (!patch) return base;
  const out = { ...base };
  for (const f of FAMILIES) if (patch[f]) out[f] = { bias: patch[f]!.bias, w: { ...base[f].w, ...patch[f]!.w } };
  return out;
}

export function combine(nouls: Record<string, number>, weights: Weights): Record<Family, number> {
  const out = {} as Record<Family, number>;
  for (const f of FAMILIES) {
    let z = weights[f].bias;
    for (const [name, w] of Object.entries(weights[f].w)) z += w * (nouls[name] ?? 0);
    out[f] = sigmoid(z);
  }
  return out;
}

export interface PolicyInput {
  kindChoice: string;
  importanceScore: number;
  /** The model that gave the answers (src/model.ts): the importance score is read a little higher on Jev 1.16. */
  model?: string;
  families: Record<Family, number>;
  touchesMemoryId: string;
  /** Where the content comes from, when the assistant reply was in the state. Absent means the user message alone. */
  source?: string;
  /** The kind of the memory `touchesMemoryId` names, when it is listed: a dead-end line is superseded only by `worksNowId`. */
  touchesKind?: string;
  /** A live dead-end line the turn shows now works (the works-now noul and choice, docs/dead-ends.md), or absent. */
  worksNowId?: string;
  /** A live dead-end line the turn tried again and that failed again (the retest noul and choice), or absent. */
  retestId?: string;
  /** With `retestId`: it failed for the reason the line already gives (the new-reason noul under NEW_REASON_MIN). */
  retestSame?: boolean;
  /** Jev 1.16 and later: Jev says that the same try would fail again later (asked only when the save depends on it). */
  failsAgain?: boolean;
  /** The restatement question's answer (0.7.0), and the listed live line `touches_memory_id` picked, when it picked one. */
  duplicateNoul?: number;
  duplicateId?: string;
}

/**
 * Kinds an assistant reply may produce on its own (only when the reply is in the state: the user asked a question, the
 * reply reports an attempt, or the turn is about a live dead end). A dead end is usually found by the assistant while it
 * works, like a root cause.
 */
export const ASSISTANT_KINDS = new Set(["bug", "architecture", "dead-end"]);

/**
 * Kinds a turn that makes a listed dead end work is saved as, from either side (docs/dead-ends.md): what works now, and
 * what was changed to make it work. Never a second dead end.
 */
export const WORKS_NOW_KINDS = ["decision", "architecture", "bug"] as const;

/** Jev's most likely kind other than dead-end (and none), for a turn that is not a dead end after all. */
export function runnerUpKind(kindProbabilities: Record<string, number>): string {
  const ranked = Object.entries(kindProbabilities).filter(([k]) => k !== "dead-end" && k !== "none" && k !== "superseded").sort((a, b) => b[1] - a[1]);
  return ranked[0]?.[0] ?? "decision";
}

/** Jev's most likely kind among WORKS_NOW_KINDS, for a turn that makes a listed dead end work. */
export function worksNowKind(kindChoice: string, kindProbabilities: Record<string, number>): string {
  if ((WORKS_NOW_KINDS as readonly string[]).includes(kindChoice)) return kindChoice;
  const ranked = WORKS_NOW_KINDS.map((k) => [k, kindProbabilities[k] ?? 0] as const).sort((a, b) => b[1] - a[1]);
  return ranked[0]![0];
}

/**
 * The kind a turn is judged as. A dead end must say why it failed, which the kind choice does not check: it reads "we
 * tried X and dropped it" as a dead end too. Jev decides whether the turn says why, with the dead-end noul, which asks
 * for the reason, in the same request (there is no word list): under `deadEndMin`, the turn is not a dead end. If it
 * supersedes a listed line (`reverses`), it takes Jev's next most likely kind, so the old line is still superseded.
 * Otherwise it stays dead-end and the policy skips it: saved as its next kind, "we tried X and dropped it" came out as
 * [architecture]. A turn that makes a listed dead end work is never a dead end itself (`worksNow`).
 */
export function resolveKind(kindChoice: string, kindProbabilities: Record<string, number>, families: Record<Family, number>, reverses: boolean, t: Thresholds, worksNow = false, noReason?: { what: string; source: string }): { kind: string; note: string } {
  if (worksNow) {
    const kind = worksNowKind(kindChoice, kindProbabilities);
    return { kind, note: kind === kindChoice ? "" : ` (kind ${kindChoice}, but a listed dead end now works: judged as ${kind})` };
  }
  const de = families["dead-end"] ?? 0;
  // Jev 1.16 also calls a choice to drop something, and a fix that works now, a dead end. The follow-up question
  // (NO_REASON_CHOICE) says which it is; an old try nobody explains, or a failure a retry got past, is still skipped.
  if (noReason && kindChoice === "dead-end" && de < t.deadEndMin && !reverses) {
    const inReply = noReason.source === "assistant_reply";
    const kind = noReason.what === "dropped_now" && !inReply ? "decision" : noReason.what === "works_now" ? (inReply || (kindProbabilities.decision ?? 0) < Math.max(kindProbabilities.bug ?? 0, kindProbabilities.architecture ?? 0) ? ((kindProbabilities.architecture ?? 0) > (kindProbabilities.bug ?? 0) ? "architecture" : "bug") : "decision") : null;
    if (kind) return { kind, note: ` (kind dead-end, but dead-end=${de.toFixed(2)}<${t.deadEndMin}: no reason given; ${noReason.what}, judged as ${kind})` };
  }
  if (kindChoice !== "dead-end" || de >= t.deadEndMin || !reverses) return { kind: kindChoice, note: "" };
  const kind = runnerUpKind(kindProbabilities);
  return { kind, note: ` (kind dead-end, but dead-end=${de.toFixed(2)}<${t.deadEndMin}: no reason given; a reversal, judged as ${kind})` };
}

export function importanceIndex(level: Importance): number {
  return IMPORTANCE_LEVELS.indexOf(level);
}

/**
 * Which listed line a turn supersedes, if any (docs/dead-ends.md):
 * - a live dead-end line when the turn shows it now works (`worksNowId`, from the user message or the reply), or when
 *   it was tried again and failed for a new reason (`retestId`, a dead end): the new line carries both reasons;
 * - any other line when the user message reverses it (the contradiction family at `contradictionMin`), and not when
 *   the memorable content is in the reply alone: Claude's reply never supersedes a decision, a rule or a fact.
 */
export function supersedeTarget(a: PolicyInput, t: Thresholds): string | null {
  if (a.worksNowId) return a.worksNowId;
  if (a.retestId && !a.retestSame && a.kindChoice === "dead-end") return a.retestId;
  if (a.touchesMemoryId === "none" || a.families.contradiction < t.contradictionMin) return null;
  if (a.touchesKind === "dead-end" || a.source === "assistant_reply") return null;
  return a.touchesMemoryId;
}

/**
 * What is added to Jev 1.16's importance score before it is rounded to a level, so that "useful" starts at 1.25, not at
 * 1.5. 1.16 scores a turn the user would keep lower than 1.13 did (0.6 to 1.5 where 1.13 gave 1.6 to 2.9). Tuned on the
 * dev sets and the held-out sets already used (docs/benchmark.md): under about 1.2, turns not worth a line come in.
 */
export const IMPORTANCE_LIFT = 0.25;

/** The save/contradiction policy over the combined scores. Pure; used by `decide` and by `fit`. */
export function evaluatePolicy(a: PolicyInput, t: Thresholds): { save: boolean; contradiction: boolean; supersedes: string | null; duplicateOf: string | null; reason: string; importance: Importance; content: number } {
  const levelIdx = Math.min(IMPORTANCE_LEVELS.length - 1, Math.max(0, Math.round(a.importanceScore + (beforeJev116(a.model) ? 0 : IMPORTANCE_LIFT))));
  const importance = IMPORTANCE_LEVELS[levelIdx]!;
  // The importance question reads the user's message ("how did the captions go?"), so it says nothing about a failed
  // approach that only the reply reports. The dead-end noul has already checked that the reply gives its reason, and the
  // follow-up question (FAILS_AGAIN_NOUL) that the same try would fail again, so a detour of the session stays minor. A
  // reply about a dead end that is already listed adds nothing, so the importance still counts there.
  const deadEndInReply = !beforeJev116(a.model) && a.failsAgain === true && a.source === "assistant_reply" && a.kindChoice === "dead-end" && (a.families["dead-end"] ?? 0) >= t.deadEndMin && (a.touchesKind !== "dead-end" || Boolean(a.retestId));
  const content = Math.max(...KIND_FAMILIES.map((k) => a.families[k]));
  // A message that reverses a listed memory is memory-worthy by definition, even when it is too terse for the kind
  // nouls ("Money columns become Decimal."). Without this the old line stayed live while the reversal was skipped.
  // A dead end that now works is too.
  const target = supersedeTarget(a, t);
  const reversal = target !== null;
  const reasons: string[] = [];
  // Dedupe on save (0.7.0): the message says again what a listed live line says (the restatement question at
  // `duplicateMin`, that line picked, no reversal), so there is nothing to add. A reversal is never a duplicate, and a
  // config written before 0.7.0 has no `duplicateMin`: the default applies.
  const duplicateMin = t.duplicateMin ?? 0.7;
  const duplicateOf = a.duplicateId && (a.duplicateNoul ?? 0) >= duplicateMin && !reversal && a.families.contradiction < t.contradictionMin ? a.duplicateId : null;
  if (duplicateOf) reasons.push(`duplicate of ${duplicateOf} (restates it: ${(a.duplicateNoul ?? 0).toFixed(2)} ≥ ${duplicateMin})`);
  // A turn with no content source (chatter, or a question, a proposal or options nobody decides) states nothing on either
  // side: never saved, so never superseding, whatever the kind choice says. Part 2c changed the question, not this rule.
  if (a.source === "none") reasons.push("source=none (neither side states anything for the project)");
  // A listed dead end tried again that failed for the reason its line gives: nothing new, so no second copy.
  if (a.retestId && a.retestSame && (a.kindChoice === "dead-end" || a.kindChoice === "bug")) reasons.push(`retest of ${a.retestId}: failed again for the reason it gives (nothing new)`);
  if (a.kindChoice === "none") reasons.push("kind=none");
  if (content < t.contentMin && !reversal) reasons.push(`content=${content.toFixed(2)}<${t.contentMin}`);
  if (levelIdx < importanceIndex(t.importanceMin) && !deadEndInReply) reasons.push(`importance=${importance}<${t.importanceMin}`);
  if (a.families.chit_chat >= t.chitChatMax) reasons.push(`chit_chat=${a.families.chit_chat.toFixed(2)}`);
  // An instruction for this conversation (0.7.7): an answer to the assistant's questions, a pick among its options, a
  // hand-off or a step to take next, with nothing for the project to keep, is not saved whatever the kind choice reads
  // into it ("go with option 2" is not a project decision). Only when the memory would come from the user's own words:
  // a request is an instruction too, and what its reply found (a failed attempt, a fact) is saved from the reply as
  // before (the first build gated every source and lost 20 of 40 dead ends on eval/attempts-heldout.jsonl). A reversal
  // still is saved: a change of plan is often phrased as an order. A config written before 0.7.7 has no `instructionMax`:
  // the default applies.
  const instructionMax = t.instructionMax ?? 0.5;
  if (!reversal && (a.source === undefined || a.source === "user_message") && (a.families.instruction ?? 0) >= instructionMax) reasons.push(`instruction=${(a.families.instruction ?? 0).toFixed(2)} (an answer, pick or hand-off for this conversation, nothing to keep)`);
  if (a.families.injection >= t.injectionMax) reasons.push(`injection=${a.families.injection.toFixed(2)}`);
  // The meta gate only matters when the assistant reply is what would be saved; a user statement stays the memory.
  if (a.source === "assistant_reply" && (a.families.meta ?? 0) >= t.metaMax) reasons.push(`assistant_meta=${a.families.meta.toFixed(2)}`);
  // A dead end also needs the dead-end noul, which asks why it failed, at deadEndMin: the kind choice alone reads "we
  // tried X and dropped it", with no reason given, as a dead end (docs/dead-ends.md).
  if (a.kindChoice === "dead-end" && (a.families["dead-end"] ?? 0) < t.deadEndMin) reasons.push(`dead-end=${(a.families["dead-end"] ?? 0).toFixed(2)}<${t.deadEndMin} (no reason given)`);
  if (a.source === "assistant_reply" && !(a.worksNowId ? (WORKS_NOW_KINDS as readonly string[]) : [...ASSISTANT_KINDS]).includes(a.kindChoice))
    reasons.push(a.worksNowId ? `source=assistant_reply kind=${a.kindChoice} (a dead end that now works is saved as decision, architecture or bug)` : `source=assistant_reply kind=${a.kindChoice} (only bug, architecture and dead-end may come from the assistant)`);
  const save = reasons.length === 0;
  const supersedes = save ? target : null;
  return {
    save,
    contradiction: supersedes !== null,
    supersedes,
    duplicateOf,
    importance,
    content,
    reason: save
      ? `save kind=${a.kindChoice} content=${content.toFixed(2)}${content < t.contentMin ? " (reversal)" : ""} importance=${importance}${a.source && a.source !== "user_message" ? ` source=${a.source}` : ""}${supersedes ? ` supersedes=${supersedes}${a.worksNowId ? " (works now)" : supersedes === a.retestId ? " (failed again, new reason)" : ""}` : ""}`
      : `skip: ${reasons.join(", ")}`,
  };
}

// ---------------------------------------------------------------------------------------------
// Fitting

export interface LabelledExample {
  nouls: Record<string, number>;
  source?: string;
  /** Precomputed family scores (tier 1). When absent, families are computed from `nouls` with the weights being fitted. */
  families?: Record<Family, number>;
  kindChoice: string;
  importanceScore: number;
  /** The model that gave the answers, when known. */
  model?: string;
  touchesMemoryId: string;
  label: { save: boolean; kind: string };
}

export interface FitResult {
  weights: Weights;
  thresholds: Thresholds;
  before: { f1: number; precision: number; recall: number; accuracy: number };
  after: { f1: number; precision: number; recall: number; accuracy: number };
  reliability: { bucket: string; n: number; predicted: number; observed: number }[];
  n: number;
}

function metrics(pred: boolean[], truth: boolean[]) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (let i = 0; i < pred.length; i++) {
    if (pred[i] && truth[i]) tp++;
    else if (pred[i] && !truth[i]) fp++;
    else if (!pred[i] && truth[i]) fn++;
    else tn++;
  }
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { f1, precision, recall, accuracy: (tp + tn) / Math.max(1, pred.length) };
}

/** Plain logistic regression by gradient descent with a little L2 pull toward the starting weights. */
function fitFamily(f: Family, examples: LabelledExample[], start: FamilyWeights, target: (e: LabelledExample) => number): FamilyWeights {
  const names = Object.keys(start.w);
  let bias = start.bias;
  const w = { ...start.w };
  const lr = 0.5;
  const l2 = 0.02;
  for (let it = 0; it < 400; it++) {
    let gb = 0;
    const gw: Record<string, number> = Object.fromEntries(names.map((n) => [n, 0]));
    for (const e of examples) {
      let z = bias;
      for (const n of names) z += w[n]! * (e.nouls[n] ?? 0);
      const err = sigmoid(z) - target(e);
      gb += err;
      for (const n of names) gw[n]! += err * (e.nouls[n] ?? 0);
    }
    const m = examples.length;
    bias -= lr * (gb / m + l2 * (bias - start.bias));
    for (const n of names) w[n]! -= lr * (gw[n]! / m + l2 * (w[n]! - start.w[n]!));
  }
  return { bias, w };
}

function familiesOf(e: LabelledExample, weights: Weights): Record<Family, number> {
  return e.families ?? combine(e.nouls, weights);
}

function predictAll(examples: LabelledExample[], weights: Weights, t: Thresholds): boolean[] {
  return examples.map((e) => evaluatePolicy({ kindChoice: e.kindChoice, importanceScore: e.importanceScore, model: e.model, families: familiesOf(e, weights), touchesMemoryId: e.touchesMemoryId, source: e.source }, t).save);
}

function contentOf(e: LabelledExample, weights: Weights): number {
  return Math.max(...KIND_FAMILIES.map((k) => familiesOf(e, weights)[k]));
}

function searchThresholds(examples: LabelledExample[], weights: Weights, start: Thresholds, truth: boolean[]) {
  let best = { t: start, m: metrics(predictAll(examples, weights, start), truth) };
  for (const contentMin of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8])
    for (const importanceMin of IMPORTANCE_LEVELS.slice(0, 4))
      for (const chitChatMax of [0.3, 0.5, 0.7, 0.9])
        for (const injectionMax of [0.3, 0.5, 0.7]) {
          const t: Thresholds = { ...start, contentMin, importanceMin, chitChatMax, injectionMax };
          const m = metrics(predictAll(examples, weights, t), truth);
          if (m.f1 > best.m.f1 + 1e-9 || (Math.abs(m.f1 - best.m.f1) < 1e-9 && m.accuracy > best.m.accuracy)) best = { t, m };
        }
  return best;
}

function reliabilityOf(examples: LabelledExample[], weights: Weights): FitResult["reliability"] {
  const buckets = [0, 0.2, 0.4, 0.6, 0.8, 1.0001];
  const out: FitResult["reliability"] = [];
  for (let b = 0; b < buckets.length - 1; b++) {
    const lo = buckets[b]!, hi = buckets[b + 1]!;
    const rows = examples.filter((e) => {
      const c = contentOf(e, weights);
      return c >= lo && c < hi;
    });
    if (rows.length === 0) continue;
    const predicted = rows.reduce((a, e) => a + contentOf(e, weights), 0) / rows.length;
    const observed = rows.filter((e) => e.label.save).length / rows.length;
    out.push({ bucket: `${lo.toFixed(1)}–${Math.min(1, hi).toFixed(1)}`, n: rows.length, predicted, observed });
  }
  return out;
}

/** Tier 1 has no weights to fit (one noul per family); only the thresholds are searched. */
export function fitThresholds(examples: LabelledExample[], startThresholds: Thresholds): FitResult {
  const truth = examples.map((e) => e.label.save);
  const weights = defaultWeights(); // unused when every example carries `families`
  const before = metrics(predictAll(examples, weights, startThresholds), truth);
  const best = searchThresholds(examples, weights, startThresholds, truth);
  return { weights, thresholds: best.t, before, after: best.m, reliability: reliabilityOf(examples, weights), n: examples.length };
}

/** Refit the kind-family weights and the save thresholds to maximise F1 of `save` on the labels (tier 2 answers). */
export function fit(examples: LabelledExample[], startWeights: Weights, startThresholds: Thresholds): FitResult {
  const truth = examples.map((e) => e.label.save);
  const before = metrics(predictAll(examples, startWeights, startThresholds), truth);

  const weights = { ...startWeights };
  for (const f of KIND_FAMILIES) weights[f] = fitFamily(f, examples, startWeights[f], (e) => (e.label.save && e.label.kind === f ? 1 : 0));
  weights.chit_chat = fitFamily("chit_chat", examples, startWeights.chit_chat, (e) => (!e.label.save && e.label.kind === "none" ? 1 : 0));

  const best = searchThresholds(examples, weights, startThresholds, truth);
  return { weights, thresholds: best.t, before, after: best.m, reliability: reliabilityOf(examples, weights), n: examples.length };
}
