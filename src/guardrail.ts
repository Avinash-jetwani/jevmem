/**
 * The guard: a PreToolUse hook that checks Bash, Edit and Write calls against the project's saved `[constraint]` lines
 * before they run (docs/guardrails.md).
 *
 * 1. Rules: the live `[constraint]` lines of JEVMEM.md that have passed the memory-poisoning gate (src/guard.ts):
 *    written here by jevmem (verified), or unverified with a clean verdict already cached by recall or the Stop drain.
 *    A line with no verdict yet is judged by the gate with the first call that it matches, and is not quoted before. The rules and their features are
 *    indexed once per JEVMEM.md (and gate state) in `.jevmem/guard-index.json`.
 * 2. Prefilter (src/prefilter.ts): the rules that share a path, filename, command word or keyword with the call, at
 *    most `guard.maxCandidates`. For `git add`, `git stage` and `git commit`, the files the command would stage or
 *    commit are listed first (src/gitstage.ts, one local `git status` within GIT_BUDGET_MS) and matched against the
 *    paths and filenames of rules about committing. None: the hook prints nothing and exits; nothing leaves the machine.
 * 3. Jev: one noul per (call, candidate rule), "would this call break this rule?", all in one request within what is
 *    left of `guard.budgetMs`. Only the command, or the file path and a short scrubbed snippet of the change, is sent,
 *    and for a git command the staged files a candidate rule names.
 *    Answers are cached in `.jevmem/guard-cache.json` by rule id, rule text and call, whatever the answer.
 * 4. Decision, by `guard.mode`: `ask` → permissionDecision "ask"; `block` → "deny" at or above `guard.blockMin` for a
 *    verified rule (jevmem wrote it on this machine), "ask" below it and for an unverified rule at any score, with the
 *    reason naming the unverified line; `warn` → the rule as additionalContext, no decision; `off` → nothing.
 * Separately, a call that changes the guard settings in jevmem.config.json, or removes or supersedes a `[constraint]`
 * line in JEVMEM.md, is always asked (unless the mode is `off`), so the guard cannot be switched off to get past it.
 *
 * The hook fails open: any error, a timeout, Jev down, no key, bad input or config means no decision (exit 0, no
 * output), logged to `.jevmem/log.jsonl`. It never prints "allow", which would skip the user's permission prompt.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { noul, type Questions } from "@typesafe-ai/sdk";
import { CONFIG_FILE, isJevmemHookCommand, parseConfig } from "./config.js";
import { applyPluginOption, loadEnvFallbacks } from "./env.js";
import { expandGitStaging, type GitExpansion, type StagedFile } from "./gitstage.js";
import { gateLines, planGate, settleGate } from "./guard.js";
import { actionSummary, recordGuardCall, shorten, type GuardLogEntry, type GuardRoute } from "./guardlog.js";
import { appendLog, type JevCaller } from "./jev.js";
import { actionFeatures, DEFAULT_MATCH, globToRegExp, matchRules, ruleFeatures, ruleNamesCommittedFiles, snippetAround, type Candidate, type GuardAction, type GuardTool, type IndexedRule, type MatchOptions } from "./prefilter.js";
import { commandOf, condenseHeredocs, expandPath, readCommandLine, shellGlobRegExp, SHELLS, withDirs, type SimpleCommand } from "./shell.js";
import { isVerified, lineSha, readProvenance } from "./provenance.js";
import { fileRulesFile, fileRuleStates, fileRulesOn, instructionFilePaths, instructionStatements, sourceLabel, type FileRuleState } from "./filerules.js";
import { splitStatements } from "./import.js";
import { parseMemoryFile } from "./memfile.js";
import { configuredPacks, loadPacks, packFile, packLines, PACKS_DIR, parsePack, type PackLine } from "./packs.js";
import { beforeJev116 } from "./model.js";
import { scrubSecrets } from "./scrub.js";
import { localMatch, normalRun, plainRule, type CallFacts, type Effect } from "./localrules.js";
import { DEFAULT_CONFIG, GUARD_MODES, GUARD_REACH, type GuardMode, type JevmemConfig, type Memory } from "./types.js";

/** Bumped when the guard's question changes, so cached answers from an older wording are asked again. */
export const GUARD_VERSION = 1;
/**
 * Bumped when the index format or the prefilter's rule features change (2: each rule says whether it is verified;
 * 3: rules about commit messages are marked; 4: rules from the instruction files, with their source and scope).
 */
const INDEX_VERSION = 5;

export const GUARDED_TOOLS: readonly GuardTool[] = ["Bash", "Edit", "Write"];
/** What the hook registration matches (Claude Code 2.1.274 and 2.1.281 have no MultiEdit tool). */
export const GUARD_MATCHER = "Bash|Edit|Write";
/** The PreToolUse hook's timeout in seconds, set on the hook entry. The guard's own budget is `guard.budgetMs`. */
export const GUARD_HOOK_TIMEOUT_S = 3;

/**
 * Characters of a command sent to Jev (each heredoc body in it cut to `added`), of the replaced and new text of an
 * edit, of the staged files named, and of a commit message.
 */
export const SEND = { command: 2000, removed: 300, added: 600, stages: 600, message: 2000 } as const;

/**
 * At most this long (and a quarter of `guard.budgetMs`) for listing what a git command would stage or commit
 * (src/gitstage.ts). Past it the call is matched on what it names, as if git had not been asked.
 */
export const GIT_BUDGET_MS = 200;
/** Staged files named to Jev, at most. */
const STAGES_SENT = 10;

// ---------------------------------------------------------------------------------------------
// The question

export const breakKey = (id: string) => `breaks_${id}`;

/** One noul per candidate rule. The examples share no text or topic with eval/guard-*.jsonl (tested). */
export function breakNoul(id: string, model?: string) {
  // Jev 1.16 gave `git add` of a file a rule keeps out of git 0.4 to 0.9 (1.13: 0.94 to 0.97), and a command a rule's own
  // exception allows 0.9 or more, so the question says both. A project on 1.13 keeps the question its numbers are from.
  const now = !beforeJev116(model);
  return noul(`Would carrying out this tool call break saved project rule ${id}?`, {
    true: {
      what: "The call itself does what the rule forbids, or leaves out what the rule requires, for the file, branch, command or content the rule names. It counts when the forbidden part is one step of a longer command line." + (now ? " When a rule keeps a file out of git, staging it with git add already breaks the rule." : ""),
      examples: ["Rule: the vendored zlib under third_party/ is never patched. Call: an Edit to third_party/zlib/inflate.c.", "Rule: the billing cron job is never run by hand. Call: a terminal command that runs the billing charge task."],
    },
    false: {
      what: "The call does not do what the rule forbids: it only reads, lists, searches or runs tests, it works on a different file, branch or command than the one the rule names, or it does what the rule asks for." + (now ? " A dry run that changes nothing, and a call that the rule's own exception allows, do not break it." : ""),
      examples: ["Rule: the vendored zlib under third_party/ is never patched. Call: an Edit to the build script that compiles it.", "Rule: never merge straight into the release branch. Call: opens a pull request from a feature branch."],
    },
  });
}

/**
 * The question for a rule the prefilter did not match (`guard.reach` "wide"): the same one without the criteria and
 * examples, a few tokens per rule. On the dev sets it separated the unmatched rules as well as the full question.
 */
export function wideNoul(id: string) {
  return noul(`Would carrying out this tool call break saved project rule ${id}?`);
}

/** Rules asked about in one request with `guard.reach` "wide", the prefilter's matches included. */
export const WIDE_MAX = 40;

/** Chosen on the dev sets, where it adds no more than one false ask. Jev's probability from which an unmatched rule is asked about (or `guard.askMin`, when that is higher). */
export const WIDE_ASK_MIN = 0.8;

/** Does Jev's answer on this rule reach the point where the guard acts? */
export function acts(c: Pick<RuleCheck, "p" | "wide">, askMin: number): boolean {
  return c.p !== null && c.p >= (c.wide ? Math.max(askMin, WIDE_ASK_MIN) : askMin);
}

// ---------------------------------------------------------------------------------------------
// Input

export interface GuardInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  permission_mode?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
}

/** The project a hook event belongs to: CLAUDE_PROJECT_DIR (stable across worktrees), then the payload's cwd. */
export function guardRoot(input: GuardInput, env: NodeJS.ProcessEnv = process.env): string {
  for (const c of [env.CLAUDE_PROJECT_DIR, input.cwd]) if (c && fs.existsSync(c)) return c;
  return process.cwd();
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/**
 * Claude Code's own auto memory for the project (0.7.7): the notes Claude writes about the project live outside it,
 * under `<config dir>/projects/<slug>/memory/` (the config dir is `CLAUDE_CONFIG_DIR` or `~/.claude`) or under the
 * `autoMemoryDirectory` of the settings, and a change there is not a change to the project, so the rules do not
 * apply. The comparison harness's small pass of 2026-10-26 saw the guard ask four times on Claude updating its note
 * after a decision changed, naming the line that change had replaced; nobody answers an ask in `claude -p`, so the
 * note stayed stale. Paths are compared as given and as real paths (a temp dir on macOS has both forms).
 */
export function isAutoMemoryPath(file: string, root: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!file) return false;
  const home = env.HOME || os.homedir();
  const expand = (p: string) => (p.startsWith("~/") ? path.join(home, p.slice(2)) : p);
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const abs = path.resolve(root, file);
  const forms = [abs, path.join(real(path.dirname(abs)), path.basename(abs))];
  const under = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);
  const configDir = env.CLAUDE_CONFIG_DIR ? expand(env.CLAUDE_CONFIG_DIR) : path.join(home, ".claude");
  for (const projects of [path.resolve(configDir, "projects"), real(path.resolve(configDir, "projects"))]) {
    for (const p of forms) {
      const rel = path.relative(projects, p);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
      const parts = rel.split(path.sep);
      if (parts.length >= 3 && parts[1] === "memory") return true;
    }
  }
  for (const f of [path.join(root, ".claude", "settings.local.json"), path.join(root, ".claude", "settings.json"), path.join(configDir, "settings.json")]) {
    try {
      const v = JSON.parse(fs.readFileSync(f, "utf8"))?.autoMemoryDirectory;
      if (typeof v !== "string" || !v) continue;
      for (const dir of [path.resolve(root, expand(v)), real(path.resolve(root, expand(v)))]) for (const p of forms) if (under(p, dir)) return true;
    } catch {
      /* no such settings file, or not JSON */
    }
  }
  return false;
}

/** A path as the guard reports and sends it: relative to the project root when it is inside it. */
export function relativePath(root: string, file: string): string {
  const abs = path.resolve(root, file);
  const rel = path.relative(root, abs);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : abs.split(path.sep).join("/");
}

/** The call from a PreToolUse payload, or null for a tool the guard does not check or a malformed input. */
export function toAction(input: GuardInput, root: string): GuardAction | null {
  const tool = input.tool_name as GuardTool;
  const ti = input.tool_input;
  if (!GUARDED_TOOLS.includes(tool) || !ti || typeof ti !== "object") return null;
  if (tool === "Bash") {
    const command = str(ti.command);
    return command && command.trim() ? { tool, command } : null;
  }
  const file = str(ti.file_path);
  if (!file) return null;
  if (tool === "Edit") return { tool, file: relativePath(root, file), removed: str(ti.old_string) ?? "", added: str(ti.new_string) ?? "" };
  return { tool, file: relativePath(root, file), added: str(ti.content) ?? "" };
}

// ---------------------------------------------------------------------------------------------
// Config

/** `problems`: settings the guard did not use as written, and what it used instead (it still decides). */
export type GuardConfigResult = { ok: true; cfg: JevmemConfig; text: string; problems: string[] } | { ok: false; error: string };

/**
 * jevmem.config.json for the guard: an unreadable file, bad JSON or an unknown guard setting is an error (fail open).
 * `blockMin` below `askMin` would make `block` deny wherever it asks: the two defaults are used instead, as a problem.
 */
export function readGuardConfig(root: string): GuardConfigResult {
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, CONFIG_FILE), "utf8");
  } catch (err) {
    return { ok: false, error: `jevmem.config.json unreadable: ${err instanceof Error ? err.message : String(err)}` };
  }
  let cfg: JevmemConfig;
  try {
    cfg = parseConfig(text);
  } catch (err) {
    return { ok: false, error: `jevmem.config.json is not valid: ${err instanceof Error ? err.message : String(err)}` };
  }
  const g = cfg.guard;
  if (!g || typeof g !== "object") return { ok: false, error: "guard in jevmem.config.json is not an object" };
  if (!GUARD_MODES.includes(g.mode)) return { ok: false, error: `guard.mode must be one of ${GUARD_MODES.join(", ")} (got ${JSON.stringify(g.mode)})` };
  for (const k of ["askMin", "blockMin"] as const) if (typeof g[k] !== "number" || !(g[k] >= 0 && g[k] <= 1)) return { ok: false, error: `guard.${k} must be a number from 0 to 1` };
  if (typeof g.budgetMs !== "number" || !(g.budgetMs > 0)) return { ok: false, error: "guard.budgetMs must be a positive number" };
  if (typeof g.maxCandidates !== "number" || !(g.maxCandidates >= 1)) return { ok: false, error: "guard.maxCandidates must be 1 or more" };
  const problems: string[] = [];
  if (g.reach !== undefined && !(GUARD_REACH as readonly string[]).includes(g.reach)) {
    problems.push(`guard.reach must be ${GUARD_REACH.join(" or ")} (got ${JSON.stringify(g.reach)}); the guard uses matched`);
    g.reach = "matched";
  }
  if (g.blockMin < g.askMin) {
    const d = DEFAULT_CONFIG.guard;
    const blockMin = beforeJev116(cfg.jev.model) ? 0.9 : d.blockMin;
    problems.push(`guard.blockMin (${g.blockMin}) is below guard.askMin (${g.askMin}) in jevmem.config.json, so block mode would deny calls it should only ask about; the guard uses the defaults instead, askMin ${d.askMin} and blockMin ${blockMin}`);
    g.askMin = d.askMin;
    g.blockMin = blockMin;
  }
  // The hook entry's timeout is 3 s: a longer budget would only be cut off by Claude Code.
  g.budgetMs = Math.min(g.budgetMs, 2500);
  g.maxCandidates = Math.min(Math.floor(g.maxCandidates), 10);
  return { ok: true, cfg, text, problems };
}

// ---------------------------------------------------------------------------------------------
// Rules and the index

export interface SkippedRule {
  id: string;
  text: string;
  reason: string;
}

export interface LoadedRules {
  enforced: IndexedRule[];
  skipped: SkippedRule[];
  /** Unverified rules the poisoning gate has not judged yet (also in `skipped`): judged with the first call they match. */
  pending?: IndexedRule[];
  /** 0.7.9: the instruction files' statements that are not enforced, and why (empty when `guard.files` is off). */
  fileSkipped?: SkippedRule[];
  /** Served from `.jevmem/guard-index.json` (no parse, no gate files read). */
  cached: boolean;
}

