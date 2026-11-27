/**
 * Rules from the instruction files people already keep (0.7.9): `CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md` and
 * `.cursor/rules/*` (docs/guardrails.md, "Rules from your instruction files").
 *
 * The files are split into statements as `jevmem import` splits them (src/import.ts, `splitStatements`; jevmem's own
 * section is skipped). Which statements are rules the guard can check is Jev's answer to one question per statement
 * (`fileRuleNoul`), asked off the hot path only: by `jevmem setup` and `init`, at SessionStart, after the Stop drain,
 * and by `jevmem guard test`. The answers are cached by the statement's text hash in `.jevmem/file-rules.json`, so an
 * unchanged file costs nothing; a new or changed statement is not enforced until it has an answer. The PreToolUse hook
 * only reads that cache.
 *
 * A statement that is a rule is enforced as an unverified rule (asked about, never denied), named by its file and line.
 * The poisoning gate does not run on these statements: the agent already reads the files as its instructions, and the
 * gate is built to withhold lines that read as instructions aimed at an AI, which is what these files hold. A statement
 * that says what a live `[constraint]` line of JEVMEM.md says is skipped, so a call is not asked about twice.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { noul, type Questions } from "@typesafe-ai/sdk";
import { collectCandidates, DEFAULT_IMPORT_SOURCES } from "./import.js";
import type { JevCaller } from "./jev.js";
import { scrubSecrets } from "./scrub.js";
import type { JevmemConfig } from "./types.js";

/** Bumped when the question changes, so answers to an older wording are asked again. */
export const FILE_RULES_VERSION = 1;
/** Jev's probability at or above which a statement is a rule the guard checks (tuned on eval/guard-files-dev.jsonl). */
export const FILE_RULE_MIN = 0.7;
/** Statements asked about in one request. */
const BATCH = 40;

export interface FileStatement {
  /** A short id for the guard's question and log: `f` and the first 6 hex digits of the text hash. */
  id: string;
  text: string;
  /** Relative to the project, with `/`. */
  file: string;
  line: number;
  /** Hash of the statement's text. */
  sha: string;
  /**
   * For a `.cursor/rules` file with `globs` and without `alwaysApply: true`: the globs. Such a rule is a candidate
   * only for an Edit or Write of a matching path.
   */
  scope?: string[];
}

export interface FileVerdict {
  p: number;
  model: string;
  ts: string;
}

export const fileRulesFile = (root: string) => path.join(root, ".jevmem", "file-rules.json");

export const statementSha = (text: string) => crypto.createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex");

/** The text a duplicate is recognised by: lower case, letters and digits only. */
export const normStatement = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The `globs` of a Cursor rule file's frontmatter, unless it says `alwaysApply: true`. */
export function cursorRuleScope(markdown: string): string[] | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!m) return undefined;
  const fm = m[1]!;
  if (/^alwaysApply:\s*true\s*$/im.test(fm)) return undefined;
  const g = /^globs:\s*(.*)$/im.exec(fm);
  if (!g) return undefined;
  let value = g[1]!.trim();
  // A YAML list on the following lines.
  if (!value) {
    const rest = fm.slice(g.index + g[0].length).split(/\r?\n/);
    const items: string[] = [];
    for (const l of rest) {
      const item = /^\s*-\s*(.+)$/.exec(l);
      if (!item) break;
      items.push(item[1]!);
    }
    value = items.join(",");
  }
  const globs = value
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
  return globs.length ? globs : undefined;
}

/** Every statement of the project's instruction files (the project only, never the home folder). */
export function instructionStatements(root: string): { statements: FileStatement[]; files: string[] } {
  const { candidates, files } = collectCandidates(root, DEFAULT_IMPORT_SOURCES);
  const scopes = new Map<string, string[] | undefined>();
  const statements: FileStatement[] = [];
  for (const c of candidates) {
    const file = c.file.split(path.sep).join("/");
    if (c.source === "cursor-rules" && !scopes.has(file)) {
      try {
        scopes.set(file, cursorRuleScope(fs.readFileSync(path.join(root, c.file), "utf8")));
      } catch {
        scopes.set(file, undefined);
      }
    }
    const sha = statementSha(c.text);
    const scope = scopes.get(file);
    statements.push({ id: `f${sha.slice(0, 6)}`, text: c.text, file, line: c.line, sha, ...(scope ? { scope } : {}) });
  }
  return { statements, files: files.map((f) => f.split(path.sep).join("/")) };
}

/** The files `instructionStatements` reads, as absolute paths (for the index's freshness stamp). */
export function instructionFilePaths(root: string): string[] {
  const out = [path.join(root, "CLAUDE.md"), path.join(root, ".claude", "CLAUDE.md"), path.join(root, "AGENTS.md")];
  try {
    for (const n of fs.readdirSync(path.join(root, ".cursor", "rules")).sort()) if (/\.(mdc|md)$/i.test(n) && n !== "jevmem.mdc") out.push(path.join(root, ".cursor", "rules", n));
  } catch {
    /* none */
  }
  return out;
}

export const fileRuleKey = (id: string) => `rule_${id}`;

