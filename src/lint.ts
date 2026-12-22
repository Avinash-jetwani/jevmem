/**
 * `jevmem lint`: which lines of JEVMEM.md, and of the CLAUDE.md, AGENTS.md and Cursor rules beside it, no longer hold
 * together. It reports and never writes.
 *
 * `jevmem audit` asks Jev "is this still true?" about every line and needs a key. This command checks what can be
 * checked on this machine, from the file, the repository and its git history, with no key and nothing sent:
 * - lines jevmem does not read (no id comment), two lines with one id, a line replaced by one that is gone, and a
 *   replaced line that is live again (what a git merge of JEVMEM.md can leave behind);
 * - live lines that say the same, and live lines that cannot both be followed ("Use npm" and "Never use npm");
 * - live lines that name a path, a script or a package the repository no longer has.
 * The checks are for plain cases and prefer silence to a guess: a name that was never in the repository is reported
 * only when it is clearly a path here, and a line that itself says a thing is gone is left alone.
 *
 * With `--jev` (and a key), Jev is also asked about pairs of live rules that the plain check cannot read ("Indent with
 * tabs" and "Two spaces per level"). Only then is anything sent: the text of those lines, secrets removed.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { noul, type Questions } from "@typesafe-ai/sdk";
import { normalizeForDupe } from "./dupe.js";
import { instructionStatements } from "./filerules.js";
import type { JevCaller } from "./jev.js";
import { parseLine } from "./memfile.js";
import { clauses, keywords, normPath, pathKind } from "./prefilter.js";
import { scrubSecrets } from "./scrub.js";
import { isLive } from "./store.js";
import type { Kind, Memory } from "./types.js";

export const LINT_CHECKS = ["unread", "same-id", "lost-successor", "back-again", "duplicate", "clash", "missing-path", "missing-script", "removed-package"] as const;
export type LintCheck = (typeof LINT_CHECKS)[number];

/** A line of JEVMEM.md with its line number (from 1). `id` is empty for a line jevmem does not read. */
export interface LintLine {
  line: number;
  id: string;
  kind: string;
  text: string;
  ts: string;
  /** The instruction file the line is in; absent for JEVMEM.md. */
  file?: string;
}

export interface LintFinding {
  check: LintCheck;
  lines: LintLine[];
  message: string;
  /** Jev's probability, for a clash Jev found (`--jev`). */
  p?: number;
}

/** Kinds that state how things are or must be now. A bug or a dead end is history, and a to-do is about what is not there yet. */
const STANDING: ReadonlySet<Kind> = new Set<Kind>(["constraint", "preference", "decision", "architecture"]);

/** A line to check: a memory line, or a statement of an instruction file (`file`, and `scope` for a Cursor rule with globs). */
type NumberedMemory = Memory & { line: number; file?: string; scope?: string };
const toLine = (m: NumberedMemory): LintLine => ({ line: m.line, id: m.id, kind: m.kind, text: m.text, ts: m.ts, ...(m.file ? { file: m.file } : {}) });

// ---------------------------------------------------------------------------------------------
// The file itself

