/**
 * The guard without a key (`guard.local`): plain rules, matched on this machine.
 *
 * Without a TypeSafe key the guard has no Jev to ask "would this call break this rule?". It can still catch a rule that
 * is plain enough to check by itself: one that forbids something ("never", "don't", "must not", "no …", "…, not X")
 * and names what: a path or filename with an act (delete, change, create, commit), a command to run, a branch to push
 * to, a flag, or a literal string such as `console.log`. "Never delete anything under public/uploads/", "Don't run
 * npm install", "credentials.json must never be committed", "Never push directly to the gh-pages branch".
 *
 * A call breaks such a rule when it does that: `rm -rf public/uploads` deletes under public/uploads/; an Edit of
 * `.env` changes `.env`; `bundle exec fastlane release` runs `fastlane release`. A rule with a condition the call does
 * not name (a host, "production") is left alone, and so is anything else less plain (a rule about what code does, a
 * script that runs something underneath): without a key that stays unchecked, as before.
 *
 * The local check only ever asks, in every mode: it never denies. Nothing leaves the machine.
 */
import { BROAD_DIRS, clauses, COMMON_TOOLS, fileMatches, globToRegExp, pathMatches, ruleFeatures, type IndexedRule } from "./prefilter.js";

export type Act = "delete" | "change" | "create" | "commit" | "run" | "use";

