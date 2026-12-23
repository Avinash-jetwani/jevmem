/**
 * The memory kinds Jevmem tracks. `superseded` is only ever assigned by contradiction handling. `dead-end` is an
 * approach that was tried and failed or was dropped, with the reason (docs/dead-ends.md). `retired` (0.7.0) is a line
 * taken out by `jevmem forget` (or `jevmem wrong … --should-be none`): it stays in the file, text unchanged, with the kind
 * it had in `was:`, and no reader serves, enforces or lists it as live.
 */
export const KINDS = [
  "decision",
  "constraint",
  "preference",
  "bug",
  "architecture",
  "todo",
  "dead-end",
  "superseded",
  "retired",
] as const;
export type Kind = (typeof KINDS)[number];

/** Kinds Jev may pick for a *new* memory (everything except `superseded` and `retired`). */
export const NEW_KINDS = KINDS.filter((k) => k !== "superseded" && k !== "retired") as Exclude<Kind, "superseded" | "retired">[];

export const IMPORTANCE_LEVELS = ["trivial", "minor", "useful", "important", "critical"] as const;
export type Importance = (typeof IMPORTANCE_LEVELS)[number];

export interface Memory {
  id: string;
  kind: Kind;
  text: string;
  ts: string; // ISO-8601
  conf: number; // 0..1, Jev confidence at save time
  /** Set when this memory has been superseded by a newer one. */
  supersededBy?: string;
  /** Set by `jevmem audit` when the memory scored below the stale threshold. */
  stale?: number;
  /** A retired line's kind before `jevmem forget` retired it (0.7.0). */
  was?: Kind;
  /** When the line was retired (0.7.0), ISO-8601. */
  retiredAt?: string;
  /**
   * An always-on line (0.7.1): a rule or convention that applies to every change in the project, whatever the task
   * (how code is written, logged, tested, committed; a helper every call goes through; a file never edited by hand).
   * Sent to Claude at the start of every session, so a task that nothing in the prompt connects to the rule still
   * follows it. Set by Jev at save time, by `jevmem add --always`, or by `jevmem always <id>`.
   */
  always?: boolean;
  /** The shared rule pack the line comes from (src/packs.ts); absent for the project's own JEVMEM.md. */
  pack?: string;
}

export interface Thresholds {
  /** Minimum importance level to save. */
  importanceMin: Importance;
  /** Minimum combined kind-family score (from the atomic nouls) for the turn to count as having memorable content. */
  contentMin: number;
  /**
   * A dead end must say why it failed or was dropped, and Jev decides whether the turn does: the dead-end noul, which
   * asks for the reason, at or above this (docs/dead-ends.md). Replaces the word list of part 2.
   */
  deadEndMin: number;
  /** Skip when `is_only_chit_chat` is at or above this. */
  chitChatMax: number;
  /** Skip when the injection guard noul is at or above this. */
  injectionMax: number;
  /** Skip when the assistant reply is in the state and the meta family (options / self-summary / memory commentary) is at or above this. */
  metaMax: number;
  /**
   * Skip when the instruction family (0.7.7: an answer to the assistant's questions, a pick among its options, a hand-off
   * or a step to take next, with nothing for the project to keep) is at or above this, unless the turn reverses a listed
   * line. Chosen on eval/todo-instructions-dev.jsonl (docs/benchmark.md). A config written before 0.7.7 has no key: 0.5.
   */
  instructionMax: number;
  /** Mark a contradiction when `contradicts_existing_memory` is at or above this. */
  contradictionMin: number;
  /** `jevmem audit` marks memories below this as `[stale?]`. */
  staleBelow: number;
  /**
   * Dedupe on save (0.7.0): the restatement question at or above this, with a listed live line picked and no reversal,
   * means the turn says the same as that line and is not saved (src/dupe.ts, docs/how-it-works.md). Chosen on
   * eval/dupes-dev.jsonl, where 0.5 to 0.7 stop the same restatements and nothing else; 0.7 is the bar the contradiction
   * and dead-end questions use.
   */
  duplicateMin: number;
  /**
   * Always-on marking (0.7.1): the question "is the user message a standing rule for how any work in this project is
   * done?" at or above this, on a constraint, preference, decision or architecture line, marks the saved line always-on.
   * 0.5, chosen on the first A/B's three projects' lines labelled by hand (eval/ab/always-dev.mjs): 27 of 28 marks
   * right and 27 of 41 labelled lines found, with no unlabelled line above 0.23 (docs/benchmark.md).
   */
  alwaysMin: number;
  /** How many memories to inject on UserPromptSubmit, at most. */
  recallTopK: number;
  /**
   * The recall choice's floor until v0.6 part 3b, which gave it a key of its own (`recallChoiceMin`): every
   * `jevmem.config.json` written by `jevmem init` holds this at 0.05, so a new default here would not reach them. The
   * prompt hook no longer reads it.
   */
  recallMin: number;
  /**
   * The recall choice's floor (v0.6 part 3b): a line whose relevance noul is under the sure level (0.97) must also have at
   * least this probability in the "most relevant" choice to be injected. 0.03, chosen on eval/recall-dev.jsonl: at 0.05 the
   * second of two lines a prompt needed was pruned when the first took most of the choice.
   */
  recallChoiceMin: number;
  /** Jev's per-line relevance ("does memory X bear on what the query asks?") at or above which a line may be injected. */
  recallRelevanceMin: number;
}