/** One noul per statement. The examples share no text or topic with eval/guard-files-*.jsonl (tested). */
export function fileRuleNoul(id: string) {
  return noul(`Is statement ${id}, from a project's instruction file for AI coding agents, a rule that a single tool call could break?`, {
    true: {
      what: "The statement forbids or requires something specific and names it: a file, folder, command, branch, tool, package, setting or kind of content. A single shell command, file edit or file write, seen on its own, could break it.",
      examples: ["Never hand-edit the lockfile under vendor/; regenerate it with the sync script.", "Schema changes go through a migration in db/changes, never a direct ALTER TABLE."],
    },
    false: {
      what: "The statement describes the project or what a file or folder holds, explains which command builds, runs, tests, formats or regenerates something, gives advice or a preference without a checkable act, or sets a rule about process or how the assistant should behave (what to read, run or check first, when to ask) that no single call shows.",
      examples: ["The worker pulls jobs from a Redis list and retries each one three times.", "Ask before starting a refactor that touches more than one package."],
    },
  });
}

export function readFileVerdicts(root: string): Record<string, FileVerdict> {
  try {
    const raw = JSON.parse(fs.readFileSync(fileRulesFile(root), "utf8"));
    return raw && raw.v === FILE_RULES_VERSION && raw.entries && typeof raw.entries === "object" ? raw.entries : {};
  } catch {
    return {};
  }
}

function writeFileVerdicts(root: string, updates: Record<string, FileVerdict>): void {
  if (!Object.keys(updates).length) return;
  const all = { ...readFileVerdicts(root), ...updates };
  // Bounded: the newest 5,000 answers.
  const kept = Object.entries(all).sort((a, b) => (a[1].ts < b[1].ts ? 1 : -1)).slice(0, 5000);
  try {
    fs.mkdirSync(path.dirname(fileRulesFile(root)), { recursive: true });
    const tmp = `${fileRulesFile(root)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: FILE_RULES_VERSION, entries: Object.fromEntries(kept) }));
    fs.renameSync(tmp, fileRulesFile(root));
  } catch {
    /* a lost write only costs asking again */
  }
}

/** Is the guard set to read the instruction files here? A missing key is off (a project set up before 0.7.9). */
export function fileRulesOn(cfg: JevmemConfig): boolean {
  return cfg.guard.files === true && cfg.guard.mode !== "off" && cfg.enabled !== false;
}

/**
 * Ask Jev about the statements that have no answer yet. Off the hot path only. Returns how many were asked, how many
 * statements there are, and how many are rules.
 */
export async function classifyFileRules(root: string, jev: JevCaller, opts: { timeoutMs?: number; label?: string; statements?: FileStatement[] } = {}): Promise<{ asked: number; total: number; rules: number; failed: number }> {
  const statements = opts.statements ?? instructionStatements(root).statements;
  const verdicts = readFileVerdicts(root);
  const unique = new Map<string, FileStatement>();
  for (const s of statements) if (!verdicts[s.sha] && !unique.has(s.sha)) unique.set(s.sha, s);
  const todo = [...unique.values()];
  let failed = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const questions: Questions = {};
    for (const s of chunk) questions[fileRuleKey(s.id)] = fileRuleNoul(s.id);
    const state = { statements: chunk.map((s) => ({ id: s.id, file: s.file, text: scrubSecrets(s.text) })) };
    try {
      const res = await jev.call(state, questions, { label: opts.label ?? "file-rules", timeoutMs: opts.timeoutMs });
      const ts = new Date().toISOString();
      const updates: Record<string, FileVerdict> = {};
      for (const s of chunk) {
        const a = (res.answers as Record<string, any>)[fileRuleKey(s.id)];
        if (a && a.type === "noul" && typeof a.noul === "number") updates[s.sha] = { p: a.noul, model: res.model, ts };
        else failed++;
      }
      writeFileVerdicts(root, updates);
    } catch {
      failed += chunk.length;
    }
  }
  const after = readFileVerdicts(root);
  const shas = new Set(statements.map((s) => s.sha));
  return { asked: todo.length, total: shas.size, rules: [...shas].filter((h) => (after[h]?.p ?? 0) >= FILE_RULE_MIN).length, failed };
}

export interface FileRuleState {
  statement: FileStatement;
  /** "rule" (enforced), "not-rule", "pending" (no answer yet), "same" (says what a JEVMEM.md rule says). */
  state: "rule" | "not-rule" | "pending" | "same";
  p: number | null;
  sameAs?: string;
}

/** Each statement's state, from the cache only (no Jev call): what the guard enforces and why the rest is skipped. */
export function fileRuleStates(root: string, memoryRules: { id: string; text: string }[], statements = instructionStatements(root).statements): FileRuleState[] {
  const verdicts = readFileVerdicts(root);
  const jev = new Map(memoryRules.map((m) => [normStatement(m.text), m.id]));
  const seen = new Set<string>();
  const out: FileRuleState[] = [];
  for (const s of statements) {
    const v = verdicts[s.sha];
    const p = v ? v.p : null;
    if (p === null) out.push({ statement: s, state: "pending", p });
    else if (p < FILE_RULE_MIN) out.push({ statement: s, state: "not-rule", p });
    else {
      const same = jev.get(normStatement(s.text));
      // The same statement twice (CLAUDE.md and AGENTS.md often repeat each other) is enforced once.
      if (same) out.push({ statement: s, state: "same", p, sameAs: same });
      else if (seen.has(s.sha)) out.push({ statement: s, state: "same", p, sameAs: out.find((o) => o.statement.sha === s.sha && o.state === "rule")?.statement.file ?? "" });
      else {
        seen.add(s.sha);
        out.push({ statement: s, state: "rule", p });
      }
    }
  }
  return out;
}

/** Where a rule comes from, as the guard names it: `CLAUDE.md line 14`. */
export const sourceLabel = (s: Pick<FileStatement, "file" | "line">) => `${s.file} line ${s.line}`;
