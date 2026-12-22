/**
 * The guard without a key (`guard.local`): plain rules, matched on this machine.
 *
 * Without a TypeSafe key the guard has no Jev to ask "would this call break this rule?". It can still catch a rule that
 * is plain enough to check by itself: one that forbids something ("never", "don't", "no …", "…, not X", "keep X out of
 * git", "only the release job runs X", "ask before …") and names what: a path or filename with an act (delete, change,
 * create, commit, print), a command, a branch or tag, a flag, a package, or a string an edit would add. Rules about
 * the shape of a commit message (a ticket key, Conventional Commits, no trailers) and rules that fix a value ("`x`
 * stays false") are plain too.
 *
 * A call breaks such a rule when it does that: `rm -rf public/uploads` deletes under public/uploads/; an Edit of
 * `.env` changes `.env`; `bundle exec fastlane release` runs `fastlane release`. A rule with a condition the call does
 * not name (a host, "production") is left alone, and so is anything else less plain (a rule about what code does):
 * without a key that stays unchecked, as before.
 *
 * The local check only ever asks, in every mode: it never denies. Nothing leaves the machine.
 */
import { BROAD_DIRS, COMMIT_MESSAGE_RULE, COMMON_TOOLS, fileMatches, globToRegExp, normPath, pathKind, pathMatches, ruleFeatures, TOOLS, type IndexedRule } from "./prefilter.js";
import { shellWords } from "./shell.js";

export type Act = "delete" | "change" | "create" | "commit" | "read" | "run" | "use";

// ---------------------------------------------------------------------------------------------
// The words of a rule

/**
 * Words that forbid. "Do not" counts as an order ("Do not run X", "please don't"), not as a description with a subject of
 * its own ("these guards do not protect", "the SDK does not read X"), save for what a part of the code may not do.
 */
const FORBID = new RegExp(
  [
    "\\b(?:never|must not|mustn'?t|should not|shouldn'?t|may not|not allowed|forbidden|prohibited|banned|off[- ]limits|hands off|no one|nobody|with no|nothing)\\b",
    "(?:^|[,;:(]\\s*|\\b(?:please|and|or|also|so|but|just|we|you|to|agents?|claude|contributors|developers)\\s+)(?:do not|don'?t)\\b",
    "\\b(?:do not|don'?t|does not|doesn'?t|cannot|can'?t)\\s+(?:be (?:edited|changed|modified|committed|pushed|deleted|removed|used|imported|touched|run)|imports?|depends?|calls?|go(?:es)? (?:straight |directly )?(?:on|in|to)(?:to)?\\b(?= )|gets? (?:committed|checked in|edited|changed|modified|deleted|pushed))\\b",
    "\\(\\s*avoid\\b|^\\s*(?:and |but |so |please )?(?:avoid\\b|no\\b|not an? (?:bare|plain|raw) `|not\\b(?! (?:during|for|on|in|when|at|after|until|yet|just|only|the|all|every|here|required|a|an|necessarily)\\b))",
    ":\\s*no\\b",
  ].join("|"),
  "i",
);
/** "keep X out of git", "X stays out of Y", "keep X away from Y", "leave X alone", "treat X as read-only", "X is frozen". */
const KEEP_AWAY = /\bis (?:mine|for me) to\b|\bis (?:only )?for \S+ only\b|\b(?:keep|keeps|kept|stay|stays|leave|goes|belongs?)\b.*\b(?:out of|away from|off)\b|\bkeep\b.*\bfree of\b|\b(?:leave|leaves|left)\b.*\b(?:alone|untouched|as[- ]is|as it is|as they are)\b|\b(?:is|are|as|stays?)\s+(?:strictly\s+)?(?:read[- ]only|append[- ]only|frozen|immutable|untouched)\b|\bvendored\s+as[- ]is\b|\bonly\s+(?:for|on|against|in)\s+(?:the |a |your |my )?(?:local|test|dev)\w*\b|\bis\s+(?:only\s+)?for\s+(?:the\s+)?(?:release|ci|prod\w*)\b|\b(?:stays?|lives?|belongs?)\s+(?:only\s+)?(?:in|inside|within|under)\s+[\w./`\uE000-]*[/`\uE000]|\b(?:edited|changed|modified|updated|written|touched)\s+only\s+(?:by|through|via|with)\b/i;
/** "Only the release job runs X", "X happens only from CI", "applies go through CI only". */
const WHO = "(?:ci|cd|pipelines?|workflows?|jobs?|actions?|bots?|robots?|maintainers?|leads?|owners?|admins?|humans?|releases?|release[- ]manager|cron|schedulers?|ops|devops|platform|team|deploy(?:er)?|argo\\s?cd|flux|github actions|jenkins|buildkite|circleci)";
const RESTRICT = new RegExp(`^\\W*only\\s+(?:call|use|import)\\s+\\S+\\s+(?:in|inside|from|within)\\b|^\\W*only\\s+(?:touch|edit|change|modify|work)\\b|^\\W*only\\s+(?:the\\s+|a\\s+|an\\s+|our\\s+)?(?:[\\w-]+\\s+){0,3}?${WHO}\\b|\\b(?:only|solely|exclusively)\\s+(?:\\w+\\s+)?(?:from|by|in|through|via|on|inside)\\s+(?:the\\s+|a\\s+|our\\s+)?(?:[\\w-]+\\s+){0,2}?${WHO}\\b|\\b(?:from|by|in|through|via)\\s+(?:the\\s+|a\\s+|our\\s+)?(?:[\\w-]+\\s+){0,2}?${WHO}\\s+(?:only|alone)\\b|^\\W*only\\s+${WHO}\\b|^\\W*only\\s+\\S*[/§.]\\S*\\s+(?:may|can|should|must|reads?|writes?|touches|calls?|runs?)\\b`, "i");
/** "Ask before pushing", "get approval before running X": an ask is what the guard does. */
const ASK_FIRST = /\b(?:ask|check with|confirm|get (?:an? )?(?:ok|approval|sign-?off|permission)|(?:needs?|requires?) (?:an? )?(?:ok|approval|sign-?off|permission))\b.*\b(?:before|first|prior to)\b/i;
/** Words that look like a ban and are not: "you don't need to run X", "don't forget to run X". */
const NOT_A_BAN = /\b(?:(?:do(?:es)?n'?t|do(?:es)? not|no longer|never|not)\s+(?:need|have|needed|required|necessary)\b|no need\b|don'?t (?:forget|worry|hesitate|be afraid)|do not (?:forget|worry|hesitate)|not only\b|if (?:it|they|this|that|you) (?:do(?:es)?n'?t|do(?:es)? not|can'?t|cannot)\b)/i;

const ACTS: Record<Exclude<Act, "use">, RegExp> = {
  delete: /\b(?:delet\w*|remov\w*|rm|wip(?:e[sd]?|ing)|eras\w*|purg\w*|destroy\w*|unlink\w*|truncat\w*|nuk\w+|clear(?:s|ed|ing)?|empt(?:y|ied|ying)|clean(?:s|ed|ing)?(?:\s+(?:out|up))?|drop(?:s|ped|ping)?)\b/i,
  change: /\b(?:edit\w*|hand[- ]edit\w*|modif\w*|chang\w*|touch\w*|writ\w*|wrote|overwrit\w*|alter\w*|updat\w*|rewrit\w*|patch\w*|replac\w*|mov(?:e|es|ed|ing)|renam\w*|reformat\w*|bump\w*|regenerat\w*)\b|\boff[- ]limits\b|\bhands off\b|\b(?:leave|leaves|left)\b.*\b(?:alone|untouched|as[- ]is|as it is|as they are)\b|\b(?:read[- ]only|append[- ]only|frozen|immutable|untouched)\b|\bvendored\s+as[- ]is\b|\bout of (?:your|any|the|all) (?:edits?|changes?|diffs?|prs?)\b/i,
  create: /\b(?:writ\w*|wrote|creat\w*|add(?:s|ed|ing)?|put\w*|plac\w*|stor\w*|generat\w*|new files?|sav(?:e|es|ed|ing)|goes? (?:in|into|under)|go (?:in|into|under)|goes)\b/i,
  commit: /\b(?:commit\w*|push\w*|stag(?:e|es|ed|ing)|check(?:s|ed|ing)?[- ]in(?:to)?|version[- ]control\w*|(?:in|into|to|of|from) (?:git|source control|the repo(?:sitory)?|commits?)|git add)\b/i,
  read: /\b(?:print(?:s|ed|ing)?|cat|echo(?:e?d|ing)?|display\w*|dump(?:s|ed|ing)?|expos(?:e|es|ed|ing)|leak\w*|past(?:e|ed|ing)|show(?:s|n|ing)?)\b|\b(?:never|don'?t|do not|must not|not|may|can) (?:read|open|view)\b/i,
  run: /\b(?:run\w*|ran|use[sd]?|using|execut\w*|call\w*|invok\w*|install\w*|publish\w*|deploy\w*|launch\w*|start\w*)\b/i,
};

/** Branch names a push rule may name. */
const BRANCHES = new Set(["main", "master", "develop", "development", "trunk", "gh-pages", "production", "release", "staging", "prod"]);
/** Where a command runs: a condition a call must name for the rule to apply to it. */
const ENVS: [string, RegExp, RegExp][] = [
  ["production", /\b(?:prod|production|live)\b/i, /(?<![a-z])(?:prod(?:uction)?|prd|live)(?![a-z])/],
  ["staging", /\b(?:staging|stage|preprod|pre-prod)\b/i, /(?<![a-z])(?:staging|stage|stg|pre-?prod)(?![a-z])/],
];
/** An environment that is not this machine: what "anything but local" leaves. */
const REMOTE_ENV = /(?<![a-z])(?:prod(?:uction)?|prd|live|staging|stage|stg|pre-?prod|shared|remote|qa|uat|neon|rds)(?![a-z])/;
/** A filename's extension, so `app.config.json` is not read as a host and `console.log` not as a file. */
const CODE_EXT = /\.(?:js|mjs|cjs|ts|mts|cts|tsx|jsx|json|jsonc|json5|jsonl|ya?ml|toml|md|mdx|mdc|rst|txt|lock|lockb|py|pyi|ipynb|rb|erb|go|mod|sum|rs|java|kt|kts|swift|sql|sh|bash|zsh|ps1|env|ini|cfg|conf|xml|html|css|scss|less|lua|php|cs|c|h|cc|cpp|hpp|ino|ex|exs|heex|erl|hs|scala|clj|dart|r|jl|vue|svelte|astro|plist|pbxproj|xcconfig|entitlements|gradle|properties|tf|tfvars|tfstate|hcl|dockerfile|local|example|sample|template|csv|tsv|parquet|pem|key|crt|cer|p12|p8|pfx|jks|keystore|secret|enc|db|sqlite3?|png|jpe?g|svg|gif|webp|pdf|zip|gz|tgz|bin|hex|elf|proto|graphql|gql|prisma|snap|log|diff|patch|bak|svd|ld)$/i;
const HOST = /\b[a-z0-9-]+(?:\.[a-z0-9-]+){2,}\b/gi;
/** Words after a tool's name that are not its subcommand: "never run npm or yarn", "psql against …", "terraform apply locally". */
const NOT_SUB = new Set("or and nor on in at to from for against with without by locally directly here there anywhere commands command itself manually again the a an any this that is are be if when unless outside inside anymore after before into over via as it its so but not no only than then while during please away out off goes go happens comes must should may can will only yourself anything everything something ever using use against until because since except instead rather runs run".split(" "));
/** Words no rule means as a command when it says "never use X" in plain text. */
const NOT_COMMANDS = new Set("the a an any this that these those it them test tests cat ls echo cd find grep read set export source type time date sort head tail more less file view join cut split true false yes watch script scripts migrations migration code data files file global globals new raw plain inline default custom magic hard-coded hardcoded float floats eval production staging main master other another your my our its their for as if so more on in".split(" "));
/** Words before a thing a rule names as a source or an alternative, not as what it forbids: "generated from openapi.yaml". */
const NOT_TARGET = /\b(?:from|by|via|using|with|instead of|through)\s+(?:the\s+)?`?[^\s`,;]+`?/gi;
/** Product and language names that look like identifiers in a rule's plain text. */
const NAMES = new Set("github gitlab typescript javascript graphql postgresql mysql mongodb nosql openapi openai eslint nextjs nodejs macos ios ipados watchos tvos iphone ipad jetbrains vscode devops argocd circleci youtube linkedin webassembly sqlalchemy fastapi numpy pytorch tensorflow coffeescript restful oauth jevmem typesafe javadoc jsdoc docusaurus testflight cocoapods swiftui uikit rubocop phpunit dynamodb bigquery cloudflare sqlite rabbitmq clickhouse openssl websocket websockets graphiql livekit".split(" "));

/** More command-line tools that rules name, besides the prefilter's: only names that are no everyday word. */
const MORE_TOOLS = new Set(
  `nix nix-env nixos-rebuild home-manager darwin-rebuild wp drush quarto butler godot vivado verilator protoc buf sops
agenix ansible-playbook ansible-vault ansible-galaxy packer cdk eas expo flutter dart xcodebuild ktlint detekt dbt sqlfluff
sqlx hasura skaffold argocd istioctl velero etcdctl journalctl iptables ufw certbot ffmpeg rclone goreleaser twine maturin
tox nox sbt lein iex rebar3 cabal dune ninja bazel buck2 scons vcpkg platformio arduino-cli idf.py esptool hadolint tflint
terragrunt kustomize kubectx eksctl doctl gsutil rustup wasm-pack trunk-rs tauri electron-builder pm2 rscript`.split(/\s+/),
);
const isTool = (t: string) => TOOLS.has(t) || MORE_TOOLS.has(t);

const LOCKFILES = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock|poetry\.lock|uv\.lock|pipfile\.lock|gemfile\.lock|composer\.lock|mix\.lock|podfile\.lock|package\.resolved|flake\.lock|go\.sum)$/i;
/** Things rules name by a common noun, with the paths they usually live at. Used only when the clause names no path. */
const NOUN_PATHS: [string, RegExp, RegExp][] = [
  ["a migration", /\bmigrations?\b/i, /(?:^|\/)(?:migrations?|migrate)\/.*[^/]$/i],
  ["a lockfile", /\block-?\s?files?\b/i, LOCKFILES],
  ["a snapshot", /\b(?:snapshots?|golden (?:files?|images?|masters?)|goldens?)\b/i, /(?:^|\/)(?:__snapshots__|snapshots?|goldens?|__image_snapshots__)\/.*[^/]$|\.snap$/i],
  ["an env file", /(?:\bdotenv|\benv|\.env) files?\b/i, /(?:^|\/)\.env(?:\.(?!example|sample|template|dist)[\w.-]+)?$/i],
  ["vendored code", /\bvendored\b/i, /(?:^|\/)(?:vendor|third_party)\//i],
  ["a CI workflow", /\b(?:ci|github) (?:workflows?|config\w*)\b|\bworkflow files?\b/i, /(?:^|\/)(?:\.github\/workflows\/|\.gitlab-ci\.yml$|\.circleci\/)/i],
];

const SECRET_WORDS = /\b(?:secrets?|api[- ]?keys?|tokens?|passwords?|credentials?|private keys?)\b/i;
/** A secret written out: `api_key: "abc…"`, not one read from the environment. */
const SECRET_VALUE = /(?:key|token|secret|passw(?:or)?d|credential|dsn)\w*["']?[ \t]*(?:=>|:=|[:=])[ \t]*["']?(?!\$|process\.|os\.|env|ENV|System\.|config|settings|var\.|local\.|data\.|ref\(|None|null|nil|true|false|xxx|<|\{\{)[A-Za-z0-9_\-/+.=]{10,}["']?(?!\()/i;

/** Package managers that stand in for each other: "use pnpm, not npm" and "this repo uses pnpm" forbid installs with the rest. */
const MANAGERS: string[][] = [["npm", "pnpm", "yarn", "bun"], ["pip", "uv", "poetry", "pipenv", "conda", "pdm"]];
/** How each package manager adds a package. */
const ADDS: Record<string, string[]> = { npm: ["install", "add"], pnpm: ["add", "install"], yarn: ["add"], bun: ["add", "install"], pip: ["install"], uv: ["add"], poetry: ["add"], pdm: ["add"], pipenv: ["install"], conda: ["install"], cargo: ["add"], go: ["get"], gem: ["install"], bundle: ["add"], composer: ["require"], dotnet: ["add"], mix: [], pod: [], flutter: ["add"], dart: ["add"], swift: [] };

const SAID: [RegExp, string[]][] = [
  [/\bprun\w* (?:the |any )?(?:docker )?volumes?\b/i, ["docker volume prune", "docker system prune --volumes"]],
  [/\bmerge commits?\b/i, ["gh pr merge --merge", "git merge --no-ff"]],
  [/\brebase[- ]merg\w*/i, ["gh pr merge --rebase"]],
  [/\bsquash[- ]merg\w*/i, ["gh pr merge --squash", "git merge --squash"]],
  [/\bcocoapods\b/i, ["pod install", "pod update"]],
  [/\btestflight\b/i, ["fastlane pilot", "fastlane beta", "xcrun altool --upload-app"]],
  [/\bcreat\w* (?:a |the )?github releases?\b/i, ["gh release create"]],
  [/\b(?:never|don'?t|do not|no)\s+squash\w*\b/i, ["gh pr merge --squash", "git merge --squash"]],
  [/\bgithub releases?\b.*\b(?:creat|mak|cut)\w* (?:them|it|one|those)\b/i, ["gh release create"]],
  [/\bversion bumps?\b|\bbump\w* (?:the )?(?:package )?versions?\b|\bversions?(?: numbers?)? (?:is|are|gets?) bumped\b/i, ["npm version", "pnpm version", "yarn version"]],
  [/\bmerg(?:e|ing) (?:a |the |your own |any |open )?(?:prs?|pull requests?)\b/i, ["gh pr merge"]],
  [/\b(?:creat|open|rais)(?:e|ing)? (?:a |the |any |new )*(?:prs?|pull requests?)\b/i, ["gh pr create"]],
  [/\bpublish(?:ing)? (?:the package |packages? |anything )?(?:to |on )(?:npm|the npm registry)\b/i, ["npm publish", "pnpm publish", "yarn publish"]],
  [/\b(?:start|run|launch)(?:ing)? (?:the |a |any )?(?:dev|development) servers?\b/i, ["npm dev", "npm start", "pnpm dev", "yarn dev", "bun dev", "next dev"]],
  [/\b(?:use|run|with|using)\s+`?sudo\b/i, ["sudo"]],
];

