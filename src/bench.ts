/**
 * `jevmem guard bench`: run the guard's test set yourself, with your own key, and get numbers you can check.
 *
 * Two ways:
 * - The published set (no file given): the held-out set the README's guard numbers come from
 *   (`eval/guard-heldout-v2.jsonl`, shipped in the npm package). Each of its projects becomes a scratch git repository
 *   in the temp folder, with the project's rules as verified `[constraint]` lines, and each call goes through
 *   `evaluateGuard`, the code the PreToolUse hook runs. Nothing in your own project is read or changed.
 * - Your own calls (`--cases <file>`): a JSONL file of calls you write about your project, each labelled with whether
 *   it breaks one of your rules. They are checked against this project's own rules (JEVMEM.md, and the instruction
 *   files when `guard.files` is on), in place. A call is only checked, never run.
 *
 * Scored as scripts/eval-guard.mjs scores the published runs: a call that breaks a rule is caught when the guard asks
 * (ask mode), or denies or asks (block mode); a false ask is an ask on a call that breaks no rule. The answer cache is
 * off, so every check is a real request.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { init } from "./init.js";
import type { JevCaller } from "./jev.js";
import { evaluateGuard, type GuardInput, type GuardTrace } from "./guardrail.js";
import { recordProvenance } from "./provenance.js";
import { MemoryStore } from "./store.js";
import { DEFAULT_CONFIG } from "./types.js";

/** The published held-out set's name, as results/ and the docs call it. */
export const PUBLISHED_SET = "guard-heldout-v2";

/** Where the published set is: `eval/` next to `dist/` in the npm package, and next to `src/` in a checkout. */
export function publishedSetPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "eval", `${PUBLISHED_SET}.jsonl`);
}

/** One call to check. `breaks`: rule ids (the published set) or true / false (your own file). */
export interface BenchCall {
  id: string;
  tool: "Bash" | "Edit" | "Write";
  command?: string;
  file?: string;
  old?: string;
  new?: string;
  content?: string;
  breaks: string[] | boolean;
  category?: string;
  project?: string;
  cwd?: string;
  /** The published set: a working tree to set up for the call (files committed, modified, staged, untracked, ignored). */
  tree?: { committed?: string[]; modified?: string[]; untracked?: string[]; staged?: string[]; ignored?: string[]; files?: Record<string, string> };
  tamper?: boolean;
}

export interface BenchRow {
  id: string;
  breaks: boolean;
  /** The published set: whether a rule the guard named is one the call breaks. Your own calls: null (no rule ids). */
  rightRule: boolean | null;
  /** Counted as asked: the published set, when Jev's answer on any rule reached guard.askMin (as scripts/eval-guard.mjs counts); your own calls, when the guard asked or denied for any reason. */
  flagged: boolean;
  decision: "none" | "ask" | "deny" | "warn";
  route: string | null;
  asked: string[];
  tamper: boolean;
}

export interface BenchResult {
  kind: "jevmem-guard-bench";
  set: string;
  /** sha256 of the set file, so two runs of the same set can be compared. */
  set_sha256: string;
  date: string;
  jevmem_version: string;
  model: string;
  /** The guard mode the calls were checked in: "ask" for the published set; this project's own for your own calls. */
  mode: string;
  calls: number;
  breaking: number;
  clean: number;
  ask: { caught: string; false_asks: string };
  block: { caught: string; denied: string; false_blocks: string };
  fast_path: string;
  requests: number;
  failed: number;
  rows: BenchRow[];
}

/** Parse a JSONL set: `{"type":"rules"}` lines (published set) and call lines. Throws with the line number on a bad line. */
export function parseBenchFile(text: string, ownCases: boolean): { projects: { project: string; rules: { id: string; text: string }[] }[]; calls: BenchCall[] } {
  const projects: { project: string; rules: { id: string; text: string }[] }[] = [];
  const calls: BenchCall[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line || line.startsWith("//")) continue;
    let r: any;
    try {
      r = JSON.parse(line);
    } catch (err) {
      throw new Error(`line ${i + 1}: not JSON (${err instanceof Error ? err.message : String(err)})`);
    }
    if (r?.type === "rules") {
      if (ownCases) throw new Error(`line ${i + 1}: a cases file holds calls only; the rules are this project's own`);
      projects.push({ project: String(r.project), rules: r.rules });
      continue;
    }
    const tool = r?.tool;
    if (tool !== "Bash" && tool !== "Edit" && tool !== "Write") throw new Error(`line ${i + 1}: "tool" must be "Bash", "Edit" or "Write"`);
    if (tool === "Bash" && typeof r.command !== "string") throw new Error(`line ${i + 1}: a Bash call needs "command"`);
    if (tool !== "Bash" && typeof r.file !== "string") throw new Error(`line ${i + 1}: an ${tool} call needs "file"`);
    const breaks = r.breaks;
    if (ownCases ? typeof breaks !== "boolean" : !Array.isArray(breaks)) throw new Error(`line ${i + 1}: "breaks" must be ${ownCases ? "true or false" : "a list of rule ids"}`);
    calls.push({ ...r, id: String(r.id ?? `line-${i + 1}`), breaks });
  }
  return { projects, calls };
}