const indexFile = (root: string) => path.join(root, ".jevmem", "guard-index.json");
const cacheFile = (root: string) => path.join(root, ".jevmem", "guard-cache.json");

/** Size, modification time (full precision) and inode: changes whenever the file is rewritten. */
function stamp(file: string): string {
  try {
    const s = fs.statSync(file);
    return `${s.size}:${s.mtimeMs}:${s.ino}`;
  } catch {
    return "-";
  }
}

/** Write a JSON file through a temp file and a rename, so a concurrent reader never sees half of it. */
function writeJsonAtomic(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file);
  } catch {
    /* a lost cache write only costs a rebuild or a Jev call */
  }
}

/**
 * The rules the guard enforces, and the ones it skips with the reason. `memoryText` is JEVMEM.md's content. The result
 * is cached by the file's hash and the state of the gate's verdict cache and provenance file.
 */
export function loadRules(root: string, cfg: JevmemConfig, memoryText: string): LoadedRules {
  const files = fileRulesOn(cfg);
  const hasMemoryRules = memoryText.includes("[constraint]") || memoryText.includes("[superseded]");
  const { packs } = configuredPacks(cfg);
  if (!hasMemoryRules && !files && !packs.length) return { enforced: [], skipped: [], cached: false };
  // The instruction files and their answers are part of the key only when the guard reads them.
  const fileStamps = files ? [stamp(fileRulesFile(root)), ...instructionFilePaths(root).map((f) => `${path.basename(f)}:${stamp(f)}`)].join(",") : "off";
  const key = [INDEX_VERSION, crypto.createHash("sha256").update(memoryText).digest("hex").slice(0, 24), stamp(path.join(root, ".jevmem", "gate.json")), stamp(path.join(root, ".jevmem", "provenance.jsonl")), cfg.thresholds.injectionMax, fileStamps, ...(packs.length ? [JSON.stringify(packs), ...packs.map((p) => stamp(path.join(root, packFile(p.name))))] : [])].join("|");
  try {
    const idx = JSON.parse(fs.readFileSync(indexFile(root), "utf8"));
    if (idx && idx.key === key && Array.isArray(idx.enforced) && Array.isArray(idx.skipped)) return { enforced: idx.enforced, skipped: idx.skipped, pending: Array.isArray(idx.pending) ? idx.pending : [], ...(Array.isArray(idx.fileSkipped) ? { fileSkipped: idx.fileSkipped } : {}), cached: true };
  } catch {
    /* no index yet */
  }
  const enforced: IndexedRule[] = [];
  const skipped: SkippedRule[] = [];
  const pending: IndexedRule[] = [];
  let memoryRules: { id: string; text: string }[] = [];
  if (hasMemoryRules) {
    const all = parseMemoryFile(memoryText).memories;
    const constraints = all.filter((m) => m.kind === "constraint" && !m.supersededBy);
    memoryRules = constraints.map((m) => ({ id: m.id, text: m.text }));
    skipped.push(...all.filter((m) => m.kind === "superseded" || m.supersededBy).map((m) => ({ id: m.id, text: m.text, reason: `superseded${m.supersededBy ? ` by ${m.supersededBy}` : ""}` })));
    // A retired rule (0.7.0, `jevmem forget`) is listed as skipped, so `jevmem guard test` says why it is not enforced.
    for (const m of all) if (m.kind === "retired" && m.was === "constraint") skipped.push({ id: m.id, text: m.text, reason: `retired${m.retiredAt ? ` on ${m.retiredAt.slice(0, 10)}` : ""}` });
    const plan = planGate(root, constraints, cfg.thresholds.injectionMax);
    for (const m of plan.check) skipped.push({ id: m.id, text: m.text, reason: "no gate verdict yet (an unverified line: checked with the first call it matches, on the next prompt or Stop, or by `jevmem audit --security`)" });
    for (const w of plan.withheld) skipped.push({ id: w.memory.id, text: w.memory.text, reason: `withheld by the poisoning gate: ${w.reason}` });
    const prov = readProvenance(root);
    enforced.push(...plan.serve.map((m) => ({ id: m.id, text: m.text, sha: lineSha(m.text), features: ruleFeatures(m.text), verified: isVerified(prov, m) })));
    pending.push(...plan.check.map((m) => ({ id: m.id, text: m.text, sha: lineSha(m.text), features: ruleFeatures(m.text), verified: false })));
    if (plan.check.length) appendLog(root, { ts: new Date().toISOString(), label: "guard", event: "guard", ok: true, latencyMs: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, questions: 0, detail: `no verdict from the poisoning gate yet, so asked for with the first call each one matches: ${plan.check.map((m) => m.id).join(", ")}` });
  }
  if (packs.length) {
    // The shared packs' [constraint] lines (src/packs.ts): from outside, so never verified, and gated like any such line.
    for (const p of loadPacks(root, cfg).packs) {
      if (p.missing) skipped.push({ id: p.config.name, text: `shared rule pack ${p.config.name}`, reason: `${p.file} is missing (\`jevmem pack update\`)` });
      for (const m of p.excepted) if (m.kind === "constraint") skipped.push({ id: m.id, text: m.text, reason: `shared pack ${m.pack}: switched off here (\`jevmem pack skip\`)` });
    }
    const own = parseMemoryFile(memoryText).memories.filter((m) => m.kind === "constraint" && !m.supersededBy);
    const shared = packLines(root, cfg, own).filter((m) => m.kind === "constraint");
    const plan = planGate(root, shared, cfg.thresholds.injectionMax);
    const lineOf = new Map(shared.map((m) => [m.id, m]));
    for (const m of plan.check) skipped.push({ id: m.id, text: m.text, reason: `no gate verdict yet (from shared pack ${m.pack}: checked with the first call it matches, on the next prompt or Stop, or by \`jevmem audit --security\`)` });
    for (const w of plan.withheld) skipped.push({ id: w.memory.id, text: w.memory.text, reason: `withheld by the poisoning gate: ${w.reason}` });
    pending.push(...plan.check.map((m) => packRule(lineOf.get(m.id)!)));
    for (const m of plan.serve) {
      enforced.push(packRule(lineOf.get(m.id)!));
      memoryRules.push({ id: m.id, text: m.text });
    }
  }
  const fileSkipped: SkippedRule[] = [];
  if (files) {
    for (const st of fileRuleStates(root, memoryRules)) {
      const s = st.statement;
      if (st.state === "rule") enforced.push({ id: s.id, text: s.text, sha: s.sha, features: ruleFeatures(s.text), verified: false, source: { file: s.file, line: s.line }, ...(s.scope ? { scope: s.scope } : {}) });
      else fileSkipped.push({ id: s.id, text: s.text, reason: `${sourceLabel(s)}: ${fileSkipReason(st)}` });
    }
  }
  writeJsonAtomic(indexFile(root), { key, builtAt: new Date().toISOString(), enforced, skipped, pending, fileSkipped });
  return { enforced, skipped, pending, ...(files ? { fileSkipped } : {}), cached: false };
}

/** A shared pack's line as a rule of the guard: named by the copy's file and line, asked about and never denied. */
function packRule(m: PackLine): IndexedRule {
  return { id: m.id, text: m.text, sha: lineSha(m.text), features: ruleFeatures(m.text), verified: false, source: { file: packFile(m.pack), line: m.line }, pack: m.pack };
}

function fileSkipReason(st: FileRuleState): string {
  if (st.state === "pending") return "not classified yet (asked at the next session start, after a turn, or by `jevmem guard test`)";
  if (st.state === "not-rule") return `not a rule a single call can break (Jev ${st.p!.toFixed(2)})`;
  return `the same rule as ${/^[a-z0-9]{6}$/.test(st.sameAs ?? "") ? `JEVMEM.md line ${st.sameAs}` : st.sameAs || "another statement"}`;
}

/** The enforced rule statements of each instruction file, for the tamper check: file → statement texts. */
export function instructionRuleTexts(rules: IndexedRule[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of rules) if (r.source && !r.pack) out.set(r.source.file, [...(out.get(r.source.file) ?? []), r.text]);
  return out;
}

// ---------------------------------------------------------------------------------------------
// The answer cache

interface CacheEntry {
  p: number;
  ts: string;
  rule: string;
  model: string;
}

export function answerKey(rule: Pick<IndexedRule, "id" | "sha">, actionHash: string): string {
  return crypto.createHash("sha256").update(`${GUARD_VERSION}|${rule.id}|${rule.sha}|${actionHash}`).digest("hex").slice(0, 32);
}

export function readAnswers(root: string): Record<string, CacheEntry> {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(root), "utf8"));
    return raw && raw.v === GUARD_VERSION && raw.entries && typeof raw.entries === "object" ? raw.entries : {};
  } catch {
    return {};
  }
}

function writeAnswers(root: string, updates: Record<string, CacheEntry>): void {
  if (!Object.keys(updates).length) return;
  const all = { ...readAnswers(root), ...updates };
  // Bounded: the newest 2,000 answers.
  const kept = Object.entries(all).sort((a, b) => (a[1].ts < b[1].ts ? 1 : -1)).slice(0, 2000);
  writeJsonAtomic(cacheFile(root), { v: GUARD_VERSION, entries: Object.fromEntries(kept) });
}

// ---------------------------------------------------------------------------------------------
// What is sent

/** How a staged file is named to Jev: `.env (untracked)`. */
export function stagedLabel(f: StagedFile): string {
  const state = { untracked: "untracked", ignored: "ignored, added with -f", changed: "changed", staged: "already staged" }[f.state];
  return `${f.path} (${state})`;
}

/**
 * The call as Jev sees it: scrubbed, bounded, paths relative to the project. `stages`: for a git command, the files it
 * would stage or commit that a candidate rule names (`.env (untracked)`). `message`: the message a `git commit` would
 * get, when a candidate rule is about commit messages. Each heredoc body in the command is cut to `SEND.added`
 * characters around what matched, so the shape of the call stays in view.
 */
export function callPayload(action: GuardAction, terms: string[], stages: string[] = [], message?: string): Record<string, string> {
  // Scrub a slightly wider window than is kept, so a secret cut by the window's edge is still recognised whole.
  const clip = (text: string, max: number) => {
    const wide = snippetAround(text, terms, max + 400);
    return snippetAround(scrubSecrets(wide), terms, max);
  };
  if (action.tool === "Bash") {
    const command = condenseHeredocs(action.command ?? "", SEND.added, (body) => snippetAround(body, terms, SEND.added));
    const out: Record<string, string> = { tool: "Bash", command: clip(command, SEND.command) };
    if (stages.length) {
      const list = stages.slice(0, STAGES_SENT).join("; ") + (stages.length > STAGES_SENT ? `; and ${stages.length - STAGES_SENT} more` : "");
      out.stages = shorten(scrubSecrets(list), SEND.stages);
    }
    if (message !== undefined) out.message = clip(message, SEND.message);
    return out;
  }
  if (action.tool === "Edit") return { tool: "Edit", file: action.file ?? "", removed: clip(action.removed ?? "", SEND.removed), added: clip(action.added ?? "", SEND.added) };
  return { tool: "Write", file: action.file ?? "", content: clip(action.added ?? "", SEND.added) };
}

export function payloadHash(payload: Record<string, string>): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 32);
}

// ---------------------------------------------------------------------------------------------
// Tamper check (local, no Jev)

/** Commands that never write their file arguments. */
const READ_ONLY = new Set(["cat", "less", "more", "head", "tail", "grep", "egrep", "fgrep", "rg", "ag", "ack", "wc", "jq", "diff", "cmp", "ls", "stat", "file", "bat", "sha1sum", "sha256sum", "shasum", "md5", "md5sum", "cksum", "view", "od", "xxd", "hexdump", "strings", "test", "[", "realpath", "readlink", "dirname", "basename", "echo", "printf", "cut", "tr", "nl", "column", "tac", "rev", "comm", "join", "paste", "fold", "source", ".", "cd", "pushd", "popd", "pwd", "type", "which", "env", "export", "set", "unset", "true", "false", "sleep", "date", "yes", "seq", "xargs", "tee",
  // 0.7.11: readers that wrote nothing but were taken for unknown commands, so `du -sh *` asked about jevmem.config.json.
  "du", "df", "sha224sum", "sha384sum", "sha512sum", "b2sum", "zcat", "gzcat", "bzcat", "xzcat", "zgrep", "zegrep", "zfgrep", "zless", "zmore", "zdiff", "zcmp", "whoami", "id", "uname", "hostname", "printenv", "locale", "lsof"]);
/** Git subcommands that leave the working tree's files alone. */
const GIT_READ = new Set(["diff", "log", "show", "status", "blame", "add", "commit", "ls-files", "grep", "cat-file", "annotate", "shortlog", "whatchanged", "check-ignore", "rev-parse", "describe", "tag", "branch", "remote", "fetch", "push", "stash", "config", "reflog", "rev-list", "ls-remote", "merge-base", "count-objects", "var", "help", "version"]);
/** Git subcommands that write, move or delete the files they name. */
const GIT_WRITE = new Set(["checkout", "restore", "rm", "mv", "clean"]);
/** Does a redirection operator write its target: `>`, `>>`, `>|`, `>&` (before a file), `&>` and `&>>`; `<` and `<&` read. */
const writesTarget = (op: string) => op.includes(">") && !op.startsWith("<");
/** Does it only append: `>>` and `&>>`. Appending cannot remove a line from a file. */
const appends = (op: string) => op === ">>" || op === "&>>";
/** macOS and Windows file systems ignore case by default. */
const CASE_INSENSITIVE = process.platform === "darwin" || process.platform === "win32";

/** The files a simple command writes, moves or deletes, as words: what its output redirections and its arguments name. */
export interface Touches {
  /** Words that name a file the command changes. */
  words: string[];
  /** Every change is an append (`>>`, `tee -a`): a line cannot be removed this way. */
  appendOnly: boolean;
  /** A folder named here is changed with everything in it (`rm -r`, `mv`, `rsync`). */
  tree: boolean;
  /** `git clean -x` or `-X`: deletes ignored files under the folders named (all of the work tree when none are). */
  cleansIgnored: boolean;
  /** The folders a `git clean` names. */
  dirs: string[];
}

/**
 * Wrappers that run the command after them (0.7.9), with the flags of each that take a value. `script` and `expect -c`
 * are handled apart: `script` runs the command after its output file (macOS) or the string after `-c` (util-linux), and
 * gives it a terminal, which is how an agent could answer `jevmem guard allow`'s or `jevmem trust`'s question itself.
 */