export interface JevmemConfig {
  /** `false` turns jevmem's hooks off in this project (for example with the plugin installed for every project). */
  enabled?: boolean;
  memoryFile: string;
  thresholds: Thresholds;
  jev: {
    model: string;
    /** Per-call timeout in the hook path. Jev is skipped (never blocks) past this. */
    timeoutMs: number;
    /**
     * The prompt hook's budget for its Jev call (v0.6 part 3b; `timeoutMs` until then). When the call fails or runs past
     * it, the prompt gets the lines that share the most words with it instead (src/recall.ts), so it never waits longer
     * and never goes without memory because of Jev.
     */
    recallTimeoutMs: number;
    /** Max memory ids to include in one `touches_memory_id` choice. Pre-filtered by keyword overlap beyond this. */
    maxIdsPerCall: number;
    /** Max candidates sent to search, MCP `search_memory` and `jevmem search` (pre-filtered by keyword overlap beyond this). */
    maxRecallCandidates: number;
    /**
     * Max live lines the prompt hook sends Jev: every line up to this (Jev's choice takes 255 options), pre-filtered by
     * keyword overlap beyond it. Until v0.6 the hook used `maxRecallCandidates` (60).
     */
    maxRecallLines: number;
    /** USD per million tokens, used for the cost column in `.jevmem/log.jsonl`. */
    usdPerMillionTokens: number;
    /** Cache identical (state, questions) → answers in `.jevmem/cache/`. */
    cache: boolean;
    /**
     * Ask the reply question after each turn (0.6.6): a small request with your message and the first 2,000 characters
     * of Claude's reply, asking whether the reply reports a failed attempt and why and, on Jev 1.16, whether it names the cause of a
     * problem (then asked on every turn with a reply of 80 characters or more); when it does, the turn is decided
     * with the reply (docs/how-it-works.md, PRIVACY.md). `false`: the reply is read only as 0.6.5 read it.
     */
    askAboutReply: boolean;
    /** Send `zeroDataRetention: true` with every request. `"auto"` turns it on when the base URL is a Vercel AI Gateway. */
    zeroDataRetention: boolean | "auto";
    /** Keep a copy of every request exactly as sent in `.jevmem/sent.jsonl` (`jevmem sent` shows them). Off by default; `JEVMEM_SHOW_SENT=1` turns it on too. */
    showSent?: boolean;
  };
  writer: {
    /**
     * The one-line writer. `"openai"` or `"anthropic"` sends the text of a turn Jev decided to save to that provider
     * to condense it (using OPENAI_API_KEY or ANTHROPIC_API_KEY). `"none"`, the default, writes the line locally.
     * `"auto"` is the pre-0.5.4 value and now means `"none"`. `"writer": "openai"` is shorthand for the provider.
     */
    provider: "auto" | "openai" | "anthropic" | "none";
    model?: string;
    maxChars: number;
    timeoutMs: number;
  };
  daemon: {
    /** Keep a warm Jev client in a small local process so hook calls skip TLS/connection setup. */
    enabled: boolean;
    /** Start the daemon automatically from the first hook call (alias kept for `enabled`). */
    autostart?: boolean;
    /** The daemon exits after this many minutes without a request. */
    idleMinutes: number;
  };
  /** Logistic weights over the atomic nouls, per family. Hand-set defaults; `jevmem fit` overwrites them from labels. */
  weights?: Record<string, { bias: number; w: Record<string, number> }>;
  /** Two-tier decide: tier 1 (11 broad nouls) every turn, tier 2 (34 atomic nouls) only on borderline turns. */
  tiers: TiersConfig;
  /** The PreToolUse guard: checks Bash, Edit and Write calls against the project's saved `[constraint]` lines. */
  guard: GuardConfig;
  /** Always-on rules (0.7.1): which lines reach Claude in every session. */
  alwaysOn: AlwaysOnConfig;
  /** Shared rule packs: rules from another repository, copied into `jevmem-packs/` (docs/packs.md). Written by `jevmem pack`. */
  packs?: PackConfig[];
}

