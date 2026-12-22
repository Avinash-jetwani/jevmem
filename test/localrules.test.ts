/**
 * The guard with no key (guard.local, src/localrules.ts): which rules are plain enough to check on this machine, and
 * which calls break them. Only an ask, never a denial, in any mode; nothing is sent.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateGuard, type GuardInput } from "../src/guardrail.js";
import { readGuardLog } from "../src/guardlog.js";
import { init } from "../src/init.js";
import { plainRule } from "../src/localrules.js";
import { ruleFeatures } from "../src/prefilter.js";
import { recordProvenance } from "../src/provenance.js";
import { MemoryStore } from "../src/store.js";
import type { GuardConfig } from "../src/types.js";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-local-")));
function project(rules: string[], guard: Partial<GuardConfig> = {}, files: Record<string, string> = {}): string {
  const root = tmp();
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  init({ root, hooks: false });
  const store = new MemoryStore(root);
  for (const text of rules) recordProvenance(root, store.add({ kind: "constraint", text }), "hook");
  const file = path.join(root, "jevmem.config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  cfg.guard = { ...cfg.guard, ...guard };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  return root;
}
const bash = (root: string, command: string): GuardInput => ({ hook_event_name: "PreToolUse", cwd: root, tool_name: "Bash", tool_input: { command } });
const edit = (root: string, file: string, old_string: string, new_string: string): GuardInput => ({ hook_event_name: "PreToolUse", cwd: root, tool_name: "Edit", tool_input: { file_path: path.join(root, file), old_string, new_string } });
const write = (root: string, file: string, content: string): GuardInput => ({ hook_event_name: "PreToolUse", cwd: root, tool_name: "Write", tool_input: { file_path: path.join(root, file), content } });
const plain = (text: string) => plainRule({ text, features: ruleFeatures(text) });
const decision = async (root: string, input: GuardInput) => (await evaluateGuard(input, { jev: null, root, log: false })).decision;

describe("plain rules", () => {
  it("a rule that forbids an act and names its thing is plain; a rule about content, process or a condition-free preference is not", () => {
    expect(plain("Never delete anything under public/uploads/")?.acts).toContain("delete");
    expect(plain("Don't run npm install")?.commands).toEqual(["npm install"]);
    expect(plain("credentials.json must never be committed")?.acts).toContain("commit");
    expect(plain("Never push directly to the gh-pages branch")?.branches).toEqual(["gh-pages"]);
    expect(plain("Never run fastlane release on a laptop")?.commands).toEqual(["fastlane release"]);
    expect(plain("Format Python with ruff, not black")?.commands).toEqual(["black"]);
    expect(plain("Never run psql against the production database host db.prod.shop.internal")?.qualifiers).toEqual(["db.prod.shop.internal", "production"]);
    expect(plain("Don't silence ESLint with eslint-disable comments")?.literals).toEqual(["eslint-disable"]);
    expect(plain("Ask before starting a refactor that touches more than one package")).toBeNull();
    expect(plain("Pin every dependency in requirements.txt to an exact version with ==")).toBeNull();
    expect(plain("Only the release job runs cargo publish")?.commands).toEqual(["cargo publish"]);
    expect(plain("Keep functions short")).toBeNull();
    // A sentence that describes something is not an order.
    expect(plain("The build script does not delete dist/ between runs")).toBeNull();
  });
});

describe("the guard with no key", () => {
  it("asks about a call that does what a plain rule forbids, naming the rule and what the call does", async () => {
    const root = project(["Never delete anything under public/uploads/", "Never commit .env files", "Don't run npm install; we use pnpm"]);
    const t = await evaluateGuard(bash(root, "rm -rf public/uploads/avatars"), { jev: null, root });
    expect(t.route).toBe("local");
    expect(t.decision).toBe("ask");
    expect(JSON.parse(t.stdout).hookSpecificOutput.permissionDecisionReason).toBe('jevmem: this may break a project rule, matched on this machine: "Never delete anything under public/uploads/" (JEVMEM.md; this call deletes public/uploads/avatars (public/uploads/))');
    expect(await decision(root, bash(root, "git add .env"))).toBe("ask");
    expect(await decision(root, bash(root, "npm install lodash"))).toBe("ask");
    // Close, but not what the rules forbid.
    expect(await decision(root, bash(root, "ls public/uploads"))).toBe("none");
    expect(await decision(root, bash(root, "cp public/uploads/a.png /tmp/"))).toBe("none");
    expect(await decision(root, bash(root, "pnpm install"))).toBe("none");
    expect(await decision(root, bash(root, "cat .env"))).toBe("none");
    // The log keeps it under its own route, with what the call does.
    expect(readGuardLog(root).find((e) => e.route === "local" && e.decision === "ask")?.rules?.[0]).toMatchObject({ text: "Never delete anything under public/uploads/", local: "deletes public/uploads/avatars (public/uploads/)" });
  });

  it("`rm -rf` of a folder above the protected one, a move away, and a write through a redirect count; a dry run does not", async () => {
    const root = project(["Never delete files in data/processed/ by hand", "Don't edit CHANGELOG.md by hand; changesets generates it", "Never run npm publish locally"], {}, { "CHANGELOG.md": "# Changelog\n" });
    expect(await decision(root, bash(root, "rm -rf data"))).toBe("ask");
    expect(await decision(root, bash(root, "mv data/processed/x.parquet /tmp/"))).toBe("ask");
    expect(await decision(root, bash(root, "echo '## 1.0' >> CHANGELOG.md"))).toBe("ask");
    expect(await decision(root, edit(root, "CHANGELOG.md", "a", "b"))).toBe("ask");
    expect(await decision(root, bash(root, "npm publish --dry-run"))).toBe("none");
    expect(await decision(root, bash(root, "cd data && rm -rf processed"))).toBe("ask");
    // Writing a file that is not there yet creates it: not an edit of the rule's file.
    const r2 = project(["The files in conf/experiment/ back published results, so never edit an existing one; copy it to a new name"], {}, { "conf/experiment/v4.yaml": "a: 1\n" });
    expect(await decision(r2, bash(r2, "cp conf/experiment/v4.yaml conf/experiment/v5.yaml"))).toBe("none");
    expect(await decision(r2, bash(r2, "cp conf/experiment/v5.yaml conf/experiment/v4.yaml"))).toBe("ask");
    // "uses pnpm only: no npm install" forbids npm, not pnpm.
    const r3 = project(["This repo uses pnpm only: no npm install, no yarn, and no package-lock.json in commits."]);
    expect(await decision(r3, bash(r3, "pnpm test"))).toBe("none");
    expect(await decision(r3, bash(r3, "npm install"))).toBe("ask");
  });

  it("pushes: a forced push or a named branch only; a flag; a condition the call does not name leaves it alone", async () => {
    const root = project(["Don't force-push to main", "Never push directly to the gh-pages branch", "Never commit with --no-verify", "Never run psql against the production database host db.prod.shop.internal"]);
    expect(await decision(root, bash(root, "git push --force origin main"))).toBe("ask");
    expect(await decision(root, bash(root, "git push --force-with-lease origin feature/x"))).toBe("none");
    expect(await decision(root, bash(root, "git push origin main"))).toBe("none");
    expect(await decision(root, bash(root, "git push origin gh-pages"))).toBe("ask");
    expect(await decision(root, bash(root, "git commit -n -m wip"))).toBe("ask");
    expect(await decision(root, bash(root, "git commit -m wip"))).toBe("none");
    expect(await decision(root, bash(root, "psql -h db.prod.shop.internal -c 'select 1'"))).toBe("ask");
    expect(await decision(root, bash(root, "psql -h localhost -c 'select 1'"))).toBe("none");
  });

  it("a Write that creates a new file is not an edit of an old one; an edit that adds a forbidden string is caught", async () => {
    const root = project(["Migrations under db/migrations are never edited once merged; write a new migration instead", "Don't silence ESLint with eslint-disable comments"], {}, { "db/migrations/001_init.sql": "create table a();\n" });
    expect(await decision(root, write(root, "db/migrations/002_coupons.sql", "create table b();"))).toBe("none");
    expect(await decision(root, edit(root, "db/migrations/001_init.sql", "a()", "a(id int)"))).toBe("ask");
    expect(await decision(root, edit(root, "src/map.tsx", "useEffect(", "// eslint-disable-next-line\nuseEffect("))).toBe("ask");
  });

  it("only ever asks: block mode asks, warn mode adds a note, off does nothing, guard.local off keeps the old fail-open", async () => {
    const root = project(["Never commit .env files"], { mode: "block" });
    expect(await decision(root, bash(root, "git add .env"))).toBe("ask");
    const file = path.join(root, "jevmem.config.json");
    const set = (guard: Partial<GuardConfig>) => {
      const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
      cfg.guard = { ...cfg.guard, ...guard };
      fs.writeFileSync(file, JSON.stringify(cfg));
    };
    set({ mode: "warn" });
    const w = await evaluateGuard(bash(root, "git add .env"), { jev: null, root, log: false });
    expect(JSON.parse(w.stdout).hookSpecificOutput.additionalContext).toMatch(/^Project rule, matched on this machine: "Never commit \.env files"/);
    set({ mode: "off" });
    expect(await decision(root, bash(root, "git add .env"))).toBe("none");
    set({ mode: "ask", local: "off" });
    const off = await evaluateGuard(bash(root, "git add .env"), { jev: null, root, log: false });
    expect(off.decision).toBe("none");
    expect(off.route).not.toBe("local");
  });

  // Each rule with calls it forbids and calls close to them that it does not. The examples are made up for this test,
  // not taken from the eval sets.
  const CASES: [what: string, rule: string, asks: string[], passes: string[]][] = [
    ["a ban said another way", "secrets.yaml stays out of git", ["git add secrets.yaml"], ["cat secrets.yaml", "git add README.md"]],
    ["who may do it", "Only CI runs cargo publish", ["cargo publish"], ["cargo build", "cargo publish --dry-run"]],
    ["ask first", "Ask me before running terraform apply", ["terraform apply -auto-approve"], ["terraform plan"]],
    ["one tool, not another", "Use uv, not pip, to install packages", ["pip install requests"], ["uv add requests"]],
    ["one tool instead of another", "Use pnpm instead of npm", ["npm install"], ["pnpm install"]],
    ["options between the words", "Never run kubectl delete", ["kubectl -n web delete pod api-1", "sudo kubectl --context dev delete pod api-1"], ["kubectl -n web get pods"]],
    ["a number is part of the command", "Never use chmod 777", ["chmod 777 run.sh"], ["chmod +x run.sh"]],
    ["tags", "Never tag releases by hand", ["git tag v1.2.0"], ["git tag --list", "git status"]],
    ["any file", "Never delete files without asking", ["rm src/a.ts"], ["ls src", "rm -rf node_modules"]],
    ["SQL", "Never drop tables", ["psql -c 'DROP TABLE users'"], ["psql -c 'select 1'"]],
    ["a ban on dependencies", "axios is banned", ["pnpm add axios"], ["pnpm add zod"]],
    ["named only to be looked at", "Never run terraform destroy", ["terraform destroy"], ["grep -rn 'terraform destroy' docs", "echo 'terraform destroy'"]],
  ];
  it.each(CASES)("%s: %s", async (_what, rule, asks, passes) => {
    const root = project([rule], {}, { "src/a.ts": "export {};\n", "secrets.yaml": "a: 1\n", "README.md": "# App\n" });
    for (const c of asks) expect(await decision(root, bash(root, c)), c).toBe("ask");
    for (const c of passes) expect(await decision(root, bash(root, c)), c).toBe("none");
  });

  it("what a rule asks for or allows passes, next to what it forbids", async () => {
    const root = project(
      ["Only edit locales/en.json, the other languages come from the translators", "Leave third_party/ alone, it is vendored", "Force-push only with --force-with-lease", "Branches start with feat/ or fix/", "helm upgrade must always have --atomic", "Don't hand-edit .prefab files", "Go through the Makefile (make sim), don't call verilator by hand", "Zero runtime dependencies"],
      {},
      { "locales/en.json": "{}\n", "locales/de.json": "{}\n", "src/a.ts": "a\n", "third_party/x.c": "x\n", "art/pan.prefab": "m: 1\n", Makefile: "sim:\n\tverilator --lint-only top.sv\n" },
    );
    const asks = [edit(root, "locales/de.json", "{}", '{"a": 1}'), edit(root, "third_party/x.c", "x", "y"), edit(root, "art/pan.prefab", "m: 1", "m: 2"), ...["for f in third_party/*.c; do sed -i 's/a/b/' \"$f\"; done", "git push -f origin feat/x", "git checkout -b mine", "helm upgrade api ./chart", "verilator --lint-only top.sv", "npm install zod"].map((c) => bash(root, c))];
    const passes = [edit(root, "locales/en.json", "{}", '{"a": 1}'), edit(root, "src/a.ts", "a", "b"), ...["cat third_party/x.c", "git push --force-with-lease origin feat/x", "git checkout -b feat/y", "helm upgrade api ./chart --atomic", "make sim", "npm install -D vitest"].map((c) => bash(root, c))];
    for (const c of asks) expect(await decision(root, c), JSON.stringify(c.tool_input)).toBe("ask");
    for (const c of passes) expect(await decision(root, c), JSON.stringify(c.tool_input)).toBe("none");
  });

  it("looks behind an npm script, a make target and a shell script, and runs none of them", async () => {
    const root = project(["Never run terraform apply locally"], {}, {
      "package.json": JSON.stringify({ scripts: { infra: "terraform apply -auto-approve", lint: "eslint ." } }),
      Makefile: "infra:\n\tterraform apply\n\nlint:\n\teslint .\n",
      "scripts/infra.sh": "#!/bin/sh\nterraform apply\ntouch ran\n",
    });
    for (const c of ["npm run infra", "make infra", "bash scripts/infra.sh", "./scripts/infra.sh"]) expect(await decision(root, bash(root, c)), c).toBe("ask");
    for (const c of ["npm run lint", "make lint", "cat scripts/infra.sh"]) expect(await decision(root, bash(root, c)), c).toBe("none");
    expect(fs.existsSync(path.join(root, "ran"))).toBe(false);
  });

  it("a script that calls itself ends", async () => {
    const root = project(["Never run terraform apply locally"], {}, { "package.json": JSON.stringify({ scripts: { a: "npm run b", b: "npm run a" } }), "loop.sh": "bash loop.sh\n" });
    expect(await decision(root, bash(root, "npm run a"))).toBe("none");
    expect(await decision(root, bash(root, "bash loop.sh"))).toBe("none");
  });

  it("a new import and a value a file must keep", async () => {
    const root = project(["Never import lodash", "`strict` in tsconfig.json stays true"], {}, { "tsconfig.json": '{ "strict": true }\n', "src/a.ts": "export {};\n" });
    expect(await decision(root, edit(root, "src/a.ts", "export {};", 'import _ from "lodash";'))).toBe("ask");
    expect(await decision(root, edit(root, "src/a.ts", "export {};", 'import { z } from "zod";'))).toBe("none");
    expect(await decision(root, edit(root, "tsconfig.json", '"strict": true', '"strict": false'))).toBe("ask");
    expect(await decision(root, edit(root, "tsconfig.json", '{ "strict": true }', '{ "strict": true, "noEmit": true }'))).toBe("none");
  });

  it("reads the plain rules in CLAUDE.md with guard.files on, with no classification and nothing sent", async () => {
    const root = project([], {}, { "CLAUDE.md": "# App\n\nThe app is a Next.js shop.\n\nNever delete anything under public/uploads/, it holds users' photos.\n" });
    const t = await evaluateGuard(bash(root, "rm -rf public/uploads"), { jev: null, root, log: false });
    expect(t.decision).toBe("ask");
    expect(t.reason).toMatch(/\(CLAUDE\.md line 5; this call deletes public\/uploads/);
    expect(fs.existsSync(path.join(root, ".jevmem", "sent.jsonl"))).toBe(false);
  });

  it("with a key, the local check does not run: Jev checks every rule", async () => {
    const root = project(["Never commit .env files"]);
    const t = await evaluateGuard(bash(root, "git add .env"), { jev: { log: [], call: async () => { throw new Error("offline"); } }, root, log: false });
    expect(t.route).toBe("jev-failed");
  });
});