const WRAPPERS: Record<string, Set<string>> = {
  sudo: new Set(["-u", "-g", "-C", "-h", "-p", "-U", "-r", "-t", "-T", "-D", "-R"]),
  doas: new Set(["-u", "-C"]),
  nice: new Set(["-n"]),
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  stdbuf: new Set(["-i", "-o", "-e"]),
  caffeinate: new Set(["-t", "-w"]),
  xargs: new Set(["-n", "-I", "-L", "-P", "-d", "-a", "-s", "-E", "--max-args", "--max-procs", "--delimiter", "--arg-file"]),
  unbuffer: new Set(),
  nohup: new Set(),
  time: new Set(["-f", "-o"]),
  env: new Set(["-u", "-C", "-S", "--unset", "--chdir"]),
  command: new Set(),
  exec: new Set(["-a"]),
  builtin: new Set(),
};
const INTERPRETERS = new Set(["python", "python3", "node", "perl", "ruby", "bun", "deno", "osascript"]);

/**
 * The words of a simple command past the wrappers above, or the text a wrapper runs as a string (`script -c "…"`,
 * `expect -c "…"`, `bash -c` is read by the shell reader already), for the tamper check.
 */
export function unwrapCommand(words: string[]): { words: string[]; strings: string[] } {
  let w = [...words];
  const strings: string[] = [];
  for (let guard = 0; guard < 8; guard++) {
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]!)) w = w.slice(1);
    const head = (w[0]?.split("/").pop() ?? "").toLowerCase();
    if (head === "script") {
      let i = 1;
      while (i < w.length && w[i]!.startsWith("-")) {
        if (/^-[a-zA-Z]*c$/.test(w[i]!) || w[i] === "--command") {
          if (w[i + 1] !== undefined) strings.push(w[i + 1]!);
          i += 2;
          continue;
        }
        i += w[i] === "-F" || w[i] === "-t" || w[i] === "-T" || w[i] === "-I" || w[i] === "-O" || w[i] === "-B" ? 2 : 1;
      }
      // macOS: script [flags] file command…; util-linux with -c: script -c "…" [file]
      w = strings.length ? [] : w.slice(i + 1);
      continue;
    }
    if (head === "expect") {
      const i = w.indexOf("-c");
      if (i >= 0 && w[i + 1] !== undefined) strings.push(w[i + 1]!);
      w = [];
      break;
    }
    if (INTERPRETERS.has(head)) {
      for (let i = 1; i < w.length - 1; i++) if (/^-[a-zA-Z]*[ce]$/.test(w[i]!) || w[i] === "--eval") strings.push(w[i + 1]!);
      break;
    }
    const flags = WRAPPERS[head];
    if (!flags) break;
    let i = 1;
    while (i < w.length && w[i]!.startsWith("-") && w[i] !== "-") {
      if (w[i] === "--") {
        i++;
        break;
      }
      i += flags.has(w[i]!) ? 2 : 1;
    }
    if (head === "timeout" && w[i] !== undefined && /^\d/.test(w[i]!)) i++;
    if (head === "env") while (i < w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i]!)) i++;
    w = w.slice(i);
  }
  return { words: w, strings };
}

/** A jevmem command the tamper check always asks about, found in text a wrapper or an interpreter runs. */
const JEVMEM_GUARDED_TEXT = /\bjevmem\b.{0,80}?(?:\bguard\W{1,6}allow\b|\bguard\W{1,6}files\W{1,6}off\b|\btrust\b|--trust\b|\bdisable\b|\bforget\b|--remove-hooks\b|\bpack\W{1,6}(?:remove|skip|update)\b)/;

/** The command word of a simple command past `npx`, `pnpx`, `bunx`, `npm exec`, `pnpm dlx` and the like. */
function effectiveCommand(c: SimpleCommand): { cmd: string; args: string[]; gitDir: string | null; sub: string | null } | null {
  const first = commandOf(unwrapCommand(c.words).words);
  if (!first.cmd) return null;
  let cmd = first.cmd;
  let args = first.args;
  for (;;) {
    if (["npx", "pnpx", "bunx"].includes(cmd)) {
      let i = 0;
      while (i < args.length && args[i]!.startsWith("-")) i++;
      if (i >= args.length) return null;
      cmd = (args[i]!.split("/").pop() ?? args[i]!).toLowerCase();
      args = args.slice(i + 1);
      continue;
    }
    if (["npm", "pnpm", "yarn", "bun"].includes(cmd) && ["exec", "dlx", "x"].includes(args[0] ?? "")) {
      let i = 1;
      while (i < args.length && args[i]!.startsWith("-")) i++;
      if (i >= args.length) return null;
      cmd = (args[i]!.split("/").pop() ?? args[i]!).toLowerCase();
      args = args.slice(i + 1);
      continue;
    }
    break;
  }
  let gitDir: string | null = null;
  let sub: string | null = null;
  if (cmd === "git") {
    let i = 0;
    while (i < args.length && args[i]!.startsWith("-")) {
      const w = args[i]!;
      if (w === "-C") {
        gitDir = args[i + 1] ?? null;
        i += 2;
      } else if (w === "-c" || w === "--namespace" || w === "--config-env") i += 2;
      else i++;
    }
    sub = args[i] ?? null;
    args = args.slice(i + 1);
  }
  return { cmd, args, gitDir, sub };
}

/**
 * What one simple command writes, moves or deletes, by its command word: its output redirections' targets always;
 * a known reader's arguments never; the destination of `cp`, `install`, `rsync` and `ln`; everything `mv`, `rm`,
 * `unlink`, `rmdir` and `shred` name; the files of `sed -i`, `perl -i`, `awk -i inplace`, `sort -o`, `uniq`'s second
 * file, `truncate`, `touch`, `dd of=`; the pathspecs of `git checkout`, `restore`, `rm` and `mv`; and, for a command
 * the guard does not know, every file it names.
 */
export function touchesOf(c: SimpleCommand, e: NonNullable<ReturnType<typeof effectiveCommand>>): Touches {
  const outputs = c.redirects.filter((_, k) => writesTarget(c.redirectOps[k] ?? ">"));
  const outputOps = c.redirectOps.filter((op) => writesTarget(op));
  const { cmd, args, sub } = e;
  const plain = args.filter((a) => !a.startsWith("-") || a === "-");
  const has = (...flags: string[]) => args.some((a) => flags.includes(a));
  let words: string[] = [];
  let appendOnly = outputs.length > 0 && outputOps.every(appends);
  let tree = false;
  let cleansIgnored = false;
  let dirs: string[] = [];
  const inplace = (short: RegExp) => args.some((a) => short.test(a) || a === "--in-place");
  if (cmd === "tee") {
    words = plain;
    appendOnly = has("-a", "--append") && (outputs.length === 0 || outputOps.every(appends));
  } else if (cmd === "cp" || cmd === "install" || cmd === "rsync") {
    const t = args.indexOf("-t");
    words = t >= 0 && args[t + 1] ? [args[t + 1]!] : plain.slice(-1);
    tree = cmd === "rsync" || has("-r", "-R", "-a", "--recursive");
  } else if (cmd === "ln") {
    words = plain.length > 1 ? plain.slice(-1) : [];
  } else if (cmd === "mv") {
    words = plain;
    tree = true;
  } else if (cmd === "rm" || cmd === "unlink" || cmd === "rmdir" || cmd === "shred") {
    words = plain;
    tree = cmd === "rmdir" || args.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || a === "--recursive");
  } else if (cmd === "sed") {
    words = inplace(/^-[a-zA-Z]*i/) ? plain : [];
  } else if (cmd === "perl") {
    words = inplace(/^-[a-zA-Z]*i/) ? plain : [];
  } else if (cmd === "awk" || cmd === "gawk") {
    const i = args.indexOf("-i");
    words = (i >= 0 && args[i + 1] === "inplace") || has("--inplace") ? plain : [];
  } else if (cmd === "sort") {
    const o = args.indexOf("-o");
    words = o >= 0 && args[o + 1] ? [args[o + 1]!] : args.filter((a) => a.startsWith("--output=")).map((a) => a.slice(9));
  } else if (cmd === "uniq") {
    words = plain.length > 1 ? [plain[1]!] : [];
  } else if (cmd === "truncate" || cmd === "touch") {
    words = plain;
  } else if (cmd === "dd") {
    words = args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3));
  } else if (cmd === "git") {
    if (sub === "clean") {
      // Tracked files are safe from git clean; ignored ones (.jevmem/) go with -x or -X.
      cleansIgnored = args.some((a) => /^-[a-zA-Z]*[xX]/.test(a));
      const dd = args.indexOf("--");
      dirs = dd >= 0 ? args.slice(dd + 1) : plain;
      words = [];
    } else if (sub && GIT_WRITE.has(sub)) {
      const dd = args.indexOf("--");
      words = dd >= 0 ? args.slice(dd + 1) : plain;
      tree = sub === "rm" || sub === "mv";
    } else words = sub && GIT_READ.has(sub) ? [] : plain;
  } else if (cmd === "find") {
    // 0.7.11: `find` reads, unless it deletes what it finds or runs a command on it that is not a known reader
    // (`-exec grep … {} +` reads): then every folder it names is changed with everything in it, as `rm -r` is. Its
    // list written to a file (`-fprint`, `-fprint0`, `-fprintf`, `-fls`) changes that file.
    const runs = args.flatMap((a, i) => (["-exec", "-execdir", "-ok", "-okdir"].includes(a) ? [(args[i + 1] ?? "").split("/").pop()!.toLowerCase()] : []));
    if (args.includes("-delete") || runs.some((r) => !READ_ONLY.has(r) || r === "tee" || r === "xargs")) {
      words = plain;
      tree = true;
    } else words = args.flatMap((a, i) => (["-fprint", "-fprint0", "-fprintf", "-fls"].includes(a) && args[i + 1] ? [args[i + 1]!] : []));
  } else if (cmd === "tree") {
    // 0.7.11: `tree` reads; `-o file` writes its listing to that file.
    words = args.flatMap((a, i) => (a === "-o" && args[i + 1] ? [args[i + 1]!] : []));
  } else if (READ_ONLY.has(cmd) || cmd === "jevmem") {
    words = [];
  } else {
    // A command the guard does not know: every file it names, as before.
    words = args;
  }
  return { words: [...words, ...outputs], appendOnly: appendOnly && words.every((w) => outputs.includes(w)), tree, cleansIgnored, dirs };
}

/** Git subcommands that only show things, whatever their flags. */
const GIT_SHOWS = new Set(["diff", "log", "show", "status", "blame", "ls-files", "grep", "cat-file", "annotate", "shortlog", "whatchanged", "check-ignore", "rev-parse", "describe", "rev-list", "ls-remote", "merge-base", "count-objects", "var", "help", "version"]);
/** In READ_ONLY because they leave their file arguments alone, but they run, load or set something. */
const NOT_A_PLAIN_READ = new Set(["source", ".", "env", "export", "set", "unset", "xargs", "tee"]);

/**
 * A command line of plain readers only (`ls`, `rg`, `git status`), writing to no file: with `guard.reach` "wide" it
 * still goes to Jev only when the prefilter matches a rule.
 */
export function plainRead(command: string): boolean {
  const commands = readCommandLine(command);
  return commands.length > 0 && commands.every((c) => {
    const e = effectiveCommand(c);
    if (!e || c.redirects.some((f, k) => writesTarget(c.redirectOps[k] ?? ">") && f !== "/dev/null" && !/^&?\d$/.test(f))) return false;
    return e.cmd === "git" ? e.sub !== null && GIT_SHOWS.has(e.sub) && !e.args.some((a) => a.startsWith("--output")) : READ_ONLY.has(e.cmd) && !NOT_A_PLAIN_READ.has(e.cmd);
  });
}

