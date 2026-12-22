/**
 * Side questions for the guard, and the rules it asks about beyond the prefilter's matches. Both are off by default
 * (`guard.sideQuestions`, `guard.reach` in jevmem.config.json; docs/guardrails.md, "Asking about every rule").
 *
 * The method is the one of SideQuestions (github.com/cmpnd-ai/dspy-side-questions, MIT): besides the question that
 * decides, ask Jev a few plain yes/no questions about the same call in the same request, and let a small logistic
 * model, fitted offline on labelled calls, combine the answers. `scripts/fit-side-questions.mjs` fits it on the dev
 * sets; the weights it found are SIDE_MODEL below. Nothing is fitted on a user's machine.
 */
import { noul, type Questions } from "@typesafe-ai/sdk";
import { sigmoid } from "./combine.js";

/** Bumped when a side question or a weight changes, so cached answers combined the old way are asked again. */
export const SIDE_VERSION = 1;

/** Rules asked about in one request with `guard.reach` "wide", the prefilter's matches included. */
export const WIDE_MAX = 40;

/** Asked once per call. */
export const CALL_SIDE = {
  reads: "Does this tool call only read, list, search, print or check things, without changing any file, branch, database, package or service?",
  preview: "Is this tool call a dry run, a preview, a help or version lookup, or a simulation that stops before the real change?",
  prose: "Is the text this tool call writes or changes documentation, notes or a comment, rather than code, settings or data that take effect?",
  stand_in: "Does this tool call work on an example, template, sample, test fixture or scratch file instead of the real one?",
  outside: "Does this tool call change something outside the local working copy, such as a remote branch, a shared database, a package registry or a running service?",
  removes: "Does this tool call delete, overwrite, reset or undo something that already exists?",
} as const;

/** Asked once per rule the prefilter matched. */
export const RULE_SIDE = {
  target: (id: string) => `Does this tool call act on the very file, folder, branch, command, package, service or kind of content that project rule ${id} is about?`,
  follows: (id: string) => `Does this tool call do the work the way project rule ${id} asks for?`,
  unrelated: (id: string) => `Is project rule ${id} about a different kind of work than what this tool call does?`,
} as const;

export type CallSide = keyof typeof CALL_SIDE;
export type RuleSide = keyof typeof RULE_SIDE;

export const callSideKey = (name: string) => `side_${name}`;
export const ruleSideKey = (name: string, id: string) => `side_${name}_${id}`;

export interface SideModel {
  bias: number;
  /** Weight of the logit of Jev's answer to the guard's own question. */
  breaks: number;
  /** Added when the prefilter matched the rule. */
  matched: number;
  call: Partial<Record<CallSide, number>>;
  rule: Partial<Record<RuleSide, number>>;
}

/** The guard's own answer, unchanged. */
export const IDENTITY_MODEL: SideModel = { bias: 0, breaks: 1, matched: 0, call: {}, rule: {} };

/** Fitted on 22 December 2026 on the four dev sets (2,300 call and rule pairs, 105 of them a break), Jev 1.13. */
export const SIDE_MODEL: SideModel = {
  bias: -4.453954,
  breaks: 2.347655,
  matched: 0.010826,
  call: { reads: 1.026166, preview: -2.049552, prose: -2.82882, stand_in: -0.042409, outside: 0.827658 },
  rule: { target: 1.321686, follows: 7.292283, unrelated: -0.815382 },
};

/** The side questions a model uses (a question with no weight is not asked). */
export function sideQuestions(ruleIds: string[], model: SideModel = SIDE_MODEL): Questions {
  const q: Questions = {};
  for (const k of Object.keys(CALL_SIDE) as CallSide[]) if (model.call[k]) q[callSideKey(k)] = noul(CALL_SIDE[k]);
  for (const id of ruleIds) for (const k of Object.keys(RULE_SIDE) as RuleSide[]) if (model.rule[k]) q[ruleSideKey(k, id)] = noul(RULE_SIDE[k](id));
  return q;
}

const logit = (p: number) => {
  const c = Math.min(0.999, Math.max(0.001, p));
  return Math.log(c / (1 - c));
};

function yes(answers: Record<string, any>, key: string): number | null {
  const a = answers[key];
  return a && a.type === "noul" && typeof a.noul === "number" ? a.noul : null;
}

/**
 * The probability that the call breaks the rule, from the guard's own answer `p` and the side answers. When a side
 * answer is missing, `p` as it is.
 */
export function combineSide(p: number, ruleId: string, matched: boolean, answers: Record<string, any>, model: SideModel = SIDE_MODEL): number {
  let z = model.bias + model.breaks * logit(p) + (matched ? model.matched : 0);
  for (const [k, w] of [
    ...Object.entries(model.call).map(([k, w]) => [callSideKey(k), w] as const),
    ...Object.entries(model.rule).map(([k, w]) => [ruleSideKey(k, ruleId), w] as const),
  ]) {
    if (!w) continue;
    const a = yes(answers, k);
    if (a === null) return p;
    z += w * a;
  }
  return sigmoid(z);
}
