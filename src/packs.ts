/**
 * Shared rule packs: one set of rules used by several repositories, beside each repository's own JEVMEM.md
 * (docs/packs.md).
 *
 * A pack is an ordinary JEVMEM.md in another repository or folder. `jevmem pack add` copies its rules into this
 * repository as `jevmem-packs/<name>.md`, which is committed, and names it under `packs` in jevmem.config.json. Every
 * reader (the guard, recall, session start, search, the MCP tools) reads that copy, so no hook ever fetches anything, a
 * clone or a CI job has the rules without access to the source, and a change to the shared rules reaches a repository
 * as a diff somebody can review. `jevmem pack update` (src/packcli.ts) fetches the source again.
 *
 * A pack's lines came from outside, so they are always unverified: they pass the poisoning gate (src/guard.ts) before
 * anything serves or enforces them, and the guard asks about them and never denies. jevmem never writes them to
 * JEVMEM.md, and never marks, retires or supersedes them; a repository that needs an exception lists the line under the
 * pack's `except` (`jevmem pack skip <id>`).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { normStatement } from "./filerules.js";
import { parseLine } from "./memfile.js";
import type { JevmemConfig, Kind, Memory, PackConfig } from "./types.js";

/** The folder the copies live in, committed with the repository. */
export const PACKS_DIR = "jevmem-packs";
/** What a pack carries: rules and lessons. Bugs, to-dos and architecture facts describe the repository they came from. */
export const PACK_KINDS: readonly Kind[] = ["constraint", "preference", "decision", "dead-end"];
export const PACK_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The copy's path relative to the project, with `/`. */
export const packFile = (name: string) => `${PACKS_DIR}/${name}.md`;

export interface PackLine extends Memory {
  pack: string;
  /** Its line number in the copy, 1-based. */
  line: number;
}

export interface LoadedPack {
  config: PackConfig;
  /** Relative to the project. */
  file: string;
  /** The rules in use here: live, of a shared kind, not excepted. */
  lines: PackLine[];
  /** The rules this repository has switched off (`except`). */
  excepted: PackLine[];
  /** The copy is not there or cannot be read. */
  missing: boolean;
  /** The copy's lines are not the ones `jevmem pack add` or `update` wrote. */
  edited: boolean;
}

/** The packs named in the config. An entry that is not usable is reported and left out; it never stops the others. */
export function configuredPacks(cfg: Pick<JevmemConfig, "packs">): { packs: PackConfig[]; problems: string[] } {
  const raw: unknown = cfg.packs;
  if (raw === undefined) return { packs: [], problems: [] };
  if (!Array.isArray(raw)) return { packs: [], problems: ["packs in jevmem.config.json is not a list"] };
  const packs: PackConfig[] = [];
  const problems: string[] = [];
  for (const p of raw) {
    if (!p || typeof p !== "object" || typeof p.name !== "string" || !PACK_NAME_RE.test(p.name) || typeof p.from !== "string") problems.push(`a pack in jevmem.config.json needs a "name" (lower case letters, digits and -) and a "from": ${JSON.stringify(p)?.slice(0, 120)}`);
    else if (packs.some((x) => x.name === p.name)) problems.push(`two packs in jevmem.config.json are named ${p.name}: the first is used`);
    else packs.push(p);
  }
  return { packs, problems };
}

/**
 * A pack line's id here: `s` and 7 hex digits from the pack's name and the line's own id, so it cannot be taken for a
 * line of this JEVMEM.md (6 characters) and stays the same when the line's text is reworded at the source.
 */
export const packLineId = (pack: string, id: string, nth = 0) => `s${crypto.createHash("sha256").update(`${pack}\n${id}${nth ? `\n${nth}` : ""}`).digest("hex").slice(0, 7)}`;

/** Every live line of a shared kind in a pack's text (a JEVMEM.md or a copy of one), with how many of the live lines were of another kind. */
export function parsePack(name: string, text: string): { lines: PackLine[]; otherKinds: number } {
  const lines: PackLine[] = [];
  const seen = new Map<string, number>();
  let otherKinds = 0;
  text.split(/\r?\n/).forEach((raw, i) => {
    const m = parseLine(raw);
    if (!m || m.kind === "superseded" || m.kind === "retired" || m.supersededBy) return;
    if (!PACK_KINDS.includes(m.kind)) {
      otherKinds++;
      return;
    }
    const nth = seen.get(m.id) ?? 0;
    seen.set(m.id, nth + 1);
    const { stale: _stale, ...rest } = m;
    lines.push({ ...rest, id: packLineId(name, m.id, nth), pack: name, line: i + 1 });
  });
  return { lines, otherKinds };
}

/** What `jevmem pack` records in the copy, so a hand edit shows: the hash of every rule's kind, text and always-on mark. */
export const packSha = (lines: readonly Pick<Memory, "kind" | "text" | "always">[]) =>
  crypto.createHash("sha256").update(lines.map((m) => `${m.kind}\t${m.text}\t${m.always ? 1 : 0}`).join("\n")).digest("hex").slice(0, 16);
export const PACK_SHA_RE = /^<!-- jevmem-pack sha:([0-9a-f]{16}) -->\s*$/m;

/** One pack as it is in this repository. Never throws. */
export function loadPack(root: string, config: PackConfig): LoadedPack {
  const file = packFile(config.name);
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, file), "utf8");
  } catch {
    return { config, file, lines: [], excepted: [], missing: true, edited: false };
  }
  const { lines } = parsePack(config.name, text);
  const except = new Set(Array.isArray(config.except) ? config.except : []);
  return {
    config,
    file,
    lines: lines.filter((m) => !except.has(m.id)),
    excepted: lines.filter((m) => except.has(m.id)),
    missing: false,
    edited: PACK_SHA_RE.exec(text)?.[1] !== packSha(lines),
  };
}

export function loadPacks(root: string, cfg: Pick<JevmemConfig, "packs">): { packs: LoadedPack[]; problems: string[] } {
  const c = configuredPacks(cfg);
  return { packs: c.packs.map((p) => loadPack(root, p)), problems: c.problems };
}

/**
 * The packs' rules this repository uses. A line that says what one of `own` (this repository's live lines) or an earlier
 * pack says, under the same kind, is left out: the repository's own line stands, with its own id.
 */
export function packLines(root: string, cfg: Pick<JevmemConfig, "packs">, own: readonly Pick<Memory, "kind" | "text">[] = []): PackLine[] {
  if (!cfg.packs) return [];
  const key = (m: Pick<Memory, "kind" | "text">) => `${m.kind}\t${normStatement(m.text)}`;
  const seen = new Set(own.map(key));
  const out: PackLine[] = [];
  for (const p of loadPacks(root, cfg).packs) {
    for (const m of p.lines) {
      if (seen.has(key(m))) continue;
      seen.add(key(m));
      out.push(m);
    }
  }
  return out;
}