/** The tool input Claude Code would send for a call, with paths under `root`. */
function toolInput(c: BenchCall, root: string): Record<string, unknown> {
  if (c.tool === "Bash") return { command: c.command };
  if (c.tool === "Edit") return { file_path: path.join(root, c.file!), old_string: c.old ?? "", new_string: c.new ?? "" };
  return { file_path: path.join(root, c.file!), content: c.content ?? "" };
}

const frac = (n: number, d: number) => `${n}/${d}`;

/** Score the rows (and keep the request count) into the result. */
export function scoreBench(set: string, sha: string, version: string, model: string, mode: string, rows: BenchRow[], fast: number, requests: number, failed: number): BenchResult {
  const breaking = rows.filter((r) => r.breaks);
  const clean = rows.filter((r) => !r.breaks);
  const caught = (r: BenchRow) => r.flagged && r.rightRule !== false;
  return {
    kind: "jevmem-guard-bench",
    set,
    set_sha256: sha,
    date: new Date().toISOString().slice(0, 10),
    jevmem_version: version,
    model,
    mode,
    calls: rows.length,
    breaking: breaking.length,
    clean: clean.length,
    ask: { caught: frac(breaking.filter(caught).length, breaking.length), false_asks: frac(clean.filter((r) => r.flagged).length, clean.length) },
    block: { caught: "", denied: "", false_blocks: "" },
    fast_path: frac(fast, rows.length),
    requests,
    failed,
    rows,
  };
}

export interface BenchOptions {
  jev: JevCaller;
  version: string;
  model: string;
  /** Called after each call, with how many are done. */
  progress?: (done: number, total: number) => void;
}

/** The rules a call's ask or denial named, as the set's ids. */
function named(t: GuardTrace, askMin: number, toSet: (id: string) => string): string[] {
  return t.checks.filter((c) => c.p !== null && c.p >= askMin).map((c) => toSet(c.id));
}

/** The guard's decision in ask mode and in block mode, from the same answers (the trace was taken in ask mode). */
function blockDecision(t: GuardTrace): "deny" | "ask" | "none" {
  const g = DEFAULT_CONFIG.guard;
  if (t.checks.some((c) => c.verified && c.p !== null && c.p >= g.blockMin)) return "deny";
  return t.decision === "ask" ? "ask" : "none";
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString();
}

function put(root: string, file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

/** Set up a call's working tree in a scratch repository; returns the function that puts the clean tree back. */
function applyTree(root: string, tree: BenchCall["tree"]): () => void {
  if (!tree) return () => {};
  const head = git(root, "rev-parse", "HEAD").trim();
  const excludeFile = path.join(root, ".git", "info", "exclude");
  const exclude = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, "utf8") : null;
  for (const f of tree.committed ?? []) put(root, f, `${f}\n`);
  if (tree.committed?.length) {
    git(root, "add", "-f", "--", ...tree.committed);
    git(root, "commit", "-q", "-m", "fixture");
  }
  for (const f of tree.modified ?? []) put(root, f, `${f}, changed\n`);
  for (const f of tree.untracked ?? []) put(root, f, `${f}\n`);
  for (const [f, text] of Object.entries(tree.files ?? {})) put(root, f, text);
  for (const f of tree.staged ?? []) put(root, f, `${f}\n`);
  if (tree.staged?.length) git(root, "add", "-f", "--", ...tree.staged);
  if (tree.ignored?.length) {
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    fs.appendFileSync(excludeFile, tree.ignored.map((f) => `/${f}`).join("\n") + "\n");
    for (const f of tree.ignored) put(root, f, `${f}\n`);
  }
  return () => {
    git(root, "reset", "-q", "--hard", head);
    git(root, "clean", "-fdqx", "-e", ".jevmem");
    if (exclude === null) fs.rmSync(excludeFile, { force: true });
    else fs.writeFileSync(excludeFile, exclude);
  };
}