/** The memory lines with their line numbers, and the lines that look like memories but have no id comment. */
export function readNumbered(content: string): { memories: NumberedMemory[]; unread: LintLine[] } {
  const memories: NumberedMemory[] = [];
  const unread: LintLine[] = [];
  let fenced = false;
  content.split(/\r?\n/).forEach((raw, i) => {
    const m = parseLine(raw);
    if (m) {
      memories.push({ ...m, line: i + 1 });
      return;
    }
    if (/^\s*(?:```|~~~)/.test(raw)) fenced = !fenced;
    if (fenced) return;
    const item = /^\s*[-*]\s+(?:\[([a-z]+(?:-[a-z]+)*)\]\s+)?(.*?)\s*(?:<!--.*-->)?\s*$/i.exec(raw);
    if (item && item[2] && item[2].split(/\s+/).length >= 2) unread.push({ line: i + 1, id: "", kind: item[1]?.toLowerCase() ?? "", text: item[2], ts: "" });
  });
  return { memories, unread };
}

function fileFindings(memories: NumberedMemory[], unread: LintLine[]): LintFinding[] {
  const out: LintFinding[] = [];
  for (const u of unread) out.push({ check: "unread", lines: [u], message: "jevmem does not read this line: it has no id comment. Add it with `jevmem add <kind> \"<text>\"` and take this one out" });
  const byId = new Map<string, NumberedMemory[]>();
  for (const m of memories) byId.set(m.id, [...(byId.get(m.id) ?? []), m]);
  for (const [id, ms] of byId) if (ms.length > 1) out.push({ check: "same-id", lines: ms.map(toLine), message: `${ms.length} lines share the id ${id}, so a command that names it changes only the first` });
  for (const m of memories) {
    if (!m.supersededBy) continue;
    if (!byId.has(m.supersededBy)) {
      out.push({ check: "lost-successor", lines: [toLine(m)], message: `this line was replaced by ${m.supersededBy}, which is not in the file, so neither is in force` });
      continue;
    }
    // Follow the replacements to the line in force. When that is a live line saying something else while the old text is
    // live again on another line, both are in force.
    let end = byId.get(m.supersededBy)![0]!;
    const seen = new Set([m.id]);
    while (end.supersededBy && !seen.has(end.id) && byId.has(end.supersededBy)) {
      seen.add(end.id);
      end = byId.get(end.supersededBy)![0]!;
    }
    const key = normalizeForDupe(m.text);
    if (!isLive(end) || normalizeForDupe(end.text) === key) continue;
    const back = memories.find((x) => isLive(x) && x !== end && normalizeForDupe(x.text) === key);
    if (back && !out.some((f) => f.check === "back-again" && f.lines[0]!.line === back.line)) out.push({ check: "back-again", lines: [toLine(back), toLine(end)], message: `the first line was replaced by ${end.id} and is live again, so both are in force` });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Lines against lines

const NOT = /^(?:never|not|no|don't|dont|doesn't|mustn't|shouldn't|can't|cannot|won't)$/;
const FILLER = new Set("a an the and please always must should shall will do does is are be been our we you your all any every it its this that ever just".split(" "));

/** A line as its telling words in order, and whether it says no. "Never use the npm CLI" is `use npm cli`, negated. */
export function gist(text: string): { words: string[]; negated: number } {
  const all = normalizeForDupe(text).replace(/\bdo(?:es)? not\b|\b(?:must|should|can|will) not\b/g, "not").split(/[\s,;:()]+/).map((w) => w.replace(/[.!?]+$/, "")).filter(Boolean);
  // normalizeForDupe drops apostrophes, so "don't" arrives as "dont".
  const isNot = (w: string) => NOT.test(w) || /^(?:doesnt|mustnt|shouldnt|cant|wont)$/.test(w);
  return { words: all.filter((w) => !isNot(w) && !FILLER.has(w)), negated: all.filter(isNot).length };
}

const NEGATED = /\b(?:never|not|no|don['’]?t|mustn['’]?t|shouldn['’]?t|can['’]?t|cannot|avoid|stop using|without|instead of|rather than|forbidden|banned)\b/i;
const VERBS = "use|run|add|install|import|call|prefer|adopt";
/** An instruction to use something: "Use X", "Always run X", "We use X", "The API must use X", "The API uses X". */
const TELL = new RegExp(`^(?:(?:please|always|only|we|you|and|then|instead)\\s+)*(?:${VERBS})\\s+(.+)$|^(?:\\S+\\s+){1,5}?(?:(?:must|should)\\s+(?:always\\s+)?(?:${VERBS})|uses?)\\s+(.+)$`, "i");
/** An instruction not to: "Never use X", "Don't run X", "You must not install X", "Avoid using X", "Stop using X". */
const BAN = new RegExp(`^(?:\\S+\\s+){0,5}?(?:(?:never|don't|do not|must not|mustn't|should not|shouldn't|not to)\\s+(?:ever\\s+)?(?:${VERBS})|(?:avoid|stop)\\s+(?:using|running|adding|installing|importing|calling))\\s+(.+)$`, "i");
/** Words that are not the name of a thing to use. */
const NOT_A_NAME = new Set(
  "a an the this that these those it them one single new same any all more less only just other another both either each every our your their its for in on at to of from by with and or not no if when as is are be direct directly anything something nothing everything raw plain custom own existing separate different several multiple through into via against under over after before out up again".split(" "),
);
const PAIRED_TOOLS = new Set("git npm pnpm yarn bun docker podman kubectl helm terraform tofu cargo go pip poetry uv gh make".split(" "));

export interface Stance {
  /** The thing named: `npm`, `npm install`, `redis`. */
  term: string;
  forbids: boolean;
  /** Where or when the line applies, as stemmed words: `session` in "Redis for sessions". Empty: everywhere. */
  scope: string[];
}

/** What a line tells you to use, and what it tells you not to use, for the plain phrasings only. */
export function stances(text: string): Stance[] {
  // The reason is not part of the rule: "Use pnpm because npm installs broke the lockfile".
  const rule = text.replace(/[’]/g, "'").replace(/\s*(?:\(|\b(?:because|since|so that|as it|as they|due to)\b).*$/i, "");
  const found: { term: string; forbids: boolean }[] = [];
  const name = (rest: string): string | null => {
    const s = rest.trim().replace(/^(?:the|an?)\s+/i, "");
    const span = /^`([^`]+)`/.exec(s);
    if (span) return span[1]!.trim().toLowerCase();
    const w = s.split(/\s+/).map((x) => x.replace(/^["'(]+|["'),.:;!?]+$/g, ""));
    const first = (w[0] ?? "").toLowerCase();
    if (first.length < 2 || !/^[a-z@][\w@/.+-]*$/i.test(first) || NOT_A_NAME.has(first)) return null;
    const second = (w[1] ?? "").toLowerCase();
    return PAIRED_TOOLS.has(first) && /^[a-z][a-z-]+$/.test(second) && !NOT_A_NAME.has(second) && !/^(?:instead|rather|here|locally|everywhere|than|over|commands?|scripts?|workspaces?|v?\d.*)$/.test(second) ? `${first} ${second}` : first;
  };
  const push = (rest: string, forbids: boolean) => {
    const term = name(rest);
    if (term && !found.some((f) => f.term === term && f.forbids === forbids)) found.push({ term, forbids });
  };
  for (const clause of clauses(rule).flatMap((c) => c.split(/:\s+|\s+and\s+(?=(?:never|not|don't|do not)\b)/i))) {
    const ban = BAN.exec(clause);
    const said = TELL.exec(clause);
    const tell = said && (said[1] ?? said[2]);
    // "…, not npm" is a ban only beside an instruction: "Use pnpm, not npm", not "A timeout, no git".
    const contrast = found.some((f) => !f.forbids) && /^(?:not|never|no)\s+(\S+(?:\s+\S+){0,2})$/i.exec(clause);
    if (ban) push(ban[1]!, true);
    else if (contrast) push(contrast[1]!, true);
    else if (rule.trimStart().startsWith(clause) && /^(?:avoid|no)\s+\S+(?:\s+(?:for|in|on|anywhere|at)\b.*)?$/i.test(clause)) push(clause.replace(/^\S+\s+/, ""), true);
    else if (tell) {
      // "Use pnpm instead of yarn", "Use pnpm not npm", "Prefer axios over fetch".
      const swap = /^(.*?)\s+(?:instead of|rather than|not|over)\s+(?:(?:using|the)\s+)?(\S+(?:\s+\S+){0,2})$/i.exec(tell);
      if (swap && !NEGATED.test(swap[1]!) && (/^\s*(?:\S+\s+)?prefer/i.test(clause) || !/\sover\s/i.test(tell))) {
        push(swap[1]!, false);
        push(swap[2]!, true);
      } else if (!NEGATED.test(clause)) push(tell, false);
    }
  }
  const names = new Set(found.flatMap((f) => keywords(f.term)));
  const scope = [...new Set([...rule.matchAll(/\b(?:for|in|on|when|if|during|under|inside|within|before|after|while|from|at|with|to|as|except|unless|outside)\s+([^;,.]+)/gi)].flatMap((m) => keywords(m[1]!)))].filter((k) => !names.has(k));
  return found.map((f) => ({ ...f, scope }));
}

/** Does following `need` break `ban`? A ban on `npm` covers `npm install`; a ban on `npm publish` leaves `npm` alone. */
function breaks(need: Stance, ban: Stance): boolean {
  if (need.forbids || !ban.forbids) return false;
  if (need.term !== ban.term && !need.term.startsWith(`${ban.term} `)) return false;
  if (!ban.scope.length) return true;
  // A ban with a scope is an exception to a general rule, unless both are about the same place or moment.
  return need.scope.some((s) => ban.scope.includes(s));
}

const NAME = "(?:the\\s+|our\\s+)?(`[^`]+`|[A-Z][\\w.+-]*\\w)";
const DROPS = [
  // Gone altogether: "drop Tauri", "Replace Serilog with …", "move background jobs off Celery".
  { re: new RegExp(`\\b(?:[Dd]rop(?:s|ped)?|[Ss]crap(?:ped)?|[Dd]itch(?:ed)?|[Rr]eplac(?:e|es|ed|ing)|[Ll]eav(?:e|es|ing)|[Rr]etir(?:e|ed|ing)|[Ss]top(?:ped)? using|[Nn]o longer uses?|off)\\s+${NAME}`, "g"), whole: true },
  // Gone from one job: "Switch email from Postmark to SES", "host on Render instead of Fly.io".
  { re: new RegExp(`\\b(?:[Ss]witch|[Mm]ov|[Mm]igrat|[Ss]wap|[Cc]hang)\\w*\\b[^.;]*?\\bfrom\\s+${NAME}(?=\\s+to\\b)`, "g"), whole: false },
  { re: new RegExp(`\\b(?:[Ii]nstead of|[Rr]ather than)\\s+${NAME}`, "g"), whole: false },
];

/** Names a line says the project moved away from, for the plain phrasings. `whole`: with nothing said about where. */
export function dropped(text: string): { name: string; whole: boolean }[] {
  const out: { name: string; whole: boolean }[] = [];
  for (const { re, whole } of DROPS)
    for (const m of text.matchAll(re))
      // "Never drop Postgres" keeps it.
      if (!/\b(?:never|not|cannot|don['’]?t|can['’]?t|mustn['’]?t|shouldn['’]?t)\b[^.;,]*$/i.test(text.slice(0, m.index))) out.push({ name: m[1]!.replace(/`/g, ""), whole: whole && !/^[^.;]*\b(?:for|in|on)\s/i.test(text.slice(m.index + m[0].length)) });
  return out;
}

/** The name an older line still builds on and the newer one moves away from, or null. */
function movedAway(older: Memory, newerLine: Memory, names: { name: string; whole: boolean }[]): string | null {
  for (const { name, whole } of names) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const says = new RegExp(`(?<![\\w.-])${esc}(?![\\w-]|\\.\\w)`);
    if (!clauses(older.text).some((c) => says.test(c) && !NEGATED.test(c)) || dropped(older.text).some((d) => d.name === name)) continue;
    // "Queues use Redis instead of Postgres" is no news for "Orders are stored in Postgres": the two must share a subject.
    const own = new Set(keywords(name));
    const subject = new Set(keywords(older.text).filter((k) => !own.has(k)));
    if (whole || keywords(newerLine.text).some((k) => subject.has(k))) return name;
  }
  return null;
}

/** Only JEVMEM.md's lines are dated. */
const newer = (a: Memory, b: Memory): string => (!a.ts || !b.ts || a.ts === b.ts ? "" : `; ${a.ts > b.ts ? a.id : b.id} is the newer line`);
const NUM = /^v?\d+(?:[.,]\d+)*(?:px|ms|s|m|h|kb|mb|gb|%|x)?$/;

function pairFindings(live: NumberedMemory[]): LintFinding[] {
  const out: LintFinding[] = [];
  const rows = live.map((m) => ({ m, key: normalizeForDupe(m.text), gist: gist(m.text), stances: STANDING.has(m.kind) ? stances(m.text) : [], drops: STANDING.has(m.kind) ? dropped(m.text) : [] }));
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i]!;
      const b = rows[j]!;
      if (a.m.id === b.m.id) continue; // reported as same-id
      // A Cursor rule for some files may differ from the rule for the rest.
      if (a.m.scope !== b.m.scope) continue;
      const lines = [toLine(a.m), toLine(b.m)];
      const same = a.gist.words.length === b.gist.words.length && a.gist.words.every((w, k) => w === b.gist.words[k]);
      if ((a.key.length >= 8 && a.key === b.key) || (same && a.gist.words.length >= 3 && a.gist.negated === b.gist.negated)) {
        // CLAUDE.md and AGENTS.md repeat each other on purpose, for the agents that read only one of them.
        if (a.m.file === b.m.file) out.push({ check: "duplicate", lines, message: "these lines say the same thing" });
        continue;
      }
      if (!STANDING.has(a.m.kind) || !STANDING.has(b.m.kind)) continue;
      if (same && a.gist.words.length >= 2 && Math.min(a.gist.negated, b.gist.negated) === 0 && Math.max(a.gist.negated, b.gist.negated) === 1) {
        out.push({ check: "clash", lines, message: `one line forbids what the other says to do${newer(a.m, b.m)}` });
        continue;
      }
      const diff = a.gist.words.length === b.gist.words.length ? a.gist.words.flatMap((w, k) => (w === b.gist.words[k] ? [] : [[w, b.gist.words[k]!] as const])) : [];
      if (a.gist.words.length >= 4 && diff.length === 1 && a.gist.negated === b.gist.negated && NUM.test(diff[0]![0]) && NUM.test(diff[0]![1])) {
        out.push({ check: "clash", lines, message: `the same line with two values, ${diff[0]![0]} and ${diff[0]![1]}${newer(a.m, b.m)}` });
        continue;
      }
      const hit = a.stances.flatMap((x) => b.stances.map((y) => (breaks(x, y) ? { need: x, ban: y } : breaks(y, x) ? { need: y, ban: x } : null))).find((x) => x !== null);
      if (hit) out.push({ check: "clash", lines, message: `one line says to use \`${hit.need.term}\` and the other forbids \`${hit.ban.term}\`${newer(a.m, b.m)}` });
      else if (a.m.ts && b.m.ts && a.m.ts !== b.m.ts) {
        const [old, late] = a.m.ts < b.m.ts ? [a.m, b.m] : [b.m, a.m];
        const name = movedAway(old, late, (late === a.m ? a : b).drops);
        if (name) out.push({ check: "clash", lines: [toLine(old), toLine(late)], message: `the newer line, ${late.id}, moves away from \`${name}\`, which the older one still builds on` });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Lines against the repository

/** The repository as lint reads it: the files that are there, and git's history when there is one. */
export interface Repo {
  root: string;
  /** The top of the git repository, or `root`. */
  top: string;
  git: boolean;
  /** Relative to `top`, with `/`. */
  files: string[];
}

function git(cwd: string, args: string[], timeout = 5000): string | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout, killSignal: "SIGKILL", maxBuffer: 32 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } });
  return r.status === 0 && !r.error ? r.stdout : null;
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".jevmem"]);
const MAX_FILES = 200_000;

export function readRepo(root: string): Repo {
  const top = git(root, ["rev-parse", "--show-toplevel"])?.trim();
  const listed = top ? git(top, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], 15_000) : null;
  // `--cached` lists a tracked file that was deleted and not yet committed; it is gone all the same.
  if (top && listed !== null) return { root, top, git: true, files: [...new Set(listed.split("\0").filter(Boolean))].filter((f) => fs.existsSync(path.join(top, f))) };
  const files: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= MAX_FILES) return;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name));
      } else files.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join("/"));
    }
  };
  walk(root);
  return { root, top: root, git: false, files };
}