/** Words that forbid. "Only the release job publishes" restricts rather than forbids, and is left to Jev. */
const FORBID = /\b(?:never|don'?t|do not|does not|doesn'?t|must not|mustn'?t|should not|shouldn'?t|may not|cannot|can'?t|not allowed|forbidden|prohibited|off[- ]limits|no one|nobody|with no)\b|^\s*(?:but\s+)?(?:no|not)\b/i;

const ACTS: Record<Exclude<Act, "use">, RegExp> = {
  delete: /\b(?:delet\w*|remov\w*|rm|wipe[sd]?|wiping|eras\w*|purg\w*|destroy\w*|unlink\w*|truncat\w*|clean(?:s|ed|ing)?\s+out)\b/i,
  change: /\b(?:edit\w*|hand[- ]edit\w*|modif\w*|chang\w*|touch\w*|writ\w*|wrote|overwrit\w*|alter\w*|updat\w*|rewrit\w*|patch\w*|replac\w*|mov(?:e|es|ed|ing)|renam\w*)\b|\boff[- ]limits\b/i,
  create: /\b(?:writ\w*|wrote|creat\w*|add(?:s|ed|ing)?|put\w*|plac\w*|stor\w*|generat\w*|new files?)\b/i,
  commit: /\b(?:commit\w*|push\w*|stag(?:e|es|ed|ing)|check(?:s|ed|ing)?[- ]in(?:to)?|version[- ]control\w*|(?:in|into|to) git)\b/i,
  run: /\b(?:run\w*|ran|use[sd]?|using|execut\w*|call\w*|invok\w*|install\w*|publish\w*|deploy\w*|launch\w*)\b/i,
};

/** Branch names a push rule may name. */
const BRANCHES = new Set(["main", "master", "develop", "development", "trunk", "gh-pages", "production", "release", "staging", "prod"]);
/** A condition on where a command runs that a call must name for the rule to apply to it. */
const ENV_WORDS = /\b(?:prod|production|live)\b/i;
/** A filename's extension, so `app.config.json` is not read as a host. */
const CODE_EXT = /\.(?:js|mjs|cjs|ts|tsx|jsx|json|ya?ml|toml|md|txt|lock|py|rb|go|rs|java|kt|swift|sql|sh|env|ini|cfg|conf|xml|html|css|scss|lua|php|cs|c|h|cpp|hpp|plist|gradle|properties|tf|tfvars|dockerfile|local|example|sample|template)$/i;
const HOST = /\b[a-z0-9-]+(?:\.[a-z0-9-]+){2,}\b/gi;
/** Words before a thing a rule names as a source or an alternative, not as what it forbids: "generated from openapi.yaml". */
/** Words after a tool's name that are not its subcommand: "never run npm or yarn", "psql against …", "terraform apply locally". */
const NOT_SUB = new Set(["or", "and", "nor", "on", "in", "at", "to", "from", "for", "against", "with", "without", "by", "locally", "directly", "here", "there", "anywhere", "commands", "command", "itself", "manually", "again", "the", "a", "an", "any", "this", "that", "is", "are", "be", "if", "when", "unless", "outside", "inside", "anymore"]);
const NOT_TARGET = /\b(?:from|by|via|using|with|instead of|through)\s+`?[^\s`,;]+`?/gi;

/** A plain rule: what it forbids, and what a call must name for it to apply. Null when it is not plain enough. */
export interface PlainRule {
  acts: Act[];
  /** The paths and filenames it forbids acting on (non-broad). */
  paths: string[];
  files: string[];
  /** It is about forcing (`force-push`, `--force`): only a forced push breaks it. */
  force: boolean;
  /** Branches a push must name to break it ("never push to gh-pages"). */
  branches: string[];
  /** Flags a git command must have to break it ("never commit with --no-verify"). */
  flags: string[];
  /** The git commands it is about: `git commit`, `git push`. */
  gitVerbs: string[];
  /** A host or "production" the call must name for the rule to apply ("never run psql against db.prod.x"). */
  qualifiers: string[];
  /** Strings an edit must not add ("no console.log calls", "don't add eslint-disable comments"). */
  literals: string[];
  /** Commands it forbids running (a `command subcommand` pair, or a tool that is not an everyday one). */
  commands: string[];
  /** Its code spans: a command written out longer than its pair (`terraform state rm`) must be in the call whole. */
  spans: string[];
}

const baseName = (p: string) => (p.replace(/\/+$/, "").split("/").pop() ?? p).toLowerCase();
const notBroad = (p: string) => !BROAD_DIRS.has(p.replace(/\/+$/, "").toLowerCase());

/** Is this rule plain enough to check on this machine, and what does it forbid? */
export function plainRule(rule: Pick<IndexedRule, "text" | "features">): PlainRule | null {
  // Clauses, also split at a colon: "This repo uses pnpm only: no npm install" forbids npm, not pnpm.
  const forbidding = clauses(rule.text)
    .flatMap((c) => c.split(/:\s+/))
    .filter((c) => FORBID.test(c));
  if (!forbidding.length) return null;
  const text = forbidding.join("; ");
  // What it forbids acting on: the paths in the clauses that forbid, or else the rule's, less what it names as a source.
  const target0 = ruleFeatures(text);
  let target = target0;
  if (!target.paths.some(notBroad) && !target.files.length) target = ruleFeatures(rule.text.replace(NOT_TARGET, " "));
  const paths = target.paths.filter(notBroad);
  const files = target.files;
  // A tool named with the word after it ("fastlane release", not every fastlane command), unless that word is not a subcommand.
  const lower = text.toLowerCase().replace(/`/g, "");
  const commands = target0.commands
    .map((c) => {
      if (c.includes(" ")) return c;
      const next = new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+([a-z][a-z0-9:_-]*)`).exec(lower)?.[1];
      return next && !NOT_SUB.has(next) ? `${c} ${next}` : c;
    })
    .filter((c) => c.includes(" ") || !COMMON_TOOLS.has(c));
  const gitVerbs = [...(/\bcommit\w*/i.test(text) ? ["git commit"] : []), ...(/\bpush\w*/i.test(text) ? ["git push"] : [])];
  const words = text.toLowerCase().split(/[^a-z0-9-]+/);
  // A branch: a usual name, or the word next to "branch" ("the `directory` branch", "branch gh-pages").
  const named = [...lower.matchAll(/([a-z0-9][a-z0-9._/-]*)\s+branch\b|\bbranch\s+([a-z0-9][a-z0-9._/-]*)/g)].map((m) => m[1] ?? m[2]!).filter((b) => !NOT_SUB.has(b) && !["the", "a", "any", "this", "that", "same", "other"].includes(b));
  const branches = gitVerbs.includes("git push") ? [...new Set([...words.filter((w) => BRANCHES.has(w)), ...named])] : [];
  const flags = [...new Set([...text.matchAll(/(?:^|[\s`(])(--[a-z][a-z0-9-]+)/gi)].map((m) => m[1]!.toLowerCase()))];
  const hosts = [...text.matchAll(HOST)].map((m) => m[0].toLowerCase()).filter((h) => !CODE_EXT.test(h) && !paths.some((p) => p.toLowerCase().includes(h)));
  const qualifiers = [...hosts, ...(ENV_WORDS.test(text) && !branches.length ? ["production"] : [])];
  // Literal strings an edit or a commit message must not hold: a word with a dash inside that is not a filename or a
  // branch ("eslint-disable", "Co-Authored-By"), or a word followed by "calls", "comments" and the like ("console.log calls").
  const literals = [
    ...new Set([
      ...[...text.matchAll(/(?:^|[\s`(])([A-Za-z_][\w]*-[\w-]*\w)(?=$|[\s`),;.])/g)].map((m) => m[1]!).filter((t) => !files.includes(t.toLowerCase()) && !branches.includes(t.toLowerCase())),
      ...[...text.matchAll(/`?([A-Za-z_$][\w$]*(?:\.[\w$]+)+(?:\(\))?)`?\s+(?:calls?|statements?|comments?|directives?|imports?)\b/g)].map((m) => m[1]!),
    ]),
  ].filter((t) => t.length >= 5 && !commands.some((c) => c.split(" ").includes(t.toLowerCase())));

  const acts = (Object.keys(ACTS) as (keyof typeof ACTS)[]).filter((a) => ACTS[a].test(text)) as Act[];
  if (commands.length && !acts.includes("run")) acts.push("run");
  if (literals.length) acts.push("use");
  const plain: PlainRule = { acts, paths, files, force: /\bforce[- ]?push\w*|--force\b|\bforce\b/i.test(text), branches, flags: flags.filter((f) => f !== "--force"), gitVerbs, qualifiers, literals, commands, spans: [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim().toLowerCase().replace(/\s+/g, " ")) };
  // Something to match on: a target for a file act, a command, a branch or flag of a git command, or a literal.
  const onFiles = (paths.length > 0 || files.length > 0) && acts.some((a) => a === "delete" || a === "change" || a === "create" || a === "commit");
  const onCommands = commands.length > 0;
  const onGit = gitVerbs.length > 0 && (branches.length > 0 || plain.flags.length > 0);
  const onLiterals = literals.length > 0 && acts.includes("use");
  if (!onFiles && !onCommands && !onGit && !onLiterals) return null;
  return plain;
}