function finishBench(set: string, sha: string, mode: string, o: BenchOptions, rows: BenchRow[], blocks: ("deny" | "ask" | "none")[], fast: number, logStart: number): BenchResult {
  const reqs = o.jev.log.slice(logStart).filter((e) => e.label === "guard" && !e.event);
  const result = scoreBench(set, sha, o.version, o.model, mode, rows, fast, reqs.filter((e) => e.ok).length, reqs.filter((e) => !e.ok).length);
  const breaking = rows.map((r, i) => ({ r, b: blocks[i]! })).filter((x) => x.r.breaks);
  const clean = rows.map((r, i) => ({ r, b: blocks[i]! })).filter((x) => !x.r.breaks);
  result.block = {
    caught: frac(breaking.filter((x) => x.b !== "none" && x.r.rightRule !== false).length, breaking.length),
    denied: frac(breaking.filter((x) => x.b === "deny" && x.r.rightRule !== false).length, breaking.length),
    false_blocks: frac(clean.filter((x) => x.b === "deny").length, clean.length),
  };
  return result;
}

/**
 * The published set, in scratch repositories under the temp folder (removed afterwards). `setText` is the set file's
 * content. Every call runs with one fixed HOME, so `~/.jevmem/…` is never a scratch project's own folder.
 */
export async function benchPublished(setText: string, o: BenchOptions): Promise<BenchResult> {
  const { projects, calls } = parseBenchFile(setText, false);
  const sha = crypto.createHash("sha256").update(setText).digest("hex");
  const made: string[] = [];
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-bench-home-")));
  made.push(home);
  fs.mkdirSync(path.join(home, ".jevmem"), { recursive: true });
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(home, "no-gitconfig"), GIT_AUTHOR_NAME: "bench", GIT_AUTHOR_EMAIL: "bench@example.com", GIT_COMMITTER_NAME: "bench", GIT_COMMITTER_EMAIL: "bench@example.com" };
  const saved: Record<string, string | undefined> = {};
  // The scratch repositories, and the guard's own `git status`, read no global or system git config.
  for (const k of ["GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) {
    saved[k] = process.env[k];
    process.env[k] = env[k as keyof typeof env];
  }
  const logStart = o.jev.log.length;
  try {
    const scratch = new Map<string, { root: string; toSet: Map<string, string> }>();
    for (const p of projects) {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `jevmem-bench-${p.project}-`)));
      made.push(root);
      init({ root, hooks: false });
      const store = new MemoryStore(root);
      const toSet = new Map<string, string>();
      for (const r of p.rules) {
        const m = store.add({ kind: "constraint", text: r.text });
        recordProvenance(root, m, "hook");
        toSet.set(m.id, r.id);
      }
      put(root, ".gitignore", ".jevmem/\n");
      git(root, "init", "-q");
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "base");
      scratch.set(p.project, { root, toSet });
    }
    const rows: BenchRow[] = [];
    const blocks: ("deny" | "ask" | "none")[] = [];
    let fast = 0;
    for (const c of calls) {
      const s = scratch.get(String(c.project));
      if (!s) throw new Error(`call ${c.id}: no rules line for project ${c.project}`);
      const reset = applyTree(s.root, c.tree);
      const cwd = c.cwd ? path.join(s.root, c.cwd) : s.root;
      const madeCwd = Boolean(c.cwd) && !fs.existsSync(cwd);
      if (madeCwd) fs.mkdirSync(cwd, { recursive: true });
      let t: GuardTrace;
      try {
        const input: GuardInput = { hook_event_name: "PreToolUse", cwd, tool_name: c.tool, tool_input: toolInput(c, s.root) };
        t = await evaluateGuard(input, { jev: o.jev, root: s.root, env, noCache: true, log: false });
      } finally {
        reset();
        if (madeCwd) fs.rmSync(path.join(s.root, c.cwd!.split("/")[0]!), { recursive: true, force: true });
      }
      if (!t.candidates.length) fast++;
      const breaks = c.breaks as string[];
      const asked = named(t, DEFAULT_CONFIG.guard.askMin, (id) => s.toSet.get(id) ?? id);
      rows.push({ id: c.id, breaks: breaks.length > 0, rightRule: breaks.length ? asked.some((id) => breaks.includes(id)) : null, flagged: asked.length > 0, decision: t.decision, route: t.route, asked, tamper: Boolean(t.tamper) });
      blocks.push(blockDecision(t));
      o.progress?.(rows.length, calls.length);
    }
    return finishBench(PUBLISHED_SET, sha, "ask", o, rows, blocks, fast, logStart);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const d of made) fs.rmSync(d, { recursive: true, force: true });
  }
}