/** A clause that itself says the thing is gone, or was only ever the past: "we removed src/legacy/", "moved from moment". */
const SAYS_GONE = /\b(?:remov(?:e|ed|ing)|delet(?:e|ed|ing)|drop(?:ped|ping)?|replac(?:e|ed|es|ing)|renam(?:e|ed|ing)|mov(?:ed|ing)|migrat(?:ed|ing)|switch(?:ed|ing)|(?:move|migrate|switch) [^.;]*\bfrom|retired?|gone|no longer|used to|was|were|former(?:ly)?|old|legacy|previous(?:ly)?|deprecated)\b/i;
/** Does the clause turn away from what it names next: "instead of X", "rather than X"? After X the words are about something else. */
const swappedFor = (clause: string, name: string): boolean => /\b(?:instead of|rather than|replaces)\b/i.test(clause.slice(0, Math.max(0, clause.toLowerCase().indexOf(name.toLowerCase()))));
const FORBIDS = /\b(?:never|not|no|don['’]?t|mustn['’]?t|shouldn['’]?t|can['’]?t|cannot|avoid|stop using|without|forbidden|banned)\b/i;

/** A clause that forbids a thing being there: its absence is the rule being followed. */
const FORBIDS_PRESENCE = /\b(?:commit|check(?:ed)? in|creat\w*|add\w*|introduc\w*|recreat\w*|bring|put|stor\w*|us(?:e|ing)|import\w*|writ\w*|push|save\w*|track\w*)\b/i;
/** A clause that says where to put things: the folder may be on its way. */
const PLACES = /\b(?:creat\w*|add|put|plac\w*|go(?:es)?|writ\w*|generat\w*|new|sav\w*|stor\w*|outputs?|emits?|builds?|e\.g|example|such as|like)\b/i;