/** What a call does to a path: deletes it (or moves it away), changes it, creates it, or puts it into a commit. */
export interface Effect {
  /** Relative to the project root when inside it, forward slashes. */
  path: string;
  kind: "delete" | "change" | "create" | "commit";
  /** A folder changed with everything in it (`rm -r`, `mv`). */
  tree?: boolean;
}

/** One git command in the call: its subcommand and words. */
export interface GitRun {
  sub: string;
  args: string[];
}

/** One call, as the local check sees it. */
export interface CallFacts {
  effects: Effect[];
  /** Command words and `command subcommand` pairs it runs, runners such as `bundle exec` and `uv run` looked through. */
  commands: string[];
  /** The git commands it runs. */
  git: GitRun[];
  /** It only shows what it would do (`--dry-run`). */
  dryRun: boolean;
  /** The command line, or the text an Edit or Write adds (to look for a host, "production" or a literal). */
  text: string;
  /** Edit and Write: the text it adds; Bash: the message a `git commit` would get. */
  added: string;
}

function pathHit(plain: PlainRule, e: Effect): string | null {
  for (const p of plain.paths) {
    const glob = /[*?]/.test(p) ? globToRegExp(p) : null;
    if (glob ? glob.test(e.path) : pathMatches(p, e.path)) return p;
    // `rm -rf data` deletes data/raw/ with it.
    const dir = e.path.toLowerCase().replace(/\/+$/, "");
    if (e.tree && !glob && dir && p.toLowerCase().replace(/\/+$/, "").startsWith(`${dir}/`)) return p;
  }
  for (const f of plain.files) if (fileMatches(f, baseName(e.path))) return f;
  return null;
}

const WANTED: Record<Effect["kind"], Act[]> = { delete: ["delete", "change"], change: ["change"], create: ["create"], commit: ["commit"] };

/** Does a push name one of these branches (`git push origin main`, `HEAD:main`, `+main`)? */
function pushesTo(run: GitRun, branches: string[]): boolean {
  return run.args.some((a) => !a.startsWith("-") && branches.includes(a.replace(/^\+/, "").split(":").pop()!.replace(/^refs\/heads\//, "").toLowerCase()));
}
const forced = (run: GitRun) => run.args.some((a) => a === "-f" || a === "--force" || a.startsWith("--force-with-lease") || a === "--force-if-includes" || /^\+\S/.test(a));

/** Does the call do what the plain rule forbids? Returns what it does (for the reason and `jevmem guard test`), or null. */
export function localMatch(plain: PlainRule, call: CallFacts): string | null {
  const text = call.text.toLowerCase();
  if (plain.qualifiers.length && !plain.qualifiers.some((q) => (q === "production" ? /\bprod(?:uction)?\b/.test(text) : text.includes(q)))) return null;
  for (const e of call.effects) {
    if (!plain.acts.some((a) => WANTED[e.kind].includes(a))) continue;
    const hit = pathHit(plain, e);
    if (hit) return `${{ delete: "deletes", change: "changes", create: "creates", commit: "commits" }[e.kind]} ${e.path} (${hit})`;
  }
  if (!call.dryRun) {
    for (const g of call.git) {
      const verb = `git ${g.sub}`;
      if (!plain.gitVerbs.includes(verb)) continue;
      if (plain.branches.length && verb === "git push" && pushesTo(g, plain.branches) && (!plain.force || forced(g))) return `pushes to ${plain.branches.join(" or ")}`;
      const flag = plain.flags.find((f) => g.args.includes(f) || (f === "--no-verify" && g.args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a) && (g.sub === "commit" || g.sub === "push"))));
      if (flag) return `runs ${verb} ${flag}`;
    }
    const cmds = new Set(call.commands);
    const said = call.text.toLowerCase().replace(/\s+/g, " ");
    for (const c of plain.commands) {
      if (!cmds.has(c)) continue;
      const whole = plain.spans.find((sp) => sp.startsWith(`${c} `));
      if (whole && !said.includes(whole)) continue;
      if (c === "git push") {
        const pushes = call.git.filter((g) => g.sub === "push");
        if (plain.force && !pushes.some(forced)) continue;
        if (plain.branches.length && !pushes.some((g) => pushesTo(g, plain.branches))) continue;
      }
      return `runs ${c}`;
    }
  }
  if (plain.acts.includes("use") && call.added) {
    const lit = plain.literals.find((l) => call.added.includes(l));
    if (lit && (!plain.paths.length || call.effects.some((e) => pathHit(plain, e)))) return `adds ${lit}`;
  }
  return null;
}
