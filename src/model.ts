/**
 * Whether a model named in the config is a Jev release before 1.16. `jevmem init` writes the model into
 * jevmem.config.json, so a project set up on Jev 1.13 stays on it, and keeps the kind question and the two cut-offs that
 * were tuned on it (questions.ts, REPLY_MIN in decide.ts, RELEVANCE_SURE in recall.ts). Anything else (1.16 and later, an
 * alias, no name) gets the ones tuned on 1.16.
 */
export function beforeJev116(model?: string): boolean {
  const m = /^jev-(\d+)\.(\d+)/.exec(model ?? "");
  return m !== null && (Number(m[1]) < 1 || (Number(m[1]) === 1 && Number(m[2]) < 16));
}