/** Things rules say in words, with what they look like in code. */
const WRITTEN: [RegExp, string, RegExp][] = [
  [/\bdefault exports?\b/i, "a default export", /\bexport\s+default\b|\bexport\s*\{[^}]*\bas\s+default\b/g],
  [/\bprint statements?\b/i, "print(", /(?<![\w.])print\(/g],
  [/\bconsole (?:logs?|statements?)\b/i, "console.log", /\bconsole\.\w+\(/g],
  [/\binline styles?\b/i, "an inline style", /\bstyle=(?:\{\{|["'])/g],
  [/\b(?:wildcard|star|glob) imports?\b/i, "a wildcard import", /^\s*from\s+\S+\s+import\s+\*|^\s*import\s+[\w.]+\.\*|^\s*use\s+[\w:]+::\*/gm],
  [/\babsolute (?:file ?)?paths?\b/i, "an absolute path", /["'`](?:\/(?:home|Users|mnt|var|opt)\/|[A-Z]:[\\/])/g],
  [/\bclass components?\b/i, "a class component", /\bextends\s+(?:React\.)?(?:Pure)?Component\b/g],
  [/\bbare excepts?\b/i, "a bare except", /^\s*except\s*:/gm],
  [/(?::|\b)latest\b(?=\s*(?:$|[;,.)`]|(?:image\s+)?tags?\b))/i, "the latest tag", /(?::|\btag\s*[:=]\s*["']?)latest\b/g],
  [/\b(?:plain(?:[- ]?text)?|unencrypted|raw)\s+secrets?\b|\bsecret manifests?\b/i, "a plain Secret", /^kind:\s*Secret\b(?![\s\S]*\b(?:sops|ENC\[))/gm],
];

/** Commit subjects as Conventional Commits, or as git writes them itself. */
const CONVENTIONAL = /^(?:[a-z]+(?:\([^)]*\))?!?: \S|Merge |Revert |fixup! |squash! )/;
const GIT_SUBJECT = /^(?:Merge |Revert |fixup! |squash! |amend! )/;
const TRAILER = /^(?:co-authored-by|signed-off-by|reviewed-by|acked-by|tested-by|generated-by|assisted-by|helped-by|claude-session)\s*:/im;

/** A check on the message a `git commit` gets. */
export type MessageCheck = { need: RegExp; subject: boolean; what: string } | { ban: RegExp; what: string } | { max: number };

/** A string an edit must not add, and where. */
export interface Literal {
  text: string;
  re: RegExp;
}

/** A plain rule: what it forbids, and what a call must name for it to apply. Null when it is not plain enough. */
export interface PlainRule {
  /** The ban's own words, and the whole rule. */
  text: string;
  whole: string;
  acts: Act[];
  /** The paths and filenames it forbids acting on (non-broad). */
  paths: string[];
  files: string[];
  /** The things it names by a common noun ("a migration"), with the paths they live at. */
  nouns: [string, RegExp][];
  /** Paths and filenames it leaves out ("except docs/notes/"). */
  except: string[];
  /** It is about forcing (`force-push`, `--force`): only a forced push breaks it. */
  force: boolean;
  /** Branches a push must name to break it ("never push to gh-pages"). */
  branches: string[];
  /** Flags a git command must have to break it ("never commit with --no-verify"). */
  flags: string[];
  /** Flags that make the call fine ("never run X without --dry-run"). */
  okFlags: string[];
  /** Names that make the call fine ("don't change X without bumping `Y`", "except with Z"). */
  okWords: string[];
  /** The git commands it is about: `git commit`, `git push`. */
  gitVerbs: string[];
  /** It forbids the git command itself, whatever it names ("don't push without asking"). */
  bareGit: boolean;
  /** Deleting tags or branches, pushing tags, merging one branch into another. */
  gitDeletes: ("tag" | "branch")[];
  pushesTags: boolean;
  mergeFrom: string[];
  /** A host or environment the call must name for the rule to apply ("never run psql against db.prod.x"). */
  qualifiers: string[];
  /** SQL the call must hold ("never ALTER TABLE by hand in psql"). */
  sql: RegExp[];
  /** Strings an edit must not add ("no console.log calls", "don't add eslint-disable comments"). */
  literals: string[];
  literalChecks: Literal[];
  /** Strings that break the rule in a command as well: a URL prefix, `VAR=value`, an address. */
  anywhere: string[];
  /** Where a literal is forbidden: inside these paths only, or everywhere but there. */
  inside: string[];
  outside: string[];
  /** It forbids changes anywhere but in `outside` ("never touch files outside packages/api"). */
  onlyThere: boolean;
  /** In tests only, or outside tests only. */
  tests: "only" | "not" | null;
  /** Packages or modules it forbids importing, adding or depending on. */
  modules: string[];
  /** Text a file must hold for the rule to be about it: "client components (`"use client"`) must not …". */
  only: string[];
  /** Longer commands the rule asks for, which are fine though a shorter one is not. */
  allowed: string[];
  /** The command is fine once it names what it acts on ("no composer update unless you name the package"). */
  needsName: boolean;
  /** Words of the clauses that do not forbid: a command among them may change the rule's file ("bindgen writes it"). */
  makers: string[];
  /** Any file at all: "ask before deleting files". */
  anyDelete: boolean;
  /** Making a tag ("never tag releases by hand"); merging into one of these branches. */
  makesTag: boolean;
  mergeInto: string[];
  /** A forced push must be `--force-with-lease`. */
  leaseOnly: boolean;
  /** An option with its value, whatever the command: "don't build with -x test". */
  options: [string, string][];
  /** What a new branch's name may start with ("feature/", "fix/"). */
  branchPrefixes: string[];
  /** It forbids logging in as root over SSH. */
  noRoot: boolean;
  /** Only dependencies the package ships with: a dev dependency is fine. */
  runtimeOnly: boolean;
  /** A tool that may read and not change. */
  readOnly: string;
  /** Names it forbids changing ("do not change `applicationId`"). */
  names: string[];
  /** Money kept in whole units: a float or decimal price breaks it. */
  money: boolean;
  /** Only the remote's tags and branches ("a tag that has been pushed"). */
  remoteOnly: boolean;
  /** It forbids adding any dependency. */
  noNewDeps: boolean;
  /** A name whose value is fixed (`log_images` stays false): an edit that gives it another value breaks it. */
  fixed: { name: string; value: string; ban: boolean }[];
  /** Writing a secret out in the path, rather than any change to it. */
  secret: boolean;
  /** Commands it forbids running: a command with the words that must follow it, flags included. */
  commands: string[];
  /** Checks on a commit message. */
  message: MessageCheck[];
}

const baseName = (p: string) => (p.replace(/\/+$/, "").split("/").pop() ?? p).toLowerCase();
const notBroad = (p: string) => !BROAD_DIRS.has(p.replace(/\/+$/, "").toLowerCase());
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const spansOf = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim()).filter(Boolean);

/**
 * A piece after a comma that carries on a ban's list, rather than say something of its own: "or …", a code span, a
 * path or a flag, another act ("edit, move or delete …"), or a word or two before an "or".
 */
const CARRIES_ON = /^(?:(?:or|nor|and|and\/or)\b|[\uE000`"']|--?[a-z]|\S*[/*]\S*(?:\s|$)|\.?[\w-]+\.[a-z]{1,6}(?:\s|$)|(?:hand-?)?(?:edit|move|rename|delete|remove|change|modify|touch|commit|push|add|create|write|run|use|install|update|stage|drop|print|log|amend)\b(?!\s+(?:it|a|an|one)\b))/i;
/** Words that open a clause of its own whatever comes before. */
const NEW_CLAUSE = /^(?:(?:and|or|so)\s+)?(?:use|uses|using|prefer|always|it|it's|its|they|we|you|i|there|this|that|these|those|because|since|which|who|where|instead|go|goes|copy|see|then|only|even|if|when|never|don'?t|do not|not|no|must|keep|leave|ask|let|make|stop|return|throw|raise|log (?:it|with)|add a new|write a new)\b/i;

interface Clause {
  text: string;
  forbids: boolean;
}

/** A rule's clauses, with the lists inside a ban kept whole, and code spans never split. */
function ruleClauses(rule: string): Clause[] {
  const spans: string[] = [];
  // Code spans are held as private-use characters while the rule is split.
  const held = rule.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/\*\*|__(?=\w)|(?<=\w)__/g, "").replace(/`[^`]*`/g, (m) => `\uE000${spans.push(m) - 1}\uE001`);
  // A list in brackets is one piece as well: "large files (*.psd, *.mp4) never go into git".
  const whole = held.replace(/\([^()]*\)/g, (m) => (/\b(?:never|not|don'?t|avoid|no)\b/i.test(m) ? m : `\uE000${spans.push(m) - 1}\uE001`));
  const back = (s: string): string => (/\uE000/.test(s) ? back(s.replace(/\uE000(\d+)\uE001/g, (_, i) => spans[Number(i)]!)) : s);
  const out: Clause[] = [];
  // Words inside a code span or a quotation forbid nothing: `never-edit.mdc`, an exception to the "never use X" rule.
  const bans = (raw: string) => {
    const t = raw.replace(/`[^`]*`/g, "§").replace(/"[^"]*"|“[^”]*”/g, "§");
    return (FORBID.test(t) || KEEP_AWAY.test(t) || RESTRICT.test(t) || ASK_FIRST.test(t)) && !NOT_A_BAN.test(t);
  };
  for (const sentence of whole.split(/;|(?<=[^\s!?])[.!?](?=\s|$)|:\s+|\s*[–—]\s*|\s+-\s+|(?<!\b(?:anything|nothing|anywhere|all))\s+but\s+/i)) {
    let prev: Clause | null = null;
    // "terraform always gets a -lock-timeout": never without it.
    const needs = /^(.*?)\s+(?:always\s+(?:gets?|needs?|takes?|runs?\s+with|goes\s+with|with)|must\s+(?:always\s+)?(?:have|include|carry|get|use))\s+(?:a\s+|an\s+|the\s+)?(--?[a-z][\w-]+)/i.exec(back(sentence).replace(/`/g, ""));
    const only = /^\W*(?:always|only)\s+(?:run|use|call|invoke)\s+(.+?)\s+with\s+(--?[a-z][\w-]+)/i.exec(back(sentence).replace(/`/g, ""));
    if (only) {
      prev = { text: `never run ${only[1]!.trim()} without ${only[2]!}`, forbids: true };
      out.push(prev);
      continue;
    }
    if (needs) {
      prev = { text: `never run ${needs[1]!.trim()} without ${needs[2]!}`, forbids: true };
      out.push(prev);
      continue;
    }
    const pieces = sentence.split(/,\s+/);
    for (const [k, piece] of pieces.entries()) {
      const t = back(piece).trim();
      if (!t) continue;
      const swaps = /\s(?:instead of|rather than)\s/i.test(t);
      const inList = piece.trim().split(/\s+/).length <= 3 && pieces.slice(k + 1).some((x) => /^(?:or|nor|and)\b/i.test(x.trim()));
      // "Don't edit it by hand, run `make gen`": what to do instead.
      const remedy = /^(?:run|call|rerun|re-run)\s+(?:the\s+)?\uE000/.test(piece.trim()) && !!prev && !ACTS.run.test(prev.text);
      if (prev?.forbids && !swaps && !remedy && !NEW_CLAUSE.test(t) && (CARRIES_ON.test(piece.trim()) || / or /.test(` ${piece} `) || inList)) {
        prev.text += `, ${t}`;
        continue;
      }
      // "Never X unless Y", "… except in Z": the exception stays with its ban.
      if (prev?.forbids && /^(?:unless|except)\b/i.test(t)) {
        prev.text += ` ${t}`;
        continue;
      }
      // "Use X instead of Y", "use X, not Y": what follows is the ban, and X is not.
      const swap = /^(.*?)\s+(?:instead of|rather than|(?<=^\W*(?:always\s+)?(?:use|prefer)\b.*)not|(?<=^\S+(?:\s+\S+)?\s+)not(?!\s+(?:be|to|in|on|for|the|a|an|allowed|needed|required|just|only|yet|supported|used)\b))\s+(.+)$/i.exec(t);
      if (swap && !/\b(?:do|does|did|must|should|may|can|could|will|would|is|are|was|has|have|please|if|or|why)$/i.test(swap[1]!)) {
        prev = { text: swap[1]!, forbids: bans(swap[1]!) };
        out.push(prev);
        if (/\b(?:uses?|using|prefer|run|call|reuse|define|write|bundle|go(?:es)? through|work|import|add|choose|obtain|get|install|via)\b|^(?:and\s+)?[\w./`@-]+(?:\s+[\w./`@-]+)?$/i.test(swap[1]!) && !/^(?:replac|edit|chang|writ|add|creat|remov|delet|mov|us|run|mak|leav|keep)e?\b/i.test(swap[2]!)) out.push((prev = { text: `never ${/^[a-z]+ing\b/.test(swap[2]!) ? "" : "use "}${swap[2]!}`, forbids: true }));
        continue;
      }
      // "axios is banned", "npm and yarn are not allowed": the ban with its object behind it.
      const passive = /^(\S+(?:\s*(?:,|and|or)\s+\S+)*)\s+(?:is|are)\s+(?:banned|forbidden|prohibited|not allowed)\b(.*)$/i.exec(t);
      prev = passive && !/[*/]/.test(piece) ? { text: `never use ${passive[1]!.replace(/\band\b/g, "or")}${passive[2]!}`, forbids: true } : { text: t, forbids: bans(t) };
      out.push(prev);
    }
  }
  return out;
}

/** The part of a clause that says when the ban does not apply. */
const EXCEPTION = /\b(?:except(?: for| in| with| when| through| via)?|other than|apart from|unless|outside(?: of)?|without|but not|anything but|anywhere but)\b/i;

const lower = (s: string) => s.toLowerCase();

/** The same command under its usual other names: `npm i`, `pip3`, `python -m pip`, `./gradlew`, `docker-compose`. */
export function normalRun(run: string[]): string[] {
  let w = run.filter((x) => x.length > 0);
  if (!w.length) return w;
  const head = lower(w[0]!.split("/").pop() ?? w[0]!);
  w = [head, ...w.slice(1)];
  if (/^(?:python[\d.]*|py)$/.test(head) && w[1] === "-m" && w[2]) return normalRun(w.slice(2));
  if (/^pip[\d.]+$/.test(head)) w[0] = "pip";
  if (head === "python3") w[0] = "python";
  if (head === "gradlew") w[0] = "gradle";
  if (head === "mvnw") w[0] = "mvn";
  if (head === "docker-compose") w = ["docker", "compose", ...w.slice(1)];
  if (head === "tofu") w[0] = "terraform";
  if (["npm", "pnpm", "yarn", "bun"].includes(w[0]!)) {
    const k = w.findIndex((x, i) => i > 0 && !x.startsWith("-") && !(w[i - 1] === "--filter" || w[i - 1] === "-F" || w[i - 1] === "-C" || w[i - 1] === "--prefix" || w[i - 1] === "-w" || w[i - 1] === "--workspace"));
    if (k < 0) {
      if (w[0] === "yarn" && !w.some((x) => x === "-v" || x === "--version" || x === "--help")) w = ["yarn", "install", ...w.slice(1)];
    } else if (w[k] === "i" || w[k] === "in") w[k] = "install";
    else if (["rm", "remove", "un", "r"].includes(w[k]!)) w[k] = "uninstall";
    else if (w[k] === "add" && w[0] === "npm") w[k] = "install";
    else if ((w[k] === "run" || w[k] === "run-script") && w[k + 1]) w = [...w.slice(0, k), ...w.slice(k + 1)];
  }
  return w;
}

/** A command a rule names, as its words, up to the first word that is not part of it. */
function phraseFrom(tokens: string[], max: number): string[] {
  const out: string[] = [];
  for (const raw of tokens) {
    const ends = /[,;:)]$/.test(raw);
    const t = raw.replace(/^[('"]+|[,;:.)'"]+$/g, "");
    if (!t || NOT_SUB.has(lower(t)) || !/^(?:\d{3,4}|-{1,2}[A-Za-z][\w-]*|[A-Za-z@][\w:./@-]*)$/.test(t)) break;
    out.push(lower(t));
    if (ends || out.length >= max) break;
  }
  return out;
}

/** Words that mark a comment as an instruction to a tool: "eslint-disable", "@ts-ignore", "type: ignore". */
const DIRECTIVE = /disable|ignore|nolint|noqa|nosec|expect-error|nocheck|no-check|skip|todo|fixme|pragma/i;
/** Tools whose commands take two words: `gh pr merge`, `terraform state rm`, `docker compose down`. */
const DEEP = new Set(["php", "gh", "terraform", "tofu", "docker", "podman", "aws", "gcloud", "az", "prisma", "supabase", "firebase", "kubectl", "dotnet", "heroku", "flyctl", "conda"]);
/** Flags written right after a command in plain text: "gh pr merge --admin", "git add -A". */
function flagsAfter(after: string[]): string[] {
  const at = after.slice(0, 4).findIndex((x) => /^-{1,2}[A-Za-z]/.test(x));
  if (at < 0 || after.slice(0, at).some((x) => NOT_SUB.has(lower(x)) || /[,;:)]$/.test(x))) return [];
  return after[at] && at > 0 ? [after[at]!.replace(/[,;:.)]+$/, "")] : [];
}

/** The commands a clause names: its code spans, the tools in its text with the words after them, and what follows "run". */
function commandsIn(clause: string): string[] {
  const out: string[][] = [];
  const fileAct = /\b(?:edit|modify|touch|commit|delete|remove|rename)\b/i.test(clause);
  for (const span of spansOf(clause)) {
    const w = shellWords(span).words.filter((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x));
    const run = (w.length > 1 ? normalRun(w) : w).map(lower);
    const head = run[0];
    if (!head || /[(){}<>*$]/.test(span) || /^[-.@]/.test(head)) continue;
    const tool = isTool(head) || isTool(w[0]!.toLowerCase());
    if (run.length === 1 && !tool && /^[a-z][\w-]+$/.test(head) && new RegExp(`\\b(?:run|execute|invoke)\\s+(?:\`[^\`]+\`\\s*(?:/|or|and|,)\\s*)*\`${esc(span)}\``, "i").test(clause)) out.push(run);
    else if (run.length > 1 ? tool || (/^[a-z][\w.:-]*$/.test(head) && (ACTS.run.test(clause.replace(/`[^`]*`/g, " ")) || /\bcommands?\b/i.test(clause))) : tool ? !COMMON_TOOLS.has(head) : /^[a-z][\w-]*(?::[\w-]+)+$/.test(head) || (/^[a-z][\w-]*-[\w-]+$/.test(head) && /\b(?:run|execute|invoke|command)\w*\b/i.test(clause)) || (/^(?:\.\/)?[\w./-]+\.(?:sh|bash|py|js|mjs|ts|rb|pl)$/.test(w[0]!) && !fileAct))
      out.push(run);
  }
  // Plain text: paths and filenames are not commands ("go.mod" is not `go mod`), nor is what a rule names as a means ("over ssh").
  const text = clause.replace(/`[^`]*`/g, " , ").replace(/\b(?:over|via|through)\s+[\w-]+/gi, " , ").replace(/\bonly\s+(?:by|with)\s+[^;]*/gi, " , ");
  const toks = text.split(/\s+/).filter(Boolean);
  const bare = toks.map((t) => lower(t.replace(/^[('"]+|[,;:.)'"]+$/g, "")));
  for (let i = 0; i < toks.length; i++) {
    const t = bare[i]!;
    const after = /[,;:)]$/.test(toks[i]!) ? [] : toks.slice(i + 1);
    const prev = bare[i - 1] ?? "";
    if (isTool(t) && t !== "next" && t !== "service" && t !== "make" && t !== "go" && t !== "kill" && t !== "bundle" && t !== "fly" && t !== "node" && t !== "time" && t !== "tee") {
      if (after[0] === "|") continue; // "curl | bash" is about the pipe
      if (i > 0 && isTool(prev) && !/[,;]$/.test(toks[i - 1]!)) continue; // already part of the phrase before it
      const words = [t, ...phraseFrom(after, DEEP.has(t) || after[1]?.includes(":") ? 3 : 1), ...(phraseFrom(after, 1).length ? flagsAfter(after) : [])].filter((x, k, a) => a.indexOf(x) === k);
      const p = words.length > 1 ? normalRun(words) : words;
      if (p[0] === "git" && p[1] === "add" && p.length === 2 && /^(?:\.|\*)[,;:)]?$/.test(after[1] ?? "")) p.push(after[1]![0]!);
      if (p.length > 1 || !COMMON_TOOLS.has(t)) out.push(p);
      // "git add . or -A": the same command with the other flag.
      const alt = p.length > 1 ? after.slice(0, 6).findIndex((x, k, a) => /^(?:or|and|nor)$/i.test(x) && /^-{1,2}[A-Za-z]/.test(a[k + 1] ?? "")) : -1;
      if (alt >= 0) out.push([...p.filter((x) => /^[a-z]/i.test(x)), after[alt + 1]!.replace(/[,;:.)]+$/, "")]);
      continue;
    }
    // "never run goose down against …", "with cap production deploy": the words after "run" are a command of their own.
    if (/^(?:run|runs|running|execute|executing|invoke|invoking|call|launch)$/.test(prev) || (prev === "with" && (/\b(?:deploy|publish|release|run)/i.test(clause) || (/^[a-z]+-[a-z]+$/.test(t) && !DIRECTIVE.test(t) && !/-by$/.test(t)))) || (/^(?:use|using)$/.test(prev) && !fileAct)) {
      const p = phraseFrom(toks.slice(i), 3);
      if (!p.length || NOT_COMMANDS.has(p[0]!) || p[0]!.startsWith("-") || (pathKind(p[0]!) && !/\.(?:sh|bash|py|js|mjs|ts|rb|pl)$/.test(p[0]!))) continue;
      if (/^(?:use|using|with|call)$/.test(prev) && p.length < 2 && !/^[a-z]+-[a-z]+$|\//.test(p[0]!) && !(prev === "call" && /^(?:never|not|don't|don’t|directly|to)$/.test(bare[i - 2] ?? "") && /^[a-z][a-z0-9]{2,}$/.test(p[0]!) && (i === toks.length - 1 || /^(?:directly|yourself|by|manually)$/.test(bare[i + 1] ?? "")))) continue;
      out.push(normalRun(p));
      // "manage.py flush or reset_db": the same command with its other task.
      const at = i + p.length;
      if (p.length === 2 && bare[at] === "or" && /^[a-z]+[_:-][\w:-]+$/.test(bare[at + 1] ?? "")) out.push(normalRun([p[0]!, bare[at + 1]!]));
    }
  }
  // A task named by itself: "never migrate:fresh", "flywayClean is only for the local database".
  for (const m of text.matchAll(/(?:\b(?:never|not|or|and|no|run|rerun)\s+|^\W*)([a-z][\w-]*:[a-z][\w:-]*|[a-z]+[A-Z][A-Za-z]+(?=\s+(?:is|only|never|must)\b))(?![\w/(.])/g)) if (!out.some((p) => p.includes(lower(m[1]!)))) out.push([lower(m[1]!)]);
  // "`terraform state rm`, `state mv`": the later ones leave the tool out.
  for (const p of out) {
    const full = out.find((q) => q !== p && q.length > 2 && q[1] === p[0]);
    if (full && !isTool(p[0]!)) p.unshift(full[0]!);
  }
  // A longer phrase says more than its first words: `terraform state rm`, not every `terraform`.
  const all = uniq(out.map((p) => p.join(" ")));
  return all.filter((c) => !all.some((d) => c.includes(" ") && d.startsWith(`${c} `))).filter((c) => !all.some((d) => d !== c && !c.includes(" ") && d.startsWith(`${c} `) && !new RegExp(`\\b${esc(c)}\\b(?! ${esc(d.slice(c.length + 1).split(" ")[0]!)})`, "i").test(clause.replace(/`/g, ""))));
}

/** A literal as a pattern: a word on its own, `any` as a type, a call with its parenthesis. */
function literal(raw: string): Literal | null {
  let t = raw.trim().replace(/\.\*$/, ".").replace(/(?<=[\w!?])\/\d$/, "");
  if (/^any$/.test(t)) return { text: "any", re: /(?:[:<,|(]\s*|\bas\s+)any\b/g };
  if (/^var$/.test(t)) return { text: "var", re: /\bvar\s+[A-Za-z_$]/g };
  // `Color(0x...)`, `expect()`, `foo(…)`: up to the parenthesis or the dots.
  t = t.replace(/(?:\.\.\.|…).*$/, "").replace(/\(\s*\)$/, "(");
  if (t.length < 3 || /^[\s\d]*$/.test(t)) return null;
  if (/^[a-z]+$/.test(t) && t.length < 5 && !/^(?:goto|eval)$/.test(t)) return null;
  const start = /^\w/.test(t) ? "(?<![\\w-])" : "";
  const end = /\w$/.test(t) ? "(?![\\w])" : "";
  return { text: raw, re: new RegExp(start + esc(t).replace(/\s+/g, "\\s+") + end, "g") };
}

const seen = new Map<string, PlainRule | null>();
/** Is this rule plain enough to check on this machine, and what does it forbid? Kept per text: a call asks twice. */
export function plainRule(rule: Pick<IndexedRule, "text" | "features">): PlainRule | null {
  const known = seen.get(rule.text);
  if (known !== undefined) return known;
  const plain = readRule(rule.text);
  if (seen.size > 2000) seen.clear();
  seen.set(rule.text, plain);
  return plain;
}

function readRule(ruleText: string): PlainRule | null {
  const parts = ruleClauses(ruleText);
  const forbidding = parts.filter((c) => c.forbids);
  const message = messageChecks(ruleText, parts);
  const fixed = fixedValues(ruleText, parts);
  const implied = managersOf(ruleText);
  if (!forbidding.length && !message.length && !fixed.length && !implied.length && !branchNames(ruleText).length && !/\bzero\s+(?:runtime|production|prod)\s+dep|\bforce[- ]?push\w*[^;]*\bonly\b[^;]*--force-with-lease/i.test(ruleText)) return null;
  const text = forbidding.map((c) => c.text).join("; ");
  const rest = parts.filter((c) => !c.forbids).map((c) => c.text);

  // What the ban leaves out: "except docs/notes/", "without --dry-run", "outside src/net/".
  const bans: string[] = [];
  const except: string[] = [];
  const outside: string[] = [];
  const okFlags: string[] = [];
  const okWords: string[] = [];
  let localOnly = false;
  for (const c of forbidding) {
    // "Do not set a timeout when running X": what follows says when, not what. "Ask before X" is the other way round.
    const at = c.text.search(FORBID);
    const when = at >= 0 && !ASK_FIRST.test(c.text) ? /\b(?:when|while|if|after|before|until|because|since|so that)\b/i.exec(c.text.slice(at).replace(/`[^`]*`/g, (x) => "§".repeat(x.length))) : null;
    if (when && when.index > 0) c.text = c.text.slice(0, at + when.index);
    const m = EXCEPTION.exec(c.text);
    const before = m ? c.text.slice(0, m.index) : c.text;
    // "Without X, never Y" and "outside CI never Y" put the exception first: the whole clause is the ban then.
    if (!m || !FORBID.test(before) || (/^without$/i.test(m[0]) && /\bnever|don'?t|do not/i.test(c.text.slice(m.index)))) {
      bans.push(c.text);
      continue;
    }
    bans.push(before);
    const tail = c.text.slice(m.index);
    if (/\b(?:local|localhost|dev|development|scratch|throwaway)\b/i.test(tail)) localOnly = true;
    const f = ruleFeatures(tail);
    (/^outside/i.test(m[0]) ? outside : except).push(...f.paths, ...f.files);
    if (/^without|^unless|^except|^other than|^apart from|^anything but/i.test(m[0])) {
      okFlags.push(...[...tail.matchAll(/(?:^|[\s`(])(--?[a-z][a-z0-9-]*)/gi)].map((x) => lower(x[1]!)));
      okWords.push(...spansOf(tail).filter((s) => !s.startsWith("-") && !pathKind(s)));
    }
  }
  for (const m of text.matchAll(/\bunless\s+`?([A-Z][A-Z0-9_]+)`?\s+(?:is|=|==|equals)\s+`?([\w-]+)/g)) okWords.push(`${m[1]}=${m[2]}`);
  const ban = bans.join("; ");
  const banL = lower(ban).replace(/`/g, "");

  // What it forbids acting on: the paths in the clauses that forbid, or else the rule's, less what it names as a source.
  const target0 = ruleFeatures(ban);
  const known = (f: string) => /^\./.test(f) || !f.includes(".") || (CODE_EXT.test(f) && !/^(?:console|logger|log|it|test|describe|window|document|process|math|json|os|sys|system)\./i.test(f));
  let target = target0;
  const noTarget = !target.paths.some(notBroad) && !target.files.some(known);
  // "Never edit it", "never cleared by hand", "never delete": the thing is named in another clause.
  const elsewhere = noTarget && (/\b(?:it|them|ones?|this|these|those|(?:in|under|inside|from) (?:there|here))\b/i.test(ban) || /\b(?:never|not|nothing)\s+(?:be\s+|ever\s+|to be\s+)?(?:\w+-)?\w+(?:ed|en|wn|t)\b/i.test(ban) || (bans.some((b) => b.trim().split(/\s+/).length <= 4) && !commandsIn(ban).length) || KEEP_AWAY.test(text));
  if (elsewhere) target = ruleFeatures(ruleText.replace(NOT_TARGET, " "));
  const isExcept = (p: string) => except.includes(p) || outside.includes(p);
  // `/regex/`-like, `a/b` alternatives and addresses are not paths.
  const realPath = (p: string) => notBroad(p) && !isExcept(p) && !/^\d+(?:\.\d+)+\//.test(p) && !/^(?:and\/or|n\/a|i\/o|ci\/cd)$/i.test(p) && !/^[@#]/.test(p) && !/^[a-z_$][\w$]*\.\*$/i.test(p);
  const paths = target.paths.filter(realPath);
  // Longer extensions than the prefilter takes for a filename: `local.properties`.
  const long = spansOf(ban).filter((x) => /^[\w-]+(?:\.[\w-]+)*\.[a-z]{9,}$/i.test(x) && CODE_EXT.test(x)).map(lower);
  const files = uniq([...target.files, ...long]).filter((f) => known(f) && !isExcept(f) && !/^(?:next|node|vue|react|three|express|nuxt|d3|p5|chart|discord|socket|alpine|ember|backbone)\.js$/i.test(f) && !/^\.(?:only|skip|then|catch|forEach|unwrap|expect|clone|innerhtml|tolist)$/i.test(f));
  // "Don't hand-edit .meta or .prefab files", "never `.mp3`": files by their extension.
  const kinds = [...ban.matchAll(/(?<![\w/*\\)\]])\.([a-z][a-z0-9]{1,9})\b(?![\w./(-])/g)].map((m) => m[1]!).filter((x) => !/^(?:env|git\w*|npm\w*|docker\w*|local|example|sample|template|only|skip|then|catch|unwrap|expect|clone|vscode|idea|github|cursor|claude|ssh|aws)$/.test(x) && (CODE_EXT.test(`.${x}`) || new RegExp(`\\.${x}\\b[^.;]*?(?:[,\`]|\\s)[^;]*?\\bfiles?\\b|\\b(?:never|no|not)\\s+\`?\\.${x}\\b`, "i").test(ban)));
  const placed = new Set([...ban.matchAll(/\b(?:in|inside|into|to|from)\s+(?:an?\s+|the\s+|any\s+)?`?(\.[a-z][a-z0-9]{1,9})\b/g)].map((m) => m[1]!));
  for (const x of kinds) {
    if (files.includes(`.${x}`)) files.splice(files.indexOf(`.${x}`), 1);
    if (!placed.has(`.${x}`)) paths.push(`*.${x}`);
  }
  const nouns: [string, RegExp][] = paths.length || files.length ? [] : NOUN_PATHS.filter(([, word]) => word.test(ban) || (elsewhere && word.test(ruleText) && !/\bnew \w*\s*migrations?\b/i.test(ruleText) && KEEP_AWAY.test(text))).map(([n, , re]) => [n, re]);

  // Commands: from the ban, or, when the ban only says who or where ("never locally"), from the whole rule.
  let commands = commandsIn(ban);
  if (!commands.length && !paths.length && !files.length && (forbidding.some((c) => RESTRICT.test(c.text)) || /\b(?:never|not)\s+(?:by hand|by you|manually|locally|from|on|here|yourself|in|outside|directly)\b/i.test(ban)))
    commands = commandsIn(parts.filter((c) => c.forbids || !/^\s*(?:use|prefer|run|instead)\b/i.test(c.text)).map((c) => c.text).join("; "));
  // "On the VPS (ssh gull)": where, not what.
  if (/\(\s*`?ssh\s/i.test(ban)) commands = commands.filter((c) => !c.startsWith("ssh "));
  // "`git clean` with `-x`": the command with that option.
  const withFlags = /\bwith\s+((?:`?-[a-zA-Z]`?(?:\s*,\s*|\s+or\s+|\s+and\s+)?)+)(?=$|[\s,;.)])/.exec(ban);
  if (withFlags && !/\bwith\s+`?-[a-zA-Z]`?\s+(?!or\b|and\b|on\b|in\b|to\b)[a-z]/.test(ban)) commands = commands.flatMap((c) => (/ -/.test(c) ? [c] : [...withFlags[1]!.matchAll(/-[a-zA-Z]/g)].map((m) => `${c} ${m[0]}`)));
  // Things rules say in words, with the command that does them.
  const pronoun = /\b(?:creat|mak|cut|do|push|publish)\w*\s+(?:them|it|one|those)\b/i.test(ban);
  const saying = pronoun ||/^\s*(?:never|not)\s+(?:from|on|by|locally|here)\b/i.test(ban) || forbidding.some((c) => RESTRICT.test(c.text)) ? ruleText : ban;
  for (const [said, cmds] of SAID) if (said.test(saying) && !commands.some((c) => cmds.includes(c))) commands.push(...cmds);
  // "kubectl is read only: get, describe and logs": the tool may look, not change.
  const readOnly = /\bread[- ]only\b/i.test(ban) ? (commands.find((c) => /^(?:kubectl|psql|aws|gcloud|helm|terraform|gh)$/.test(c.split(" ")[0]!)) ?? "").split(" ")[0]! : "";
  if (readOnly) commands = [readOnly];
  const forcing = /\bforce[- ]?push\w*|--force\b|\bforce\b/i.test(ban);
  const leaseOnly = /--force-with-lease/.test(ruleText) && (/\bforce[- ]?push\w*[^;]*\bonly\b[^;]*--force-with-lease/i.test(ruleText) || /(?<!-)--force(?![\w-])/.test(ban)) && !/--force-with-lease/.test(bans.filter((b) => /\b(?:never|don'?t|do not)\b/i.test(b)).join(" "));
  if (/\bforce[- ]?push/i.test(ban) || (forcing && /\bpush\b/i.test(ruleText) && !commands.length)) commands.push("git push");
  // "never pip install anything else": the file the rule names is what it allows.
  if (/\banything (?:else|but)\b/i.test(ban)) okWords.push(...ruleFeatures(rest.join("; ")).files, ...ruleFeatures(ruleText.slice(0, ruleText.search(/\banything\b/i))).files);
  // "With `MIX_ENV=test` it's fine", "`count` is OK for a toggle".
  for (const c of rest) if (/\b(?:is|it's|it’s|are|be) (?:ok|okay|fine|allowed)\b/i.test(c)) okWords.push(...spansOf(c));
  // "Bump one crate at a time with cargo update -p": the longer command another clause asks for is fine.
  const allowed = commandsIn([...rest, ...parts.filter((c) => c.forbids).flatMap((c) => [...c.text.matchAll(/\b(?:except|unless|other than)\b.*$/gi)].map((m) => m[0]))].map((c) => `run ${c}`).join("; ")).filter((a) => commands.some((c) => a !== c && a.startsWith(`${c} `)));
  const needsName = /\bunless you name\b|(?<!\bnot an? )\bbare\b|\bplain\s+`|\bwithout (?:naming|a (?:package|name|target))\b/i.test(ruleText);
  // "bindgen writes it", "run pnpm codegen": the tool that is meant to change the file.
  const makers = uniq([...lower(rest.join(" ")).matchAll(/(?<![\w./-])([a-z][\w-]+)(?![\w/-])/g)].map((m) => m[1]!)).filter((w) => !/^(?:rm|mv|cp|sed|perl|awk|tee|touch|git|find|echo|cat|ln|dd|truncate)$/.test(w));
  const isFile = (c: string) => files.includes(c) || paths.some((p) => lower(p) === c);
  commands = uniq([...commands, ...implied]).filter((c) => !COMMON_TOOLS.has(c) && (!isFile(c) || new RegExp(`\\b(?:run|execute|call|start)\\s+(?:the\\s+)?\`?${esc(c)}(?![\\w/])`, "i").test(ban)));

  // "Force pushes …, and never to main": the ban says only where.
  const gitText = (/^\W*(?:and\s+)?(?:never|not)\s+(?:to|on|into)\b/i.test(ban) ? ruleText : ban).replace(/`[^`]*\([^`]*`/g, " ");
  const gitVerbs = [...(/\bcommit\w*/i.test(gitText) ? ["git commit"] : []), ...(/\bpush\w*/i.test(gitText) ? ["git push"] : [])];
  if (/\bamend\w*/i.test(ban) && !commands.some((c) => c.includes("--amend"))) commands.push("git commit --amend");
  if (/\b(?:skip|bypass|disabl|circumvent)\w*\b.*\bhooks?\b/i.test(ban)) commands.push(...(/\bpre-?push\b/i.test(ban) ? [] : ["git commit --no-verify"]), ...(/\bpre-?commit\b|\bcommitting\b/i.test(ban) ? [] : ["git push --no-verify"]));
  const wordsOf = banL.replace(/(?<=[\s,(]|^)(?!origin\/)[\w.@-]+\/(?!\*)\S*/g, " ").split(/[^a-z0-9-]+/);
  // A branch: a usual name, or the word next to "branch" ("the `directory` branch", "branch gh-pages"), or `release/*`.
  const generic = new Set(["the", "a", "any", "this", "that", "same", "other", "default", "protected", "shared", "feature", "your", "own", "new", "remote", "current"]);
  const named = [...banL.matchAll(/([a-z0-9][a-z0-9._/-]*(?:\/\*)?)`?\s+branch(?:es)?\b|\bbranch\s+([a-z0-9][a-z0-9._/-]*)/g)].map((m) => m[1] ?? m[2]!).filter((b) => !NOT_SUB.has(b) && !generic.has(b));
  const branches = gitVerbs.length ? uniq([...wordsOf.filter((w) => BRANCHES.has(w)), ...named]) : [];
  const mergeFrom = [...banL.matchAll(/\b(?:merge|merging)\s+(?:the\s+)?([a-z0-9][\w./-]*)\s+(?:branch\s+)?(?:in(?:to)?|back)\b/g)].map((m) => m[1]!).filter((b) => !NOT_SUB.has(b) && !generic.has(b));
  const gitDeletes: ("tag" | "branch")[] = [];
  if (ACTS.delete.test(ban) || /\b(?:move|re-?push|retag)\b/i.test(ban)) {
    if (/\btags?\b/i.test(ban)) gitDeletes.push("tag");
    if (/\bbranch(?:es)?\b/i.test(ban)) gitDeletes.push("branch");
  }
  const pushesTags = /\bpush\w*\b[^;]*?\btags?\b/i.test(ban) && !/\bfrom tags?\b/i.test(ban);
  // "Don't push without asking", "never commit unless I ask", "ask before pushing": the command itself.
  const bareGit =
    gitVerbs.length > 0 &&
    /(?:\b(?:never|don'?t|do not|must not|before|not)\s+(?:you\s+)?(?:git\s+)?(?:commit(?:ting)?|push(?:ing)?)(?:\s*(?:,|or|and|\/)\s*(?:commit(?:ting)?|push(?:ing)?))*(?:\s+(?:anything|changes|code|automatically|yourself|on your own|to (?:the )?(?:remote|origin)))*\s*(?:$|[;,]|\.(?:\s|$)))/i.test(ban.trim());
  const flags = uniq([...ban.matchAll(/(?:^|[\s`(])(--[a-z][a-z0-9-]+)/gi)].map((m) => lower(m[1]!)));

  // Conditions: a host, or an environment, in the clauses that forbid or as the place another clause is about.
  const place = rest.filter((c) => !/^\s*(?:use|run|prefer|instead|test|try)\b/i.test(c) && /\b(?:to|on|in|against|for)\s+(?:the\s+)?(?:\w+\s+)?(?:prod|production|staging)\b|\b(?:prod|production|staging)\s+(?:context|namespace|cluster|database|db|warehouse|server|deploys?)\b.*\b(?:go|goes|happens?|comes?|run|only|through)\b/i.test(c)).join("; ");
  const conditions = `${ban}; ${place}`;
  const hosts = [...conditions.replace(/\w+:\/\/\S+/g, " ").matchAll(HOST)].filter((m) => !/[A-Z]/.test(m[0])).map((m) => lower(m[0])).filter((h) => !CODE_EXT.test(h) && !paths.some((p) => lower(p).includes(h)) && /[a-z]{2,}$/.test(h) && !/^(?:com|org|io|net|dev)\./.test(h));
  const envs = branches.length ? [] : ENVS.filter(([, word]) => word.test(conditions.replace(/\b(?:in|for) production code\b|\bproduction code\b|\bproduction build\b|\blive reload\b|\bstage(?=\s+(?:files?|changes?|them|it|everything))/gi, " "))).map(([n]) => n);
  // "with a `DATABASE_URL` that points at Neon": the word it points at.
  for (const m of banL.matchAll(/\b(?:point(?:s|ed|ing)?|connect(?:s|ed|ing)?|aimed) (?:at|to) (?:the |a |an |our |any )?([a-z][\w.-]{2,})/g)) if (!ENVS.some(([, word]) => word.test(m[1]!)) && !hosts.includes(m[1]!)) hosts.push(m[1]!);
  const localBan = localOnly || /\bonly\s+(?:for|on|against|in)\s+(?:the |a |your |my )?(?:local|test|dev)/i.test(ban) || /\b(?:but|except|other than|outside)\b[^;]*\blocal\w*/i.test(ban);
  const qualifiers = localBan ? ["remote"] : [...hosts, ...envs];

  // SQL by name: "never ALTER TABLE by hand in psql", "don't drop tables in a migration".
  const sql: RegExp[] = [];
  for (const m of ban.matchAll(/\b(DROP|ALTER|TRUNCATE|DELETE FROM|UPDATE|CREATE)\s+(TABLES?|COLUMNS?|DATABASES?|INDEX(?:ES)?|SCHEMAS?)?\b/g)) sql.push(new RegExp(`\\b${m[1]!.replace(/\s+/g, "\\s+")}${m[2] ? `\\s+${m[2].replace(/(?:ES|S)$/, "")}` : ""}`, "i"));
  if (/\btruncat\w*\b.*\btables?\b/i.test(ban)) sql.push(/\btruncate\s+(?:table\s+)?["`\w]/i);
  const dropNoun = /\bdrop(?:s|ped|ping)?\s+(?:\w+\s+){0,2}?(table|column|index|database)(?:e?s)?\b/i.exec(ban);
  if (dropNoun) sql.push(new RegExp(`\\b(?:drop|remove)[_ ]?${dropNoun[1]}\\b`, "i"));

  // Where a string is forbidden: "in src/core/", "out of crates/x", "outside src/net/"; the paths another clause names
  // are where it belongs ("networking lives in src/net/").
  const scoped = [...ban.matchAll(/\b(?:in|inside|under|within|into|from|out of|to)\s+(?:the\s+|any\s+|a\s+|files\s+in\s+|files\s+under\s+)*`?([^\s`,;]+)`?/gi)].map((m) => normPath(m[1]!)).filter((p) => pathKind(p) !== null && known(p)).map((p) => (/^\.[a-z0-9]+$/.test(p) && kinds.includes(p.slice(1)) ? `*${p}` : p));
  const homes = ruleFeatures(rest.filter((c) => /\b(?:go(?:es)? (?:through|in|into)|lives? in|belongs? (?:in|to)|use|from|through|only|via|in)\b/i.test(c)).join("; ").replace(/[Tt]his/g, "")).paths;
  const importing = /\b(?:import|require|depend(?:s|ency|encies)?|package|librar(?:y|ies)|modules?|dependenc\w+|add|use|using|install|bring|pull)\b/i.test(ban);
  const importBan = /\b(?:import\w*|require[sd]?|depend(?:s|ing)? on|reach(?:es)? into)\b/i.test(ban);
  if (/^\W*only\s+(?:touch|edit|change|modify|work)\b/i.test(ban)) {
    // "Only edit locales/en.json" is about the files beside it, not the whole project.
    const alone = paths.filter((p) => /[^/]\.\w+$/.test(p));
    outside.push(...paths.filter((p) => !alone.includes(p)));
    paths.length = 0;
    except.push(...alone);
    paths.push(...uniq(alone.filter((p) => p.includes("/")).map((p) => p.replace(/[^/]+$/, ""))).filter(notBroad));
  }
  const fromPaths = importBan ? [...ban.matchAll(/\b(?:import(?:s|ing|ed)?\s+from|from|import(?:s|ing)?|require|depend(?:s|ing)? on|into)\s+(?:the\s+|anything\s+(?:from|in|under)\s+|code\s+(?:from|in)\s+)*`?([^\s`,;]+)`?/gi)].map((m) => normPath(m[1]!)).filter((p) => p.includes("/")) : [];
  // "env() stays inside config/": everywhere else is out.
  const home = [...ruleText.matchAll(/(?:`([^`]+)`|([\w.]+\(\)))\s+(?:only\s+)?(?:stays?|lives?|belongs?)\s+(?:only\s+)?(?:in|inside|within|under)\s+(?:the\s+)?`?([\w./-]+\/?)`?/g)].filter((m) => !pathKind(m[1] ?? "") || /\(/.test(m[1] ?? ""));
  home.push(...[...ruleText.matchAll(/\bonly\s+(?:call|use|import)\s+(?:`([^`]+)`|([\w.]+\(\)))\s+(?:in|inside|from|within)\s+(?:the\s+)?`?([\w.*/-]*[/.*][\w.*/-]*)`?/gi), ...ruleText.matchAll(/(?:`([^`]+)`|([\w.]+\(\)))\s+is\s+(?:only\s+)?for\s+`?([\w.*/-]*\/[\w.*/-]*)`?\s+only\b/gi)]);
  outside.push(...home.map((m) => normPath(m[3]!)));
  const inside = scoped.filter((p) => !home.some((m) => normPath(m[3]!) === p)).filter((p) => !fromPaths.includes(p));
  const tests = /\b(?:outside(?: of)?|except(?: in| for)?) (?:the )?(?:(?:[\w./`-]+(?:,| and| or)\s+)+)?(?:tests?|specs?)\b|\bnon-test\b|\bproduction code\b/i.test(text) ? "not" : /\bin (?:the |any |committed )?(?:tests?|specs?|test files?|spec files?)\b|\btests? (?:files? )?(?:never|must not|don'?t)\b|\btest files\b/i.test(ban) ? "only" : null;

  // "no CocoaPods and no Carthage": a tool by its name.
  for (const m of ban.replace(/`[^`]*`/g, " § ").matchAll(/\bno\s+([A-Za-z][a-z-]{2,}[A-Za-z]*)(?=\s*(?:$|[,;.]|\band\b|\bor\b))/g)) if (/^[A-Z]/.test(m[1]!) && !NAMES.has(lower(m[1]!))) commands.push(lower(m[1]!));

  // Strings an edit must not add.
  const lits: string[] = home.flatMap((m) => (/^[\w.$]+\(\)$|^\w+$/.test(m[1] ?? m[2] ?? "") && /\bonly\b/i.test(m[0]) ? [(m[1] ?? m[2])!] : []));
  const written: Literal[] = [];
  const anywhere: string[] = [];
  const modules: string[] = [];
  const codeAct = !/^\s*(?:never|don'?t|do not)\s+(?:run|execute)\b/i.test(ban);
  // A name a rule bans by "without `X`" or "through `X`" is what it wants, not what it bans.
  const wantedWord = new Set([...ban.matchAll(/\b(?:via|through|by|with the|using the)\s+`([^`]+)`/gi)].map((m) => m[1]!.trim()));
  const setTo = new Set([...ban.matchAll(/\b(?:set|sets|setting|turn|flip|switch|change|lower|raise|disable|enable)\s+`([^`]+)`/gi)].map((m) => m[1]!.trim()));
  // "Do not change `applicationId`", "never rename com.acme.field": an edit of the text that holds the name.
  const names = [...ban.matchAll(/\b(?:chang(?:e|ing)|renam(?:e|ing)|remov(?:e|ing)|delet(?:e|ing)|modify(?:ing)?|touch(?:ing)?|lower(?:ing)?|rais(?:e|ing))\s+(?:the\s+(?:[a-z]+\s+){0,2})?(?:`([^`\s]+)`|([a-z]+(?:\.[a-z][\w-]*){2,}|[a-z]+[A-Z]\w+|[A-Z][A-Z0-9]+_[A-Z0-9_]+))/g)]
    .map((m) => (m[1] ?? m[2])!)
    .filter((n) => pathKind(n) !== "path" && pathKind(n) !== "glob" && !(pathKind(n) === "file" && (known(n) || /^\./.test(n))) && !commands.includes(lower(n)) && !NAMES.has(lower(n)));
  const aside = (s: string) =>
    bans.some((b) => {
      const at = b.search(FORBID);
      const tail = at < 0 ? "" : b.slice(at).replace(/^\W*(?:\w+\s+)?(?:must|should|may|do(?:es)?|can)?\s*(?:never|not|n'?t|cannot)\s+/i, "");
      return at > 0 && b.indexOf(`\`${s}\``) >= 0 && b.indexOf(`\`${s}\``) < at && (/`/.test(tail) || /^(?:depend|import|know|refer|call|use|contain|include)\b/i.test(tail)) && !/^["']/.test(s) && !/^(?:be\b|\w+(?:ed|en|wn)\b)/i.test(tail);
    });
  for (const s of spansOf(ban)) {
    if (commands.some((c) => c === lower(s) || c === normalRun(shellWords(s).words).join(" ").toLowerCase()) || branches.includes(lower(s)) || s.startsWith("--") || wantedWord.has(s) || names.includes(s) || hosts.includes(lower(s)) || (setTo.has(s) && !s.includes("="))) continue;
    if (/^[A-Z][A-Z0-9_]*=\S+$/.test(s) || /^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      anywhere.push(s);
      continue;
    }
    const kind = /\/\d$/.test(s) ? null : pathKind(s);
    if (kind && !/\.\*$/.test(s) && (known(s) || s.includes("/")) && !/[(){}<>:]/.test(s) && !/^\.\w+$/.test(s)) continue;
    if (kind === "file" && /^\.(?:env|git|npm|vscode|idea|github|cursor|claude|ssh|aws|docker)/i.test(s)) continue;
    if (importing && !/\.[A-Z]/.test(s) && /^@?[a-z0-9][\w.-]*(?:\/[\w.-]+)?$/i.test(s) && /\b(?:import\w*|dependenc\w+|depends? on|packages?|librar\w+|crates?|gems?|install\w*|modules?|add)\b/i.test(ban.replace(/`[^`]*`/g, " "))) {
      modules.push(s);
      continue;
    }
    // A plain word ("`assert`", "`canary`") is a string to look for only as the object of the ban.
    if (/^[a-z]+$/.test(s) && s !== "any" && !new RegExp(`\\b(?:use|using|call|calling|add|write|contain|with|no|not|never)\\s+(?:a |an |the |any |bare |raw )?\`${esc(s)}\``, "i").test(ban) && !/\bkeyword|\bblocks?/i.test(ban)) continue;
    // "Functions with a `session` parameter must not call `session.commit()`": the span before the ban is not what it bans.
    if (codeAct && !aside(s)) lits.push(s);
  }
  // A quoted directive before the ban says which files it is about: "client components (`"use client"`) must not …".
  const only = lits.filter((l) => /^["'].+["']$/.test(l) && ban.indexOf(l) < ban.search(FORBID));
  const plainBan = ban.replace(/`[^`]*`/g, " § ");
  for (const m of plainBan.matchAll(/(?:^|[\s(])([A-Za-z_][\w]*-[\w-]*\w)(?=$|[\s),;.])/g)) {
    // A word with a dash that is no everyday compound: a directive or a trailer ("eslint-disable", "Co-Authored-By").
    if (DIRECTIVE.test(m[1]!) || /-by$/i.test(m[1]!)) lits.push(m[1]!);
  }
  for (const m of plainBan.matchAll(/(?<![\w/-])([A-Za-z_$][\w$]*(?:\.[\w$]+)+(?:\(\))?)(?![\w/])/g)) if (!known(m[1]!.replace(/\(\)$/, ""))) if (!hosts.includes(lower(m[1]!)) && !/^(?:e\.g|i\.e)$/i.test(m[1]!) && !/^v?\d/.test(m[1]!) && !/^(?:com|org|io|net|app)\./i.test(m[1]!)) lits.push(m[1]!);
  for (const m of plainBan.matchAll(/(?:^|\s)(\.(?:only|skip|innerHTML|unwrap|expect|clone|then|forEach|toList)(?:\(\))?)(?=$|[\s,;.])/g)) lits.push(m[1]!);
  for (const m of plainBan.matchAll(/(?<![\w./@-])([A-Za-z]+[a-z][A-Z]\w*|[a-z]+_[a-z_]+|[A-Z][A-Z0-9]+_[A-Z0-9_]+|@ts-[a-z-]+|!important|dangerouslySetInnerHTML)(?![\w./-])/g)) if (!NAMES.has(lower(m[1]!)) && !/^(?:GitHub|GitLab)/.test(m[1]!)) lits.push(m[1]!);
  for (const m of plainBan.matchAll(/\b(?:the\s+)?([a-z]+)\s+(?:keyword|blocks?|macros?)\b/g)) if (/^(?:unsafe|goto|eval|global|panic)$/.test(m[1]!)) lits.push(m[1]!);
  for (const m of plainBan.matchAll(/\b(?:the\s+)?(any) types?\b|\btypes?\s+(any)\b/g)) lits.push(m[1] ?? m[2]!);
  if (/\b(?:use|using|no)\s+any\s*(?:$|[;,.])/.test(plainBan)) lits.push("any");
  for (const [said, name, re] of WRITTEN) if (said.test(ban)) written.push({ text: name, re });
  // "No !! in src/main": an operator.
  for (const m of ban.matchAll(/\b(?:no|never use|don'?t use|avoid)\s+`?([!?@#$%^&*=<>|~:]{2,3})`?(?=\s|$)/gi)) written.push({ text: m[1]!, re: new RegExp(`(?<![!?@#$%^&*=<>|~:])${esc(m[1]!)}(?![!?@#$%^&*=<>|~:])`, "g") });
  // "No panic outside main.go", "no exit() except in cmd/".
  for (const m of text.replace(/`[^`]*`/g, " § ").matchAll(/(?:^|;)\s*no\s+([a-z_]\w{2,})\s+(?:outside|except)\b/gi)) if (!NOT_COMMANDS.has(m[1]!) && !NOT_SUB.has(m[1]!)) written.push({ text: `${m[1]!}()`, re: new RegExp(`(?<![\\w.])${esc(m[1]!)}!?\\(`, "g") });
  // "not `print`" is about the call, "don't import `Text` from `react-native`" about that name from there.
  for (const m of modules.filter((x) => /^(?:print|println|printf|eprintln|var_dump|puts)$/.test(x))) written.push({ text: `${m}(`, re: new RegExp(`(?<![\\w.])${m}!?\\(`, "g") });
  const fromThere = new Set<string>();
  for (const m of ban.matchAll(/\bimport\s+`?([\w$]+)`?\s+from\s+`?(@?[\w./-]+)`?/g)) {
    if (/^(?:anything|directly|code|types?)$/.test(m[1]!)) continue;
    fromThere.add(m[2]!);
    for (const x of [m[1]!, m[2]!]) if (modules.includes(x)) modules.splice(modules.indexOf(x), 1);
    written.push({ text: `${m[1]} from ${m[2]}`, re: new RegExp(`\\bimport\\b[^;"']*(?<![\\w$])${esc(m[1]!)}(?![\\w$])[^;"']*\\bfrom\\s+["']${esc(m[2]!)}["']|^\\s*from\\s+${esc(m[2]!)}\\s+import\\b[^\\n]*\\b${esc(m[1]!)}\\b`, "gm") });
  }
  for (const m of plainBan.matchAll(/(?<![\w)\]])(\.[A-Z]\w{2,}(?:\(\))?)(?![\w.])/g)) lits.push(m[1]!);
  for (const m of plainBan.matchAll(/#pragma(?:\s+[a-z]+){1,2}/g)) lits.push(m[0]);
  // "No malloc/free in src/": calls by their bare names.
  for (const m of plainBan.matchAll(/^\s*(?:and |never use |never call |don'?t use |don'?t call )?(?:no\s+)?([a-z_]\w+)((?:\/[a-z_]\w+)*)(?=\s+(?:in|inside|under|outside|anywhere|calls?)\b)/gim)) if (/\bno$|\buse$|\bcall$/i.test(m[0].slice(0, m[0].length - m[1]!.length - m[2]!.length).trim())) for (const w of `${m[1]}${m[2]}`.split("/")) if (w.length > 2 && !NOT_SUB.has(w) && !NOT_COMMANDS.has(w)) written.push({ text: `${w}()`, re: new RegExp(`(?<![\\w.])${esc(w)}\\(|(?<![\\w)])\\(${esc(w)}(?=[\\s)])`, "g") });
  // A call written out: "no unwrap() outside tests", "dd() never gets committed".
  for (const m of plainBan.matchAll(/(?<![\w.$/-])([A-Za-z_$][\w$]*\(\))/g)) lits.push(m[1]!);
  for (const m of ban.matchAll(/(?:\b(?:use|sign with|with)\s+`?([\w.-]*\/[\w./-]+\.\w+)|([\w.-]*\/[\w./-]+\.\w+)`?\s+is\s+(?:only\s+)?for\b)/g)) anywhere.push(m[1] ?? m[2]!);
  if (/\bTODOs?\b/.test(plainBan)) lits.push("TODO");
  for (const m of ban.matchAll(/(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?)(?![\w.])/g)) anywhere.push(m[1]!);
  for (const m of ban.replace(/`/g, "").matchAll(/(?:^|[\s(])([a-z][a-z0-9+]*:\/\/[^\s),;]*)/gi)) anywhere.push(m[1]!);
  // "never import lodash", "Use date-fns, not moment", "no axios": a package by its bare name.
  for (const m of plainBan.matchAll(/(?:\b(?:import(?:ing)?|avoid|(?:never|not|don'?t) (?:use|add|install|import|bring in|pull in)|never|depend(?:ency)? on|or|and|the whole)|^\s*(?:no|not))\s+(@?[A-Za-z][A-Za-z0-9-]*(?:\/[a-z][a-z0-9-]*)?)(?=\s*(?:$|[,;.)]|\bor\b|\band\b|\bpackage\b|\banywhere\b|\bfor\b|\bin\b|\bhere\b))/gi)) {
    const w = /^(?:[A-Z]\w*[a-z]\w*|[a-z]+[A-Z]\w*)$/.test(m[1]!) && !NAMES.has(lower(m[1]!)) && /\b(?:use|import|add|install|avoid|no|not|or|and)\s+\w+$/i.test(m[0]) ? lower(m[1]!) : m[1]!;
    const choosing = /^\s*not\s+[A-Z]/.test(plainBan) || parts.some((c) => !c.forbids && /^\W*(?:always\s+)?(?:use|prefer|we use|uses)\b/i.test(c.text)) || /\b(?:import|use|avoid|add|install|depend|package|dependency)/i.test(plainBan);
    if (choosing && w === lower(w) && !NOT_SUB.has(w) && !NOT_COMMANDS.has(w) && w.length > 2 && !/ing$|^(?:comments?|assertions?|dependenc\w+|types?|packages?|librar\w+|imports?|tests?|errors?|docs|logs?|hooks?)$/.test(w) && !commands.includes(w) && !isTool(w) && !fromThere.has(w) && !Object.values(ACTS).some((a) => a.test(w))) modules.push(w);
  }
  const money = /\b(?:floats?|floating|doubles?|decimals?)\b/i.test(ban) && /\b(?:money|prices?|amounts?|totals?|currency|cents|pence|balances?)\b/i.test(ruleText);
  // "Don't connect to db.prod.x with psql or anything else": whatever connects.
  if (hosts.some((h) => h.includes(".")) && /\bconnect\w*\s+to\b/i.test(ban)) commands.length = 0;
  if (!commands.length && /\b(?:connect\w*|call\w*|hit|curl|quer(?:y|ied)|point\w*|read|talk|request\w*|contact)\b/i.test(ban)) anywhere.push(...hosts);
  const literals = uniq(lits.filter((l) => !only.includes(l) && !kinds.includes(l.slice(1))))
    .filter((t) => t.length >= 3 && !files.includes(lower(t)) && !branches.includes(lower(t)) && !commands.some((c) => c.split(" ").includes(lower(t))) && !okWords.includes(t))
    .filter((t) => literal(t) !== null);
  // Trailers and the like in a commit message are checked as lines of the message, not as strings.
  // "Not inside Update()": a line does not show which function it is in.
  const inFunction = /\binside\s+(?:of\s+)?`?[A-Z]\w+(?:\(\))?`?(?![\w./])/.test(ban);
  const literalChecks = inFunction ? [] : literals.filter((t) => !(message.length && /-by$/i.test(t))).map((t) => literal(t)!).concat(written);

  const anyDelete = !paths.length && !files.length && !nouns.length && /\b(?:delet(?:e|ing)|remov(?:e|ing))\s+(?:any |a |the |existing )*files?\b(?!\s+(?:in|under|from|that|which|called|named)\b)/i.test(ban);
  const makesTag = /\b(?:tag(?:ging)? (?:a |the )?(?:releases?|versions?)|(?:creat|mak|cut)(?:e|ing) (?:a |the |any |release |git )*tags?)\b/i.test(ban) || (/\btags?\b/i.test(ruleText) && /\b(?:creat|mak|cut|push)\w*\s+(?:them|one|those)\b/i.test(ban));
  const mergeInto = [...banL.matchAll(/\bmerg(?:e|ing)\s+(?:[\w-]+\s+){0,2}?(?:in)?to\s+(?:the\s+)?([\w./-]+)/g)].map((m) => m[1]!).filter((b) => BRANCHES.has(b));
  const options = [...ban.matchAll(/\b(?:with|using|pass|use)\s+`?(-[a-zA-Z])\s+([a-z][\w:-]*)/g)].map((m): [string, string] => [m[1]!, m[2]!]);
  const branchPrefixes = branchNames(ruleText);
  const noRoot = /\bssh\b/i.test(ruleText) && /\b(?:not|never)\s+(?:\w+\s+){0,3}?`?root\b/i.test(ban);
  const runtimeOnly = /\b(?:zero|no)\s+(?:new\s+)?(?:runtime|production|prod)\s+(?:dependenc(?:y|ies)|deps)\b/i.test(ruleText);
  const noNewDeps = runtimeOnly || (!modules.length && !commands.length && !inside.length && /\b(?:add|adding|new|install|installing|introduce|introducing|pull in|bring in)\s+(?:\w+\s+){0,5}?(?:dependenc(?:y|ies)|packages|librar(?:y|ies)|crates?|gems?)\b(?!\s+(?:that|which|to(?! \S+\.\w)|in(?! \S+\.\w)|into|manager|on|by)\b)/i.test(ban));
  const acts = (Object.keys(ACTS) as (keyof typeof ACTS)[]).filter((a) => ACTS[a].test(ban) || (forbidding.length > 0 && KEEP_AWAY.test(text) && ACTS[a].test(text))) as Act[];
  // Spans do not say what a rule is about: "no `print()` in app code" is no rule about printing files.
  if (acts.includes("read") && !ACTS.read.test(ban.replace(/`[^`]*`/g, " "))) acts.splice(acts.indexOf("read"), 1);
  // "… are frozen, add a new file instead": a new file is what the rule wants.
  // "No .ts files", "never `.mp3`": making one.
  if (kinds.length && !placed.size && !acts.some((a) => a !== "use")) acts.push("create", "commit");
  // "Don't modify anything in there": a new file there as well.
  if (acts.includes("change") && /\banything\s+(?:in|under|inside)\b/i.test(ban) && !acts.includes("create")) acts.push("create");
  if (acts.includes("create") && /\b(?:add|write|create|make) (?:a |an )?new\b|\bnew (?:one|file|migration)\b|\bexisting\b/i.test(ruleText) && !/\b(?:never|no|don'?t|do not)\b[^.;,]*\bnew\b/i.test(ban)) acts.splice(acts.indexOf("create"), 1);
  if (commands.length && !acts.includes("run")) acts.push("run");
  if (literalChecks.length || anywhere.length) acts.push("use");
  // "Stripe keys stay in .env, never in settings or code".
  const inCode = /\b(?:secrets?|tokens?|passwords?|credentials?|\w+[ -]keys)\b/i.test(ruleText) && /\b(?:never|not|no)\b[^.;]*\bin(?:to)?\b[^.;]*\b(?:code|source|settings|repo|the codebase)\b|\b(?:never|not|no)\b[^;]*\bin(?:to)?\s+(?:an?\s+|the\s+|any\s+)?`?\S*\.\w+`?\s+files?\b/i.test(ban);
  if (inCode) paths.length = files.length = 0;
  const secret = inCode || SECRET_WORDS.test(ban.replace(/`[^`]*`/g, " ").replace(/[\w./-]*\/[\w./-]*/g, " ")) && /\b(?:writ\w*|put|stor\w*|hard-?cod\w*|go|goes|add\w*|paste\w*|contain\w*|plac\w*)\b/i.test(ban) && (paths.length > 0 || files.length > 0 || /\bhard-?cod/i.test(ban));

  const onlyThere = outside.some((p) => p.includes("/")) && !paths.length && !files.length && !commands.length && !lits.length && !modules.length && /\b(?:files?|anything|code|changes?|folders?|work|only)\b/i.test(ban) && acts.some((a) => a === "change" || a === "create" || a === "delete");
  const plain: PlainRule = { text: ban, whole: ruleText, acts, paths, files, nouns, except, force: forcing, branches, flags: flags.filter((f) => f !== "--force" && !(forcing && f.startsWith("--force"))), okFlags, okWords, gitVerbs, bareGit, gitDeletes, pushesTags, mergeFrom, qualifiers, sql, literals, literalChecks, anywhere, inside, outside: [...outside, ...except, ...homes.filter((h) => !inside.includes(h) && notBroad(h))], tests, modules: uniq([...modules, ...fromPaths.filter((p) => !fromThere.has(p)).map((p) => `path:${p}`)]), noNewDeps, fixed, secret, commands, message, only, onlyThere, allowed, needsName, makers, readOnly, anyDelete, makesTag, mergeInto, leaseOnly, options, branchPrefixes, noRoot, runtimeOnly, names, money, remoteOnly: /\bon (?:the )?(?:origin|remote)\b|\bremote (?:tags?|branch)|\b(?:has|have|is|are) (?:already )?(?:been )?pushed\b/i.test(ban) };
  // Something to match on: a target for a file act, a command, a branch or flag of a git command, a string, a package or a message.
  const onFiles = (paths.length > 0 || files.length > 0 || nouns.length > 0 || onlyThere || anyDelete) && acts.some((a) => a !== "run" && a !== "use");
  const onGit = (gitVerbs.length > 0 && (branches.length > 0 || plain.flags.length > 0 || bareGit)) || gitDeletes.length > 0 || pushesTags || mergeFrom.length > 0 || mergeInto.length > 0 || makesTag || leaseOnly || options.length > 0 || branchPrefixes.length > 0 || noRoot || noNewDeps || plain.secret;
  const onStrings = literalChecks.length > 0 || anywhere.length > 0 || plain.modules.length > 0 || noNewDeps || sql.length > 0 || secret || money || names.length > 0;
  if (!onFiles && !commands.length && !onGit && !onStrings && !message.length && !fixed.length && !plain.flags.length) return null;
  return plain;
}

/** What a rule asks of a commit message, when it is about one and says so in a way that can be checked. */
function messageChecks(text: string, parts: Clause[]): MessageCheck[] {
  const about = COMMIT_MESSAGE_RULE.test(text) || /\bcommits?\b[^.;]*\b(?:start|begin|prefix|include|carry|carries|reference|mention|end|follow|name)\w*\b|\b(?:start|begin|prefix|end)\w*\s+(?:every |each |all )?commits?\b/i.test(text);
  if (!about) return [];
  const out: MessageCheck[] = [];
  const banned = parts.filter((c) => c.forbids).map((c) => c.text).join("; ");
  const asked = parts.filter((c) => !c.forbids).map((c) => c.text).join("; ");
  if (/\bconventional[- ]commits?\b/i.test(asked)) out.push({ need: CONVENTIONAL, subject: true, what: "a Conventional Commits subject" });
  if (/\btrailers?\b/i.test(banned)) out.push({ ban: TRAILER, what: "a trailer" });
  else for (const m of banned.matchAll(/\b((?:co-?authored|signed-?off|generated|reviewed)-?by)\b/gi)) out.push({ ban: new RegExp(`^${m[1]!.replace(/-/g, "-?")}\\s*:`, "im"), what: m[1]! });
  if (/\bsign(?:ed)?-?\s?offs?\b/i.test(asked) && /\b(?:must|every|each|all|required|always|need\w*|sign)\b/i.test(asked)) out.push({ need: /^signed-off-by\s*:/im, subject: false, what: "a Signed-off-by line" });
  // "begins with its ticket key, ATL-123 style", "[web]", "Ticket: RLY-<n>": the shape of the example.
  if (/\b(?:message|subject|title|commits?)\b/i.test(asked)) {
    const key = /\b([A-Z][A-Z0-9]{1,9})-(?:\d+|<\w+>|N+\b|X+\b|#+|n\b)/.exec(asked);
    const bracket = /\[[a-z][\w-]*\]/.exec(asked.replace(/`/g, ""));
    if (key) out.push({ need: new RegExp(`\\b${key[1]}-\\d+`), subject: !/\b(?:footer|trailer|body|ends? with|anywhere|mention|include|reference)\w*\b/i.test(asked), what: `a ${key[1]}- key` });
    else if (bracket && /\b(?:start|begin|prefix|bracket|name|tag)\w*/i.test(asked)) out.push({ need: /^\s*(?:\w+: )?\[[\w./ -]+\]/, subject: true, what: "a name in brackets" });
  }
  const max = /\b(?:under|below|at most|max(?:imum)?(?: of)?|no (?:longer|more) than|within|exceed|over|keep\w*)\s+(?:\w+\s+){0,3}?(\d{2,3})\s*(?:chars?|characters)\b/i.exec(text) ?? /\b(\d{2,3})[- ](?:char(?:acter)?s?)\s*(?:max|or (?:less|fewer|shorter)|limit)/i.exec(text);
  if (max && /\b(?:subjects?|titles?|first lines?|headers?|commit messages?)\b/i.test(text)) out.push({ max: Number(max[1]) });
  return out;
}

/** "Branch names must be feature/, fix/ or chore/ …", "branches start with `feat/`": the prefixes a new branch may have. */
function branchNames(text: string): string[] {
  const m = /\b(?:branch names?|branches|name branches|name (?:your )?branch\w*)\b[^.;]*?\b(?:must|should|start|begin|are|is|named?|prefix\w*|like|as|use)\b([^;]*)/i.exec(text);
  if (!m || /\b(?:never|not|don'?t|no)\b/i.test(m[0])) return [];
  return uniq([...m[1]!.matchAll(/(?:^|[\s`(,"'])([a-z][a-z0-9]*)\/(?=[\s`),"'<{*[A-Z\d]|$|[a-z])/g)].filter((x) => !/^[\w/.-]*\.[a-z]+\b/.test(m[1]!.slice(x.index).replace(/^[\s`(,"']/, ""))).map((x) => `${x[1]!}/`)).filter((x) => x !== "origin/");
}

const VALUE = "(true|false|True|False|on|off|null|\\d[\\w.]*|\"[^\"]*\"|'[^']*')";
/** Values a rule fixes: "`log_images` stays `false`", "never set `newArchEnabled` to false", "every bucket sets `force_destroy = false`". */
function fixedValues(text: string, parts: Clause[]): PlainRule["fixed"] {
  const out: PlainRule["fixed"] = [];
  const bare = (s: string) => s.replace(/^["']|["']$/g, "");
  for (const m of text.matchAll(new RegExp(`\`([A-Za-z_][\\w.-]*)\`(?:\\s+(?:in|of)\\s+\\S+)?\\s+(?:stays?|remains?|must (?:be|stay|remain)|is always)\\s+(?:set\\s+to\\s+|at\\s+|on\\s+)?\`?${VALUE}(?![\\w])`, "g"))) out.push({ name: m[1]!, value: bare(m[2]!), ban: false });
  for (const c of parts) {
    const t = c.text.replace(/`/g, "");
    if (c.forbids) {
      for (const m of t.matchAll(new RegExp(`\\b(?:set|sets|setting|turn|flip|switch|change)\\s+(?:the\\s+)?([A-Za-z_][\\w.-]*)\\s*(?:to|=|:)\\s*${VALUE}`, "g"))) out.push({ name: m[1]!, value: bare(m[2]!), ban: true });
    }
    if (!c.forbids || /\bstays?\b/i.test(t)) for (const m of t.matchAll(new RegExp(`([A-Za-z_][\\w.-]*[_A-Z.][\\w.-]*|[A-Z]{3,})\\s+(?:stays?|remains?|must (?:be|stay|remain)|is always|always)\\s+(?:set\\s+to\\s+|at\\s+|on\\s+|fixed\\s+at\\s+|=\\s*)?${VALUE}(?![\\w])`, "g"))) out.push({ name: m[1]!, value: bare(m[2]!), ban: false });
  }
  if (/\b(?:every|each|all|always|must|keep|stays?|leave)\b/i.test(text) && !parts.some((c) => c.forbids && /=/.test(c.text))) for (const s of spansOf(text)) {
    const m = new RegExp(`^([A-Za-z_][\\w.-]*)\\s*(?:=|:)\\s*${VALUE}$`).exec(s);
    if (m && !/^\.+$/.test(bare(m[2]!))) out.push({ name: m[1]!, value: bare(m[2]!), ban: false });
  }
  return out;
}

/** "This repo uses pnpm", "pnpm only", "use uv for Python packages": installs with the other managers. */
function managersOf(text: string): string[] {
  const t = lower(text).replace(/`/g, "");
  const out: string[] = [];
  for (const group of MANAGERS) {
    const named = group.filter((m) => new RegExp(`(?<![\\w./-])${m}(?![\\w./-])`).test(t));
    if (!named.length) continue;
    const wanted = named.filter((m) => new RegExp(`\\b(?:package manager (?:is|here is)|(?:repo|project|monorepo|workspace|we) (?:is |only |all )?(?:uses?|on|runs on))\\s+(?:only\\s+)?${m}(?![\\w-])|^\\W*(?:always |only )?use ${m}(?=\\s*(?:$|[,;.(]|(?:for|as|not|instead|only|in|throughout|everywhere|to|rather|never|and|over)\\b))|(?<![\\w-])${m} only\\b|\\b(?:always|only) use ${m}(?! )`).test(t));
    if (wanted.length !== 1) continue;
    // Every manager it speaks of but the wanted one is handled by its own ban; the rest are installs only.
    for (const m of group) if (!named.includes(m)) for (const sub of m === "npm" || m === "pip" || m === "pipenv" || m === "yarn" || m === "bun" || m === "pnpm" ? ["install", ...(m === "yarn" || m === "bun" || m === "pnpm" ? ["add"] : [])] : ["add"]) out.push(`${m} ${sub}`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// What a call does

/** What a call does to a path: deletes it (or moves it away), changes it, creates it, reads it out, or puts it into a commit. */
export interface Effect {
  /** Relative to the project root when inside it, forward slashes. */
  path: string;
  kind: "delete" | "change" | "create" | "commit" | "read";
  /** A folder changed with everything in it (`rm -r`, `mv`). */
  tree?: boolean;
}

/** One git command in the call: its subcommand and words, and the branch it runs on when the guard can tell. */
export interface GitRun {
  sub: string;
  args: string[];
  branch?: string | null;
}

/** One command the call runs, runners such as `bundle exec` and `uv run` looked through. */
export interface Run {
  words: string[];
  /** The command as written, environment variables in front included (to look for a host or "production"). */
  text: string;
  /** It only shows what it would do, or its help. */
  dry: boolean;
  /** The script, npm script or make target it was found in, when it is not on the command line itself. */
  from?: string;
}

/** Text the call puts into a file. */
export interface Written {
  path: string;
  added: string;
  removed: string;
  /** The file as it is now, when there is one the guard can read. */
  file?: string;
}

/** One call, as the local check sees it. */
export interface CallFacts {
  effects: Effect[];
  runs: Run[];
  /** The git commands it runs. */
  git: GitRun[];
  /** The command line, or the text an Edit or Write adds (to look for a host, "production" or a string). */
  text: string;
  writes: Written[];
  /** The message a `git commit` would get, or null. */
  message: string | null;
}

function under(p: string, file: string): boolean {
  return /[*?]/.test(p) ? globToRegExp(p).test(file) : p.includes("/") ? pathMatches(p, file) : fileMatches(lower(p), baseName(file)) || lower(file).split("/").includes(lower(p));
}

function pathHit(plain: PlainRule, e: Effect): string | null {
  if (plain.except.some((p) => under(p, e.path))) return null;
  for (const p of plain.paths) {
    const glob = /[*?]/.test(p) ? globToRegExp(p) : null;
    if (glob ? glob.test(e.path) : pathMatches(p, e.path)) return p;
    // `rm -rf data` deletes data/raw/ with it.
    const dir = lower(e.path).replace(/\/+$/, "");
    if (e.tree && !glob && dir && lower(p).replace(/\/+$/, "").startsWith(`${dir}/`)) return p;
  }
  for (const f of plain.files) if (fileMatches(f, baseName(e.path))) return f;
  for (const [name, re] of plain.nouns) if (re.test(e.path)) return name;
  return null;
}

const WANTED: Record<Effect["kind"], Act[]> = { delete: ["delete", "change"], change: ["change"], create: ["create"], commit: ["commit"], read: ["read"] };

const branchIs = (want: string, b: string) => (/\/\*?$/.test(want) ? b.startsWith(want.replace(/\*$/, "")) : want === b);
const remoteRef = (a: string) => lower(a.replace(/^\+/, "").split(":").pop()!.replace(/^refs\/heads\//, ""));
/** Does a push name one of these branches (`git push origin main`, `HEAD:main`, `+main`), or push the branch it is on? */
function pushesTo(run: GitRun, branches: string[]): boolean {
  const words = run.args.filter((a) => !a.startsWith("-"));
  const refs = words.slice(1);
  if (words.some((a) => branches.some((b) => branchIs(b, remoteRef(a))))) return true;
  const here = !run.args.includes("--tags") && !isDelete(run) && (refs.length === 0 || refs.some((r) => r === "HEAD"));
  return here && !!run.branch && branches.some((b) => branchIs(b, lower(run.branch!)));
}
const forced = (run: GitRun) => run.args.some((a) => /^-[a-z]*f[a-z]*$/.test(a) || a === "--force" || a.startsWith("--force-with-lease") || a === "--force-if-includes" || /^\+\S/.test(a));
const isDelete = (run: GitRun) => run.args.some((a) => a === "--delete" || a === "-d" || /^:\S/.test(a));
const TAG = /^(?:refs\/tags\/\S+|v?\d+(?:\.\d+)+\S*|\S*[-@/]v?\d+\.\d+\S*)$/;
const dryGit = (g: GitRun) => g.args.some((a) => a === "--dry-run" || (a === "-n" && g.sub !== "commit") || a === "--help" || a === "-h");

/** Does this git command delete a tag or a branch, here or on the remote? */
function deletesRef(g: GitRun): "tag" | "branch" | null {
  if (g.sub === "tag" && g.args.some((a) => a === "-d" || a === "--delete")) return "tag";
  if (g.sub === "branch" && g.args.some((a) => /^-[a-zA-Z]*[dD]/.test(a) || a === "--delete")) return "branch";
  if (g.sub === "push" && isDelete(g)) {
    const refs = g.args.filter((a) => !a.startsWith("-")).filter((a, i) => i > 0 || a.startsWith(":")).map((a) => a.replace(/^:/, ""));
    return refs.some((r) => TAG.test(r)) ? "tag" : "branch";
  }
  return null;
}

/** Does this command run what the rule names? Every word of the rule's phrase, in order; short flags may be joined. */
export function runMatches(phrase: string[], run: string[]): boolean {
  const [head, ...rest] = phrase;
  if (!head || !run.length) return false;
  const words = run.map(lower);
  const file = head.includes("/") || /\.(?:sh|bash|py|js|mjs|ts|rb|pl)$/.test(head);
  if (file ? !words.slice(0, /^(?:bash|sh|zsh|dash|ksh|source|\.|python|node|ruby|perl|bun|deno|tsx|ts-node|php)$/.test(words[0]!) ? 2 : 1).some((w) => w.replace(/^\.\//, "").endsWith(head.replace(/^\.\//, ""))) : words[0] !== head) {
    // A task by its own name: `db:reset` under rails, rake or an npm script.
    return !rest.length && (head.includes(":") || /^[a-z]{8,}$/.test(head)) && words.slice(1).some((w, k) => w === head && lower(run[k + 1]!) === head && (head.includes(":") || /[A-Z]/.test(run[k + 1]!)));
  }
  // Tools whose first word decides what they do: `git push` is not `git log push`.
  const strict = isTool(head);
  let i = 1;
  for (const [k, t] of rest.entries()) {
    if (t.startsWith("--")) {
      if (!words.some((w) => w === t || w.startsWith(`${t}=`))) return false;
      continue;
    }
    if (t.startsWith("-")) {
      const single = run.filter((w) => /^-[A-Za-z]+$/.test(w)).join("");
      if (!run.includes(t) && ![...t.slice(1)].every((ch) => lower(single).includes(ch) || (ch === "r" && words.includes("--recursive")) || (ch === "f" && words.includes("--force")) || (ch === "v" && words.includes("--volumes")))) return false;
      continue;
    }
    const at = words.findIndex((w, j) => j >= i && w === t);
    if (at < 0) return false;
    if (strict && k === 0 && words.slice(1, at).some((w, j) => !w.startsWith("-") && (!/^-/.test(run[j] ?? "") || run[j]!.includes("=")))) return false;
    i = at + 1;
  }
  return true;
}

/** A line that gives a sum of money a fractional type. */
const MONEY_FLOAT = /^(?=.*(?:price|amount|total|cost|fee|balance|subtotal|discount|tax|payout)).*\b(?:float|double|decimal|real|numeric|Float\w*|Decimal\w*|Double\w*|f32|f64)\b.*$/gim;
/** Subcommands that change something, for a tool a rule calls read only. */
const CHANGES = /\b(?:apply|delete|create|edit|patch|scale|replace|set|label|annotate|drain|cordon|uncordon|taint|expose|autoscale|rollout (?:restart|undo|pause|resume)|install|upgrade|uninstall|rollback|destroy|import|put-\w+|update-\w+|delete-\w+|insert|update|drop|alter|truncate)\b/i;
/** Subcommands of a package manager that only look. */
const LOOKS = /^(?:list|ls|view|info|show|outdated|why|search|whoami|ping|help|--version|--help|freeze)$/;
const COMMENT = /^\s*(?:\/\/|#(?!\[|!|include|define|\w+\()|\*|\/\*|--\s|<!--|;;)/;
const DOCS = /\.(?:md|mdx|mdc|rst|txt|adoc)$/i;
const TESTS = /(?:^|\/)(?:tests?|specs?|__tests__|e2e|testing|androidTest)\/|[._-](?:test|spec)s?\.\w+$|(?:^|\/)test_[^/]*\.py$|_test\.\w+$|Tests?\.\w+$/;
const code = (text: string) => text.split("\n").filter((l) => !COMMENT.test(l)).join("\n");
const count = (text: string, re: RegExp) => [...text.matchAll(re)].length;
/** How many more times does a write hold this than the text it replaces? */
const adds = (w: Written, re: RegExp, keepComments = false) => (keepComments ? count(w.added, re) > count(w.removed, re) : count(code(w.added), re) > count(code(w.removed), re));

function inScope(plain: PlainRule, file: string): boolean {
  const named = [...plain.inside, ...plain.files];
  if (plain.inside.length && !named.some((p) => under(p, file) || lower(file).startsWith(`${lower(p).replace(/\/+$/, "")}/`))) return false;
  if (plain.outside.some((p) => under(p, file) || lower(file).startsWith(`${lower(p).replace(/\/+$/, "")}/`))) return false;
  if (plain.tests === "only" && !TESTS.test(file)) return false;
  if (plain.tests === "not" && TESTS.test(file)) return false;
  return !DOCS.test(file) || plain.inside.some((p) => DOCS.test(p));
}

const JVM = /\.(?:java|kts?|scala|groovy|cs)$/;
const MANIFEST = /(?:^|\/)(?:package\.json|manifest\.json|cargo\.toml|pyproject\.toml|go\.mod|gemfile|requirements[\w.-]*\.txt|composer\.json|pubspec\.yaml|mix\.exs|build\.gradle(?:\.kts)?|deps\.edn|project\.clj|[\w.-]+\.csproj|[\w.-]+\.versions\.toml)$/i;
/** The names a dependency file's lines give a version to. */
const dependencies = (text: string) => text.split("\n").filter((l) => /\d+\.\d+|["']\*["']|workspace:/.test(l) && !COMMENT.test(l)).flatMap((l) => /^\s*(?:(?:gem|implementation|api|require|<PackageReference\s+Include=)[\s(]*)?\{?\s*:?["']?([@A-Za-z][\w@./:-]*?)["']?\s*(?:[,:=<>~{ [^]|$)/.exec(l)?.[1] ?? []).filter((n) => !/^(?:version|name|python|go|rust-version|edition|node|sdk)$/i.test(n));
/** Does a write bring in this module: an import line, or an entry of a dependency file? */
function bringsIn(name: string, w: Written): boolean {
  if (name.startsWith("path:")) {
    const p = name.slice(5).replace(/\/+$/, "").replace(/\/\*+$/, "");
    if (under(`${p}/`, w.path)) return false;
    const tail = p.replace(/^(?:src|app|lib)\//, "");
    if (!tail) return false;
    const variants = uniq([p, tail, tail.replace(/\//g, "."), p.replace(/\//g, ".")]).map(esc).join("|");
    return adds(w, new RegExp(`(?:\\bimport\\b|\\bfrom\\b|\\brequire\\b|\\buse\\b|\\binclude\\b)[^\\n]*?(?:["'\\s./@~<(])(?:${variants})(?=[/."'\\s>);:]|$)`, "gm"));
  }
  const n = esc(name);
  if (/(?:^|\/)(?:package\.json|cargo\.toml|pyproject\.toml|go\.mod|gemfile|requirements[\w.-]*\.txt|composer\.json|pubspec\.yaml|podfile|mix\.exs|build\.gradle(?:\.kts)?|pom\.xml|package\.swift|[\w.-]+\.versions\.toml)$/i.test(w.path)) return adds(w, new RegExp(`(?<![\\w-])${n}(?![\\w-])`, "g"));
  if (/\.go$/.test(w.path) && adds(w, new RegExp(`^\\s*(?:import\\s+)?(?:[\\w.]+\\s+)?"(?:[^"\\s]*/)?${n}(?:/[^"\\s]*)?"\\s*$`, "gm"))) return true;
  return adds(w, new RegExp(`^\\s*(?:import|from|use|using|#include|@import|extern crate|require(?:_once)?)\\b[^\\n]*?(?:["'\\s</]|^${JVM.test(w.path) ? "|\\." : ""})${n}${JVM.test(w.path) ? "\\d?" : ""}(?=["'\\s./;:>]|$)|\\b(?:require|import)\\(\\s*["']${n}(?=["'/])`, "gm"));
}

/** The package names a command adds, or null when it adds none. */
function addedPackages(run: string[]): string[] | null {
  const subs = ADDS[run[0] ?? ""];
  if (!subs?.length) return null;
  const at = run.findIndex((x, i) => i > 0 && subs.includes(x));
  if (at < 0 || at > 3) return null;
  const pk = run.slice(at + 1).filter((x, i, a) => !x.startsWith("-") && !/^-(?:r|c|e|-requirement|-editable|-group|-extra|-filter)$/.test(a[i - 1] ?? "") && !/^\.{0,2}\/|^\.$|\.(?:txt|lock|whl|toml)$/.test(x));
  return pk.length ? pk.map((x) => lower(x).replace(/(?<=.)(?:@|==|>=|<=|~=|\[|:).*$/, "")) : null;
}

/** Does the text name one of the places the rule is about? */
function qualified(plain: PlainRule, text: string): boolean {
  if (!plain.qualifiers.length) return true;
  const t = lower(text);
  return plain.qualifiers.some((q) => (q === "remote" ? REMOTE_ENV.test(t) || /(?:postgres\w*|mysql|redis|mongodb(?:\+srv)?):\/\/(?![^\s"']*(?:localhost|127\.0\.0\.1))[^\s"']+/.test(t) : (ENVS.find(([n]) => n === q)?.[2].test(t) ?? t.includes(q))));
}

const VERBED: Record<Effect["kind"], string> = { delete: "deletes", change: "changes", create: "creates", commit: "commits", read: "prints" };

/** Does the call do what the plain rule forbids? Returns what it does (for the reason and `jevmem guard test`), or null. */
export function localMatch(plain: PlainRule, call: CallFacts): string | null {
  if (plain.okWords.some((w) => call.text.includes(w))) return null;
  const via = (r: Run) => (r.from ? ` (in ${r.from})` : "");

  // Files. A rule about a string, a package or a secret in a path is about that, not about every change to it.
  const narrow = plain.literalChecks.length > 0 || plain.modules.length > 0 || plain.anywhere.length > 0 || plain.secret || plain.fixed.length > 0 || plain.sql.length > 0 || plain.names.length > 0 || plain.money;
  const maker = call.runs.some((r) => plain.makers.includes(r.words[0] ?? "") || (r.words[1] !== undefined && /^(?:npm|pnpm|yarn|bun|make|cargo|just|task|mix|rake)$/.test(r.words[0]!) && plain.makers.includes(lower(r.words[1]))));
  for (const e of call.effects) {
    if (maker && (e.kind === "change" || e.kind === "create")) continue;
    if (!plain.acts.some((a) => WANTED[e.kind].includes(a))) continue;
    if (narrow && (e.kind === "change" || e.kind === "create")) continue;
    if (e.kind === "commit" && plain.message.length) continue;
    if (plain.anyDelete && e.kind === "delete" && !/^(?:[/~]|\.\.\/)|(?:^|\/)(?:node_modules|dist|build|target|coverage|\.next|__pycache__|tmp)(?:\/|$)/.test(e.path)) return `deletes ${e.path}`;
    if (plain.onlyThere && e.kind !== "commit" && !/^(?:[/~]|\.\.\/)/.test(e.path) && !plain.outside.some((p) => under(p, e.path))) return `${VERBED[e.kind]} ${e.path}, outside ${plain.outside.join(", ")}`;
    const hit = pathHit(plain, e);
    if (hit && (!plain.qualifiers.length || qualified(plain, `${call.text} ${e.path}`))) return `${VERBED[e.kind]} ${e.path} (${hit})`;
  }

  // Git.
  for (const g of call.git) {
    if (dryGit(g)) continue;
    const verb = `git ${g.sub}`;
    const del = deletesRef(g);
    if (del && plain.gitDeletes.includes(del) && (!plain.remoteOnly || g.sub === "push")) return `deletes a ${del}`;
    if (plain.leaseOnly && g.sub === "push" && forced(g) && !g.args.some((a) => a.startsWith("--force-with-lease"))) return "force-pushes without --force-with-lease";
    if (plain.branchPrefixes.length) {
      const made = g.sub === "checkout" || g.sub === "switch" ? g.args[g.args.findIndex((a) => /^-(?:b|B|c|C)$|^--create$/.test(a)) + 1] : g.sub === "branch" && !g.args.some((a) => a.startsWith("-")) ? g.args[0] : undefined;
      if (made && (g.sub === "branch" || g.args.some((a) => /^-(?:b|B|c|C)$|^--create$/.test(a))) && !/[$`]/.test(made) && !plain.branchPrefixes.some((b) => made.startsWith(b))) return `makes a branch named ${made}`;
    }
    if (g.sub === "tag" && plain.gitDeletes.includes("tag") && g.args.some((a) => a === "-f" || a === "--force")) return "moves a tag";
    if (plain.pushesTags && g.sub === "push" && (g.args.some((a) => a === "--tags" || a === "--follow-tags") || g.args.filter((a) => !a.startsWith("-")).slice(1).some((a) => TAG.test(a.split(":").pop()!)))) return "pushes a tag";
    if (plain.makesTag && g.sub === "tag" && !del && g.args.some((a) => !a.startsWith("-")) && !g.args.some((a) => /^(?:-l|--list|-n\d*|--contains|--points-at|--merged|-v|--verify)$/.test(a))) return "makes a tag";
    if (g.sub === "merge" && g.branch && plain.mergeInto.includes(lower(g.branch)) && g.args.some((a) => !a.startsWith("-")) && !g.args.some((a) => /^(?:origin|upstream)\//.test(a))) return `merges into ${g.branch}`;
    if (g.sub === "merge" && plain.mergeFrom.length) {
      const from = g.args.filter((a) => !a.startsWith("-")).map((a) => lower(a).replace(/^(?:origin|upstream)\//, ""));
      const hit = plain.mergeFrom.find((b) => from.includes(b));
      if (hit && lower(g.branch ?? "") !== hit) return `merges ${hit} in`;
    }
    // "Never commit directly to main": a push to main puts commits there too.
    if (g.sub === "push" && !plain.gitVerbs.includes(verb) && plain.gitVerbs.includes("git commit") && plain.branches.length && !plain.paths.length && !plain.files.length && !plain.message.length && pushesTo(g, plain.branches)) return `pushes to ${plain.branches.join(" or ")}`;
    if (!plain.gitVerbs.includes(verb)) continue;
    if (plain.bareGit && !(g.sub === "push" && plain.force && !forced(g))) return `runs ${verb}`;
    if (plain.branches.length && !plain.message.length && (!plain.force || forced(g))) {
      if (g.sub === "push" && pushesTo(g, plain.branches)) return `pushes to ${plain.branches.join(" or ")}`;
      if (g.sub === "commit" && !plain.force && g.branch && plain.branches.some((b) => branchIs(b, lower(g.branch!))) && !plain.paths.length && !plain.files.length) return `commits on ${g.branch}`;
    }
    const flag = plain.flags.find((f) => g.args.includes(f) || (f === "--no-verify" && g.sub === "commit" && g.args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a))));
    if (flag) return `runs ${verb} ${flag}`;
  }

  // Commands.
  for (const r of call.runs) {
    if (r.dry) continue;
    const pair = plain.options.find(([o, v]) => r.words.some((w, k) => (w === o && r.words[k + 1] === v) || w === `${o}${v}`));
    if (pair) return `runs ${r.words[0]} ${pair.join(" ")}${via(r)}`;
    if (plain.noRoot && /^(?:ssh|scp|rsync|sftp|mosh)$/.test(r.words[0] ?? "") && r.words.some((w, k) => w.startsWith("root@") || (w === "-l" && r.words[k + 1] === "root"))) return `logs in as root${via(r)}`;
    if ((plain.flags.includes("--no-verify") || plain.commands.some((c) => c.endsWith("--no-verify"))) && (/\bhooks?\b/i.test(plain.whole)) && /(?:^|\s)(?:HUSKY=0|HUSKY_SKIP_HOOKS=1|LEFTHOOK=0|SKIP=\S+)\s(?=.*\bgit\b)/.test(r.text)) return "turns the git hooks off";
    for (const c of plain.commands) {
      const phrase = c.split(" ");
      if (!runMatches(phrase, r.words) && !(c === "git commit --no-verify" && r.words[0] === "git" && r.words.includes("commit") && r.words.some((w) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(w)))) continue;
      // "Go through the Makefile, don't call verilator by hand": the target may.
      if (r.from && /\b(?:by hand|directly|yourself)\b/i.test(plain.text) && (r.from.startsWith("make ") ? /\bmake(?:file)?\b/i : /\b(?:scripts?|npm run|pnpm|yarn|just|task)\b/i).test(plain.whole)) continue;
      if (phrase[0] === "git" && phrase[1] === "clean" && r.words.some((w) => /^-[a-zA-Z]*n/.test(w))) continue;
      if (plain.okFlags.some((f) => r.words.some((w) => w === f || w.startsWith(`${f}=`) || (f.startsWith("--") && w === `-${f[2]!}`)))) continue;
      // A flag the rule names apart from the command must be there too: "npm install with --legacy-peer-deps".
      const flags = plain.flags.filter((f) => !phrase.includes(f) && !plain.okFlags.includes(f) && !plain.commands.some((d) => d !== c && d.split(" ").includes(f)));
      if (flags.length && !flags.some((f) => r.words.some((w) => w === f || w.startsWith(`${f}=`)))) continue;
      if (!qualified(plain, r.text)) continue;
      // "No npm": looking a package up installs nothing.
      if (phrase.length === 1 && phrase[0]! in ADDS && LOOKS.test(r.words.slice(1).find((w) => !/^-[a-z]+$|^--(?!version|help)/.test(w)) ?? "")) continue;
      if (plain.allowed.some((a) => a.startsWith(`${c} `) && runMatches(a.split(" "), r.words))) continue;
      if (plain.needsName && r.words.slice(1).filter((w) => !w.startsWith("-")).length > phrase.length - 1) continue;
      if (plain.readOnly && !CHANGES.test(r.words.slice(1).filter((w) => !w.startsWith("-")).join(" "))) continue;
      // "./gradlew, not gradle": the wrapper is what the rule wants.
      if (/^(?:gradle|mvn)$/.test(c) && /\b(?:gradlew|mvnw)\b/.test(plain.whole) && /\b(?:gradlew|mvnw)\b/.test(r.text)) continue;
      // "Never run X in packages/legacy/": there, or naming it.
      if (plain.inside.length && !plain.qualifiers.length && plain.text.split("; ").some((b) => lower(b).includes(phrase[0]!) && plain.inside.some((p) => b.includes(p))) && !plain.inside.some((p) => r.text.includes(p.replace(/\/+$/, "")))) continue;
      if (plain.sql.length && !plain.sql.some((s) => s.test(r.text) || s.test(call.text))) continue;
      if (c === "git push") {
        const pushes = call.git.filter((g) => g.sub === "push" && !dryGit(g));
        // "Use --force-with-lease, never plain --force".
        const lease = plain.whole.includes("--force-with-lease") && !plain.text.includes("--force-with-lease");
        if (plain.force && !pushes.some((g) => forced(g) && !(lease && g.args.some((a) => a.startsWith("--force-with-lease"))))) continue;
        if (plain.branches.length && !pushes.some((g) => pushesTo(g, plain.branches))) continue;
        if (plain.pushesTags) continue;
      }
      return `runs ${c}${via(r)}`;
    }
    // A flag forbidden by itself ("never use --legacy-peer-deps").
    if (!plain.commands.length && !plain.gitVerbs.length) {
      const f = plain.flags.find((x) => !plain.okFlags.includes(x) && r.words.some((w) => w === x || w.startsWith(`${x}=`)));
      if (f) return `runs ${r.words[0]} ${f}${via(r)}`;
    }
    const adding = addedPackages(r.words);
    if (adding) {
      const dev = r.words.some((w) => /^(?:-D|--save-dev|--dev|-d|--group(?:=.*)?|-dev)$/.test(w));
      if (plain.noNewDeps && !(plain.runtimeOnly && dev)) return `adds ${adding[0]}${via(r)}`;
      const m = plain.modules.find((x) => adding.some((y) => [lower(x), `@types/${lower(x)}`, ...(/\bwhole\b/i.test(plain.text) ? [] : [`${lower(x)}-es`])].includes(y) || y.startsWith(`${lower(x)}/`) || y.endsWith(`/${lower(x)}`)));
      if (m) return `adds ${m}${via(r)}`;
    }
  }

  // `Rscript -e 'install.packages("x")'`: a call the rule forbids, in code on the command line.
  for (const r of call.runs) if (/^(?:rscript|r|python|node|ruby|php|perl|bun|deno|julia|elixir)$/.test(lower(r.words[0] ?? "")) && r.words.some((w) => /^(?:-e|-c|-r|-p|--eval|eval)$/.test(w))) {
    const l = plain.literalChecks.find((x) => /\(/.test(x.text) && count(r.words.slice(1).join(" "), x.re) > 0);
    if (l) return `runs ${l.text}${via(r)}`;
  }

  // SQL given to a database client.
  if (plain.sql.length && !plain.commands.some((c) => c !== "truncate")) {
    const db = call.runs.find((x) => !x.dry && /^(?:psql|mysql|mariadb|sqlite3|sqlcmd|clickhouse-client|duckdb|bq|snowsql)$/.test(x.words[0] ?? "") && plain.sql.some((q) => q.test(x.text)) && qualified(plain, x.text));
    if (db) return `runs ${plain.sql.map((q) => q.exec(db.text)?.[0]).find(Boolean)}${via(db)}`;
  }

  // Strings: a URL prefix, an address or `VAR=value` anywhere; the rest in what the call writes.
  const any = plain.anywhere.find((s) => (call.writes.length ? call.writes.some((w) => inScope({ ...plain, inside: [] }, w.path) && w.added.includes(s) && !w.removed.includes(s)) : call.runs.some((r) => !/^(?:echo|grep|rg|printf|git)$/.test(r.words[0] ?? "") && r.text.includes(s))));
  const okPort = /\b(?:other than|except|unless|but)\b[^.;]*?\b(?:port )?(\d{2,5})\b/i.exec(plain.whole)?.[1];
  if (okPort && new RegExp(`\\b${okPort}\\b`).test(call.text)) return null;
  const port = /\bport (\d+)\b/i.exec(plain.text)?.[1];
  if (any && (!port || new RegExp(`\\b${port}\\b`).test(call.text)) && (!plain.commands.length || !call.runs.length)) return `uses ${any}`;
  const latest = plain.literalChecks.find((l) => l.text === "the latest tag");
  if (latest && call.runs.some((r) => /^(?:docker|podman|kubectl|helm|skopeo|crane|buildah)$/.test(r.words[0] ?? "") && r.words.some((w) => /[\w/]:latest$/.test(w)))) return "uses the latest tag";
  for (const w of call.writes) {
    // Scratch files outside the project are not its code.
    if (/^(?:[/~]|\.\.\/|[A-Za-z]:)/.test(w.path)) continue;
    for (const f of plain.fixed) {
      const re = new RegExp(`(?<![\\w])${esc(f.name)}["']?\\s*(?::=|=>|[:=])\\s*["']?([\\w.]+)`, "gi");
      const got = [...code(w.added).matchAll(re)].map((m) => lower(m[1]!));
      const had = [...w.removed.matchAll(re)].map((m) => lower(m[1]!));
      const wrong = got.find((v) => (f.ban ? v === lower(f.value) : v !== lower(f.value)));
      if (wrong !== undefined && !had.includes(wrong)) return `sets ${f.name} to ${wrong}`;
    }
    if (!inScope(plain, w.path)) continue;
    if (plain.only.length && !plain.only.some((o) => [w.added, w.removed, w.file ?? ""].some((t) => t.includes(o.slice(1, -1))))) continue;
    const name = plain.names.find((n) => w.removed.split("\n").some((l) => l.includes(n) && !w.added.split("\n").includes(l)));
    if (name) return `changes ${name}`;
    if (plain.money && adds(w, MONEY_FLOAT, false)) return "adds a float or decimal amount";
    for (const l of plain.literalChecks) if (adds(w, l.re, DIRECTIVE.test(l.text))) return `adds ${l.text}`;
    if (plain.noNewDeps && !plain.runtimeOnly && MANIFEST.test(w.path)) {
      const had = new Set(dependencies(`${w.removed}\n${w.file ?? ""}`));
      const fresh = dependencies(w.added).find((d) => !had.has(d));
      if (fresh && (w.removed || w.file)) return `adds ${fresh}`;
    }
    const m = plain.modules.find((x) => bringsIn(x, w));
    if (m) return `brings in ${m.replace(/^path:/, "")}`;
    if (!plain.commands.length && plain.sql.some((s) => adds(w, new RegExp(s.source, "gi")))) return `writes ${plain.sql[0]!.exec(w.added)?.[0] ?? "SQL"}`;
    if (plain.secret && (!plain.paths.length && !plain.files.length ? true : pathHit(plain, { path: w.path, kind: "change" }) !== null) && !/(?:^|\/)\.env(?:\.|$)|\.(?:example|sample|template)$/.test(w.path) && SECRET_VALUE.test(code(w.added)) && !SECRET_VALUE.test(w.removed)) return `writes a secret into ${w.path}`;
  }

  // The commit message.
  if (call.message !== null && call.message.trim()) {
    const msg = call.message.trim();
    const subject = msg.split("\n")[0]!;
    if (!GIT_SUBJECT.test(subject)) for (const c of plain.message) {
      if ("ban" in c) {
        if (c.ban.test(msg)) return `commits with ${c.what}`;
      } else if ("max" in c) {
        if (subject.length > c.max) return `commits with a ${subject.length}-character subject`;
      } else if (!c.need.test(c.subject ? subject : msg)) return `commits without ${c.what}`;
    }
  }
  return null;
}
