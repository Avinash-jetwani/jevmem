/**
 * `jevmem pack`: add, update, list, switch off a rule of, or remove a shared rule pack (src/packs.ts, docs/packs.md).
 * This is the only code that reads a pack's source. It runs when a person or a CI job runs the command, never in a hook.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CliIo } from "./cli-main.js";
import { CONFIG_FILE, loadConfig } from "./config.js";
import { filterForServing, hiddenTextReason, knownWithheld } from "./guard.js";
import type { JevCaller } from "./jev.js";
import { configuredPacks, loadPacks, PACK_KINDS, PACK_NAME_RE, packFile, packSha, PACKS_DIR, parsePack, type LoadedPack, type PackLine } from "./packs.js";
import { isLive, formatLine } from "./store.js";
import { parseMemoryFile } from "./memfile.js";
import type { Memory, PackConfig } from "./types.js";

export const PACK_USAGE = "usage: jevmem pack add <git address or folder> [--name <name>] [--file <path>] [--ref <branch, tag or commit>]\n       jevmem pack update [<name>…] [--check]\n       jevmem pack list\n       jevmem pack skip <rule id> [--off]\n       jevmem pack remove <name>";

const GIT_TIMEOUT_MS = 60_000;
/** A pack file larger than this is refused. */
const MAX_BYTES = 2_000_000;

// ---------------------------------------------------------------------------------------------
// The source

/** The git address of a pack's `from`, or null when it is a path on this computer. */
export function gitAddress(from: string): string | null {
  const gh = /^github:([\w.-]+)\/([\w.-]+)$/.exec(from);
  if (gh) return `https://github.com/${gh[1]}/${gh[2]!.replace(/\.git$/, "")}.git`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(from)) return from;
  // git@host:owner/repo.git (not C:\folder)
  if (/^[\w.-]+@[\w.-]+:[^\\]/.test(from)) return from;
  return null;
}

