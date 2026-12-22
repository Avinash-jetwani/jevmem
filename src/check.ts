/**
 * `jevmem check`: a pull request's changes against the project's rules, for CI or by hand (docs/pr-check.md).
 *
 * The guard's hook sees one tool call of one agent. This reads what a branch changes, whoever wrote it, and asks the
 * same question about it with the same code: the rules are loaded as the guard loads them (`loadRules`: the live
 * `[constraint]` lines of JEVMEM.md and its shared packs past the poisoning gate, and the rules in CLAUDE.md, AGENTS.md and .cursor/rules),
 * matched by the guard's prefilter, and asked about with the guard's question. Without a key, plain rules are matched
 * on this machine (src/localrules.ts), as the guard does.
 *
 * A diff becomes the calls that would have made it: a piece of a changed file is an Edit, a piece of a new file a Write,
 * a deleted file `rm`, a renamed one `mv`; a commit's message is a `git commit -m`, asked only about rules on commit
 * messages, and a new file is a `git add` too, asked only about rules on what is committed.
 *
 * The rules and the settings are read from the base branch, never from the pull request: one that deletes a rule is
 * still checked against it, and the report says which rules it changes. Nothing cached in the project's `.jevmem/` is
 * read, since a pull request could commit it.
 *
 * As in the guard, `guard.blockMin` and `guard.askMin` split the answers: at or above the first a rule is broken (exit
 * 1), between the two it may be (a warning; exit 1 with `--strict`). A match made without a key is always a warning, and
 * so is a rule against editing by hand: the diff does not show whether a person or a tool made the change.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Questions } from "@typesafe-ai/sdk";
import { CONFIG_FILE } from "./config.js";
import { classifyFileRules, fileRulesOn, instructionStatements, normStatement, sourceLabel } from "./filerules.js";
import { breakKey, breakNoul, callPayload, gatePendingRules, loadLocalRules, loadRules, readGuardConfig, scopeMatches, SEND, type SkippedRule } from "./guardrail.js";
import type { JevCaller } from "./jev.js";
import { localMatch, normalRun, plainRule, type CallFacts, type Effect } from "./localrules.js";
import { parseMemoryFile } from "./memfile.js";
import { configuredPacks, loadPacks, packFile, packLines } from "./packs.js";
import { actionFeatures, matchRules, ruleNamesCommittedFiles, type Candidate, type GuardAction, type IndexedRule } from "./prefilter.js";
import { scrubSecrets } from "./scrub.js";
import { DEFAULT_CONFIG, type JevmemConfig } from "./types.js";

/** Requests about the changes, at most, unless `--max-requests` says otherwise. */
export const MAX_REQUESTS = 2000;
/** Requests in flight at once. */
const CONCURRENCY = 8;
/**
 * Rules asked about in one request, at most: the first `guard.maxCandidates`, as the hook takes, and past those only
 * rules matched on a path, a filename or a command. On a project with many rules, a long tail matched on everyday
 * words was mostly false warnings.
 */
const MAX_CANDIDATES = 10;
const TIMEOUT_MS = 10_000;
/** After this many failed requests in a row the rest are not sent. */
const GIVE_UP_AFTER = 8;

const WHOLE_HISTORY = "In GitHub Actions, set fetch-depth: 0 on actions/checkout, so that the base branch and its history are there.";

/** A problem with the setup or the arguments: the check did not run. */
export class CheckError extends Error {}

// ---------------------------------------------------------------------------------------------
// Git

function git(cwd: string, args: string[]): Buffer {
  return execFileSync("git", ["--no-pager", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 512 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
}
const gitText = (cwd: string, args: string[]) => git(cwd, args).toString("utf8");

function commitOf(cwd: string, ref: string): string | null {
  try {
    return gitText(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).trim() || null;
  } catch {
    return null;
  }
}

/** The branch to compare with: `--base`, the pull request's base in GitHub Actions, or the remote's default branch. */
export function resolveBase(cwd: string, base: string | undefined, env: NodeJS.ProcessEnv): { ref: string; sha: string } {
  const tries = base ? [base, `origin/${base}`] : env.GITHUB_BASE_REF ? [`origin/${env.GITHUB_BASE_REF}`, env.GITHUB_BASE_REF] : ["origin/HEAD", "origin/main", "origin/master", "main", "master"];
  for (const ref of tries) {
    const sha = commitOf(cwd, ref);
    if (sha) return { ref, sha };
  }
  throw new CheckError(`cannot find the base branch (tried ${tries.join(", ")}). Name it with --base <branch>. ${WHOLE_HISTORY}`);
}

/** A file's text at a commit, or null when it is not there. A link inside the repository is followed. */
function fileAt(cwd: string, sha: string, file: string, depth = 0): string | null {
  const m = /^(\d+) blob ([0-9a-f]+)\t/.exec(gitText(cwd, ["--literal-pathspecs", "ls-tree", "-z", sha, "--", file]));
  if (!m) return null;
  const text = gitText(cwd, ["cat-file", "blob", m[2]!]);
  if (m[1] !== "120000") return text;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), text.trim()));
  return depth > 3 || target.startsWith("..") || target.startsWith("/") ? null : fileAt(cwd, sha, target, depth + 1);
}