export interface PackConfig {
  /** The pack's name here: `jevmem-packs/<name>.md`. */
  name: string;
  /** Where `jevmem pack update` reads it: a git address (https, ssh, `github:owner/repo`) or a folder or file on this computer. */
  from: string;
  /** The file in it, when not JEVMEM.md. */
  file?: string;
  /** A git branch, tag or commit, when not the default branch. */
  ref?: string;
  /** Ids of the pack's rules that do not apply in this repository (`jevmem pack skip <id>`). */
  except?: string[];
}

export const ALWAYS_ON_MODES = ["always", "constraints", "off"] as const;
export type AlwaysOnMode = (typeof ALWAYS_ON_MODES)[number];

export interface AlwaysOnConfig {
  /**
   * `always` (the default): the lines marked always-on (any kind) go into Claude's context at session start (a
   * SessionStart hook, no Jev call), and with a session's first prompt when the session-start hook did not run.
   * `constraints`: every live `[constraint]` line instead of the marked ones. `off`: nothing beyond recall. (A fourth
   * way, the lines with every prompt, was measured for 0.7.1 and not shipped: it costs newly created tokens on every
   * prompt for the same result, docs/benchmark.md.)
   */
  mode: AlwaysOnMode;
  /** At most this many lines in the session-start context (file order; the rest are counted, not sent). */
  maxLines: number;
}

export const GUARD_MODES = ["ask", "block", "warn", "off"] as const;
export type GuardMode = (typeof GUARD_MODES)[number];

export const GUARD_REACH = ["matched", "wide"] as const;
export type GuardReach = (typeof GUARD_REACH)[number];

export interface GuardConfig {
  /**
   * What the guard does when Jev says a call may break a saved rule. `ask`: Claude Code asks the user, showing the
   * rule. `block`: the call is denied at or above `blockMin` (Claude sees the rule), asked below it. `warn`: no
   * permission decision; the rule is added to Claude's context as a fact. `off`: the hook does nothing.
   */
  mode: GuardMode;
  /** Jev's "does this call break this rule?" probability at or above which the guard acts. */
  askMin: number;
  /** In `block` mode, deny at or above this; between `askMin` and `blockMin`, ask. 0.97 on Jev 1.16, 0.9 before (config.ts). */
  blockMin: number;
  /**
   * The hook's own time budget in milliseconds (2,000 by default, at most 2,500 under the hook entry's 3 s timeout).
   * The Jev call gets what is left. No answer in time: a candidate matched on more than keywords is asked about, one
   * matched on keywords alone is let through.
   */
  budgetMs: number;
  /** At most this many candidate rules per call are sent to Jev (the strongest prefilter matches). */
  maxCandidates: number;
  /**
   * 0.7.9: also check the rules in CLAUDE.md, .claude/CLAUDE.md, AGENTS.md and .cursor/rules/* (src/filerules.ts),
   * as unverified rules. Written as true by `jevmem init`, `enable` and `setup` in a new project; a project set up by
   * an earlier version has no key, which is off.
   */
  files?: boolean;
  /**
   * Without a TypeSafe key: `auto` (the default) checks the plain rules on this machine (src/localrules.ts), asking
   * about a call that does what one forbids, never denying; `off` leaves the guard without a decision, as before.
   * With a key it does nothing: Jev checks every rule.
   */
  local?: "auto" | "off";
  /**
   * Which rules reach Jev. `matched` (the default): only those the prefilter matched to the call, at most
   * `maxCandidates`. `wide`: every rule in scope, in one request (at most WIDE_MAX, src/guardrail.ts), except on a
   * command line of plain readers, so a call that breaks a rule without sharing a word with it is asked about too.
   */
  reach?: GuardReach;
}