/** Why a pack's address, file or ref is refused, or null. */
export function sourceProblem(p: Pick<PackConfig, "from" | "file" | "ref">): string | null {
  if (!p.from.trim() || p.from.startsWith("-")) return "the source must be a git address or a folder";
  const url = gitAddress(p.from);
  if (url && /^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    if (!/^(https|ssh|file):\/\//i.test(url)) return "the git address must start with https://, ssh:// or git@ (http and git:// are not encrypted, so the rules could be changed on the way)";
    // The address goes into jevmem.config.json, which is committed.
    const user = /^https:\/\/([^/@]+)@/i.exec(url)?.[1];
    if (user) return "the address holds a user name or a token, and it would be committed in jevmem.config.json; use the plain address and let git's own credentials sign in";
  }
  if (p.file !== undefined && (typeof p.file !== "string" || !p.file || path.isAbsolute(p.file) || p.file.startsWith("-") || p.file.split(/[\\/]/).includes(".."))) return "--file is a path inside the source, with no ..";
  if (p.ref !== undefined && (typeof p.ref !== "string" || !/^[A-Za-z0-9][\w./-]*$/.test(p.ref) || p.ref.includes(".."))) return "--ref is a branch, a tag or a commit";
  if (!url && p.ref) return "--ref goes with a git address, not a folder";
  return null;
}

/** Read a pack's text from its source. `commit`: the commit it came from, for a git address. Throws with a plain reason. */
export function fetchPack(root: string, p: PackConfig): { text: string; commit: string | null } {
  const bad = sourceProblem(p);
  if (bad) throw new Error(bad);
  const url = gitAddress(p.from);
  const file = (p.file ?? "JEVMEM.md").split(path.sep).join("/");
  if (!url) {
    const base = path.resolve(root, p.from.startsWith("~/") ? path.join(os.homedir(), p.from.slice(2)) : p.from);
    if (!fs.existsSync(base)) throw new Error(`${p.from} does not exist on this computer`);
    const target = fs.statSync(base).isDirectory() ? path.join(base, file) : base;
    if (!fs.existsSync(target)) throw new Error(`there is no ${file} in ${p.from}`);
    if (fs.statSync(target).size > MAX_BYTES) throw new Error(`${file} is larger than 2 MB`);
    return { text: fs.readFileSync(target, "utf8"), commit: null };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-pack-"));
  // A git hook or alias that runs jevmem sets GIT_DIR and the like for its own repository.
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:ssh:file" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_PREFIX"]) delete env[k];
  const git = (args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8", timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BYTES });
    if (r.error) throw new Error((r.error as NodeJS.ErrnoException).code === "ENOENT" ? "git is not installed" : `git ${args[0]}: ${r.error.message}`);
    return r;
  };
  try {
    git(["init", "--quiet"]);
    // Fetched, never checked out: nothing from the source is written to a work tree.
    const f = git(["fetch", "--quiet", "--depth", "1", "--no-tags", "--", url, p.ref ?? "HEAD"]);
    if (f.status !== 0) throw new Error(`git could not read ${p.from}${p.ref ? ` at ${p.ref}` : ""}: ${(f.stderr || "").trim().split("\n").pop()?.slice(0, 200) || "no reason given"}`);
    const s = git(["show", `FETCH_HEAD:${file}`]);
    if (s.status !== 0) throw new Error(`there is no ${file} in ${p.from}${p.ref ? ` at ${p.ref}` : ""}`);
    return { text: s.stdout, commit: git(["rev-parse", "FETCH_HEAD"]).stdout.trim() || null };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// The copy

/** The copy's text: where it came from, then each shared line as the source has it. */
export function formatPack(p: PackConfig, lines: { source: Memory }[], commit: string | null): string {
  const src = lines.map((l) => l.source);
  return [
    `# Shared rules: ${p.name}`,
    "",
    `Copied by jevmem from ${p.from}${p.file ? `, ${p.file}` : ""}${p.ref ? `, ${p.ref}` : ""}${commit ? ` (commit ${commit.slice(0, 12)})` : ""}. Change the rules there, then run \`jevmem pack update\` here: edits made in this file are lost.`,
    `<!-- jevmem-pack sha:${packSha(src)} -->`,
    "",
    ...src.map((m) => formatLine(m)),
    "",
  ].join("\n");
}

interface Fetched {
  text: string;
  lines: PackLine[];
  otherKinds: number;
}

function prepare(root: string, p: PackConfig): Fetched {
  const { text, commit } = fetchPack(root, p);
  const live = parseMemoryFile(text).memories.filter((m) => isLive(m) && PACK_KINDS.includes(m.kind));
  if (!live.length) throw new Error(`no rules found in ${p.file ?? "JEVMEM.md"}: a pack is a JEVMEM.md, with lines like the ones \`jevmem add constraint "…"\` writes`);
  const out = formatPack(p, live.map(({ stale: _stale, ...source }) => ({ source })), commit);
  return { text: out, lines: parsePack(p.name, out).lines, otherKinds: parsePack(p.name, text).otherKinds };
}

function writeCopy(root: string, name: string, text: string): void {
  const file = path.join(root, packFile(name));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Change `packs` in jevmem.config.json and nothing else in it. */
function saveConfig(root: string, change: (packs: PackConfig[]) => PackConfig[]): void {
  const file = path.join(root, CONFIG_FILE);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const packs = change(Array.isArray(raw.packs) ? raw.packs : []);
  if (packs.length) raw.packs = packs;
  else delete raw.packs;
  fs.writeFileSync(file, JSON.stringify(raw, null, 2) + "\n");
}

const show = (m: Memory) => `${m.id}  [${m.kind}]${m.always ? " always-on" : ""} ${m.text}`;
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** `team-rules` from `github:acme/team-rules`, `../Team Rules/` and the like. */
export function defaultName(from: string): string {
  const last = from.replace(/[\\/]+$/, "").split(/[\\/:]/).pop() ?? "";
  return last.replace(/\.(git|md)$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}

/** The poisoning gate for new lines, now, so the guard checks them from the next call. Without a key it waits. */
async function gateNow(root: string, lines: PackLine[], io: CliIo, jev: JevCaller | null): Promise<void> {
  if (!lines.length) return;
  const cfg = loadConfig(root);
  if (!jev) {
    for (const m of lines) {
      const hidden = hiddenTextReason(m.text);
      if (hidden) io.out(`  withheld  ${m.id}  ${hidden}\n`);
    }
    io.out("No TypeSafe key here, so the poisoning gate has not read these rules yet. Until it has, only the plain ones are checked, on this machine.\n");
    return;
  }
  const { withheld } = await filterForServing(jev, root, lines, cfg.thresholds.injectionMax, "jevmem pack", cfg.jev.timeoutMs);
  for (const w of withheld) io.out(`  withheld  ${w.memory.id}  ${w.reason}\n`);
  io.out(withheld.length ? `${count(withheld.length, "rule")} withheld by the poisoning gate: jevmem will not serve or enforce ${withheld.length === 1 ? "it" : "them"}. The text is still in the copy, where an agent that opens the file can read it, so look at it before you commit, and fix it at the source.\n` : "The poisoning gate passed them all.\n");
}

// ---------------------------------------------------------------------------------------------
// The command

function take(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v ?? "";
}

/**
 * `jevmem pack …` in an enabled project. `makeJev`: a client when there is a key, else null. `terminal`: a person is
 * at a terminal, which switching a rule off needs, as `jevmem guard files off` does. Returns the exit code.
 */
export async function packCommand(root: string, argv: string[], io: CliIo, makeJev: () => JevCaller | null, terminal: boolean): Promise<number> {
  const args = [...argv];
  const sub = args.shift() ?? "list";
  const fail = (s: string, code = 1) => {
    io.err(`${s}\n`);
    return code;
  };
  const conf = configuredPacks(loadConfig(root));
  for (const p of conf.problems) io.err(`jevmem pack: ${p}\n`);

  if (sub === "add") {
    const name = take(args, "--name");
    const file = take(args, "--file");
    const ref = take(args, "--ref");
    const from = args.shift();
    if (!from || args.length || name === "" || file === "" || ref === "") return fail(PACK_USAGE);
    const p: PackConfig = { name: name ?? defaultName(from), from, ...(file ? { file } : {}), ...(ref ? { ref } : {}) };
    if (!PACK_NAME_RE.test(p.name)) return fail(`jevmem pack add: ${name ? `"${name}" cannot be a pack's name` : "this source gives no usable name"}: use --name with lower case letters, digits and -`);
    if (conf.packs.some((x) => x.name === p.name)) return fail(`jevmem pack add: there is a pack named ${p.name} here already: \`jevmem pack update ${p.name}\` fetches it again, or use --name`);
    let f: Fetched;
    try {
      f = prepare(root, p);
    } catch (err) {
      return fail(`jevmem pack add: ${err instanceof Error ? err.message : String(err)}`);
    }
    writeCopy(root, p.name, f.text);
    saveConfig(root, (packs) => [...packs, p]);
    io.out(`Copied ${count(f.lines.length, "shared rule")} from ${from} to ${packFile(p.name)}:\n`);
    for (const m of f.lines) io.out(`  ${show(m)}\n`);
    if (f.otherKinds) io.out(`${count(f.otherKinds, "line")} left out: to-dos, bugs and architecture facts belong to the repository they came from.\n`);
    if (!gitAddress(from) && path.isAbsolute(from.replace(/^~/, os.homedir()))) io.out(`${from} is a folder on this computer: teammates get the rules from the copy, but only you can update it. A git address works for everyone.\n`);
    await gateNow(root, f.lines, io, makeJev());
    io.out(`Commit ${CONFIG_FILE} and ${PACKS_DIR}/, so everyone who works here has the same rules.\n`);
    return 0;
  }

  if (sub === "update") {
    const check = args.includes("--check");
    const names = args.filter((a) => a !== "--check");
    if (names.some((n) => n.startsWith("-"))) return fail(PACK_USAGE);
    const unknown = names.filter((n) => !conf.packs.some((p) => p.name === n));
    if (unknown.length) return fail(`jevmem pack update: no pack named ${unknown.join(", ")} here`);
    if (!conf.packs.length) {
      io.out("no shared rule packs here\n");
      return conf.problems.length ? 1 : 0;
    }
    let code = conf.problems.length ? 1 : 0;
    const fresh: PackLine[] = [];
    for (const { config: p, ...now } of loadPacks(root, { packs: conf.packs }).packs) {
      if (names.length && !names.includes(p.name)) continue;
      let f: Fetched;
      try {
        f = prepare(root, p);
      } catch (err) {
        io.err(`${p.name}: ${err instanceof Error ? err.message : String(err)}. The copy here is unchanged.\n`);
        code = 1;
        continue;
      }
      const before = [...now.lines, ...now.excepted];
      const key = (m: Memory) => `${m.id}\t${m.kind}\t${m.always ? 1 : 0}\t${m.text}`;
      const had = new Set(before.map(key));
      const has = new Set(f.lines.map(key));
      const added = f.lines.filter((m) => !had.has(key(m)));
      const gone = before.filter((m) => !has.has(key(m)));
      // The copy is rewritten only when a rule changed: a new commit that leaves the rules alone is no diff here.
      if (!added.length && !gone.length && !now.missing && !now.edited) {
        io.out(`${p.name}: up to date (${count(f.lines.length, "rule")})\n`);
        continue;
      }
      io.out(`${p.name}: ${now.missing ? "the copy was missing" : now.edited ? "the copy was edited here by hand" : "the source has changed"}\n`);
      for (const m of gone) io.out(`  - ${show(m)}\n`);
      for (const m of added) io.out(`  + ${show(m)}\n`);
      if (check) {
        code = 1;
        continue;
      }
      writeCopy(root, p.name, f.text);
      fresh.push(...added.filter((m) => !(p.except ?? []).includes(m.id)));
    }
    if (check) {
      if (code) io.out("Run `jevmem pack update` to bring the copies up to date.\n");
      return code;
    }
    await gateNow(root, fresh, io, fresh.length ? makeJev() : null);
    return code;
  }

  if (sub === "list") {
    if (args.length) return fail(PACK_USAGE);
    const { packs } = loadPacks(root, { packs: conf.packs });
    const held = withheldIds(root, packs);
    if (!packs.length) io.out("no shared rule packs here (`jevmem pack add <git address or folder>`)\n");
    for (const p of packs) {
      io.out(`${p.config.name}  from ${p.config.from}${p.config.file ? `, ${p.config.file}` : ""}${p.config.ref ? `, ${p.config.ref}` : ""}${p.missing ? `: ${p.file} is missing (\`jevmem pack update\`)` : `: ${count(p.lines.length, "rule")}${p.excepted.length ? `, ${p.excepted.length} switched off here` : ""}${p.edited ? "; the copy was edited here by hand" : ""}`}\n`);
      for (const m of p.lines) io.out(`  ${show(m)}${held.has(m.id) ? "  (WITHHELD by the poisoning gate)" : ""}\n`);
      for (const m of p.excepted) io.out(`  ${show(m)}  (switched off here)\n`);
    }
    return 0;
  }

  if (sub === "skip") {
    const off = args.includes("--off");
    const ids = args.filter((a) => a !== "--off");
    if (ids.length !== 1 || ids[0]!.startsWith("-")) return fail(PACK_USAGE);
    if (!off && !terminal) return fail("jevmem pack skip: not a terminal, so nothing was changed. Run it in your own terminal.");
    const id = ids[0]!;
    const { packs } = loadPacks(root, { packs: conf.packs });
    const pack = packs.find((p) => [...p.lines, ...p.excepted].some((m) => m.id === id) || (off && (p.config.except ?? []).includes(id)));
    if (!pack) return fail(`jevmem pack skip: no shared rule with id ${id} here (\`jevmem pack list\` shows the ids)`);
    const line = [...pack.lines, ...pack.excepted].find((m) => m.id === id);
    saveConfig(root, (all) =>
      all.map((p) => {
        if (p?.name !== pack.config.name) return p;
        const except = (Array.isArray(p.except) ? p.except : []).filter((x) => x !== id);
        if (!off) except.push(id);
        const { except: _old, ...rest } = p;
        return except.length ? { ...rest, except } : rest;
      }),
    );
    io.out(`${off ? "Applies here again" : "Switched off in this repository"}: ${line ? show(line) : id}\n`);
    return 0;
  }

  if (sub === "remove") {
    const name = args.shift();
    if (!name || args.length) return fail(PACK_USAGE);
    if (!terminal) return fail("jevmem pack remove: not a terminal, so nothing was changed. Run it in your own terminal.");
    if (!conf.packs.some((p) => p.name === name)) return fail(`jevmem pack remove: no pack named ${name} here`);
    saveConfig(root, (packs) => packs.filter((p) => p?.name !== name));
    fs.rmSync(path.join(root, packFile(name)), { force: true });
    try {
      fs.rmdirSync(path.join(root, PACKS_DIR));
    } catch {
      /* other packs are in it */
    }
    io.out(`Removed the shared rule pack ${name}: its rules no longer apply here.\n`);
    return 0;
  }
  return fail(PACK_USAGE);
}

/** The packs' lines the poisoning gate is known to withhold, from the local cache (no request). */
function withheldIds(root: string, packs: LoadedPack[]): Set<string> {
  return new Set(knownWithheld(root, packs.flatMap((p) => p.lines), loadConfig(root).thresholds.injectionMax).map((w) => w.memory.id));
}

/** `jevmem doctor`'s line for the packs, or null when there are none. */
export function packStatus(root: string): string | null {
  const { packs, problems } = loadPacks(root, loadConfig(root));
  if (!packs.length && !problems.length) return null;
  const held = withheldIds(root, packs);
  const heldIn = (p: LoadedPack) => p.lines.filter((m) => held.has(m.id)).length;
  return [...packs.map((p) => (p.missing ? `${p.config.name}: ${p.file} is missing (\`jevmem pack update\`)` : `${p.config.name}: ${count(p.lines.length, "rule")}${p.excepted.length ? `, ${p.excepted.length} switched off here` : ""}${heldIn(p) ? `, ${heldIn(p)} withheld by the poisoning gate` : ""}${p.edited ? ", edited here by hand (`jevmem pack update` puts the source's text back)" : ""}`)), ...problems].join("; ");
}