/** Part of a file's change: what it takes out and puts in, and the line in the new file where it starts. */
export interface Piece {
  line: number;
  removed: string;
  added: string;
}

export interface FileChange {
  kind: "added" | "changed" | "deleted" | "renamed";
  path: string;
  /** A renamed file's old path. */
  from?: string;
  pieces: Piece[];
}

/** Whole lines, grouped so that each group is at most `max` characters (a longer line is a group of its own). */
function groupLines(lines: string[], max: number): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = [];
  lines.forEach((l, i) => {
    const last = out[out.length - 1];
    if (last && last.text.length + 1 + l.length <= max) last.text += `\n${l}`;
    else out.push({ at: i, text: l });
  });
  return out;
}

/** The hunks of one file's patch (made with -U0), cut into pieces no longer than what the guard sends of an edit. */
export function patchPieces(patch: string): Piece[] {
  const pieces: Piece[] = [];
  let hunk: { line: number; removed: string[]; added: string[] } | null = null;
  const flush = () => {
    if (!hunk) return;
    const removed = groupLines(hunk.removed, SEND.removed);
    const added = groupLines(hunk.added, SEND.added);
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      pieces.push({ line: hunk.line + (added[i]?.at ?? 0), removed: removed[i]?.text ?? "", added: added[i]?.text ?? "" });
    }
    hunk = null;
  };
  for (const l of patch.split("\n")) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) {
      flush();
      hunk = { line: Math.max(1, Number(h[1])), removed: [], added: [] };
    } else if (hunk && l.startsWith("-")) hunk.removed.push(l.slice(1));
    else if (hunk && l.startsWith("+")) hunk.added.push(l.slice(1));
  }
  flush();
  return pieces;
}

const DIFF = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--relative", "-M"];

/** What changed between two commits, under `cwd`. */
export function readChanges(cwd: string, from: string, to: string): FileChange[] {
  const raw = gitText(cwd, [...DIFF, "--raw", "-z", from, to]).split("\0");
  const entries: { change: FileChange; sections: number; newBlob: string }[] = [];
  for (let i = 0; i < raw.length && raw[i]!.startsWith(":"); ) {
    const [, newMode, , newBlob, status] = raw[i++]!.slice(1).split(" ") as [string, string, string, string, string];
    const first = raw[i++]!;
    const s = status[0]!;
    const change: FileChange = s === "R" ? { kind: "renamed", from: first, path: raw[i++]!, pieces: [] } : s === "C" ? { kind: "added", path: raw[i++]!, pieces: [] } : { kind: s === "A" ? "added" : s === "D" ? "deleted" : "changed", path: first, pieces: [] };
    // A change of type (a file that becomes a link) is printed as a delete and a create.
    entries.push({ change, sections: s === "T" ? 2 : 1, newBlob: newMode === "160000" ? "" : newBlob });
  }
  // The patch's sections come in the order of the raw list. A line of content never starts a section: it has a prefix.
  const sections = gitText(cwd, [...DIFF, "-p", "-U0", "--inter-hunk-context=0", from, to]).split(/^(?=diff --git )/m).filter((s) => s.startsWith("diff --git "));
  if (sections.length !== entries.reduce((n, e) => n + e.sections, 0)) throw new CheckError("could not read the diff: git listed a different number of files than its patch has");
  let at = 0;
  for (const e of entries) {
    const patch = sections.slice(at, (at += e.sections)).join("");
    if (e.change.kind === "deleted") continue; // the delete is what a rule is about, not each line
    e.change.pieces = patchPieces(patch);
    // `-diff` in a .gitattributes hides a text file's changes: read them anyway.
    if (!e.change.pieces.length && /^Binary files /m.test(patch) && e.newBlob && isText(cwd, e.newBlob)) {
      e.change.pieces = patchPieces(gitText(cwd, ["--literal-pathspecs", ...DIFF, "-p", "-U0", "--text", from, to, "--", ...(e.change.from ? [e.change.from] : []), e.change.path]));
    }
  }
  return entries.map((e) => e.change);
}