export interface BorderlineRule {
  /**
   * Which kind nouls the band applies to. `max`: only the strongest kind noul (is there content at all?).
   * `any`: every kind noul; fires on most real turns because secondary kinds often score 0.3–0.7.
   */
  kindNoulScope: "max" | "any";
  /** Escalate when the kind noul(s) in scope are inside [low, high]. */
  kindNoulLow: number;
  kindNoulHigh: number;
  /** Escalate when the `kind` choice confidence is below this (tier 1 could not pick a kind). */
  kindConfidenceMin: number;
  /** Escalate when `contradicts_existing_memory` is at or above this. */
  contradictionMin: number;
  /** Escalate when the importance score's confidence is below this. */
  importanceConfidenceMin: number;
  /** Escalate when the injection noul is inside [low, high]. */
  injectionLow: number;
  injectionHigh: number;
  /**
   * Do not escalate when tier 1 is already sure the turn must be skipped (injection above `injectionHigh`, or
   * chit-chat at or above this value). Tier 2 could only confirm the skip. Set to 1.01 to disable.
   */
  sureSkipChitChatMin: number;
}

export interface TiersConfig {
  /** `auto`: tier 1, then tier 2 on borderline turns. `fast`: tier 1 only. `full`: always tier 2. */
  mode: "auto" | "fast" | "full";
  borderline: BorderlineRule;
  /** Threshold overrides applied when tier 1's answer is final (fitted from tier-1 labels by `jevmem fit`). */
  tier1Thresholds?: Partial<Thresholds>;
  /** Examples per criterion side in tier 2 (1 or 2). */
  tier2ExamplesPerSide: 1 | 2;
}

export const DEFAULT_CONFIG: JevmemConfig = {
  memoryFile: "JEVMEM.md",
  thresholds: {
    importanceMin: "useful",
    contentMin: 0.5,
    deadEndMin: 0.7,
    chitChatMax: 0.5,
    injectionMax: 0.5,
    metaMax: 0.5,
    instructionMax: 0.5,
    contradictionMin: 0.7,
    staleBelow: 0.4,
    duplicateMin: 0.7,
    alwaysMin: 0.7,
    recallTopK: 5,
    recallMin: 0.05,
    recallChoiceMin: 0.1,
    recallRelevanceMin: 0.8,
  },
  jev: {
    // Pinned since 0.7.2: jev-latest is an alias TypeSafe moves to each new release (jev-1.14.0 from about 2026-10-21).
    // Moved from 1.13.0 to 1.16.0 with the thresholds retuned for it (alwaysMin, recallChoiceMin, RELEVANCE_SURE, REPLY_MIN;
    // docs/benchmark.md): 1.16 answers closer to 0 and 1, so 1.13's cut-offs let more through.
    model: "jev-1.16.0",
    timeoutMs: 2000,
    recallTimeoutMs: 1000,
    maxIdsPerCall: 200,
    maxRecallCandidates: 60,
    maxRecallLines: 250,
    usdPerMillionTokens: 0.042,
    cache: true,
    askAboutReply: true,
    zeroDataRetention: "auto",
    showSent: false,
  },
  writer: {
    provider: "none",
    maxChars: 200,
    timeoutMs: 8000,
  },
  daemon: {
    enabled: true,
    idleMinutes: 30,
  },
  tiers: {
    mode: "auto",
    borderline: {
      kindNoulScope: "max",
      kindNoulLow: 0.3,
      kindNoulHigh: 0.7,
      kindConfidenceMin: 0.6,
      // Off by default since v0.4.2 (1.01 never fires): escalating on a likely contradiction sent every reversal to
      // tier 2, whose kind and injection gates skipped terse reversals, so the old line stayed live. See DECISIONS.md.
      contradictionMin: 1.01,
      importanceConfidenceMin: 0.5,
      injectionLow: 0.3,
      injectionHigh: 0.7,
      sureSkipChitChatMin: 0.9,
    },
    tier2ExamplesPerSide: 1,
  },
  guard: {
    mode: "ask",
    askMin: 0.5,
    blockMin: 0.97,
    budgetMs: 2000,
    maxCandidates: 3,
    files: false,
  },
  alwaysOn: {
    mode: "always",
    maxLines: 40,
  },
};