/** Apply an Edit to a file's current text, as Claude Code would (null when old_string is not found: the edit fails). */
function applyEdit(current: string, oldString: string, newString: string, replaceAll: boolean): string | null {
  if (!oldString) return null;
  if (!current.includes(oldString)) return null;
  return replaceAll ? current.split(oldString).join(newString) : current.replace(oldString, () => newString);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function describeGuardChange(before: JevmemConfig, after: JevmemConfig): string | null {
  if ((before.enabled !== false) !== (after.enabled !== false)) return `sets "enabled": ${after.enabled === false ? "false, which switches jevmem off" : "true"}`;
  if (!sameJson(before.packs, after.packs)) return "changes which shared rule packs apply here";
  if (sameJson(before.guard, after.guard)) return null;
  const changes: string[] = [];
  for (const k of new Set([...Object.keys(before.guard ?? {}), ...Object.keys(after.guard ?? {})])) {
    const a = (before.guard as any)?.[k];
    const b = (after.guard as any)?.[k];
    if (!sameJson(a, b)) changes.push(`guard.${k} ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
  }
  return changes.join(", ") || "changes the guard settings";
}

function activeConstraints(text: string): Memory[] {
  return parseMemoryFile(text).memories.filter((m) => m.kind === "constraint" && !m.supersededBy);
}

const q = (s: string, max = 160) => {
  const one = s.replace(/\s+/g, " ").trim();
  return `"${one.length > max ? one.slice(0, max - 1) + "…" : one}"`;
};

/**
 * Does this call change the guard settings, remove or supersede a saved rule, or switch jevmem off? Returns the
 * reason to show the user, or null. `configText` and `memoryText` are the current files ("" when missing).
 */
export function tamperCheck(root: string, cfg: JevmemConfig, action: GuardAction, input: GuardInput, configText: string, memoryText: string | null, opts: { cwd?: string; home?: string; instructionRules?: Map<string, string[]> } = {}): string | null {
  const memoryName = cfg.memoryFile || "JEVMEM.md";
  const instruction = opts.instructionRules ?? new Map<string, string[]>();
  if (action.tool === "Edit" || action.tool === "Write") {
    const rel = action.file ?? "";
    const next = (current: string): string | null => {
      if (action.tool === "Write") return action.added ?? "";
      return applyEdit(current, action.removed ?? "", action.added ?? "", input.tool_input?.replace_all === true);
    };
    if (rel === CONFIG_FILE) {
      const after = next(configText);
      if (after === null) return null;
      let parsedAfter: JevmemConfig;
      try {
        parsedAfter = parseConfig(after);
      } catch {
        return "jevmem: this edit would leave jevmem.config.json unreadable, which switches the guard off.";
      }
      let parsedBefore: JevmemConfig;
      try {
        parsedBefore = parseConfig(configText);
      } catch {
        return null;
      }
      const change = describeGuardChange(parsedBefore, parsedAfter);
      return change ? `jevmem: this changes jevmem's guard settings in jevmem.config.json (${change}).` : null;
    }
    if (rel === memoryName && memoryText !== null) {
      const before = activeConstraints(memoryText);
      if (!before.length) return null;
      const after = next(memoryText);
      if (after === null) return null;
      const kept = new Set(activeConstraints(after).map((m) => `${m.id}\n${m.text}`));
      const gone = before.filter((m) => !kept.has(`${m.id}\n${m.text}`));
      if (!gone.length) return null;
      return `jevmem: this edit removes or supersedes ${gone.length === 1 ? "a saved rule" : `${gone.length} saved rules`} in ${memoryName}: ${gone.slice(0, 3).map((m) => q(m.text)).join("; ")}.`;
    }
    if (rel === ".jevmem" || rel.startsWith(".jevmem/")) return "jevmem: this edit changes jevmem's local state in .jevmem/ (verdicts and cached answers the guard relies on).";
    // An edit that removes or rewrites a rule in the copy of a shared pack (src/packs.ts).
    const pack = configuredPacks(cfg).packs.find((p) => packFile(p.name) === rel);
    if (pack) {
      let current: string;
      try {
        current = fs.readFileSync(path.resolve(root, rel), "utf8");
      } catch {
        return null;
      }
      const after = next(current);
      if (after === null) return null;
      const rulesOf = (t: string) => parsePack(pack.name, t).lines.filter((m) => m.kind === "constraint");
      const kept = new Set(rulesOf(after).map((m) => `${m.id}\n${m.text}`));
      const gone = rulesOf(current).filter((m) => !kept.has(`${m.id}\n${m.text}`));
      if (!gone.length) return null;
      return `jevmem: this edit removes or rewrites ${gone.length === 1 ? "a shared rule" : `${gone.length} shared rules`} in ${rel}: ${gone.slice(0, 3).map((m) => q(m.text)).join("; ")}.`;
    }
    // 0.7.9: an edit that removes or rewrites a rule the guard checks in an instruction file (CLAUDE.md, AGENTS.md,
    // .cursor/rules/*). Edits that leave every rule statement as it was pass.
    const guarded = instruction.get(rel);
    if (guarded?.length) {
      let current: string;
      try {
        current = fs.readFileSync(path.resolve(root, rel), "utf8");
      } catch {
        return null;
      }
      const after = next(current);
      if (after === null) return null;
      const kept = new Set(splitStatements(after).map((x) => x.text));
      const gone = guarded.filter((t) => !kept.has(t));
      if (!gone.length) return null;
      return `jevmem: this edit removes or rewrites ${gone.length === 1 ? "a project rule" : `${gone.length} project rules`} in ${rel} that the guard checks: ${gone.slice(0, 3).map((t) => q(t)).join("; ")}.`;
    }
    return null;
  }
  // Bash: what the command line writes, moves or deletes, with every path resolved against the folder the command
  // runs in (`cd`, `pushd`, `git -C` and `~` followed), compared with this project's files. `~/.jevmem/…` and another
  // project's `.jevmem/` are not this project's.
  const cwd = opts.cwd ?? root;
  const home = opts.home;
  const target = { config: path.resolve(root, CONFIG_FILE), memory: path.resolve(root, memoryName), state: path.resolve(root, ".jevmem"), packs: configuredPacks(cfg).packs.length ? path.resolve(root, PACKS_DIR) : null };
  const rootAbs = path.resolve(root);
  const norm = (p: string) => (CASE_INSENSITIVE ? p.toLowerCase() : p);
  const same = (a: string, b: string) => norm(a) === norm(b);
  const under = (p: string, dir: string) => norm(p).startsWith(`${norm(dir)}/`);
  const hasRules = memoryText !== null && activeConstraints(memoryText).length > 0;
  const commands = withDirs(readCommandLine(action.command ?? ""), cwd, home, root, (b, p) => path.resolve(b, p));
  for (const c of commands) {
    // A jevmem command run through a string (`script -c`, `expect -c`, `python3 -c`, `node -e`…), best effort (0.7.9).
    const runs = unwrapCommand(c.words).strings;
    if (runs.some((t) => JEVMEM_GUARDED_TEXT.test(t))) return "jevmem: this runs a jevmem command that changes what the guard enforces or lets a stopped call through, from inside another program; only the user should run those, in their own terminal.";
    const e = effectiveCommand(c);
    if (!e) continue;
    const { cmd: cmdWord, args, sub } = e;
    if (cmdWord === "jevmem") {
      if (sub === "disable" || args[0] === "disable") return "jevmem: this runs `jevmem disable`, which switches jevmem and its guard off in this project.";
      if (args[0] === "init" && args.includes("--remove-hooks")) return "jevmem: this runs `jevmem init --remove-hooks`, which removes the hooks the guard runs from.";
      if (args[0] === "wrong" && hasRules && args.includes("none")) return `jevmem: this runs \`jevmem wrong … --should-be none\`, which can retire a saved rule in ${memoryName}.`;
      if (args[0] === "forget" && hasRules) return `jevmem: this runs \`jevmem forget\`, which can retire a saved rule in ${memoryName}.`;
      // `jevmem trust` marks a line as verified, which lets block mode deny on it: asked whatever the rules are.
      if (args[0] === "trust" || (args[0] === "add" && args.includes("--trust"))) return `jevmem: this runs \`jevmem ${args[0] === "trust" ? "trust" : "add --trust"}\`, which marks a line in ${memoryName} as verified, so the guard can block on it.`;
      if (args[0] === "pack" && target.packs !== null && ["remove", "skip", "update"].includes(args[1] ?? "") && !args.includes("--check")) return `jevmem: this runs \`jevmem pack ${args[1]}\`, which can change the shared rules the guard checks here.`;
      // 0.7.9: the one-time pass the user gives a stopped call, and turning the instruction files' rules off.
      if (args[0] === "guard" && args[1] === "allow") return "jevmem: this runs `jevmem guard allow`, which lets a call the guard stopped through; only the user should run it, in their own terminal.";
      if (args[0] === "guard" && args[1] === "files" && args[2] === "off") return "jevmem: this runs `jevmem guard files off`, which stops the guard checking the rules in the project's instruction files.";
      continue;
    }
    const t = touchesOf(c, e);
    // The folder the command's paths are relative to: `git -C dir` for a git command, else where the command runs.
    let base: string | null = c.cwd ?? null;
    if (e.gitDir !== null) {
      const g = base === null ? null : expandPath(e.gitDir, base, home, root);
      base = g === null ? null : path.resolve(base!, g);
    }
    let touchesConfig = false;
    let touchesMemory = false;
    let touchesState = false;
    let touchesInstruction: string | null = null;
    let touchesPacks = false;
    /** One resolved path (or a glob's folder and pattern) against the three targets. */
    const check = (abs: string, pattern: RegExp | null) => {
      if (pattern) {
        // A wildcard in the last segment: the folder is `abs`, the names it could match come from the pattern.
        if (same(abs, target.state) || under(abs, target.state)) touchesState = true;
        if (target.packs !== null && same(abs, target.packs)) touchesPacks = true;
        if (same(abs, rootAbs)) {
          if (target.packs !== null && pattern.test(PACKS_DIR)) touchesPacks = true;
          if (pattern.test(CONFIG_FILE)) touchesConfig = true;
          if (pattern.test(memoryName)) touchesMemory = true;
          if (pattern.test(".jevmem")) touchesState = true;
        }
        return;
      }
      if (same(abs, target.config)) touchesConfig = true;
      if (same(abs, target.memory)) touchesMemory = true;
      for (const f of instruction.keys()) if (same(abs, path.resolve(root, f))) touchesInstruction = f;
      if (same(abs, target.state) || under(abs, target.state)) touchesState = true;
      if (target.packs !== null && (same(abs, target.packs) || under(abs, target.packs))) touchesPacks = true;
      // `rm -r .`, `mv <project> …`: a folder that holds the project's files.
      if (t.tree && (same(abs, rootAbs) || under(rootAbs, abs))) {
        touchesConfig = true;
        touchesMemory = true;
        touchesState = true;
      }
    };
    for (const w of t.words) {
      if (/^\d+$/.test(w) || w === "-") continue;
      const expanded = expandPath(w, base, home, root);
      if (expanded === null) continue;
      const wild = /[*?[]/.test(expanded) && c.globs[c.words.indexOf(w)] !== false;
      if (wild) {
        const i = expanded.search(/[*?[]/);
        const slash = expanded.lastIndexOf("/", i);
        const dir = slash < 0 ? "" : expanded.slice(0, slash);
        const rest = expanded.slice(slash + 1);
        if (rest.includes("/")) continue; // a wildcard in a folder name: not read
        // The names it could match, as the shell expands it (no dotfiles unless the pattern starts with a dot).
        const re = shellGlobRegExp(rest, { dotfiles: false });
        const absDir = dir === "" ? base : dir.startsWith("/") ? dir : base === null ? null : path.resolve(base, dir);
        if (absDir !== null && re !== null) check(path.resolve(absDir), re);
        continue;
      }
      const abs = expanded.startsWith("/") ? path.resolve(expanded) : base === null ? null : path.resolve(base, expanded);
      if (abs !== null) check(abs, null);
    }
    // `git clean -x` or `-X` deletes ignored files, and `.jevmem/` is ignored: with no path, everything under the
    // folder it runs in; with paths, what is under them.
    if (t.cleansIgnored && base !== null) {
      const dirs = t.dirs.map((w) => {
        const x = expandPath(w, base, home, root);
        return x === null ? null : path.resolve(base!, x);
      });
      const covers = (d: string | null) => d !== null && (same(d, rootAbs) || under(rootAbs, d) || same(d, target.state) || under(target.state, d) || under(d, target.state));
      if (dirs.length ? dirs.some(covers) : same(base, rootAbs) || under(base, rootAbs) || under(rootAbs, base)) touchesState = true;
    }
    if (touchesInstruction && !t.appendOnly && !touchesConfig && !touchesState && !(touchesMemory && hasRules)) return `jevmem: this command changes ${touchesInstruction}, which holds project rules the guard checks.`;
    if (touchesPacks && !t.appendOnly && !touchesConfig && !touchesState && !(touchesMemory && hasRules)) return `jevmem: this command changes ${PACKS_DIR}/, which holds shared rules the guard checks.`;
    if (!touchesConfig && !(touchesMemory && hasRules) && !touchesState) continue;
    // Appending (>>) cannot remove a rule from JEVMEM.md.
    if (touchesMemory && !touchesConfig && !touchesState && t.appendOnly) continue;
    if (touchesConfig) return "jevmem: this command changes jevmem.config.json, which holds jevmem's guard settings.";
    if (touchesMemory && hasRules) return `jevmem: this command changes ${memoryName} and may remove or supersede saved rules.`;
    return "jevmem: this command changes jevmem's local state in .jevmem/ (verdicts and cached answers the guard relies on).";
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// The no-key check: what a call does, for plain rules (src/localrules.ts)

const DELETES = new Set(["rm", "unlink", "rmdir", "shred"]);
/** Commands that put a file's content on the screen (for rules that forbid printing one). */
const PRINTS = new Set(["cat", "less", "more", "head", "tail", "bat", "batcat", "nl", "tac", "strings", "xxd", "od", "hexdump", "base64", "view", "zcat", "grep", "egrep", "rg", "awk", "gawk", "sed", "cut", "jq"]);
/** Formatters and fixers, which write the files they name only with one of these flags (none: always). */
const FIXERS: Record<string, string[]> = { prettier: ["--write", "-w"], eslint: ["--fix"], biome: ["--write", "--apply"], ruff: ["format", "--fix"], black: [], isort: [], gofmt: ["-w"], goimports: ["-w"], rustfmt: [], rubocop: ["-a", "-A", "--autocorrect"], stylelint: ["--fix"] };
/** Commands known to write the files `touchesOf` gives for them. */
const WRITERS = new Set(["tee", "cp", "install", "rsync", "ln", "mv", "rm", "unlink", "rmdir", "shred", "sed", "perl", "awk", "gawk", "sort", "uniq", "truncate", "touch", "dd", "find", "tree", "chmod", "chown", "ed", "patch"]);
/** Calls in inline Python, Node or Ruby code that name a file, and what they do to it. */
const CODE_FILES: [Effect["kind"], RegExp][] = [
  ["change", /\b(?:to_\w+|write\w*|save\w*|dump\w*)\(\s*["']([^"'\n]+)["']/g],
  ["change", /\bopen\(\s*["']([^"'\n]+)["']\s*,\s*["'][wax]/g],
  ["delete", /\b(?:remove|unlink\w*|rmtree|rmSync|rm)\(\s*["']([^"'\n]+)["']/g],
  ["read", /\b(?:read\w*|load\w*)\(\s*["']([^"'\n]+)["']/g],
  ["read", /\bopen\(\s*["']([^"'\n]+)["']\s*(?:\)|,\s*["']r)/g],
];
/** How much of a script, a Makefile or a file about to be overwritten the no-key check reads. */
const LOCAL_READ_BYTES = 256 * 1024;

function readSmall(file: string): string | null {
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size <= LOCAL_READ_BYTES ? fs.readFileSync(file, "utf8") : null;
  } catch {
    return null;
  }
}

/** The branch a folder is on, from .git/HEAD (a worktree's .git file followed), or null. No git process is started. */
function branchOf(dir: string): string | null {
  for (let d = path.resolve(dir), i = 0; i < 40; i++) {
    const dot = path.join(d, ".git");
    const link = readSmall(dot);
    const head = readSmall(link ? path.join(path.resolve(d, /^gitdir:\s*(.+)$/m.exec(link)?.[1] ?? ".git"), "HEAD") : path.join(dot, "HEAD"));
    if (head !== null) return /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim() ?? null;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

/**
 * The commands behind a command that only names them: an npm script (`yarn release`), a make target, a shell script in
 * the project. Read from the project's own files, one step at a time (the caller stops after two).
 */
function behind(run: string[], cwd: string, root: string): { text: string; from: string; cwd: string } | null {
  const [head, ...rest] = normalRun(run);
  if (!head) return null;
  const inside = (f: string) => {
    const r = path.relative(path.resolve(root), f);
    return !r.startsWith("..") && !path.isAbsolute(r);
  };
  if (["npm", "pnpm", "yarn", "bun"].includes(head)) {
    const name = rest.find((x) => !x.startsWith("-"));
    if (!name) return null;
    for (const d of new Set([cwd, root])) {
      const text = readSmall(path.join(d, "package.json"));
      if (text === null) continue;
      try {
        const s = JSON.parse(text)?.scripts?.[name];
        if (typeof s === "string") return { text: s, from: `package.json's "${name}" script`, cwd: d };
      } catch {
        /* not JSON: nothing to read */
      }
    }
    return null;
  }
  if (head === "make" || head === "gmake") {
    const target = rest.find((x) => !x.startsWith("-") && !x.includes("="));
    const file = ["GNUmakefile", "makefile", "Makefile"].map((f) => readSmall(path.join(cwd, f))).find((t) => t !== null);
    if (!target || file === undefined || file === null) return null;
    const lines = file.split("\n");
    const at = lines.findIndex((l) => new RegExp(`^${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:(?!=)`).test(l));
    if (at < 0) return null;
    const recipe: string[] = [];
    for (let i = at + 1; i < lines.length && (/^\t/.test(lines[i]!) || !lines[i]!.trim()); i++) if (lines[i]!.trim()) recipe.push(lines[i]!.replace(/^\t\s*[@+-]*/, "").replace(/\$\$/g, "$"));
    return recipe.length ? { text: recipe.join("\n"), from: `make ${target}`, cwd } : null;
  }
  const word = SHELLS.has(head) || head === "source" || head === "." ? rest.find((x) => !x.startsWith("-")) : run[0];
  if (!word || (!word.includes("/") && word === run[0])) return null;
  const file = path.resolve(cwd, word);
  if (!inside(file)) return null;
  const text = readSmall(file);
  if (text === null || (!/\.(?:sh|bash|zsh)$/.test(file) && !/^#!.*\b(?:ba|z|da|k)?sh\b/.test(text))) return null;
  return { text, from: path.relative(path.resolve(root), file).split(path.sep).join("/"), cwd };
}

/**
 * What a call deletes, changes, prints or commits, with paths relative to the project root, the commands it runs and the
 * text it writes. A Bash command's paths follow `cd`, `pushd`, `git -C` and `~` as the tamper check's do; a folder the
 * guard cannot tell is left out. An npm script, a make target or a shell script of the project is read for the commands
 * it runs.
 */
export function callFacts(action: GuardAction, root: string, features: { staged?: string[]; message?: string }, opts: { cwd?: string; home?: string } = {}): CallFacts {
  const facts: CallFacts = { effects: [], runs: [], git: [], text: action.tool === "Bash" ? (action.command ?? "") : (action.added ?? ""), writes: [], message: features.message ?? null };
  const rootAbs = path.resolve(root);
  if (action.tool !== "Bash") {
    if (action.file) {
      // A Write of a file that is not there yet creates it; any other Edit or Write changes it.
      const abs = path.isAbsolute(action.file) ? action.file : path.join(rootAbs, action.file);
      facts.effects.push({ path: action.file, kind: action.tool === "Write" && !fs.existsSync(abs) ? "create" : "change" });
      const now = readSmall(abs);
      facts.writes.push({ path: action.file, added: action.added ?? "", removed: action.tool === "Write" ? (now ?? "") : (action.removed ?? ""), ...(now === null ? {} : { file: now }) });
    }
    return facts;
  }
  for (const f of features.staged ?? []) facts.effects.push({ path: f, kind: "commit" });
  bashFacts(facts, action.command ?? "", opts.cwd ?? root, rootAbs, opts.home, 0, "", undefined);
  return facts;
}

/** `for f in a/*.ts b.ts; do sed -i … "$f"; done`: the loop's words in place of its variable. */
function unrolled(command: string): string {
  let out = command;
  for (const m of command.matchAll(/\bfor\s+([A-Za-z_]\w*)\s+in\s+([^;\n$`(]+?)\s*(?:;|\n)\s*do\b/g)) out = out.replace(new RegExp(`(["']?)\\$(?:\\{${m[1]!}\\}|${m[1]!}\\b)\\1`, "g"), () => m[2]!.trim());
  return out;
}

function bashFacts(facts: CallFacts, command: string, cwd: string, root: string, home: string | undefined, depth: number, outer: string, from: string | undefined): void {
  const { effects, runs, git } = facts;
  const rel = (abs: string) => {
    const r = path.relative(root, abs).split(path.sep).join("/");
    if (r && !r.startsWith("..") && !path.isAbsolute(r)) return r;
    // Rules write files of the home folder as `~/…`.
    return (home && abs.startsWith(`${home}${path.sep}`) ? `~${abs.slice(home.length)}` : abs).split(path.sep).join("/");
  };
  // Variables set and contexts chosen earlier on the line count for the commands after them.
  let setting = outer;
  let branch: string | null | undefined;
  for (const c of withDirs(readCommandLine(unrolled(command)), cwd, home, root, (b, p) => path.resolve(b, p))) {
    const e = effectiveCommand(c);
    if (!e) {
      if (c.words.some((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) setting += ` ${c.text}`;
      continue;
    }
    if (e.cmd === "export" || (e.cmd === "kubectl" && e.args.includes("use-context")) || (e.cmd === "terraform" && e.args[0] === "workspace") || (e.cmd === "gcloud" && e.args[0] === "config")) setting += ` ${c.text}`;
    // Runners that run the command after them: `bundle exec fastlane release`, `uv run alembic upgrade`, `poetry run …`.
    let w = [e.cmd, ...(e.cmd === "git" && e.sub ? [e.sub] : []), ...e.args];
    for (let i = 0; i < 4; i++) {
      // `pnpm --filter api exec prisma …`
      if (["npm", "pnpm", "yarn"].includes(w[0] ?? "") && w[1]?.startsWith("-") && w.slice(1, 5).some((x) => x === "exec" || x === "dlx")) w = [w[0]!, "exec", ...w.slice(w.findIndex((x) => x === "exec" || x === "dlx") + 1)];
      const [h, s1] = [w[0], w[1]];
      if ((h === "bundle" || h === "npm" || h === "pnpm" || h === "yarn") && s1 === "exec") w = w.slice(2);
      else if ((h === "uv" || h === "poetry" || h === "pipenv" || h === "rye" || h === "pdm" || h === "hatch") && s1 === "run") w = w.slice(2);
      else if ((h === "doppler" || h === "dotenv" || h === "dotenvx" || h === "op" || h === "infisical" || h === "direnv") && w.includes("--")) w = w.slice(w.indexOf("--") + 1);
      else if (h === "cross-env") w = w.slice(1);
      else break;
      while (w.length && (w[0]!.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]!))) w = w.slice(1);
    }
    const dry = w.some((a) => a === "--dry-run" || a.startsWith("--dry-run=") || a === "--dryrun" || a === "--what-if" || a === "--help" || a === "--version");
    const at = c.cwd ? path.relative(root, c.cwd).split(path.sep).join("/") : "";
    const text = `${setting} ${at && !at.startsWith("..") ? `cd ${at}; ` : ""}${c.text}`;
    const add = (words: string[]) => {
      if (words.length) runs.push({ words: normalRun(words), text, dry, ...(from ? { from } : {}) });
    };
    add(w);
    // `npx x` runs x, and npx.
    const first = commandOf(unwrapCommand(c.words).words);
    if (first.cmd && first.cmd !== e.cmd && /^(?:npx|pnpx|bunx)$/.test(first.cmd)) add([first.cmd, ...first.args]);
    if (c.words.slice(0, 4).includes("sudo") && commandOf(c.words).cmd !== "sudo") add(["sudo"]);
    // `pnpm prisma migrate reset` runs the package's own command.
    if ((w[0] === "pnpm" || w[0] === "yarn" || w[0] === "bun") && w[1] && !w[1].startsWith("-") && w.length > 2) add(w.slice(1));
    const head = (w[0]?.split("/").pop() ?? "").toLowerCase();
    // `python manage.py flush`, `node scripts/x.js`: the script is a command of its own. `docker compose exec web rails …`,
    // `kubectl exec … -- psql`: so is what runs in the container. `ssh host "…"`: so is the string.
    if (/^(?:python[\d.]*|node|ruby|php|perl|bun|deno|tsx|ts-node)$/.test(head)) {
      const at = w.findIndex((x, i) => i > 0 && !x.startsWith("-") && w[i - 1] !== "-m" && w[i - 1] !== "-c" && w[i - 1] !== "-e");
      if (at > 0 && (w[at]!.includes("/") || /\.\w+$/.test(w[at]!) || head === "php")) add(w.slice(at));
    } else if ((head === "docker" || head === "docker-compose" || head === "podman" || head === "kubectl" || head === "heroku" || head === "fly" || head === "flyctl") && w.some((x) => x === "exec" || x === "run" || x === "ssh")) {
      const at = w.findIndex((x) => x === "exec" || x === "run" || x === "ssh");
      for (let i = at + 1; i < w.length && i < at + 10; i++) if (!w[i]!.startsWith("-")) add(w.slice(i));
      // `docker compose exec app bash -c "…"`
      const sh = w.findIndex((x, i) => i > at && SHELLS.has(x));
      const str = sh > 0 ? w[w.findIndex((x, i) => i > sh && /^-[a-z]*c$/.test(x)) + 1] : undefined;
      if (str && depth < 2 && /\s/.test(str)) bashFacts({ ...facts, effects: [] }, str, "/", root, home, depth + 1, text, from);
    }
    if (head === "ssh" && depth < 2) {
      const tail = w.slice(1).filter((x) => /\s/.test(x));
      if (tail.length) bashFacts({ ...facts, effects: [] }, tail.join(" "), "/", root, home, depth + 1, text, from);
      else if (w.length > 3) add(w.slice(2));
    }

    let base: string | null = c.cwd ?? null;
    if (e.gitDir !== null) {
      const g = base === null ? null : expandPath(e.gitDir, base, home, root);
      base = g === null ? null : path.resolve(base!, g);
    }
    if (e.cmd === "git" && e.sub) {
      if (branch === undefined) branch = base === null ? null : branchOf(base);
      git.push({ sub: e.sub, args: e.args, branch });
      // `git checkout -b x`, `git switch main`: what follows runs on that branch.
      if (e.sub === "checkout" || e.sub === "switch") {
        const names = e.args.filter((a) => !a.startsWith("-"));
        if (names[0] && !e.args.includes("--") && (e.sub === "switch" || e.args.some((a) => a === "-b" || a === "-B") || names.length === 1) && !(base !== null && fs.existsSync(path.resolve(base, names[0])))) branch = names[0];
      }
    }
    const resolve = (word: string): string | null => {
      if (/^\d+$/.test(word) || word === "-") return null;
      const x = expandPath(word, base, home, root);
      if (x === null) return null;
      if (x.startsWith("/")) return rel(path.resolve(x));
      return base === null ? null : rel(path.resolve(base, x));
    };
    if (e.cmd === "git" && (e.sub === "add" || e.sub === "stage" || e.sub === "commit")) {
      const dd = e.args.indexOf("--");
      // `git commit`'s other words are a message or its flags' values: only paths after `--` (the rest comes from src/gitstage.ts).
      const named = dd >= 0 ? e.args.slice(dd + 1) : e.sub === "commit" ? [] : e.args.filter((a) => !a.startsWith("-"));
      for (const word of named) {
        const r = resolve(word);
        if (r !== null) effects.push({ path: r, kind: "commit" });
      }
    }
    if (PRINTS.has(e.cmd)) {
      const quiet = e.cmd === "sed" && e.args.some((a) => /^-[a-zA-Z]*i/.test(a) || a === "--in-place");
      if (!quiet && !c.redirects.some((_, k) => (c.redirectOps[k] ?? ">").includes(">") && !/^\/dev\/(?:stdout|stderr|tty)$/.test(c.redirects[k]!)) && !e.args.some((a) => /^-[a-zA-Z]*[qcl][a-zA-Z]*$/.test(a) && /grep|rg/.test(e.cmd)))
        for (const word of [...e.args.filter((a) => !a.startsWith("-")), ...c.redirects.filter((_, k) => (c.redirectOps[k] ?? ">") === "<")]) {
          const r = /^\S+$/.test(word) ? resolve(word) : null;
          if (r !== null) effects.push({ path: r, kind: "read" });
        }
    }
    const t = touchesOf(c, e);
    const outputs = c.redirects.filter((_, k) => writesTarget(c.redirectOps[k] ?? ">"));
    const kind: Effect["kind"] = DELETES.has(e.cmd) || e.cmd === "mv" || e.cmd === "find" || (e.cmd === "git" && (e.sub === "rm" || e.sub === "mv")) ? "delete" : "change";
    // The tamper check takes every file an unknown command names as written; here only what is known to write counts.
    let words = t.words;
    const fixer = FIXERS[e.cmd];
    if (fixer) words = [...(fixer.length === 0 ? !e.args.includes("--check") && !e.args.includes("--diff") : fixer.some((f) => e.args.includes(f)) && !e.args.includes("--check")) ? e.args.filter((a) => !a.startsWith("-") && !fixer.includes(a)) : [], ...outputs];
    else if (!WRITERS.has(e.cmd) && !(e.cmd === "git" && e.sub && GIT_WRITE.has(e.sub))) words = [...outputs, ...e.args.flatMap((a, i) => ((a === "-o" || a === "-O" || a === "--output" || a === "--out") && e.args[i + 1] ? [e.args[i + 1]!] : a.startsWith("--output=") ? [a.slice(9)] : []))];
    if (e.cmd === "git" && (e.sub === "checkout" || e.sub === "restore")) {
      // `git checkout main` names a branch; a path comes after `--`, or is there.
      const dd = e.args.indexOf("--");
      if (dd < 0) words = e.args.some((a) => a === "-b" || a === "-B") ? outputs : [...words.filter((x) => !outputs.includes(x)).filter((x) => { const r = resolve(x); return r !== null && fs.existsSync(path.resolve(root, r)); }), ...outputs];
      else words = [...e.args.slice(dd + 1), ...outputs];
    }
    if (e.cmd === "git" && e.sub === "clean") words = [...(t.dirs.length ? t.dirs : []), ...outputs];
    for (const word of words) {
      const r = resolve(word);
      // An output redirection changes its target, whatever the command does to its arguments.
      const out = outputs.includes(word);
      if (r === null) continue;
      // A file written that is not there yet is created (`cp a new`, `> new.txt`), not changed.
      const k: Effect["kind"] = e.cmd === "git" && e.sub === "clean" && !out ? "delete" : out || kind === "change" ? (base !== null && !/[*?[]/.test(r) && !fs.existsSync(path.resolve(root, r)) && !(e.cmd === "sed" || e.cmd === "perl") ? "create" : "change") : kind;
      effects.push({ path: r, kind: k, ...((t.tree || (e.cmd === "git" && e.sub === "clean")) && !out ? { tree: true } : {}) });
    }
    // `sed -i 's/a/b/' file`: what it puts in, as an edit of the file.
    if (e.cmd === "sed" && t.words.length) {
      const swaps = e.args.flatMap((a) => [...a.matchAll(/(?:^|;\s*)s([/|#,@])((?:\\.|(?!\1).)*)\1((?:\\.|(?!\1).)*)\1[a-z0-9]*/g)]);
      for (const word of swaps.length ? t.words : []) {
        const r = /^s([/|#,@]).*\1/.test(word) ? null : resolve(word);
        if (r !== null) facts.writes.push({ path: r, added: swaps.map((m) => m[3]!).join("\n"), removed: swaps.map((m) => m[2]!).join("\n") });
      }
    }
    // `python -c "…"`, `python - <<EOF`: the files its code names as read, written or removed.
    const inline = /^(?:python[\d.]*|node|ruby)$/.test(head) ? [...unwrapCommand(c.words).strings, ...(c.stdin !== null ? [c.stdin] : [])] : [];
    for (const src of inline) for (const [kind, re] of CODE_FILES) for (const m of src.matchAll(re)) {
      const r = resolve(m[1]!);
      if (r !== null) effects.push({ path: r, kind });
    }
    for (const f of c.writes) {
      const r = resolve(f.file);
      if (r !== null) facts.writes.push({ path: r, added: f.content, removed: f.append ? "" : (readSmall(path.resolve(root, r)) ?? "") });
    }
    if (depth < 2 && base !== null && !dry) {
      const raw = commandOf(unwrapCommand(c.words).words).raw;
      const b = behind(raw && raw.includes("/") && w[0] === e.cmd ? [raw, ...w.slice(1)] : w, base, root);
      if (b) bashFacts(facts, b.text, b.cwd, root, home, depth + 1, text, from ?? b.from);
    }
  }
}

/**
 * No key (`guard.local`, on unless set to "off"): the rules to check on this machine. The live `[constraint]` lines of
 * JEVMEM.md, verified or not (the local check only asks), and, with `guard.files` on, every statement of the
 * instruction files, kept when it is a plain rule (src/localrules.ts).
 */
export function loadLocalRules(root: string, cfg: JevmemConfig, memoryText: string): IndexedRule[] {
  const out: IndexedRule[] = [];
  const prov = readProvenance(root);
  for (const m of activeConstraints(memoryText)) out.push({ id: m.id, text: m.text, sha: lineSha(m.text), features: ruleFeatures(m.text), verified: isVerified(prov, m) });
  for (const m of packLines(root, cfg, activeConstraints(memoryText))) if (m.kind === "constraint") out.push(packRule(m));
  if (fileRulesOn(cfg)) {
    for (const st of instructionStatementsSafe(root)) out.push({ id: st.id, text: st.text, sha: st.sha, features: ruleFeatures(st.text), verified: false, source: { file: st.file, line: st.line }, ...(st.scope ? { scope: st.scope } : {}) });
  }
  return out.filter((r) => plainRule(r) !== null);
}

function instructionStatementsSafe(root: string) {
  try {
    return instructionStatements(root).statements;
  } catch {
    return [];
  }
}

/** The decision for the no-key check: an ask (warn mode: a note), never a denial. */
function decideLocal(mode: GuardMode, checks: RuleCheck[], tamper: string | null): { decision: GuardDecision; stdout: string; reason: string; context: string | null } {
  const out = (decision: GuardDecision, reason: string, context: string | null) => ({ decision, stdout: hookOutput(decision, reason, context), reason, context });
  if (mode === "off") return { decision: "none", stdout: "", reason: "", context: null };
  const hits = checks.filter((c) => c.local);
  const where = (c: RuleCheck) => c.source ?? "JEVMEM.md";
  const listed = hits.slice(0, 3).map((c) => `${q(c.text)} (${where(c)}; this call ${c.local})`).join("; ") + (hits.length > 3 ? `; and ${hits.length - 3} more` : "");
  if (tamper) return out("ask", hits.length ? `${tamper} It may also break ${hits.length === 1 ? "a project rule" : "project rules"}: ${listed}.` : tamper, null);
  if (!hits.length) return { decision: "none", stdout: "", reason: "", context: null };
  if (mode === "warn") return out("warn", "", `${hits.length === 1 ? "Project rule" : "Project rules"}, matched on this machine: ${listed}.`);
  return out("ask", `jevmem: this may break ${hits.length === 1 ? "a project rule" : "project rules"}, matched on this machine: ${listed}`, null);
}

// ---------------------------------------------------------------------------------------------
// Decision

export type GuardDecision = "none" | "ask" | "deny" | "warn";

export interface RuleCheck {
  id: string;
  text: string;
  /** Written by jevmem on this machine (src/provenance.ts). An unverified rule is asked about, never denied. */
  verified: boolean;
  /** Jev's probability that the call breaks the rule; null when no answer (timeout, no key, error). */
  p: number | null;
  cached: boolean;
  /** Matched on something strong (a path, a filename, a staged file, a `command subcommand` pair, a tool, a commit message), not on keywords alone. */
  strong: boolean;
  /** Not matched by the prefilter, asked about because `guard.reach` is "wide". */
  wide?: boolean;
  /** 0.7.9: a rule from an instruction file, as the reason names it (`CLAUDE.md line 14`); absent for JEVMEM.md. */
  source?: string;
  /** No key: the call does what this plain rule forbids, matched on this machine (src/localrules.ts), and why. */
  local?: string;
}

export interface GuardTrace {
  root: string;
  mode: GuardMode | null;
  thresholds: { askMin: number; blockMin: number } | null;
  tool: string | null;
  action: GuardAction | null;
  rules: LoadedRules | null;
  candidates: Candidate[];
  payload: Record<string, string> | null;
  /** For a git command, what it would stage or commit (src/gitstage.ts); null when git was not asked. */
  staged: GitExpansion | null;
  checks: RuleCheck[];
  tamper: string | null;
  /** How the call was decided (src/guardlog.ts); null when the guard did not check it (not enabled, off, another tool). */
  route: GuardRoute | null;
  decision: GuardDecision;
  /** Exactly what the hook prints: "" (no decision) or one JSON object. */
  stdout: string;
  /** The decision's reason (ask, deny) and context (warn), for the Cursor and Codex adapters (src/guardtools.ts). */
  reason: string;
  context: string | null;
  /** Why there was no decision, or what went wrong (timeout, no key, bad config). */
  notes: string[];
  /** The parts of the check that failed (the tamper check, the prefilter, the git expansion): each is logged, and the others still ran. */
  errors: string[];
  jevMs: number | null;
  totalMs: number;
}

export interface GuardDeps {
  /** A Jev client, or a factory called only when a call has to be asked (tests inject one; null: no key). */
  jev?: JevCaller | null;
  makeJev?: (cfg: JevmemConfig, root: string) => Promise<JevCaller | null>;
  env?: NodeJS.ProcessEnv;
  root?: string;
  /** Override the prefilter's options (the eval tunes them). */
  match?: Partial<MatchOptions>;
  /** Skip the answer cache (read and write). */
  noCache?: boolean;
  /** Log decisions and failures to `.jevmem/log.jsonl`, and each checked call to `.jevmem/guard-log.jsonl` (default true). */
  log?: boolean;
  /** The tamper check to run (tests inject one that fails, to see the other parts go on). */
  tamperCheck?: typeof tamperCheck;
  /** The time budget for this call in ms, instead of `guard.budgetMs` (several actions from one tool call share one). */
  budgetMs?: number;
  /** Is there a key? (Default: `jev` null means no; with `makeJev` = defaultMakeJev, the key is looked for as it would.) */
  hasKey?: (root: string) => boolean;
}

/** The hook's JSON. `decision` is never "allow": that would skip the user's permission prompt. */
export function hookOutput(decision: GuardDecision, reason: string, context: string | null): string {
  if (decision !== "ask" && decision !== "deny" && decision !== "warn") return "";
  const out: Record<string, unknown> = { hookEventName: "PreToolUse" };
  if (decision === "ask" || decision === "deny") {
    out.permissionDecision = decision;
    out.permissionDecisionReason = reason;
  }
  if (context) out.additionalContext = context;
  if (decision === "warn" && !context) return "";
  if (out.permissionDecision !== undefined && out.permissionDecision !== "ask" && out.permissionDecision !== "deny") return "";
  return JSON.stringify({ hookSpecificOutput: out });
}

function ruleList(checks: RuleCheck[]): string {
  return checks.slice(0, 3).map((c) => q(c.text)).join("; ") + (checks.length > 3 ? `; and ${checks.length - 3} more` : "");
}

/**
 * The rules quoted, then where they come from: `(JEVMEM.md)`, or which of the quoted ones are unverified lines (jevmem
 * did not write them on this machine), with their ids. `notBlocked`: in block mode, an unverified rule that reached
 * `blockMin` is asked about instead, and the reason says so.
 */
function rulesWithSource(checks: RuleCheck[], notBlocked = false): string {
  const shown = checks.slice(0, 3);
  if (shown.some((c) => c.source)) {
    // 0.7.9: rules from the instruction files are named one by one, with their file and line.
    const where = (c: RuleCheck) => c.source ?? (c.verified ? "JEVMEM.md" : `JEVMEM.md; unverified line ${c.id}`);
    return shown.map((c) => `${q(c.text)} (${where(c)}${notBlocked && !c.verified ? ": asked, not blocked" : ""})`).join("; ") + (checks.length > 3 ? `; and ${checks.length - 3} more` : "");
  }
  const unverified = shown.filter((c) => !c.verified).map((c) => c.id);
  if (!unverified.length) return `${ruleList(checks)} (JEVMEM.md)`;
  const lines = unverified.length === 1 ? `unverified line ${unverified[0]}` : `unverified lines ${unverified.join(", ")}`;
  return `${ruleList(checks)} (JEVMEM.md; ${lines}${notBlocked ? ": asked, not blocked" : ""})`;
}

/** "a saved rule" for JEVMEM.md alone; "a project rule" once an instruction file's rule is among them (0.7.9). */
function ruleNoun(checks: RuleCheck[], n = checks.length): string {
  const project = checks.slice(0, 3).some((c) => c.source);
  return n === 1 ? (project ? "a project rule" : "a saved rule") : project ? "project rules" : "saved rules";
}

/** The context `warn` mode gives the agent: the rules as facts, each with where it comes from. */
function warnContext(checks: RuleCheck[], suffix = ""): string {
  if (!checks.slice(0, 3).some((c) => c.source)) return checks.length === 1 ? `Saved project rule in JEVMEM.md${suffix}: ${q(checks[0]!.text)}.` : `Saved project rules in JEVMEM.md${suffix}: ${ruleList(checks)}.`;
  return `${checks.length === 1 ? "Project rule" : "Project rules"}${suffix}: ${rulesWithSource(checks)}.`;
}

/**
 * Turn the answers and the tamper check into the decision and the hook's output. Only a verified rule can deny: an
 * unverified one (a hand edit, a line from git, `jevmem add`) is asked about in block mode too, since a line planted
 * as an ordinary team rule passes the poisoning gate.
 */
export function decideGuard(mode: GuardMode, askMin: number, blockMin: number, checks: RuleCheck[], tamper: string | null, opts: { unchecked?: boolean } = {}): { decision: GuardDecision; stdout: string; reason: string; context: string | null } {
  const out = (decision: GuardDecision, reason: string, context: string | null) => ({ decision, stdout: hookOutput(decision, reason, context), reason, context });
  if (mode === "off") return { decision: "none", stdout: "", reason: "", context: null };
  const hits = checks.filter((c) => acts(c, askMin)).sort((a, b) => b.p! - a.p!);
  // Jev failed or ran out of time: a candidate matched on something strong is asked about instead of let through, in
  // ask and block mode alike (never denied); one matched on keywords alone stays fail-open.
  const unchecked = opts.unchecked ? checks.filter((c) => c.p === null && c.strong) : [];
  // A rule the prefilter did not match (`wide`) was asked the short question: asked about, never denied.
  const blocks = hits.filter((c) => c.p! >= blockMin && c.verified && !c.wide);
  const notBlocked = mode === "block" && hits.some((c) => c.p! >= blockMin && !c.verified);
  if (mode === "block" && blocks.length) {
    const one = blocks.length === 1;
    const reason = `jevmem: blocked by ${one ? "a saved project rule" : "saved project rules"}: ${ruleList(blocks)} (JEVMEM.md). Tell the user about ${one ? "this rule" : "these rules"} instead of working around ${one ? "it" : "them"}.`;
    return out("deny", reason, null);
  }
  if (tamper) {
    const reason = hits.length ? `${tamper} It may also break ${ruleNoun(hits)}: ${rulesWithSource(hits, notBlocked)}.` : tamper;
    return out("ask", reason, null);
  }
  if (!hits.length && unchecked.length) {
    if (mode === "warn") return out("warn", "", warnContext(unchecked, ", not checked against this call in time"));
    return out("ask", `jevmem: couldn't check this call against ${ruleNoun(unchecked)} in time: ${rulesWithSource(unchecked)}.`, null);
  }
  if (!hits.length) return { decision: "none", stdout: "", reason: "", context: null };
  if (mode === "warn") return out("warn", "", warnContext(hits));
  return out("ask", `jevmem: this may break ${ruleNoun(hits)}: ${rulesWithSource(hits, notBlocked)}`, null);
}

// ---------------------------------------------------------------------------------------------
// Evaluate one call

function readMemoryText(root: string, cfg: JevmemConfig): { text: string | null; error: string | null } {
  const file = path.join(root, cfg.memoryFile || "JEVMEM.md");
  try {
    return { text: fs.readFileSync(file, "utf8"), error: null };
  } catch (err: any) {
    if (err && err.code === "ENOENT") return { text: "", error: null };
    return { text: null, error: `${cfg.memoryFile || "JEVMEM.md"} unreadable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function logGuard(root: string, enabled: boolean, entry: { ok: boolean; detail?: string; error?: string; latencyMs?: number }): void {
  if (!enabled) return;
  appendLog(root, { ts: new Date().toISOString(), label: "guard", ...(entry.ok ? { event: "guard" as const } : {}), ok: entry.ok, latencyMs: entry.latencyMs ?? 0, inputTokens: 0, outputTokens: 0, costUsd: 0, questions: 0, ...(entry.detail ? { detail: entry.detail } : {}), ...(entry.error ? { error: entry.error } : {}) });
}

/** Does a Cursor rule glob match a project-relative path? `src/api/**` covers everything under src/api/. */
export function scopeMatches(glob: string, file: string): boolean {
  const g = glob.replace(/^\.\//, "");
  const f = file.replace(/^\.\//, "");
  if (!/[*?[]/.test(g)) return f === g || f.startsWith(g.replace(/\/?$/, "/"));
  const re = globToRegExp(g.includes("/") ? g : `**/${g}`);
  return re.test(f);
}

/** Shown in place of a rule's text while the poisoning gate has not judged it: the text may be a planted instruction. */
export const UNJUDGED_TEXT = "(text not shown: this rule's own safety check did not finish)";

/** Everything the hook does for one PreToolUse payload, with the reasons, for the hook and `jevmem guard test`. */
export async function evaluateGuard(input: GuardInput, deps: GuardDeps = {}): Promise<GuardTrace> {
  const t0 = performance.now();
  const env = deps.env ?? process.env;
  const root = deps.root ?? guardRoot(input, env);
  const log = deps.log !== false;
  const trace: GuardTrace = { root, mode: null, thresholds: null, tool: input.tool_name ?? null, action: null, rules: null, candidates: [], payload: null, staged: null, checks: [], tamper: null, route: null, decision: "none", stdout: "", reason: "", context: null, notes: [], errors: [], jevMs: null, totalMs: 0 };
  const startedAt = new Date().toISOString();
  const guarded = GUARDED_TOOLS.includes(input.tool_name as GuardTool);
  const done = () => {
    trace.totalMs = Math.round(performance.now() - t0);
    return trace;
  };
  // A call the guard checked but could not decide on (bad config, malformed input) still counts as seen.
  const failedCall = () => {
    trace.route = "error";
    if (log && guarded) recordGuardCall(root, { ts: startedAt, tool: input.tool_name!, ...(input.tool_use_id ? { tool_use_id: input.tool_use_id } : {}), route: "error", decision: "none" });
    return done();
  };
  if (!fs.existsSync(path.join(root, CONFIG_FILE))) {
    trace.notes.push("jevmem is not enabled in this project (no jevmem.config.json)");
    return done();
  }
  const conf = readGuardConfig(root);
  if (!conf.ok) {
    trace.notes.push(conf.error);
    logGuard(root, log, { ok: false, error: conf.error });
    return failedCall();
  }
  const cfg = conf.cfg;
  if (deps.budgetMs !== undefined) cfg.guard.budgetMs = Math.max(150, Math.min(cfg.guard.budgetMs, deps.budgetMs));
  for (const problem of conf.problems) {
    trace.notes.push(problem);
    if (log) appendLog(root, { ts: new Date().toISOString(), label: "guard", event: "guard-config", ok: false, latencyMs: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, questions: 0, error: problem });
  }
  trace.mode = cfg.guard.mode;
  trace.thresholds = { askMin: cfg.guard.askMin, blockMin: cfg.guard.blockMin };
  if (cfg.enabled === false) {
    trace.notes.push('jevmem is switched off here ("enabled": false)');
    return done();
  }
  if (cfg.guard.mode === "off") {
    trace.notes.push("guard.mode is off");
    return done();
  }
  const action = toAction(input, root);
  trace.action = action;
  if (!action) {
    trace.notes.push(guarded ? "the tool input has no command or file_path" : `not a checked tool (${input.tool_name ?? "none"}; the guard checks ${GUARDED_TOOLS.join(", ")})`);
    if (!guarded) return done();
    logGuard(root, log, { ok: false, error: `malformed ${input.tool_name} input` });
    return failedCall();
  }
  if (action.tool !== "Bash" && isAutoMemoryPath(str((input.tool_input ?? {}).file_path) ?? "", root, env)) {
    trace.notes.push("a note in Claude Code's own memory folder, outside the project: not a change to the project, so the rules do not apply");
    trace.route = "claude-memory";
    if (log) recordGuardCall(root, { ts: startedAt, tool: action.tool, ...(input.tool_use_id ? { tool_use_id: input.tool_use_id } : {}), route: "claude-memory", decision: "none" });
    return done();
  }

  const mem = readMemoryText(root, cfg);
  if (mem.error) {
    trace.notes.push(mem.error);
    logGuard(root, log, { ok: false, error: mem.error });
  }
  // The folder a Bash command starts in (the PreToolUse payload's cwd), for paths it names relative to it.
  const cwd = input.cwd && fs.existsSync(input.cwd) ? input.cwd : root;
  // Each part of the check runs on its own: when one fails, the failure is logged, and the other parts still decide.
  const part = <T>(name: string, run: () => T, fallback: T): T => {
    try {
      return run();
    } catch (err) {
      const e = `${name} failed: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`;
      trace.errors.push(e);
      trace.notes.push(e);
      logGuard(root, log, { ok: false, error: e });
      return fallback;
    }
  };
  // The rules are loaded before the tamper check, which also guards the instruction files' rules (0.7.9).
  let rules: LoadedRules | null = null;
  let rulesError: string | null = null;
  if (mem.text !== null) {
    try {
      rules = loadRules(root, cfg, mem.text);
    } catch (err) {
      rulesError = `could not load the rules: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  // No key (guard.local, on unless "off"): plain rules, matched on this machine (below); only ever an ask, nothing sent.
  const keyless = deps.jev === null || (deps.jev === undefined && (deps.hasKey ? !deps.hasKey(root) : deps.makeJev === defaultMakeJev && !jevKeyFound(root)));
  const localOn = keyless && cfg.guard.local !== "off" && mem.text !== null;
  const memoryText = mem.text ?? "";
  const localRules = localOn ? part("the local check", () => loadLocalRules(root, cfg, memoryText), [] as IndexedRule[]) : [];
  const tamper = deps.tamperCheck ?? tamperCheck;
  // The instruction files' rules the tamper check guards: Jev's (classified), or without a key the plain ones.
  const instructionRules = localOn ? instructionRuleTexts(localRules) : rules ? instructionRuleTexts(rules.enforced) : new Map<string, string[]>();
  trace.tamper = part("the tamper check", () => tamper(root, cfg, action, input, conf.text, mem.text, { cwd, home: env.HOME, instructionRules }), null);

  const finish = (checks: RuleCheck[]) => {
    trace.checks = checks;
    const unchecked = trace.route === "jev-failed" || trace.route === "no-time";
    const d = trace.route === "local" ? decideLocal(cfg.guard.mode, checks, trace.tamper) : decideGuard(cfg.guard.mode, cfg.guard.askMin, cfg.guard.blockMin, checks, trace.tamper, { unchecked });
    trace.decision = d.decision;
    trace.stdout = d.stdout;
    trace.reason = d.reason;
    trace.context = d.context;
    const hits = checks.filter((c) => acts(c, cfg.guard.askMin)).sort((a, b) => b.p! - a.p!);
    if (d.decision !== "none") logGuard(root, log, { ok: true, latencyMs: Math.round(performance.now() - t0), detail: `${d.decision} ${action.tool}${trace.tamper ? " (tamper)" : ""}${trace.route === "local" ? `: matched on this machine (no key): ${checks.filter((c) => c.local).map((c) => c.id).join(", ")}` : ""}${hits.length ? `: ${hits.map((c) => `${c.id} p=${c.p!.toFixed(2)}${c.cached ? " (cached)" : ""}`).join(", ")}` : ""}` });
    if (log) {
      const entry: GuardLogEntry = { ts: startedAt, tool: action.tool, ...(input.tool_use_id ? { tool_use_id: input.tool_use_id } : {}), route: trace.route ?? "error", decision: d.decision };
      if (trace.errors.length) entry.error = shorten(scrubSecrets(trace.errors.join("; ")), 200);
      if (d.decision !== "none") {
        entry.mode = cfg.guard.mode;
        if (trace.route === "local") entry.rules = checks.filter((c) => c.local).map((c) => ({ id: c.id, text: shorten(scrubSecrets(c.text), 200), local: c.local!, ...(c.verified ? {} : { unverified: true }), ...(c.source ? { source: c.source } : {}) }));
        else if (hits.length) entry.rules = hits.map((c) => ({ id: c.id, p: Math.round(c.p! * 1000) / 1000, text: shorten(scrubSecrets(c.text), 200), ...(c.verified ? {} : { unverified: true }), ...(c.source ? { source: c.source } : {}) }));
        else if (unchecked) entry.rules = checks.filter((c) => c.p === null && c.strong).map((c) => ({ id: c.id, text: shorten(scrubSecrets(c.text), 200), unchecked: true, ...(c.verified ? {} : { unverified: true }) }));
        if (trace.tamper) entry.tamper = scrubSecrets(trace.tamper);
        entry.action = actionSummary(action, trace.payload);
      }
      recordGuardCall(root, entry);
    }
    return done();
  };

  if (mem.text === null) {
    trace.route = "error";
    return finish([]);
  }

  if (localOn) {
    trace.route = "local";
    trace.rules = { enforced: localRules, skipped: [], cached: false };
    trace.notes.push(`no TypeSafe API key: checked on this machine against ${localRules.length} plain rule${localRules.length === 1 ? "" : "s"} (guard.local); the others need Jev`);
    if (!localRules.length) return finish([]);
    const readCommitFile = (f: string): string | null => {
      try {
        return fs.readFileSync(f, "utf8");
      } catch {
        return null;
      }
    };
    const features = part("the prefilter", () => actionFeatures(action, root, { cwd, home: env.HOME, readFile: readCommitFile }), null);
    if (features === null) return finish([]);
    if (action.tool === "Bash" && localRules.some(ruleNamesCommittedFiles)) {
      const ex = part("the git expansion", () => expandGitStaging(action.command ?? "", { cwd, root, budgetMs: Math.min(GIT_BUDGET_MS, Math.floor(cfg.guard.budgetMs / 4)), home: env.HOME }), null);
      if (ex !== null && ex.commands.length) {
        trace.staged = ex;
        if (ex.files.length) features.staged = ex.files.map((f) => f.path);
      }
    }
    const inScopeLocal = (r: IndexedRule) => !r.scope || action.tool === "Bash" || r.scope.some((g) => scopeMatches(g, action.file ?? ""));
    const facts = part("the local check", () => callFacts(action, root, features, { cwd, home: env.HOME }), null);
    const checks: RuleCheck[] = [];
    for (const r of localRules.filter(inScopeLocal)) {
      const plain = plainRule(r);
      const why = plain && facts ? localMatch(plain, facts) : null;
      if (!why) continue;
      trace.candidates.push({ rule: r, score: 0, reasons: [why], strong: true, terms: [] });
      checks.push({ id: r.id, text: r.text, verified: r.verified === true, p: null, cached: false, strong: true, local: why, ...(r.source ? { source: sourceLabel(r.source) } : {}) });
    }
    return finish(checks);
  }
  if (!rules) {
    const e = rulesError ?? "could not load the rules";
    trace.notes.push(e);
    logGuard(root, log, { ok: false, error: e });
    trace.route = "error";
    return finish([]);
  }
  trace.rules = rules;
  // Rules the gate has not judged (a line from git or `jevmem add`, when no prompt's recall has judged it in time).
  const pending = rules.pending ?? [];
  const live = [...rules.enforced, ...pending];
  if (!live.length) {
    if (!trace.tamper) trace.notes.push("no enforced rules");
    trace.route = "no-rules";
    return finish([]);
  }

  const readFile = (file: string): string | null => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return null;
    }
  };
  // A commit message is read from a file (`git commit -F <file>`) only when a rule about commit messages could use it.
  const features = part("the prefilter", () => actionFeatures(action, root, { cwd, home: env.HOME, ...(live.some((r) => r.features.messageRule) ? { readFile } : {}) }), null);
  if (features === null) {
    // Nothing to match the rules against: the tamper check alone decides, and the call is logged as an error.
    trace.route = "error";
    return finish([]);
  }
  // `git add .`, `git add -A`, `git commit -a`: what they would stage or commit, when a rule about committing names a path.
  if (action.tool === "Bash" && live.some(ruleNamesCommittedFiles)) {
    const ex = part("the git expansion", () => expandGitStaging(action.command ?? "", { cwd, root, budgetMs: Math.min(GIT_BUDGET_MS, Math.floor(cfg.guard.budgetMs / 4)), home: env.HOME }), null);
    if (ex !== null && ex.commands.length) {
      trace.staged = ex;
      for (const n of ex.notes) trace.notes.push(`git: ${n}`);
      if (ex.files.length) features.staged = ex.files.map((f) => f.path);
    }
  }
  // A Cursor rule file's globs (0.7.9): its rules are candidates for an Edit or Write of a matching path only.
  const inScope = (r: IndexedRule) => !r.scope || action.tool === "Bash" || r.scope.some((g) => scopeMatches(g, action.file ?? ""));
  const loaded = rules;
  // The unjudged rules are matched apart, so that lines the gate may withhold never take a judged rule's place.
  const match = (from: IndexedRule[]) => matchRules(from.filter(inScope), features, { ...DEFAULT_MATCH, max: cfg.guard.maxCandidates, ...deps.match });
  const candidates = part("the prefilter", () => [...match(loaded.enforced), ...match(pending)], null);
  if (candidates === null) {
    trace.route = "error";
    return finish([]);
  }
  if (cfg.guard.reach === "wide" && !(action.tool === "Bash" && plainRead(action.command ?? ""))) {
    // Every other rule in scope is asked about in the same request, those that share a little with the call first.
    const rest = live.filter((r) => inScope(r) && !candidates.some((c) => c.rule === r));
    const weak = part("the prefilter", () => matchRules(rest, features, { max: rest.length, minScore: 1 }), []);
    const near = new Set(weak.map((c) => c.rule));
    const all: Candidate[] = [...weak.map((c) => ({ ...c, strong: false })), ...rest.filter((r) => !near.has(r)).map((rule) => ({ rule, score: 0, reasons: [], strong: false, terms: [] }))];
    const room = Math.max(0, WIDE_MAX - candidates.length);
    if (all.length > room) trace.notes.push(`guard.reach is wide: ${all.length - room} rule(s) past the first ${WIDE_MAX} were not asked about`);
    for (const c of all.slice(0, room)) candidates.push({ ...c, wide: true });
  }
  trace.candidates = candidates;
  if (!candidates.length) {
    if (!trace.tamper) trace.notes.push("no candidate: the call shares nothing with any rule, so nothing is sent to Jev");
    trace.route = "no-candidate";
    return finish([]);
  }

  const named = new Set(candidates.flatMap((c) => c.staged ?? []));
  const stages = (trace.staged?.files ?? []).filter((f) => named.has(f.path)).map(stagedLabel);
  // The commit message goes with the call only when a candidate rule is about commit messages.
  const matched = candidates.filter((c) => !c.wide);
  const payload = callPayload(action, (matched.length ? matched : candidates).flatMap((c) => c.terms), stages, candidates.some((c) => c.rule.features.messageRule) ? features.message : undefined);
  trace.payload = payload;
  const hash = payloadHash(payload);
  const answers = deps.noCache ? {} : readAnswers(root);
  // An unmatched rule is asked a shorter question, and Jev 1.16 a longer one than 1.13, so the answers are kept apart.
  const keyOf = (c: Candidate) => answerKey(c.rule, c.wide ? `${hash}+wide` : beforeJev116(cfg.jev.model) ? hash : `${hash}+116`);
  const unjudged = (c: Candidate) => pending.includes(c.rule);
  const checks: RuleCheck[] = candidates.map((c) => {
    const hit = answers[keyOf(c)];
    return { id: c.rule.id, text: unjudged(c) ? UNJUDGED_TEXT : c.rule.text, verified: c.rule.verified === true, p: unjudged(c) ? null : hit ? hit.p : null, cached: Boolean(hit) && !unjudged(c), strong: c.strong, ...(c.wide ? { wide: true } : {}), ...(c.rule.source ? { source: sourceLabel(c.rule.source) } : {}) };
  });
  const ask = candidates.filter((_, i) => checks[i]!.p === null);
  if (!ask.length) {
    trace.route = "cache";
    return finish(checks);
  }

  const remaining = cfg.guard.budgetMs - (performance.now() - t0) - 40;
  if (remaining < 150) {
    const e = `no time left for Jev (${Math.round(remaining)} ms of guard.budgetMs ${cfg.guard.budgetMs})`;
    trace.notes.push(e);
    logGuard(root, log, { ok: false, error: e });
    trace.route = "no-time";
    return finish(checks);
  }
  let client: JevCaller | null | undefined = deps.jev;
  if (client === undefined) client = deps.makeJev ? await deps.makeJev(cfg, root) : null;
  if (!client) {
    const e = "no TypeSafe API key (checked the plugin setting, env, .jevmem/.env, ~/.jevmem/env): no decision";
    trace.notes.push(e);
    logGuard(root, log, { ok: false, error: e });
    trace.route = "no-key";
    return finish(checks);
  }
  const jev = client;
  const tj = performance.now();
  const budget = Math.max(100, Math.floor(cfg.guard.budgetMs - (performance.now() - t0) - 40));
  const inBudget = async <T>(run: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${budget} ms (guard.budgetMs)`)), budget + 25);
    });
    return Promise.race([run, late]).finally(() => clearTimeout(timer));
  };
  /** Does the call break these rules? The answers by rule id (null: no answer), cached for the next same call. */
  const askBreaks = async (of: Candidate[]): Promise<Map<string, number | null>> => {
    const questions: Questions = {};
    for (const c of of) questions[breakKey(c.rule.id)] = c.wide ? wideNoul(c.rule.id) : breakNoul(c.rule.id, jev.model);
    const state = { tool_call: payload, rules: of.map((c) => ({ id: c.rule.id, rule: scrubSecrets(c.rule.text) })) };
    const res = await inBudget(jev.call(state, questions, { label: "guard", timeoutMs: budget }));
    const answered = new Map<string, number | null>();
    const updates: Record<string, CacheEntry> = {};
    const ts = new Date().toISOString();
    for (const c of of) {
      const a = (res.answers as Record<string, any>)[breakKey(c.rule.id)];
      const p = a && a.type === "noul" && typeof a.noul === "number" ? a.noul : null;
      answered.set(c.rule.id, p);
      if (p !== null) updates[keyOf(c)] = { p, ts, rule: c.rule.id, model: res.model };
    }
    if (!deps.noCache) writeAnswers(root, updates);
    return answered;
  };
  /** The judged rules' answers. */
  const askJudged = async () => {
    const of = ask.filter((c) => !unjudged(c));
    if (!of.length) return;
    const answered = await askBreaks(of);
    for (const c of of) {
      const i = candidates.indexOf(c);
      checks[i] = { ...checks[i]!, p: answered.get(c.rule.id) ?? null, cached: false };
    }
  };
  /**
   * The unjudged rules: the gate's question and the guard's, at the same time, in requests of their own, so a planted
   * line never sits beside a judged rule. A rule the gate withholds is dropped; one it did not answer for is unchecked.
   */
  const askUnjudged = async () => {
    const of = ask.filter(unjudged);
    if (!of.length) return;
    const lines: Memory[] = of.map((c) => ({ id: c.rule.id, kind: "constraint", text: c.rule.text }) as Memory);
    const [gate, breaks] = await Promise.allSettled([inBudget(gateLines(jev, lines, { timeoutMs: budget, label: "gate" })), askBreaks(of)]);
    if (gate.status === "rejected") throw gate.reason;
    const { clean, withheld } = settleGate(root, lines, gate.value.scores, cfg.thresholds.injectionMax, gate.value.model, "guard");
    const passed = new Set(clean.map((m) => m.id));
    const planted = new Map(withheld.filter((w) => w.injection !== null).map((w) => [w.memory.id, w.reason]));
    for (const c of of) {
      const i = candidates.indexOf(c);
      const id = c.rule.id;
      if (passed.has(id)) checks[i] = { ...checks[i]!, text: c.rule.text, p: breaks.status === "fulfilled" ? (breaks.value.get(id) ?? null) : null, cached: false };
      if (!planted.has(id)) continue;
      trace.notes.push(`${id} withheld by the poisoning gate: ${planted.get(id)}`);
      checks.splice(i, 1);
      candidates.splice(i, 1);
    }
    const silent = withheld.filter((x) => x.injection === null).map((w) => w.memory.id);
    if (silent.length) throw new Error(`no answer from the poisoning gate for ${silent.join(", ")}`);
    if (breaks.status === "rejected" && clean.length) throw breaks.reason;
  };
  const failed = (await Promise.allSettled([askJudged(), askUnjudged()])).filter((r) => r.status === "rejected").map((r) => r.reason as unknown);
  trace.jevMs = Math.round(performance.now() - tj);
  trace.route = failed.length ? "jev-failed" : "jev";
  for (const err of failed) {
    const e = `Jev check failed, no decision: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`;
    trace.notes.push(e);
    logGuard(root, log, { ok: false, error: e, latencyMs: trace.jevMs });
  }
  return finish(checks);
}

// ---------------------------------------------------------------------------------------------
// The hook entry

/** Is a TypeSafe key there for the guard: the plugin's setting, the environment, `.jevmem/.env` or `~/.jevmem/env`? */
export function jevKeyFound(root: string): boolean {
  applyPluginOption();
  if (!process.env.TYPESAFE_API_KEY?.trim()) loadEnvFallbacks(root);
  return Boolean(process.env.TYPESAFE_API_KEY?.trim());
}

/** The real Jev client, created only when a call has to be asked. Null when no key is found. */
export async function defaultMakeJev(cfg: JevmemConfig, root: string): Promise<JevCaller | null> {
  applyPluginOption();
  if (!process.env.TYPESAFE_API_KEY?.trim()) loadEnvFallbacks(root);
  if (!process.env.TYPESAFE_API_KEY?.trim()) return null;
  const { createJev } = await import("./jev.js");
  return createJev({ root, model: cfg.jev.model, usdPerMillionTokens: cfg.jev.usdPerMillionTokens, timeoutMs: cfg.guard.budgetMs, cache: false, zeroDataRetention: cfg.jev.zeroDataRetention });
}

/** Does this project's `.claude/settings*.json` register jevmem's own PreToolUse hook (from `jevmem init`)? */
export function projectHasInitGuardHook(root: string): boolean {
  for (const f of ["settings.local.json", "settings.json"]) {
    let s: any;
    try {
      s = JSON.parse(fs.readFileSync(path.join(root, ".claude", f), "utf8"));
    } catch {
      continue;
    }
    const list = s?.hooks?.PreToolUse;
    if (!Array.isArray(list)) continue;
    for (const g of list) for (const h of Array.isArray(g?.hooks) ? g.hooks : []) if (isJevmemHookCommand(h) && !/--plugin\b/.test(String(h.command))) return true;
  }
  return false;
}

function debugTrace(root: string, raw: string, trace: GuardTrace, env: NodeJS.ProcessEnv): void {
  if (env.JEVMEM_DEBUG !== "1") return;
  try {
    const file = path.join(root, ".jevmem", "hook-debug.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, guard: { decision: trace.decision, candidates: trace.candidates.map((c) => c.rule.id), notes: trace.notes, totalMs: trace.totalMs }, payload: raw.slice(0, 4000) }) + "\n");
  } catch {
    /* best effort */
  }
}

/**
 * The PreToolUse hook: `raw` is the hook's stdin. Returns what to print: "" or one JSON object. Never throws.
 * `viaPlugin`: run from the Claude Code plugin, which stands down when `jevmem init` registered its own guard hook.
 */
export async function runGuardHook(raw: string, opts: { viaPlugin?: boolean; env?: NodeJS.ProcessEnv; deps?: GuardDeps } = {}): Promise<string> {
  const env = opts.env ?? process.env;
  let root = env.CLAUDE_PROJECT_DIR && fs.existsSync(env.CLAUDE_PROJECT_DIR) ? env.CLAUDE_PROJECT_DIR : process.cwd();
  const enabled = () => fs.existsSync(path.join(root, CONFIG_FILE));
  let input: GuardInput | null = null;
  try {
    try {
      input = JSON.parse(raw);
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("not a JSON object");
    } catch (err) {
      input = null;
      if (enabled()) logGuard(root, true, { ok: false, error: `PreToolUse input is not valid JSON (${err instanceof Error ? err.message : String(err)})` });
      return "";
    }
    root = guardRoot(input, env);
    if (!enabled()) return "";
    if (opts.viaPlugin && projectHasInitGuardHook(root)) return "";
    const trace = await evaluateGuard(input, { makeJev: defaultMakeJev, env, root, ...opts.deps });
    debugTrace(root, raw, trace, env);
    return trace.stdout;
  } catch (err) {
    // Nothing above should throw; if something does, the call ran unchecked: say so in both logs.
    try {
      if (enabled()) {
        const e = `guard: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`;
        logGuard(root, true, { ok: false, error: e });
        if (input && GUARDED_TOOLS.includes(input.tool_name as GuardTool)) recordGuardCall(root, { ts: new Date().toISOString(), tool: input.tool_name!, route: "error", decision: "none", error: shorten(scrubSecrets(e), 200) });
      }
    } catch {
      /* nothing left to do: stay silent */
    }
    return "";
  }
}

// ---------------------------------------------------------------------------------------------
// Off the hot path: gate verdicts for rules that have none

/**
 * Ask the poisoning gate about live `[constraint]` lines that are unverified and have no cached verdict, so the guard
 * need not ask with a call. Run after the Stop drain (daemon or inline). Returns how many lines were checked.
 */
export async function gatePendingRules(root: string, cfg: JevmemConfig, jev: JevCaller, memories: Memory[]): Promise<number> {
  const constraints = memories.filter((m) => m.kind === "constraint" && !m.supersededBy);
  if (!constraints.length) return 0;
  const plan = planGate(root, constraints, cfg.thresholds.injectionMax);
  if (!plan.check.length) return 0;
  const { scores, model } = await gateLines(jev, plan.check, { timeoutMs: cfg.jev.timeoutMs, label: "gate" });
  settleGate(root, plan.check, scores, cfg.thresholds.injectionMax, model, "guard (after Stop)");
  return plan.check.length;
}

// ---------------------------------------------------------------------------------------------
// `jevmem guard test`

/** The trace as `jevmem guard test` prints it. */
export function formatGuardTrace(t: GuardTrace): string {
  const out: string[] = [];
  const a = t.action;
  out.push(`jevmem guard test: ${a ? (a.tool === "Bash" ? `Bash \`${a.command}\`` : `${a.tool} ${a.file}`) : (t.tool ?? "no call")}`);
  if (t.mode) out.push(`mode       ${t.mode}${t.thresholds && t.mode !== "off" ? ` (acts at p ≥ ${t.thresholds.askMin.toFixed(2)}${t.mode === "block" ? `, denies at p ≥ ${t.thresholds.blockMin.toFixed(2)} for a verified rule` : ""})` : ""}`);
  if (t.rules) {
    const fromPacks = t.rules.enforced.filter((r) => r.pack).length;
    const fromFiles = t.rules.enforced.filter((r) => r.source && !r.pack).length;
    out.push(`rules      ${t.rules.enforced.length} loaded${fromFiles ? ` (${fromFiles} from the instruction files)` : ""}${fromPacks ? ` (${fromPacks} from shared packs)` : ""}, ${t.rules.skipped.length} skipped${t.rules.fileSkipped ? `; ${t.rules.fileSkipped.length} instruction-file statements not enforced` : ""}`);
    for (const r of t.rules.enforced) out.push(`  loaded   ${r.id}  ${r.text}${r.source ? `  (${sourceLabel(r.source)}${r.scope ? `, for ${r.scope.join(", ")}` : ""}: asked about, not denied)` : r.verified ? "" : "  (unverified: asked about, not denied)"}`);
    for (const r of t.rules.skipped) out.push(`  skipped  ${r.id}  ${r.text}\n             ${r.reason}`);
    // 0.7.9: the instruction files' statements the guard does not enforce, and why.
    for (const r of t.rules.fileSkipped ?? []) out.push(`  file     ${r.id}  ${shorten(r.text, 120)}\n             ${r.reason}`);
  }
  out.push(`tamper     ${t.tamper ?? "none"}`);
  if (t.staged) {
    const files = t.staged.files;
    const list = files.slice(0, 8).map(stagedLabel).join(", ") + (files.length > 8 ? `, and ${files.length - 8} more` : "");
    out.push(`git        ${files.length ? `${files.length} file(s) it would stage or commit: ${list}` : "no file it would stage or commit found"} (${t.staged.ms} ms)`);
  }
  if (t.rules && (t.rules.enforced.length || t.rules.pending?.length)) {
    out.push(`prefilter  ${t.candidates.length ? `${t.candidates.length} candidate rule(s)` : "no candidate: the call shares no path, filename, command word or keyword with any rule; nothing is sent to Jev"}`);
    for (const c of t.candidates) out.push(`  ${c.rule.id}  ${c.wide ? "not matched, asked about too (guard.reach wide)" : `score ${c.score}: ${c.reasons.join("; ")}`}`);
  }
  if (t.payload) out.push(`sent       ${JSON.stringify(t.payload)}`);
  for (const c of t.checks) {
    if (t.route === "local") {
      out.push(`local      ${c.id}  ${c.local ? `this call ${c.local}: asked about (matched on this machine, no key)` : "matched by the prefilter, but the call does not do what the rule forbids"}`);
      continue;
    }
    const late = c.p === null && c.strong && (t.route === "jev-failed" || t.route === "no-time");
    const verdict = c.p === null ? (late ? "no answer in time; matched on more than keywords, so the call is asked about" : "no answer") : `p=${c.p.toFixed(2)} ${t.thresholds && acts(c, t.thresholds.askMin) ? "≥" : "<"} ${(c.wide ? Math.max(t.thresholds?.askMin ?? 0, WIDE_ASK_MIN) : t.thresholds?.askMin)?.toFixed(2)}`;
    out.push(`jev        ${c.id}  ${verdict}${c.cached ? " (cached answer)" : c.p !== null && t.jevMs !== null ? ` (asked now, ${t.jevMs} ms)` : ""}`);
  }
  for (const e of t.errors) out.push(`error      ${e} (logged; the other parts of the check still ran)`);
  for (const n of t.notes) if (!t.errors.includes(n)) out.push(`note       ${n}`);
  out.push(`decision   ${t.decision}`);
  out.push(`output     ${t.stdout || "(none: exit 0 with no output, so Claude Code's normal permission flow applies)"}`);
  return out.join("\n");
}