interface NamedPath {
  path: string;
  clause: string;
}

/** The paths and filenames a line names that could be checked against the repository. */
export function namedPaths(text: string): NamedPath[] {
  const out: NamedPath[] = [];
  for (const clause of clauses(text)) {
    const spans = [...clause.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
    const tokens = [...spans.flatMap((s) => s.split(/\s+/)), ...clause.replace(/`[^`]*`/g, " ").split(/[\s,()]+/)];
    for (const tok of tokens) {
      if (/[{}<>$|=\\]|:\/\/|…|\.\.\./.test(tok) || tok.startsWith("@") || tok.startsWith("-")) continue;
      let p = normPath(tok).replace(/:\d+(?:[-:]\d+)*$/, "").replace(/#.*$/, "");
      if (/^(?:\/|~|\.\.)/.test(p) || p.includes(":")) continue;
      let kind = pathKind(p);
      if (kind === "glob") {
        // `src/legacy/**`: the folder in front of the wildcard.
        const dir = p.slice(0, p.search(/[*?]/)).replace(/[^/]*$/, "");
        if (!dir) continue;
        p = dir;
        kind = "path";
      }
      if (!kind || !p || p === "/") continue;
      if (!out.some((o) => o.path === p)) out.push({ path: p, clause });
    }
  }
  return out;
}

const HOST_LIKE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i;

interface Deletion {
  commit: string;
  date: string;
  file: string;
}

/** Every file git's history deleted or moved away, newest first, read in one pass. Null when git cannot say. */
export function readDeletions(repo: Repo): Deletion[] | null {
  if (!repo.git) return null;
  const log = git(repo.top, ["-c", "core.quotePath=false", "log", "--no-renames", "--diff-filter=D", "--name-only", "--format=%x01%h%x09%cs"], 20_000);
  if (log === null) return null;
  const out: Deletion[] = [];
  let at = { commit: "", date: "" };
  for (const l of log.split("\n")) {
    if (l.startsWith("\x01")) {
      const [commit, date] = l.slice(1).split("\t") as [string, string];
      at = { commit, date };
    } else if (l) out.push({ ...at, file: l });
  }
  return out;
}

/** What became of a path git once had: the commit that last deleted or moved it, and where it went. */
export function pathHistory(repo: Repo, deletions: Deletion[], p: string): { commit: string; date: string; movedTo?: string } | null {
  const bare = p.replace(/\/+$/, "");
  // `a.ts` or `legacy/a.ts` at the end of a path, or `legacy/` as a folder anywhere in one.
  const names = (file: string) => (!p.endsWith("/") && `/${file}`.endsWith(`/${bare}`)) || `/${file}`.includes(`/${bare}/`);
  const last = deletions.find((d) => names(d.file));
  if (!last) return null;
  const { commit, date } = last;
  const moves = (git(repo.top, ["-c", "core.quotePath=false", "show", "-M", "--diff-filter=R", "--name-status", "--format=", commit]) ?? "")
    .split("\n")
    .map((l) => l.split("\t"))
    .filter((x) => x.length === 3 && names(x[1]!));
  const targets = new Set(
    moves.map(([, from, to]) => {
      const at = `/${from}`.indexOf(`/${bare}/`);
      if (at < 0) return to!;
      const rest = from!.slice(at + bare.length); // what follows the folder: "/a.ts"
      return to!.endsWith(rest) ? to!.slice(0, -rest.length) + "/" : to!;
    }),
  );
  return { commit, date, ...(targets.size === 1 ? { movedTo: [...targets][0]! } : {}) };
}

function pathFindings(live: NumberedMemory[], repo: Repo): LintFinding[] {
  const files = new Set(repo.files.map((f) => f.toLowerCase()));
  const dirs = new Set<string>();
  for (const f of files) for (let i = f.indexOf("/"); i >= 0; i = f.indexOf("/", i + 1)) dirs.add(f.slice(0, i));
  // Every tail of every path, so `components/Button.tsx` finds `src/components/Button.tsx`.
  const tails = new Set<string>();
  const stems = new Set<string>();
  for (const f of [...files, ...dirs]) {
    let t = f;
    for (;;) {
      tails.add(t);
      if (files.has(f)) stems.add(t.replace(/\.[^/]*$/, ""));
      const i = t.indexOf("/");
      if (i < 0) break;
      t = t.slice(i + 1);
    }
  }
  const there = (p: string): boolean => {
    const bare = p.replace(/\/+$/, "").toLowerCase();
    // `src/auth/login` also names src/auth/login.ts.
    return tails.has(bare) || stems.has(bare) || [repo.root, repo.top].some((d) => fs.existsSync(path.join(d, p)));
  };
  const ignored = (p: string): boolean => repo.git && [repo.root, repo.top].some((d) => git(d, ["check-ignore", "-q", "--no-index", "--", p]) !== null);

  const out: LintFinding[] = [];
  const history = new Map<string, ReturnType<typeof pathHistory>>();
  let deletions: Deletion[] | null | undefined;
  for (const m of live) {
    if (!STANDING.has(m.kind)) continue;
    for (const { path: p, clause } of namedPaths(m.text)) {
      if (there(p) || swappedFor(clause, p) || SAYS_GONE.test(clause.replaceAll(p, " "))) continue;
      if (FORBIDS.test(clause) && FORBIDS_PRESENCE.test(clause.replaceAll(p, " "))) continue;
      if (HOST_LIKE.test(p) && !p.startsWith(".")) continue;
      if (!history.has(p)) {
        if (deletions === undefined) deletions = readDeletions(repo);
        const was = deletions && pathHistory(repo, deletions, p);
        history.set(p, was && !ignored(p) ? was : null);
      }
      const was = history.get(p);
      if (was) {
        out.push({ check: "missing-path", lines: [toLine(m)], message: `\`${p}\` is gone: ${was.movedTo ? `moved to \`${was.movedTo}\`` : "deleted"} in ${was.commit} (${was.date})` });
        continue;
      }
      // Never in the repository, as far as git knows: only when it is plainly a path here and not one to be made.
      const first = p.split("/")[0]!.toLowerCase();
      if (!p.includes("/") || !dirs.has(first) || !(p.endsWith("/") || /\.[a-z0-9]{1,8}$/i.test(p)) || PLACES.test(clause.replaceAll(p, " ")) || ignored(p)) continue;
      out.push({ check: "missing-path", lines: [toLine(m)], message: `\`${p}\` is not in the repository` });
    }
  }
  return out;
}

function readTop(repo: Repo, file: string): string {
  try {
    return fs.readFileSync(path.join(repo.top, file), "utf8");
  } catch {
    return "";
  }
}

function manifests(repo: Repo): any[] {
  const out: any[] = [];
  for (const f of repo.files) {
    if (path.posix.basename(f) !== "package.json" || /(?:^|\/)node_modules\//.test(f)) continue;
    try {
      const pj = JSON.parse(readTop(repo, f));
      if (pj && typeof pj === "object") out.push(pj);
    } catch {
      /* a broken manifest says nothing */
    }
  }
  return out;
}

/** Targets of every Makefile or justfile, or null when they cannot be listed (an include, a pattern or a computed name). */
function targets(repo: Repo, names: RegExp): Set<string> | null {
  const found = repo.files.filter((f) => names.test(path.posix.basename(f)));
  if (!found.length) return null;
  const out = new Set<string>();
  for (const f of found) {
    for (const l of readTop(repo, f).split(/\r?\n/)) {
      if (/^\s*-?(?:s?include|import|mod)\b/.test(l)) return null;
      const m = /^@?([^\s#:=][^:=#]*?)\s*:(?!=)/.exec(l);
      if (!m) continue;
      if (/[%$]/.test(m[1]!)) return null;
      // `build dev: deps` is two make targets; `deploy env="x":` is a just recipe with a parameter.
      for (const t of m[1]!.split(/\s+/)) out.add(t);
    }
    for (const a of readTop(repo, f).matchAll(/^alias\s+(\S+)\s*:=/gm)) out.add(a[1]!);
  }
  return out;
}

/** Script and target names a line tells you to run. */
export function namedScripts(text: string): { tool: "script" | "make" | "just"; name: string; shown: string }[] {
  const out: { tool: "script" | "make" | "just"; name: string; shown: string }[] = [];
  const add = (tool: "script" | "make" | "just", name: string, shown: string) => {
    const n = name.replace(/[.:-]+$/, "");
    if (n && !out.some((o) => o.tool === tool && o.name === n)) out.push({ tool, name: n, shown: shown.replace(/[.:-]+$/, "") });
  };
  for (const m of text.matchAll(/\b(npm|pnpm|yarn|bun)\s+(?:(?:-[rw]|--silent|--filter[= ]\S+)\s+)*(?:run|run-script)\s+([\w][\w:.-]*)(\*|\/)?/g)) {
    if (m[3] || /\.(?:[cm]?[jt]sx?|sh)$/.test(m[2]!) || /^(?:scripts?|commands?|the|and|or|in|from|for|to|it|with|before|after|instead|directly)$/i.test(m[2]!)) continue;
    add("script", m[2]!, m[0]);
  }
  // `pnpm db:migrate`: only a script has a colon in its name.
  for (const m of text.matchAll(/\b(?:pnpm|yarn)\s+([a-z][\w-]*(?::[\w-]+)+)(?![\w*:/])/g)) add("script", m[1]!, m[0]);
  for (const m of text.matchAll(/`(make|just)\s+([a-z][\w-]*)`/g)) add(m[1] as "make" | "just", m[2]!, `${m[1]} ${m[2]}`);
  return out;
}

/** What was taken out of the package.json files, Makefiles and justfiles over git's history: lines of the old text. */
function removedLines(repo: Repo, names: string[]): string {
  if (!repo.git) return "";
  const log = git(repo.top, ["log", "-n", "2000", "--format=", "-p", "-U0", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--", ...names.map((n) => `:(top,glob)**/${n}`)], 10_000);
  return (log ?? "").split("\n").filter((l) => /^-(?!--)/.test(l)).join("\n");
}
const VERSION = "(?:[~^<>=v*]|\\d|workspace:|npm:|catalog:|latest|next)";

function scriptFindings(live: NumberedMemory[], repo: Repo, pkgs: any[], oldManifests: string): LintFinding[] {
  const out: LintFinding[] = [];
  const scripts = new Set(pkgs.flatMap((p) => (p.scripts && typeof p.scripts === "object" ? Object.keys(p.scripts) : [])));
  const oldScripts = new Set([...oldManifests.matchAll(new RegExp(`^-\\s*"([\\w:.-]+)":\\s*"(?!${VERSION})[^"]`, "gm"))].map((x) => x[1]!).filter((n) => !/^(?:name|description|main|module|types|type|license|author|homepage|url|directory|private)$/.test(n)));
  let targetsOnce: Set<string> | undefined;
  const oldTargets = () => (targetsOnce ??= new Set([...removedLines(repo, ["Makefile", "makefile", "GNUmakefile", "*.mk", "justfile", ".justfile"]).matchAll(/^-@?([\w-]+)(?:\s[^:=]*)?:(?!=)/gm)].map((x) => x[1]!)));
  let make: Set<string> | null | undefined;
  let just: Set<string> | null | undefined;
  for (const m of live) {
    if (!STANDING.has(m.kind)) continue;
    const named = namedScripts(m.text);
    // "make seed", "pnpm codegen": without backticks or `run`, a name counts only when git shows it was a target or script.
    for (const x of m.text.matchAll(/\b(make|just|pnpm|yarn|bun)\s+([a-z][\w-]*)(?![\w:./-])/g)) {
      const tool = x[1] === "make" || x[1] === "just" ? x[1] : ("script" as const);
      if (!named.some((n) => n.tool === tool && n.name === x[2]) && (tool === "script" ? oldScripts : oldTargets()).has(x[2]!)) named.push({ tool, name: x[2]!, shown: x[0] });
    }
    for (const s of named) {
      const clause = clauses(m.text).find((c) => c.includes(s.name)) ?? m.text;
      if (SAYS_GONE.test(clause.replaceAll(s.shown, " "))) continue;
      if (s.tool === "script") {
        if (!scripts.has(s.name)) out.push({ check: "missing-script", lines: [toLine(m)], message: `\`${s.shown}\`: ${pkgs.length ? `no package.json here has a script named \`${s.name}\`` : "there is no package.json here"}` });
        continue;
      }
      const known = s.tool === "make" ? (make ??= targets(repo, /^(?:GNUm|[Mm])akefile$|\.mk$/)) : (just ??= targets(repo, /^\.?justfile$/i));
      if (known && !known.has(s.name)) out.push({ check: "missing-script", lines: [toLine(m)], message: `\`${s.shown}\`: no ${s.tool === "make" ? "Makefile" : "justfile"} here has a target named \`${s.name}\`` });
    }
  }
  return out;
}

const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
/** Keys of a package.json that hold a version but name no package. */
const NOT_PACKAGES = new Set(["version", "node", "npm", "pnpm", "yarn", "bun", "vscode", "name"]);
/** Package names that are everyday words: read as a package only inside backticks. */
const EVERYDAY = new Set("next express config debug open request events process path glob commander forever moment validator router history classnames cookie cors helmet mocha chai joi ws uid co cluster graph image request-promise serve start build test lint format icons theme types core cli async buffer through colors chalk progress prompt prompts got ini marked mime ms node once pump queue redis sharp should table test url util uuid which".split(" "));

/** Of those, the ones "use X for" may say without meaning the package: "Use next for the button label". */
const COMMON_WORDS = new Set("next config debug open events process path glob forever buffer through colors progress prompt prompts marked once queue sharp should table test url which history cookie router graph image serve start build lint format icons theme types core cli cluster express".split(" "));

/** Packages some package.json once listed and none lists now, from git's history of those files. */
export function removedPackages(repo: Repo, pkgs: any[], oldManifests: string): Set<string> {
  const now = new Set(pkgs.flatMap((p) => [p.name, ...DEP_FIELDS.flatMap((k) => (p[k] && typeof p[k] === "object" ? Object.keys(p[k]) : []))]));
  const out = new Set<string>();
  if (!repo.git || !pkgs.length) return out;
  for (const m of oldManifests.matchAll(new RegExp(`^-\\s*"((?:@[\\w.-]+/)?[\\w.-]+)":\\s*"${VERSION}`, "gm"))) if (!now.has(m[1]!) && !NOT_PACKAGES.has(m[1]!)) out.add(m[1]!);
  return out;
}

function packageFindings(live: NumberedMemory[], repo: Repo, pkgs: any[], oldManifests: string): LintFinding[] {
  const standing = live.filter((m) => STANDING.has(m.kind));
  if (!standing.length) return [];
  const removed = removedPackages(repo, pkgs, oldManifests);
  const out: LintFinding[] = [];
  for (const name of removed) {
    const esc = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    const quoted = new RegExp(`\`${esc}\``, "i");
    // A name that is no everyday word counts wherever it stands ("state is redux"); one that is, after "use" or in backticks.
    const used = new RegExp(EVERYDAY.has(name) ? `\\b(?:use|uses|using|via)\\s+(?:the\\s+)?${esc}(?:$|\\s+(?:for|to|in|with|on)\\b)` : `(?<![\\w@/.-])${esc}(?![\\w/-]|\\.\\w)`, "i");
    for (const m of standing) {
      const clause = clauses(m.text).find((c) => (quoted.test(c) || (used.test(c) && !COMMON_WORDS.has(name))) && !NEGATED.test(c.slice(0, c.toLowerCase().indexOf(name.toLowerCase()))) && !SAYS_GONE.test(c));
      if (clause) out.push({ check: "removed-package", lines: [toLine(m)], message: `\`${name}\` was taken out of package.json and no package.json here lists it now` });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Pairs the plain check cannot read: Jev (`--jev`)

/** Jev's probability at or above which a pair is reported. */
export const CLASH_MIN = 0.7;
const PAIRS_PER_CALL = 40;
export const MAX_PAIRS = 600;

export const clashKey = (a: string, b: string) => `clash_${a}_${b}`;

export function clashNoul(a: string, b: string) {
  return noul(`Do project rules ${a} and ${b} contradict each other, so that a developer cannot follow both?`, {
    true: {
      what: "There is a piece of work both rules cover on which they tell the developer to do different things: one forbids what the other requires, or they name two different tools, values, places or ways for the same job.",
      examples: ["Log times in UTC. / Timestamps in the logs are in the office's local time."],
    },
    false: {
      what: "Both can be followed: they are about different things, one says the same as the other, one adds detail to the other, or one is an exception the other leaves room for.",
      examples: ["Log times in UTC. / Show times on the dashboard in the visitor's time zone."],
    },
  });
}

/** Ask Jev about pairs of live standing lines, those that share words first. Returns the clashes and how many pairs were left out. */
export async function jevClashes(jev: JevCaller, memories: NumberedMemory[], opts: { skip?: (a: string, b: string) => boolean; min?: number; timeoutMs?: number } = {}): Promise<{ findings: LintFinding[]; asked: number; left: number }> {
  const rows = memories.filter((m) => STANDING.has(m.kind)).map((m) => ({ m, words: new Set(keywords(m.text)) }));
  const pairs: { a: NumberedMemory; b: NumberedMemory; shared: number }[] = [];
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) {
      const [a, b] = [rows[i]!, rows[j]!];
      if (a.m.id === b.m.id || opts.skip?.(a.m.id, b.m.id) || a.m.scope !== b.m.scope || normalizeForDupe(a.m.text) === normalizeForDupe(b.m.text)) continue;
      pairs.push({ a: a.m, b: b.m, shared: [...a.words].filter((w) => b.words.has(w)).length });
    }
  pairs.sort((x, y) => y.shared - x.shared);
  const asked = pairs.slice(0, MAX_PAIRS);
  const findings: LintFinding[] = [];
  for (let i = 0; i < asked.length; i += PAIRS_PER_CALL) {
    const chunk = asked.slice(i, i + PAIRS_PER_CALL);
    const questions: Questions = {};
    for (const { a, b } of chunk) questions[clashKey(a.id, b.id)] = clashNoul(a.id, b.id);
    const inChunk = new Map(chunk.flatMap(({ a, b }) => [[a.id, a] as const, [b.id, b] as const]));
    const state = { project_rules: [...inChunk.values()].map((m) => ({ id: m.id, kind: m.kind, text: scrubSecrets(m.text) })) };
    const res = await jev.call(state, questions, { label: "lint", timeoutMs: opts.timeoutMs });
    for (const { a, b } of chunk) {
      const ans = (res.answers as Record<string, any>)[clashKey(a.id, b.id)];
      if (ans?.type !== "noul" || typeof ans.noul !== "number") throw new Error(`no answer for ${a.id} and ${b.id}`);
      if (ans.noul >= (opts.min ?? CLASH_MIN)) findings.push({ check: "clash", lines: [toLine(a), toLine(b)], p: ans.noul, message: `Jev reads these as contradicting each other (${ans.noul.toFixed(2)})${newer(a, b)}` });
    }
  }
  return { findings: findings.sort((x, y) => y.p! - x.p!), asked: asked.length, left: pairs.length - asked.length };
}

// ---------------------------------------------------------------------------------------------

export interface LintResult {
  memoryFile: string;
  /** Live lines of JEVMEM.md checked. */
  live: number;
  /** The instruction files read as well, and how many statements they hold. */
  files: { file: string; statements: number }[];
  findings: LintFinding[];
  /** Whether git's history could be read (without it, a deleted path is not told from one that was never there). */
  history: boolean;
  /** With `--jev`: pairs asked about, and pairs left out past MAX_PAIRS. */
  jev?: { asked: number; left: number };
}

/** The statements of CLAUDE.md, AGENTS.md and .cursor/rules as lines to check, each file once (AGENTS.md is often a link to CLAUDE.md). */
export function instructionLines(root: string): NumberedMemory[] {
  const real = new Map<string, string>();
  const seen = new Map<string, number>();
  return instructionStatements(root).statements.flatMap((s) => {
    let at = s.file;
    try {
      at = fs.realpathSync(path.join(root, s.file));
    } catch {
      /* as named */
    }
    if (!real.has(at)) real.set(at, s.file);
    if (real.get(at) !== s.file) return [];
    // The same sentence twice gets two ids, so that each can be named.
    const n = (seen.get(s.id) ?? 0) + 1;
    seen.set(s.id, n);
    return [{ id: n > 1 ? `${s.id}_${n}` : s.id, kind: "constraint" as const, text: s.text, ts: "", conf: 1, line: s.line, file: s.file, ...(s.scope ? { scope: s.scope.join() } : {}) }];
  });
}

/** Every check that runs on this machine, over the text of JEVMEM.md and the project's instruction files. Reads only. */
export function lintMemory(root: string, content: string, memoryFile = "JEVMEM.md"): LintResult & { memories: NumberedMemory[] } {
  const { memories, unread } = readNumbered(content);
  const own = memories.filter(isLive);
  const others = instructionLines(root);
  const live = [...own, ...others];
  const repo = readRepo(root);
  const pkgs = manifests(repo);
  const inFile = fileFindings(memories, unread);
  // A line that came back is reported once, not again as a clash with the line that replaced it.
  const back = inFile.filter((f) => f.check === "back-again").map((f) => f.lines.map((l) => l.line).join());
  const pairs = pairFindings(live).filter((f) => f.lines.some((l) => l.file) || (!back.includes(f.lines.map((l) => l.line).join()) && !back.includes([...f.lines].reverse().map((l) => l.line).join())));
  const oldManifests = removedLines(repo, ["package.json"]);
  const findings = [...inFile, ...pairs, ...pathFindings(live, repo), ...scriptFindings(live, repo, pkgs, oldManifests), ...packageFindings(live, repo, pkgs, oldManifests)];
  const shallow = repo.git && git(repo.top, ["rev-parse", "--is-shallow-repository"])?.trim() === "true";
  const files = [...new Set(others.map((o) => o.file!))].map((file) => ({ file, statements: others.filter((o) => o.file === file).length }));
  return { memoryFile, live: own.length, files, findings, history: repo.git && !shallow, memories: live };
}

const TITLES: [string, readonly LintCheck[]][] = [
  ["Rules that clash", ["clash", "back-again"]],
  ["Rules that name something that is gone", ["missing-path", "missing-script", "removed-package"]],
  ["Lines that say the same", ["duplicate"]],
  ["Problems in the file", ["unread", "same-id", "lost-successor"]],
];

export function formatLint(r: LintResult): string {
  const n = r.findings.length;
  const out = [`${r.memoryFile}: ${r.live} live line${r.live === 1 ? "" : "s"}${r.files.length ? ` and ${r.files.map((f) => `${f.statements} statement${f.statements === 1 ? "" : "s"} in ${f.file}`).join(", ")}` : ""} checked, ${n === 0 ? "nothing found" : `${n} finding${n === 1 ? "" : "s"}`}.`];
  for (const [title, checks] of TITLES) {
    const fs_ = r.findings.filter((f) => checks.includes(f.check));
    if (!fs_.length) continue;
    out.push("", `${title} (${fs_.length})`);
    for (const f of fs_) {
      for (const l of f.lines) out.push(l.file ? `  ${l.file} line ${l.line}  ${l.text.length > 160 ? l.text.slice(0, 159) + "…" : l.text}` : `  line ${l.line}${l.id ? `  ${l.id}` : ""}  ${l.kind ? `[${l.kind}] ` : ""}${l.text.length > 160 ? l.text.slice(0, 159) + "…" : l.text}`);
      out.push(`    ${f.message}`);
    }
  }
  if (r.jev) out.push("", `Jev was asked about ${r.jev.asked} pair${r.jev.asked === 1 ? "" : "s"} of rules${r.jev.left ? `; ${r.jev.left} more were left out (at most ${MAX_PAIRS} are asked, those that share words first)` : ""}.`);
  if (!r.history) out.push("", "Git's full history is not here, so a deleted file, folder or package may be missed.");
  if (n) out.push("", `Nothing was changed. \`jevmem forget <id>\` retires a line of ${r.memoryFile} you no longer want.`);
  return out.join("\n");
}