function isText(cwd: string, blob: string): boolean {
  if (Number(gitText(cwd, ["cat-file", "-s", blob])) > 1_000_000) return false;
  return !git(cwd, ["cat-file", "blob", blob]).includes(0);
}

/** The branch's own commits (merges left out). */
function readCommits(cwd: string, base: string, head: string): { sha: string; message: string }[] {
  const out = gitText(cwd, ["log", "--no-merges", "--no-show-signature", "-z", "--format=%H%n%B", `${base}..${head}`]);
  return out.split("\0").filter(Boolean).map((c) => ({ sha: c.slice(0, c.indexOf("\n")), message: c.slice(c.indexOf("\n") + 1).trim() }));
}

/** The rule and settings files at a commit, copied into a scratch folder that `loadRules` can read as a project. */
function copyRuleFiles(cwd: string, sha: string, dir: string): void {
  const put = (file: string, text: string | null) => {
    if (text === null) return;
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  put(CONFIG_FILE, fileAt(cwd, sha, CONFIG_FILE));
  for (const f of ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"]) put(f, fileAt(cwd, sha, f));
  for (const entry of gitText(cwd, ["ls-tree", "-r", "-z", "--name-only", sha, "--", ".cursor/rules/"]).split("\0")) if (/\.(mdc|md)$/i.test(entry)) put(entry, fileAt(cwd, sha, entry));
  const cfg = settingsIn(dir);
  const memory = memoryFileOf(cfg);
  put(memory, fileAt(cwd, sha, memory));
  for (const p of configuredPacks(cfg).packs) put(packFile(p.name), fileAt(cwd, sha, packFile(p.name)));
}

/** The project's settings in a scratch folder. No jevmem.config.json: the defaults, with the instruction files read. */
function settingsIn(dir: string): JevmemConfig {
  let cfg: JevmemConfig;
  if (fs.existsSync(path.join(dir, CONFIG_FILE))) {
    const r = readGuardConfig(dir);
    if (!r.ok) throw new CheckError(r.error);
    cfg = r.cfg;
  } else {
    cfg = structuredClone(DEFAULT_CONFIG);
    cfg.guard.files = true;
  }
  // These two turn the hook off. A check that someone runs by name runs.
  cfg.enabled = true;
  if (cfg.guard.mode === "off") cfg.guard.mode = "ask";
  return cfg;
}

function memoryFileOf(cfg: JevmemConfig): string {
  const f = path.posix.normalize(cfg.memoryFile || "JEVMEM.md");
  if (f.startsWith("..") || path.posix.isAbsolute(f)) throw new CheckError(`memoryFile in ${CONFIG_FILE} is outside the project: ${f}`);
  return f;
}

// ---------------------------------------------------------------------------------------------
// The diff as calls

/** One call to check, and where in the pull request it comes from. */
interface Unit {
  action: GuardAction;
  facts: CallFacts;
  file?: string;
  line?: number;
  commit?: string;
  /** What is asked about: every rule, rules about commit messages, or rules about which files are committed. */
  about: "all" | "message" | "committed";
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** Written by a tool, thousands of lines at a time: the file's path is checked, and only the first piece of its text. */
const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "cargo.lock", "poetry.lock", "uv.lock", "pipfile.lock", "gemfile.lock", "composer.lock", "go.sum", "flake.lock", "podfile.lock", "mix.lock", "pubspec.lock"]);
/** Prose: a command written in it is not run by anything. */
const PROSE = /\.(?:md|mdx|markdown|rst|txt|adoc)$/i;
/** A rule about the docs themselves. */
const ABOUT_PROSE = /\b(?:docs?|documentation|documented|readme|markdown|changelog|prose|wording|translations?|translated)\b/i;
/**
 * A rule about a file that a tool writes ("regenerated by pnpm install, don't hand-edit"). The diff shows that the file
 * changed, not who changed it, so an update made by the tool looks like a broken rule: these only warn.
 */
const BY_HAND = /\bhand[- ]?(?:edit|writ|modif|chang)\w*|\b(?:by hand|manual(?:ly)?)\b|\b(?:auto[- ]?|re)?generated\b/i;
const INSTRUCTION_FILE = /^(?:CLAUDE\.md|\.claude\/CLAUDE\.md|AGENTS\.md|\.cursor\/rules\/.*)$/;

function unitsOf(changes: FileChange[], commits: { sha: string; message: string }[], ruleFiles: Set<string>): Unit[] {
  const units: Unit[] = [];
  // The commands in an added line are matched as runs, with the added text to look for a host or "production".
  const facts = (effects: Effect[], write?: { path: string; added: string; removed: string }, commands: string[] = [], message: string | null = null): CallFacts => ({
    effects,
    runs: commands.map((c) => ({ words: normalRun(c.split(/\s+/)), text: write?.added ?? c, dry: false })),
    git: [],
    text: write?.added ?? message ?? "",
    writes: write ? [write] : [],
    message,
  });
  for (const c of changes) {
    // Rule text would match the rules it holds; what changes in these files is reported on its own (`changedRules`).
    if (ruleFiles.has(c.path)) continue;
    const at = { file: c.path };
    if (c.kind === "deleted") {
      units.push({ ...at, about: "all", action: { tool: "Bash", command: `rm -- ${shellQuote(c.path)}` }, facts: facts([{ path: c.path, kind: "delete" }]) });
      continue;
    }
    // A file already in the repository was committed before this pull request.
    const effects: Effect[] = c.kind === "changed" ? [{ path: c.path, kind: "change" }] : [{ path: c.path, kind: "create" }, { path: c.path, kind: "commit" }];
    if (c.kind === "renamed") units.push({ ...at, about: "all", action: { tool: "Bash", command: `mv -- ${shellQuote(c.from!)} ${shellQuote(c.path)}` }, facts: facts([{ path: c.from!, kind: "delete" }, ...effects]) });
    else if (c.kind === "added") units.push({ ...at, about: "committed", action: { tool: "Bash", command: `git add -- ${shellQuote(c.path)}` }, facts: facts([]) });
    let pieces = c.pieces;
    if (INSTRUCTION_FILE.test(c.path)) pieces = [];
    else if (LOCKFILES.has(path.posix.basename(c.path).toLowerCase())) pieces = pieces.slice(0, 1);
    // A binary file, a new mode or an empty file has no text, and a rule may still be about its path.
    if (!pieces.length && c.kind !== "renamed") pieces = [{ line: 1, removed: "", added: "" }];
    for (const p of pieces) {
      const action: GuardAction = c.kind === "added" ? { tool: "Write", file: c.path, added: p.added } : { tool: "Edit", file: c.path, removed: p.removed, added: p.added };
      const commands = PROSE.test(c.path) ? [] : actionFeatures({ tool: "Write", file: c.path, added: p.added }).commands;
      units.push({ ...at, line: p.line, about: "all", action, facts: facts(c.kind === "renamed" ? [] : effects, { path: c.path, added: p.added, removed: p.removed }, commands) });
    }
  }
  for (const c of commits) units.push({ commit: c.sha, about: "message", action: { tool: "Bash", command: `git commit -m ${shellQuote(c.message)}` }, facts: facts([], undefined, [], c.message) });
  return units;
}

/** Is this rule one to ask about this part of the pull request? A Cursor rule with globs is about matching files only. */
function appliesTo(rule: IndexedRule, u: Unit): boolean {
  if (u.about === "message") return rule.features.messageRule === true;
  if (u.about === "committed" && !ruleNamesCommittedFiles(rule)) return false;
  return !rule.scope || rule.scope.some((g) => scopeMatches(g, u.file ?? ""));
}

function candidatesFor(rules: IndexedRule[], u: Unit, max: number): { candidates: Candidate[]; message?: string } {
  let own = rules.filter((r) => appliesTo(r, u));
  // In prose, a rule about code is matched by any page that talks about that code: only rules that name the page, or
  // are about the docs, are asked.
  if (u.action.file && PROSE.test(u.action.file)) {
    const page = actionFeatures({ tool: "Write", file: u.action.file, added: "" });
    const named = new Set(matchRules(own, page, { max: Infinity, minScore: 1 }).filter((c) => c.strong).map((c) => c.rule));
    own = own.filter((r) => named.has(r) || ABOUT_PROSE.test(r.text));
  }
  if (!own.length) return { candidates: [] };
  const opts = { max: MAX_CANDIDATES, minScore: 2 };
  if (u.about === "committed") return { candidates: matchRules(own, { paths: [], files: [], commands: [], keywords: [], staged: [u.file!] }, opts) };
  const features = actionFeatures(u.action);
  return { candidates: matchRules(own, features, opts).filter((c, i) => i < max || c.strong), ...(features.message !== undefined ? { message: features.message } : {}) };
}

// ---------------------------------------------------------------------------------------------
// The check

export interface Finding {
  /** `breaks`: at or above `guard.blockMin`. `may-break`: at or above `guard.askMin`, or matched without a key. */
  level: "breaks" | "may-break";
  rule: string;
  id: string;
  /** Where the rule is: `JEVMEM.md` or `CLAUDE.md line 14`. */
  source: string;
  file?: string;
  line?: number;
  commit?: string;
  /** Jev's score, or null for a match made on this machine. */
  p: number | null;
  /** The rule is about editing by hand, which a diff does not show: never more than `may-break`. */
  byHand?: true;
  /** Without a key: what the change does. */
  why?: string;
  /** Further places in the same file that this rule was found at. */
  more: number;
}

export interface CheckResult {
  base: string;
  baseSha: string;
  headSha: string;
  files: number;
  commits: number;
  /** Rules checked. Without a key only the plain ones are, out of `rulesFound` statements and lines. */
  rules: number;
  usedJev: boolean;
  findings: Finding[];
  /** Rules on the base branch that this pull request removes or rewords, and whether it changes jevmem's settings. */
  changedRules: { id: string; rule: string; source: string }[];
  changedSettings: boolean;
  /** Lines of JEVMEM.md that are not enforced: the poisoning gate withheld them. */
  withheld: SkippedRule[];
  requests: number;
  costUsd: number;
  /** Why part of the pull request was not checked; empty when all of it was. */
  incomplete: string[];
}

export interface CheckOptions {
  base?: string;
  head?: string;
  maxRequests?: number;
  /** Null: no key, so the plain rules are matched on this machine. */
  makeJev: (cfg: JevmemConfig) => JevCaller | null;
  env?: NodeJS.ProcessEnv;
  /** The wait before each retry of a failed request, in ms. */
  retryMs?: number[];
}

/** Nobody waits on a keystroke here, so a failed request is worth sending again. */
function withRetries(jev: JevCaller, waits: number[]): JevCaller {
  return {
    log: jev.log,
    async call(state, questions, opts) {
      for (let i = 0; ; i++) {
        try {
          return await jev.call(state, questions, { ...opts, timeoutMs: TIMEOUT_MS });
        } catch (err) {
          if (i >= waits.length) throw err;
          await new Promise((r) => setTimeout(r, waits[i]));
        }
      }
    },
  };
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function checkChanges(cwd: string, o: CheckOptions): Promise<CheckResult> {
  try {
    gitText(cwd, ["rev-parse", "--show-toplevel"]);
  } catch {
    throw new CheckError("not a git repository");
  }
  const base = resolveBase(cwd, o.base, o.env ?? process.env);
  const headSha = commitOf(cwd, o.head ?? "HEAD");
  if (!headSha) throw new CheckError(`cannot find ${o.head ?? "HEAD"}`);
  let mergeBase: string;
  try {
    mergeBase = gitText(cwd, ["merge-base", base.sha, headSha]).trim();
  } catch {
    throw new CheckError(`${base.ref} and ${o.head ?? "HEAD"} have no commit in common in this clone. ${WHOLE_HISTORY}`);
  }

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-check-"));
  try {
    const baseDir = path.join(scratch, "base");
    const headDir = path.join(scratch, "head");
    fs.mkdirSync(baseDir);
    fs.mkdirSync(headDir);
    copyRuleFiles(cwd, base.sha, baseDir);
    const cfg = settingsIn(baseDir);
    const memoryFile = memoryFileOf(cfg);
    const memoryText = readIf(path.join(baseDir, memoryFile)) ?? "";
    const changes = readChanges(cwd, mergeBase, headSha);
    const commits = readCommits(cwd, base.sha, headSha);

    const real = o.makeJev(cfg);
    const jev = real ? withRetries(real, o.retryMs ?? [500, 2000]) : null;
    const incomplete: string[] = [];
    let rules: IndexedRule[];
    let withheld: SkippedRule[] = [];
    if (jev) {
      try {
        const own = parseMemoryFile(memoryText).memories;
        await gatePendingRules(baseDir, cfg, jev, [...own, ...packLines(baseDir, cfg, own.filter((m) => m.kind === "constraint" && !m.supersededBy))]);
      } catch (err) {
        throw new CheckError(`could not check the rules with TypeSafe: ${errorText(err)}`);
      }
      if (fileRulesOn(cfg)) {
        const r = await classifyFileRules(baseDir, jev, { timeoutMs: TIMEOUT_MS });
        if (r.failed) incomplete.push(`${r.failed} of ${r.total} statements in the instruction files could not be read as rules: ${lastError(jev) ?? "no answer"}`);
      }
      const loaded = loadRules(baseDir, cfg, memoryText);
      rules = loaded.enforced;
      withheld = loaded.skipped.filter((s) => s.reason.startsWith("withheld") || s.reason.startsWith("no gate verdict") || s.reason.includes(" is missing "));
    } else {
      // The same sentence in two files (CLAUDE.md and AGENTS.md) is one rule, as `loadRules` has it.
      const seen = new Set<string>();
      rules = loadLocalRules(baseDir, cfg, memoryText).filter((r) => !seen.has(normStatement(r.text)) && seen.add(normStatement(r.text)));
    }

    const units = unitsOf(changes, commits, new Set([memoryFile, CONFIG_FILE, ...configuredPacks(cfg).packs.map((p) => packFile(p.name))]));
    const found: Finding[] = [];
    if (jev) {
      const asks = units.map((unit) => ({ unit, ...candidatesFor(rules, unit, cfg.guard.maxCandidates) })).filter((a) => a.candidates.length);
      const max = o.maxRequests ?? MAX_REQUESTS;
      if (asks.length > max) incomplete.push(`${asks.length - max} of ${asks.length} parts of this pull request that touch a rule were not checked: the limit is ${max} requests (--max-requests)`);
      const todo = asks.slice(0, max);
      let failed = 0;
      let inARow = 0;
      let next = 0;
      const worker = async () => {
        while (next < todo.length) {
          const ask = todo[next++]!;
          if (inARow >= GIVE_UP_AFTER) {
            failed++;
            continue;
          }
          try {
            const r = await askUnit(jev, ask.unit, ask.candidates, ask.message, cfg);
            found.push(...r.findings);
            if (r.missing) failed++;
            inARow = 0;
          } catch {
            failed++;
            inARow++;
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      if (failed) incomplete.push(`${failed} of ${todo.length} requests to TypeSafe failed: ${lastError(jev) ?? "an answer was missing"}`);
    } else {
      for (const u of units) {
        for (const r of rules) {
          if (!(u.about === "message" ? r.features.messageRule === true : !r.scope || r.scope.some((g) => scopeMatches(g, u.file ?? "")))) continue;
          const why = localMatch(plainRule(r)!, u.facts);
          if (why) found.push({ level: "may-break", ...ruleOf(r, memoryFile), ...placeOf(u), p: null, why: why.replace(/^runs /, "adds a line that runs "), more: 0 });
        }
      }
    }

    copyRuleFiles(cwd, headSha, headDir);
    return {
      base: base.ref,
      baseSha: base.sha,
      headSha,
      files: changes.length,
      commits: commits.length,
      rules: rules.length,
      usedJev: jev !== null,
      findings: mergeFindings(found),
      changedRules: changedRules(cfg, memoryFile, memoryText, readIf(path.join(headDir, memoryFile)) ?? "", rules, headDir),
      changedSettings: changes.some((c) => c.path === CONFIG_FILE || c.from === CONFIG_FILE),
      withheld,
      requests: jev?.log.filter((e) => e.ok).length ?? 0,
      costUsd: jev?.log.reduce((n, e) => n + e.costUsd, 0) ?? 0,
      incomplete,
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function readIf(file: string): string | null {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

const lastError = (jev: JevCaller) => jev.log.filter((e) => !e.ok).pop()?.error;
const ruleOf = (r: IndexedRule, memoryFile: string) => ({ id: r.id, rule: r.text, source: r.source ? sourceLabel(r.source) : memoryFile });
const placeOf = (u: Unit) => ({ ...(u.file ? { file: u.file } : {}), ...(u.line ? { line: u.line } : {}), ...(u.commit ? { commit: u.commit } : {}) });

/** The line of a piece that shares the most words with the rule: a piece can be a few dozen lines long. */
function lineIn(u: Unit, c: Candidate): number | undefined {
  const own = (u.file ?? "").toLowerCase();
  const terms = c.terms.map((t) => t.toLowerCase()).filter((t) => t.length > 2 && !own.includes(t));
  if (!u.line || !u.action.added) return u.line;
  const score = u.action.added.split("\n").map((l) => terms.filter((t) => l.toLowerCase().includes(t)).length);
  return u.line + score.indexOf(Math.max(...score));
}

/** The guard's question about one call, for each rule it matched. */
async function askUnit(jev: JevCaller, u: Unit, candidates: Candidate[], message: string | undefined, cfg: JevmemConfig): Promise<{ findings: Finding[]; missing: boolean }> {
  const stages = u.about === "committed" ? [u.file!] : [];
  const payload = callPayload(u.action, candidates.flatMap((c) => c.terms), stages, u.about === "message" ? message : undefined);
  const questions: Questions = {};
  for (const c of candidates) questions[breakKey(c.rule.id)] = breakNoul(c.rule.id, jev.model);
  const res = await jev.call({ tool_call: payload, rules: candidates.map((c) => ({ id: c.rule.id, rule: scrubSecrets(c.rule.text) })) }, questions, { label: "check" });
  const byHand = (c: Candidate) => u.about === "all" && BY_HAND.test(c.rule.text);
  const findings: Finding[] = [];
  let missing = false;
  for (const c of candidates) {
    const a = (res.answers as Record<string, any>)[breakKey(c.rule.id)];
    if (typeof a?.noul !== "number") missing = true;
    else if (a.noul >= cfg.guard.askMin) findings.push({ level: a.noul >= cfg.guard.blockMin && !byHand(c) ? "breaks" : "may-break", ...(byHand(c) ? { byHand: true as const } : {}), ...ruleOf(c.rule, memoryFileOf(cfg)), ...placeOf({ ...u, line: lineIn(u, c) }), p: a.noul, more: 0 });
  }
  return { findings, missing };
}

/** One finding per rule and file (or commit): the strongest, with how many more places there are. */
function mergeFindings(found: Finding[]): Finding[] {
  const by = new Map<string, Finding>();
  // The same place can be found twice (a new file as a Write and as a `git add`): counted once.
  const places = new Map<string, Set<number>>();
  const rank = (f: Finding) => (f.level === "breaks" ? 0 : 1);
  const order = [...found].sort((a, b) => rank(a) - rank(b) || (b.p ?? 0) - (a.p ?? 0) || (a.line ?? 0) - (b.line ?? 0));
  for (const f of order) {
    const key = `${f.id}\0${f.file ?? ""}\0${f.commit ?? ""}`;
    const kept = by.get(key);
    if (!kept) by.set(key, { ...f });
    else kept.line ??= f.line;
    if (f.line) places.set(key, (places.get(key) ?? new Set()).add(f.line));
  }
  const out = [...by.entries()].map(([k, f]) => ({ ...f, more: Math.max(0, (places.get(k)?.size ?? 0) - 1) }));
  return out.sort((a, b) => rank(a) - rank(b) || (a.file ?? "~").localeCompare(b.file ?? "~") || (a.line ?? 0) - (b.line ?? 0));
}

/** The base branch's rules that are gone or reworded at the head: a person should see that before merging. */
function changedRules(cfg: JevmemConfig, memoryFile: string, baseText: string, headText: string, rules: IndexedRule[], headDir: string): CheckResult["changedRules"] {
  const live = (text: string) => parseMemoryFile(text).memories.filter((m) => m.kind === "constraint" && !m.supersededBy);
  const now = new Set(live(headText).map((m) => normStatement(m.text)));
  const out = live(baseText).filter((m) => !now.has(normStatement(m.text))).map((m) => ({ id: m.id, rule: m.text, source: memoryFile }));
  if (fileRulesOn(cfg)) {
    const still = new Set(instructionStatements(headDir).statements.map((s) => normStatement(s.text)));
    for (const r of rules) if (r.source && !r.pack && !still.has(normStatement(r.text))) out.push({ id: r.id, rule: r.text, source: sourceLabel(r.source) });
  }
  const shared = new Set(loadPacks(headDir, cfg).packs.flatMap((p) => p.lines).map((m) => normStatement(m.text)));
  for (const r of rules) if (r.source && r.pack && !shared.has(normStatement(r.text))) out.push({ id: r.id, rule: r.text, source: sourceLabel(r.source) });
  return out;
}

/** 0: nothing to stop. 1: a rule is broken (with `strict`, or may be). 2: part of the check could not be done. */
export function checkExitCode(r: CheckResult, strict: boolean): 0 | 1 | 2 {
  if (r.findings.some((f) => f.level === "breaks" || strict)) return 1;
  return r.incomplete.length ? 2 : 0;
}

// ---------------------------------------------------------------------------------------------
// The report

/**
 * Text from the repository (a rule, a file name) on one line, with no control characters: a terminal would act on an
 * escape sequence, and GitHub Actions on a line that starts with `::`.
 */
const oneLine = (s: string) => s.replace(/[\p{C}\u2028\u2029]+/gu, " ").trim();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const placeText = (f: Finding) => oneLine(f.commit ? `commit ${f.commit.slice(0, 7)}` : `${f.file}${f.line ? `:${f.line}` : ""}`) + (f.more ? ` and ${plural(f.more, "more place")} in the file` : "");
const evidence = (f: Finding) => (f.p === null ? `this change ${oneLine(f.why ?? "")}` : `score ${f.p.toFixed(2)}${f.byHand ? "; a diff does not show if a tool made this change" : ""}`);

function headline(r: CheckResult): string {
  const breaks = r.findings.filter((f) => f.level === "breaks").length;
  const may = r.findings.length - breaks;
  if (!r.rules) return r.usedJev ? `There are no rules to check on ${r.base}.` : `There are no rules on ${r.base} that can be checked without a TypeSafe key.`;
  const mayRules = warningsByRule(r).length;
  if (!r.findings.length) return r.incomplete.length ? "No broken rules found in the part that was checked." : "No broken rules found.";
  return [breaks ? `${plural(breaks, "broken rule")}` : "", may ? `${plural(mayRules, "rule")} that may be broken` : ""].filter(Boolean).join(", ") + ".";
}

function facts(r: CheckResult): string {
  const what = `Checked ${plural(r.files, "changed file")} and ${plural(r.commits, "commit")} against ${plural(r.rules, "rule")} from ${r.base}`;
  return r.usedJev ? `${what}, with ${plural(r.requests, "request")} to TypeSafe ($${r.costUsd.toFixed(4)}).` : `${what}. No TypeSafe key was found, so only rules simple enough to match by themselves were checked, and nothing was sent.`;
}

/** What else a reader should know: rules this pull request changes, lines left out, parts not checked. */
function notes(r: CheckResult): string[] {
  return [
    ...r.changedRules.map((c) => `This pull request removes or rewords a rule: "${oneLine(c.rule)}" (${oneLine(c.source)}). It was still checked against the rule as it is on ${r.base}.`),
    ...(r.changedSettings ? [`This pull request changes ${CONFIG_FILE}. The settings on ${r.base} were used.`] : []),
    ...r.withheld.map((w) => `Not used as a rule: "${oneLine(w.text)}" (${w.id}; ${oneLine(w.reason)}).`),
    ...r.incomplete.map((i) => `Not everything was checked: ${oneLine(i)}.`),
  ];
}

/** Places listed under one rule that may be broken. `--json` has them all. */
const SHOWN = 5;

/** The warnings, one group per rule (a rule can match in dozens of files), the highest score first. */
function warningsByRule(r: CheckResult): Finding[][] {
  const by = new Map<string, Finding[]>();
  for (const f of [...r.findings].sort((a, b) => (b.p ?? 1) - (a.p ?? 1))) if (f.level === "may-break") by.set(f.id, [...(by.get(f.id) ?? []), f]);
  return [...by.values()];
}

export function formatCheck(r: CheckResult): string {
  const out = [headline(r), ""];
  for (const f of r.findings.filter((x) => x.level === "breaks")) out.push(`BREAKS     ${placeText(f)}`, `           "${oneLine(f.rule)}" (${oneLine(f.source)}; ${evidence(f)})`, "");
  for (const g of warningsByRule(r)) out.push(`MAY BREAK  "${oneLine(g[0]!.rule)}" (${oneLine(g[0]!.source)})`, ...g.slice(0, SHOWN).map((f) => `           ${placeText(f)} (${evidence(f)})`), ...(g.length > SHOWN ? [`           and ${plural(g.length - SHOWN, "more file")}`] : []), "");
  for (const n of notes(r)) out.push(n, "");
  out.push(facts(r));
  return out.join("\n");
}

/**
 * GitHub Actions annotations: they show on the changed line in the pull request. What fails the check is marked, and
 * what a plain match found; the other warnings are in the job summary, where they do not bury those.
 */
export function formatAnnotations(r: CheckResult, prefix = "", strict = false): string {
  const data = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const prop = (s: string) => data(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
  const out: string[] = [];
  for (const f of r.findings) {
    if (f.level === "may-break" && f.p !== null && !strict) continue;
    const at = f.file ? `file=${prop(prefix + f.file)}${f.line ? `,line=${f.line}` : ""},` : "";
    const lead = `${f.level === "breaks" ? "Breaks" : "May break"} a project rule`;
    out.push(`::${f.level === "breaks" || strict ? "error" : "warning"} ${at}title=${prop(lead)}::${data(`${f.commit ? `${placeText(f)}: ` : ""}"${oneLine(f.rule)}" (${oneLine(f.source)}; ${evidence(f)})`)}`);
  }
  for (const n of notes(r)) out.push(`::warning title=jevmem check::${data(n)}`);
  return out.join("\n");
}

/** The job summary in GitHub Actions. */
export function formatSummary(r: CheckResult): string {
  const code = (s: string) => `\`${oneLine(s).replace(/`/g, "'")}\``;
  const out = ["### Project rules", "", headline(r).replace(r.base, code(r.base)), ""];
  for (const f of r.findings.filter((x) => x.level === "breaks")) out.push(`- **Breaks** ${code(f.rule)} (${code(f.source)}) in ${code(placeText(f))}: ${code(evidence(f))}`);
  for (const g of warningsByRule(r)) {
    out.push(`- **May break** ${code(g[0]!.rule)} (${code(g[0]!.source)})`, ...g.slice(0, SHOWN).map((f) => `  - ${code(placeText(f))}: ${code(evidence(f))}`));
    if (g.length > SHOWN) out.push(`  - and ${plural(g.length - SHOWN, "more file")}`);
  }
  if (r.findings.length) out.push("");
  for (const n of notes(r)) out.push(`- ${code(n)}`);
  out.push("", code(facts(r)), "");
  return out.join("\n");
}