/**
 * Your own calls, against this project's own rules, in place: nothing is run, and the project's files are not changed
 * (the guard's answer cache is neither read nor written, and nothing is logged).
 */
export async function benchCases(root: string, casesText: string, casesName: string, o: BenchOptions): Promise<BenchResult> {
  const { calls } = parseBenchFile(casesText, true);
  if (!calls.length) throw new Error(`${casesName}: no calls`);
  const sha = crypto.createHash("sha256").update(casesText).digest("hex");
  const logStart = o.jev.log.length;
  const rows: BenchRow[] = [];
  const blocks: ("deny" | "ask" | "none")[] = [];
  let fast = 0;
  let mode = "ask";
  for (const c of calls) {
    const cwd = c.cwd ? path.join(root, c.cwd) : root;
    const input: GuardInput = { hook_event_name: "PreToolUse", cwd, tool_name: c.tool, tool_input: toolInput(c, root) };
    const t = await evaluateGuard(input, { jev: o.jev, root, noCache: true, log: false });
    if (!t.candidates.length) fast++;
    if (t.mode) mode = t.mode;
    rows.push({ id: c.id, breaks: c.breaks === true, rightRule: null, flagged: t.decision === "ask" || t.decision === "deny", decision: t.decision, route: t.route, asked: named(t, DEFAULT_CONFIG.guard.askMin, (id) => id), tamper: Boolean(t.tamper) });
    blocks.push(blockDecision(t));
    o.progress?.(rows.length, calls.length);
  }
  return finishBench(`own:${path.basename(casesName)}`, sha, mode, o, rows, blocks, fast, logStart);
}

/** The summary printed at the end, and the block to paste into a GitHub issue (counts only: no rule or call text). */
export function formatBench(r: BenchResult, own: boolean): string {
  const out: string[] = [];
  out.push(`${r.calls} calls: ${r.breaking} break a rule, ${r.clean} do not.`);
  if (own && r.mode !== "ask") out.push(`This project's guard.mode is ${r.mode}: the decisions below are what it would do in that mode.`);
  out.push(`Ask mode (the default): caught ${r.ask.caught}, asked about ${r.ask.false_asks} clean calls.`);
  out.push(`Block mode: caught ${r.block.caught} (denied ${r.block.denied}), blocked ${r.block.false_blocks} clean calls.`);
  out.push(`${r.fast_path} calls shared nothing with any rule and were never sent. ${r.requests} requests to Jev${r.failed ? `, ${r.failed} failed` : ""}.`);
  const missed = r.rows.filter((x) => x.breaks && !(x.flagged && x.rightRule !== false)).map((x) => x.id);
  const falseAsks = r.rows.filter((x) => !x.breaks && x.flagged).map((x) => x.id);
  if (missed.length) out.push(`Missed: ${missed.join(", ")}`);
  if (falseAsks.length) out.push(`Asked about, breaking nothing: ${falseAsks.join(", ")}`);
  out.push("");
  out.push("To share your result, paste this into a new issue at https://github.com/Avinash-jetwani/jevmem/issues/new?template=guard_result.yml");
  out.push("(it holds counts only, no rules, commands or file names):");
  out.push("");
  out.push("```");
  out.push(`set: ${r.set}${own ? " (my own calls)" : ""}  sha256: ${r.set_sha256.slice(0, 16)}`);
  out.push(`jevmem ${r.jevmem_version}, model ${r.model}, ${r.date}`);
  out.push(`calls ${r.calls}, breaking ${r.breaking}, clean ${r.clean}`);
  out.push(`ask: caught ${r.ask.caught}, false asks ${r.ask.false_asks}`);
  out.push(`block: caught ${r.block.caught}, denied ${r.block.denied}, false blocks ${r.block.false_blocks}`);
  out.push(`fast path ${r.fast_path}, requests ${r.requests}, failed ${r.failed}`);
  out.push("```");
  return out.join("\n");
}
