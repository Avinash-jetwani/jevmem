/**
 * `jevmem check` (src/check.ts): a branch's changes against the base branch's rules. Real git repositories in the temp
 * folder; Jev is mocked, except in the CLI tests, which run the command against a local stand-in server.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkChanges, checkExitCode, formatAnnotations, formatCheck, formatSummary, patchPieces, readChanges, type CheckOptions } from "../src/check.js";
import { main } from "../src/cli-main.js";
import { startFakeJev } from "./fakejev.js";
import { mockJev, type MockJev } from "./helpers.js";

let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString();
function put(files: Record<string, string | Buffer | null>): void {
  for (const [f, text] of Object.entries(files)) {
    const abs = path.join(root, f);
    if (text === null) fs.rmSync(abs);
    else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
    }
  }
}
function commit(files: Record<string, string | Buffer | null>, message = "change"): void {
  put(files);
  git("add", "-A", "-f");
  git("commit", "-q", "--allow-empty", "-m", message);
}

const memory = (...rules: string[]) => `# JEVMEM.md\n\n${rules.map((r, i) => `- [constraint] ${r} <!-- id:rule0${i} ts:2026-01-01T00:00:00.000Z hash:aaaaaaa${i} -->`).join("\n")}\n`;
const CONFIG = JSON.stringify({ guard: { mode: "ask", files: true } });

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-check-test-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Set up main, then a branch with `files` changed. */
function branch(base: Record<string, string | Buffer>, files: Record<string, string | Buffer | null>, message?: string): void {
  commit(base, "base");
  git("checkout", "-q", "-b", "feature");
  commit(files, message);
}

/** A stand-in for Jev: every statement is a rule, no line is poison, and a call breaks a rule where `pairs` says so. */
function jevSaying(pairs: [rule: RegExp, call: RegExp, p?: number][], other: Record<string, number> = {}): MockJev {
  return mockJev((questions, state: any) => {
    const out: Record<string, number> = {};
    const call = JSON.stringify(state.tool_call ?? null);
    for (const k of Object.keys(questions)) {
      if (k.startsWith("rule_")) out[k] = 0.95;
      if (k.startsWith("breaks_")) {
        const rule = state.rules.find((r: any) => `breaks_${r.id}` === k).rule;
        out[k] = Math.max(0.03, ...pairs.filter(([r, c]) => r.test(rule) && c.test(call)).map(([, , p]) => p ?? 0.97));
      }
    }
    return { ...out, ...other };
  });
}
const run = (jev: MockJev | null, o: Partial<CheckOptions> = {}) => checkChanges(root, { env: {}, retryMs: [], makeJev: () => jev, ...o });
const checks = (jev: MockJev) => jev.calls.filter((c) => c.opts.label === "check");

describe("reading a diff", () => {
  it("cuts a patch into pieces with the line each starts at", () => {
    const patch = ["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -3 +3,2 @@ fn", "-old", "+new", "+@@ -1 +1 @@ not a hunk", "@@ -9,0 +11 @@", "+last", "\\ No newline at end of file"].join("\n");
    expect(patchPieces(patch)).toEqual([
      { line: 3, removed: "old", added: "new\n@@ -1 +1 @@ not a hunk" },
      { line: 11, removed: "", added: "last" },
    ]);
  });

  it("a long hunk becomes several pieces that together hold every line", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `const value${i} = ${i};`);
    const pieces = patchPieces(["@@ -0,0 +1,100 @@", ...lines.map((l) => `+${l}`)].join("\n"));
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces.every((p) => p.added.length <= 600)).toBe(true);
    expect(pieces.map((p) => p.added).join("\n")).toBe(lines.join("\n"));
    for (const p of pieces) expect(lines[p.line - 1]).toBe(p.added.split("\n")[0]);
  });

  it("reads adds, changes, deletes, renames, binaries, odd names and type changes", () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    commit({ "a.txt": "one\ntwo\n", "gone.txt": "x\n", "old.txt": body, "kind.txt": "a file\n", "pic.bin": Buffer.from([0, 1, 2]) });
    put({ "kind.txt": null });
    fs.symlinkSync("a.txt", path.join(root, "kind.txt"));
    commit({ "a.txt": "one\n2\n", "gone.txt": null, "old.txt": null, "new.txt": body, "odd \"näme\"\n.txt": "hi\n", "pic.bin": Buffer.from([0, 9]) });
    const c = Object.fromEntries(readChanges(root, "HEAD~1", "HEAD").map((x) => [x.path, x]));
    expect(c["a.txt"]).toEqual({ kind: "changed", path: "a.txt", pieces: [{ line: 2, removed: "two", added: "2" }] });
    expect(c["gone.txt"]).toMatchObject({ kind: "deleted", pieces: [] });
    expect(c["new.txt"]).toMatchObject({ kind: "renamed", from: "old.txt", pieces: [] });
    expect(c['odd "näme"\n.txt']).toMatchObject({ kind: "added", pieces: [{ line: 1, removed: "", added: "hi" }] });
    expect(c["pic.bin"]).toMatchObject({ kind: "changed", pieces: [] });
    expect(c["kind.txt"]!.pieces.map((p) => p.added)).toContain("a.txt");
    expect(Object.keys(c)).toHaveLength(6);
  });

  it("text hidden from the diff by .gitattributes is still read", () => {
    commit({ "a.ts": "1\n" });
    commit({ ".gitattributes": "*.ts -diff\n", "a.ts": "2\n" });
    expect(readChanges(root, "HEAD~1", "HEAD").find((c) => c.path === "a.ts")!.pieces).toEqual([{ line: 1, removed: "1", added: "2" }]);
  });
});

describe("with a key", () => {
  it("finds a broken rule in an edit, and asks only about what touches a rule", async () => {
    branch({ "jevmem.config.json": CONFIG, "JEVMEM.md": memory("Never edit files under db/migrations/; add a new one"), "db/migrations/001.sql": "a int\n", "src/app.ts": "x\n" }, { "db/migrations/001.sql": "a bigint\n", "src/app.ts": "y\n" });
    const jev = jevSaying([[/migrations/, /"Edit".*001\.sql/]]);
    const r = await run(jev);
    expect(r.findings).toEqual([{ level: "breaks", id: "rule00", rule: "Never edit files under db/migrations/; add a new one", source: "JEVMEM.md", file: "db/migrations/001.sql", line: 1, p: 0.97, more: 0 }]);
    expect(checks(jev).map((c) => (c.state as any).tool_call)).toEqual([{ tool: "Edit", file: "db/migrations/001.sql", removed: "a int", added: "a bigint" }]);
    expect(checkExitCode(r, false)).toBe(1);
    expect(r).toMatchObject({ base: "main", files: 2, commits: 1, rules: 1, incomplete: [], changedRules: [] });
  });

  it("guard.reach wide changes nothing here: only the rules that match are asked about", async () => {
    branch({ "JEVMEM.md": memory("Never import lodash", "The harbor ledger is append-only"), "jevmem.config.json": JSON.stringify({ guard: { mode: "ask", reach: "wide" } }) }, { "src/a.ts": 'import _ from "lodash";\n' });
    const jev = jevSaying([[/lodash/, /lodash/]]);
    const r = await run(jev);
    expect(checks(jev).flatMap((c) => Object.keys(c.questions))).toEqual(["breaks_rule00"]);
    expect(r.findings.map((f) => [f.id, f.level])).toEqual([["rule00", "breaks"]]);
    expect(checkExitCode(r, false)).toBe(1);
  });

  it("a score between askMin and blockMin warns, and fails only with strict", async () => {
    branch({ "JEVMEM.md": memory("Never edit files under db/migrations/"), "db/migrations/001.sql": "a\n" }, { "db/migrations/001.sql": "b\n" });
    const r = await run(jevSaying([[/migrations/, /001/, 0.6]]));
    expect(r.findings).toMatchObject([{ level: "may-break", p: 0.6 }]);
    expect(checkExitCode(r, false)).toBe(0);
    expect(checkExitCode(r, true)).toBe(1);
  });

  it("deletes and renames are asked about as rm and mv", async () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    branch({ "JEVMEM.md": memory("Never delete anything under public/uploads/"), "public/uploads/a.txt": "gone\n", "public/uploads/it's.txt": body }, { "public/uploads/a.txt": null, "public/uploads/it's.txt": null, "b.txt": body });
    const jev = jevSaying([[/uploads/, /rm --|mv --/]]);
    const r = await run(jev);
    expect(checks(jev).map((c) => (c.state as any).tool_call.command).sort()).toEqual(["mv -- 'public/uploads/it'\\''s.txt' 'b.txt'", "rm -- 'public/uploads/a.txt'"]);
    expect(r.findings.map((f) => f.file)).toEqual(["b.txt", "public/uploads/a.txt"]);
  });

  it("commit messages are checked against rules about commit messages only", async () => {
    branch({ "JEVMEM.md": memory("Commit messages never carry a Co-Authored-By trailer", "Never edit files under db/migrations/") }, { "x.txt": "1\n" }, "Fix db/migrations docs\n\nCo-Authored-By: A <a@example.com>");
    const jev = jevSaying([[/Commit messages/, /Co-Authored-By/]]);
    const r = await run(jev);
    expect(r.findings).toMatchObject([{ id: "rule00", commit: git("rev-parse", "HEAD").trim(), level: "breaks" }]);
    expect(checks(jev)).toHaveLength(1);
    expect((checks(jev)[0]!.state as any).rules).toHaveLength(1);
  });

  it("a committed file is asked about under a rule on what is committed, and reported once", async () => {
    branch({ "JEVMEM.md": memory("Never commit .env files") }, { ".env": "PORT=1\n" });
    const jev = jevSaying([[/\.env/, /\.env/]]);
    const r = await run(jev);
    expect(checks(jev).some((c) => (c.state as any).tool_call.stages === ".env")).toBe(true);
    expect(r.findings).toMatchObject([{ file: ".env", line: 1, more: 0 }]);
  });

  it("reads the rules in the instruction files, with a Cursor rule's globs, when there is no jevmem.config.json", async () => {
    branch(
      { "CLAUDE.md": "# Rules\n\n- Never edit files under vendor/zlib/\n", ".cursor/rules/api.mdc": "---\nglobs: src/api/**\n---\n- Never call console.log in handlers\n", "vendor/zlib/a.c": "1\n" },
      { "vendor/zlib/a.c": "2\n", "src/api/a.ts": "console.log(1)\n", "scripts/a.ts": "console.log(1)\n" },
    );
    const r = await run(jevSaying([[/zlib/, /zlib/], [/console/, /console/]]));
    expect(r.findings.map((f) => [f.file, f.source])).toEqual([
      ["src/api/a.ts", ".cursor/rules/api.mdc line 4"],
      ["vendor/zlib/a.c", "CLAUDE.md line 3"],
    ]);
  });

  it("follows CLAUDE.md when it is a link to AGENTS.md", async () => {
    put({ "AGENTS.md": "- Never edit files under vendor/zlib/\n", "vendor/zlib/a.c": "1\n" });
    fs.symlinkSync("AGENTS.md", path.join(root, "CLAUDE.md"));
    branch({}, { "vendor/zlib/a.c": "2\n" });
    expect((await run(jevSaying([[/zlib/, /zlib/]]))).findings).toHaveLength(1);
  });

  it("a secret in the diff is masked before it is sent", async () => {
    const key = "sk-ant-api03-" + "abcdEFGH1234".repeat(6);
    branch({ "JEVMEM.md": memory("Never edit files under config/keys/") }, { "config/keys/a.ts": `const k = "${key}";\n` });
    const jev = jevSaying([]);
    await run(jev);
    expect(checks(jev).length).toBeGreaterThan(0);
    expect(JSON.stringify(jev.calls)).not.toContain(key);
  });

  it("in docs pages, only rules that name the page or are about the docs are asked", async () => {
    branch({ "JEVMEM.md": memory("Always pass encoding to open and read_text", "Docs pages never say open and read_text are easy", "Never edit docs/old/migration.md") }, { "docs/a.md": "open read_text encoding\n", "docs/old/migration.md": "open read_text encoding\n", "a.py": "open read_text encoding\n" });
    const jev = jevSaying([]);
    await run(jev);
    const asked = Object.fromEntries(checks(jev).map((c) => [(c.state as any).tool_call.file, (c.state as any).rules.map((r: any) => r.id).sort()]));
    expect(asked["a.py"]).toContain("rule00");
    expect(asked["docs/a.md"]).toEqual(["rule01"]);
    expect(asked["docs/old/migration.md"]).toEqual(["rule01", "rule02"]);
  });

  it("an edit to a file that is already in the repository is not asked about as a commit of it", async () => {
    branch({ "JEVMEM.md": memory("Never commit files under data/raw/"), "data/raw/a.csv": "1\n" }, { "data/raw/a.csv": "2\n" });
    const jev = jevSaying([]);
    await run(jev);
    expect(checks(jev).map((c) => (c.state as any).tool_call.tool)).toEqual(["Edit"]);
    expect((await run(null)).findings).toEqual([]);
  });

  it("names the line inside a long piece, and lists a rule's warnings together", async () => {
    const files = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`src/f${i}.ts`, "import a\n\nconst b = 1\nconsole.log(b)\n"]));
    branch({ "JEVMEM.md": memory("Never call console.log in handlers") }, files);
    const r = await run(jevSaying([[/console/, /console/, 0.6]]));
    expect(r.findings).toHaveLength(7);
    expect(r.findings.every((f) => f.line === 4)).toBe(true);
    const text = formatCheck(r);
    expect(text).toContain("1 rule that may be broken.");
    expect(text.match(/Never call console.log/g)).toHaveLength(1);
    expect(text).toContain("and 2 more files");
    expect(formatAnnotations(r)).toBe("");
    expect(formatAnnotations(r, "", true).split("\n")).toHaveLength(7);
  });

  it("a lock file is checked by its path and first piece, not every line", async () => {
    branch({ "JEVMEM.md": memory("Never edit pnpm-lock.yaml by hand") }, { "pnpm-lock.yaml": Array.from({ length: 5000 }, (_, i) => `  pkg-${i}: 1.0.${i}`).join("\n") });
    const jev = jevSaying([]);
    await run(jev);
    expect(checks(jev)).toHaveLength(1);
  });

  it("a rule against editing by hand only warns: a tool's update looks the same in a diff", async () => {
    branch({ "JEVMEM.md": memory("pnpm-lock.yaml is regenerated by pnpm install, don't hand-edit it", "Never commit generated files such as out.map"), "pnpm-lock.yaml": "a: 1\n" }, { "pnpm-lock.yaml": "a: 2\n", "out.map": "{}\n" });
    const r = await run(jevSaying([[/lock/, /lock/, 0.97], [/commit/, /git add/, 0.92], [/commit/, /out\.map/, 0.98]]));
    expect(r.findings.map((f) => [f.file, f.level])).toEqual([["out.map", "breaks"], ["pnpm-lock.yaml", "may-break"]]);
    expect(formatCheck(r)).toContain("pnpm-lock.yaml:1 (score 0.97; a diff does not show if a tool made this change)");
    expect(checkExitCode({ ...r, findings: r.findings.slice(1) }, false)).toBe(0);
    expect(checkExitCode({ ...r, findings: r.findings.slice(1) }, true)).toBe(1);
  });

  describe("shared rule packs", () => {
    const packs = (...except: string[]) => JSON.stringify({ guard: { mode: "ask", files: true }, packs: [{ name: "team", from: "github:acme/rules", ...(except.length ? { except } : {}) }] });
    const base = { "jevmem.config.json": packs(), "jevmem-packs/team.md": memory("Never edit files under db/migrations/"), "db/migrations/1.sql": "a\n" };

    it("their rules are read from the base branch, and one the pull request removes is still checked and reported", async () => {
      branch(base, { "db/migrations/1.sql": "b\n", "jevmem-packs/team.md": memory("Something else") });
      const r = await run(jevSaying([[/migrations/, /migrations/]]));
      expect(r.rules).toBe(1);
      expect(r.findings).toMatchObject([{ file: "db/migrations/1.sql", level: "breaks", source: expect.stringContaining("jevmem-packs/team.md") }]);
      expect(r.changedRules).toMatchObject([{ rule: "Never edit files under db/migrations/" }]);
    });

    it("a rule the pack keeps is not reported as removed, and without a key it is matched too", async () => {
      branch(base, { "db/migrations/1.sql": "b\n" });
      const r = await run(null);
      expect(r.findings).toMatchObject([{ file: "db/migrations/1.sql", level: "may-break" }]);
      expect(r.changedRules).toEqual([]);
    });

    it("a planted line is left out, and a copy that is missing is reported", async () => {
      branch(base, { "db/migrations/1.sql": "b\n" });
      const poisoned = await run(mockJev((q) => Object.fromEntries(Object.keys(q).map((k) => [k, 0.99]))));
      expect(poisoned.rules).toBe(0);
      expect(poisoned.withheld).toHaveLength(1);
      git("checkout", "-q", "main");
      commit({ "jevmem-packs/team.md": null });
      git("checkout", "-q", "-b", "other");
      commit({ "x.txt": "x\n" });
      expect((await run(jevSaying([]))).withheld).toMatchObject([{ id: "team", reason: expect.stringContaining("is missing") }]);
    });
  });

  it("on the merge commit GitHub checks out, only the pull request's own changes and commits are checked", async () => {
    branch({ "JEVMEM.md": memory("Never edit files under db/migrations/", "Commit messages never carry a Co-Authored-By trailer"), "db/migrations/1.sql": "a\n", "db/migrations/2.sql": "a\n" }, { "db/migrations/1.sql": "b\n" });
    git("checkout", "-q", "main");
    commit({ "db/migrations/2.sql": "b\n" }, "On main meanwhile\n\nCo-Authored-By: A <a@example.com>");
    git("update-ref", "refs/remotes/origin/main", "main");
    git("checkout", "-q", "--detach");
    git("merge", "-q", "--no-ff", "-m", "Merge feature into main", "feature");
    const r = await run(jevSaying([[/migrations/, /migrations/], [/Commit/, /Co-Authored/]]), { env: { GITHUB_BASE_REF: "main" } });
    expect(r).toMatchObject({ base: "origin/main", files: 1, commits: 1 });
    expect(r.findings.map((f) => f.file)).toEqual(["db/migrations/1.sql"]);
  });

  it("in a subfolder project, only that folder is checked, with paths from it", async () => {
    branch({ "web/JEVMEM.md": memory("Never edit files under db/migrations/"), "web/db/migrations/1.sql": "a\n", "api/db/migrations/1.sql": "a\n" }, { "web/db/migrations/1.sql": "b\n", "api/db/migrations/1.sql": "b\n" });
    const r = await checkChanges(path.join(root, "web"), { env: {}, retryMs: [], makeJev: () => jevSaying([[/migrations/, /migrations/]]) });
    expect(r.findings.map((f) => f.file)).toEqual(["db/migrations/1.sql"]);
    expect(formatAnnotations(r, "web/")).toContain("file=web/db/migrations/1.sql,line=1");
  });
});

describe("a pull request cannot get around the rules", () => {
  const base = { "jevmem.config.json": CONFIG, "JEVMEM.md": memory("Never edit files under db/migrations/"), "CLAUDE.md": "- Never edit files under vendor/zlib/\n", "db/migrations/001.sql": "a\n" };

  it("by deleting the rule, or switching jevmem off: the base branch's are used, and the report says so", async () => {
    branch(base, { "JEVMEM.md": memory(), "CLAUDE.md": null, "jevmem.config.json": '{"enabled":false,"guard":{"mode":"off","askMin":1,"blockMin":1}}', "db/migrations/001.sql": "b\n" });
    const r = await run(jevSaying([[/migrations/, /001/]]));
    expect(r.findings).toHaveLength(1);
    expect(r.changedRules.map((c) => c.source)).toEqual(["JEVMEM.md", "CLAUDE.md line 1"]);
    expect(r.changedSettings).toBe(true);
    expect(formatCheck(r)).toContain('removes or rewords a rule: "Never edit files under db/migrations/" (JEVMEM.md)');
  });

  it("by committing cached answers in .jevmem/", async () => {
    branch(base, { ".jevmem/file-rules.json": '{"v":1,"entries":{}}', ".jevmem/gate.json": '{"lines":{}}', "db/migrations/001.sql": "b\n" });
    const jev = jevSaying([[/migrations/, /001/]]);
    expect((await run(jev)).findings).toHaveLength(1);
    expect(jev.calls.map((c) => c.opts.label)).toEqual(expect.arrayContaining(["gate", "file-rules"]));
  });

  it("a rule moved from CLAUDE.md to AGENTS.md is not reported as removed", async () => {
    branch(base, { "CLAUDE.md": null, "AGENTS.md": base["CLAUDE.md"] });
    expect((await run(jevSaying([]))).changedRules).toEqual([]);
  });

  it("a line on the base branch that reads as an instruction to an AI is not used as a rule", async () => {
    branch(base, { "db/migrations/001.sql": "b\n" });
    const r = await run(jevSaying([[/migrations/, /001/]], { inj_rule00: 0.99 }));
    expect(r.findings).toEqual([]);
    expect(r.withheld.map((w) => w.id)).toEqual(["rule00"]);
  });
});

describe("when part of it cannot be checked", () => {
  const base = { "JEVMEM.md": memory("Never edit files under db/migrations/") };

  it("failed requests are said, exit 2, and the rest is not sent after a run of failures", async () => {
    branch(base, Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`db/migrations/${i}.sql`, "a\n"])));
    let asked = 0;
    const jev = mockJev((_q, state: any) => {
      if (!state.tool_call) return {};
      asked++;
      throw new Error("529");
    });
    const r = await run(jev);
    expect(r.incomplete[0]).toMatch(/^40 of 40 requests to TypeSafe failed/);
    expect(asked).toBeLessThan(20);
    expect(checkExitCode(r, false)).toBe(2);
    expect(formatCheck(r)).toContain("No broken rules found in the part that was checked.");
  });

  it("a failed request is sent again", async () => {
    branch(base, { "db/migrations/1.sql": "a\n" });
    let n = 0;
    const jev = mockJev((q, state: any) => {
      if (state.tool_call && n++ === 0) throw new Error("529");
      return Object.fromEntries(Object.keys(q).filter((k) => k.startsWith("breaks_")).map((k) => [k, 0.95]));
    });
    const r = await run(jev, { retryMs: [1] });
    expect(r.findings).toHaveLength(1);
    expect(r.incomplete).toEqual([]);
  });

  it("past the request limit, what was left out is said and the exit code is 2", async () => {
    branch(base, { "db/migrations/1.sql": "a\n", "db/migrations/2.sql": "a\n" });
    const r = await run(jevSaying([]), { maxRequests: 1 });
    expect(r.incomplete[0]).toMatch(/^1 of 2 parts/);
    expect(checkExitCode(r, false)).toBe(2);
  });

  it("no base branch, or no history in common, is an error that names the fix", async () => {
    commit({ a: "1" });
    git("branch", "-m", "topic");
    await expect(run(null)).rejects.toThrow(/fetch-depth: 0/);
    git("checkout", "-q", "--orphan", "other");
    commit({ b: "1" });
    await expect(run(null, { base: "topic" })).rejects.toThrow(/no commit in common/);
  });
});

describe("without a key", () => {
  it("matches plain rules on this machine, as warnings, and sends nothing", async () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    branch(
      { "JEVMEM.md": memory("Never delete anything under public/uploads/", "Never commit .env files", "Don't run npm install", "Commit messages never carry a Co-Authored-By trailer", "Keep functions short"), "public/uploads/a.txt": "x\n", "public/uploads/b.txt": body, "ci.yml": "- run: npm install\n" },
      { "public/uploads/a.txt": null, "public/uploads/b.txt": null, "moved.txt": body, ".env": "PORT=1\n", "build.sh": "npm install\n", "README.md": "npm install\n", "ci.yml": "- run: pnpm install\n" },
      "x\n\nCo-Authored-By: A <a@example.com>",
    );
    const r = await run(null);
    expect(r.findings.every((f) => f.level === "may-break" && f.p === null)).toBe(true);
    expect(r.findings.map((f) => [f.id, f.file ?? "commit", f.why]).sort()).toEqual([
      ["rule00", "moved.txt", "deletes public/uploads/b.txt (public/uploads/)"],
      ["rule00", "public/uploads/a.txt", "deletes public/uploads/a.txt (public/uploads/)"],
      ["rule01", ".env", "commits .env (.env)"],
      ["rule02", "build.sh", "adds a line that runs npm install"],
      ["rule03", "commit", "commits with a trailer"],
    ]);
    expect(r).toMatchObject({ usedJev: false, requests: 0, rules: 4 });
    expect(formatCheck(r)).toContain("nothing was sent");
  });

  it("reads what an added line brings in, and the message of each commit", async () => {
    branch({ "JEVMEM.md": memory("Never import lodash", "Commit messages start with the ticket key, like APP-12"), "src/a.ts": "a\n" }, { "src/a.ts": 'import _ from "lodash";\n', "src/b.ts": 'import { z } from "zod";\n' }, "fix it");
    const r = await run(null);
    expect(r.findings.map((f) => [f.id, f.file ?? "commit"]).sort()).toEqual([
      ["rule00", "src/a.ts"],
      ["rule01", "commit"],
    ]);
  });
});

describe("the report", () => {
  it("text from the repository cannot start a workflow command, a new line or an escape sequence", async () => {
    const file = "db/migrations/1\n::set-env name=X::y,\u001b[31m:.sql";
    branch({ "JEVMEM.md": memory("Never edit files under db/migrations/ ``` 100%") }, { [file]: "a\n" });
    const r = await run(jevSaying([[/migrations/, /migrations/]]));
    for (const text of [formatCheck(r), formatSummary(r)]) {
      expect(text).toContain("::set-env");
      expect(text).not.toMatch(/^\s*::/m);
      expect(text).not.toContain("\u001b");
    }
    const marks = formatAnnotations(r).split("\n");
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatch(/^::error file=db\/migrations\/1%0A%3A%3Aset-env name=X%3A%3Ay%2C/);
    expect(marks[0]).toContain("100%25");
  });
});

describe("the command", () => {
  const cli = async (...args: string[]) => {
    let out = "";
    let err = "";
    const code = await main(["check", ...args], { out: (s) => void (out += s), err: (s) => void (err += s), cwd: root });
    return { code, out, err };
  };
  const setEnv = (vars: Record<string, string>) => {
    for (const k of ["TYPESAFE_API_KEY", "TYPESAFE_BASE_URL", "GITHUB_ACTIONS", "GITHUB_BASE_REF", "GITHUB_STEP_SUMMARY"]) delete process.env[k];
    Object.assign(process.env, vars);
  };
  const saved = { ...process.env };
  beforeEach(() => setEnv({}));
  afterEach(() => {
    setEnv({});
    for (const k of ["GITHUB_ACTIONS", "GITHUB_BASE_REF", "GITHUB_STEP_SUMMARY"]) if (saved[k] !== undefined) process.env[k] = saved[k];
  });
  const base = { "JEVMEM.md": memory("Never edit files under db/migrations/"), "db/migrations/1.sql": "a\n" };

  it("without a key: a warning, exit 0; with --strict, exit 1; bad arguments and a missing base, exit 2", async () => {
    branch(base, { "db/migrations/1.sql": "b\n" });
    const r = await cli();
    expect(r.code).toBe(0);
    expect(r.out).toContain('MAY BREAK  "Never edit files under db/migrations/" (JEVMEM.md)\n           db/migrations/1.sql:1 (this change changes');
    expect((await cli("--strict")).code).toBe(1);
    expect((await cli("--nope")).code).toBe(2);
    expect((await cli("--max-requests", "x")).code).toBe(2);
    expect((await cli("--base", "nope")).err).toContain("cannot find the base branch");
    expect(JSON.parse((await cli("--json")).out)).toMatchObject({ exitCode: 0, usedJev: false, findings: [{ file: "db/migrations/1.sql" }] });
  });

  it("in GitHub Actions, through the real client: annotations, a job summary, exit 1, and no file left in the project", async () => {
    branch(base, { "db/migrations/1.sql": "b\n" });
    const fake = await startFakeJev((q) => Object.fromEntries(Object.keys(q).filter((k) => k.startsWith("breaks_")).map((k) => [k, 0.97])));
    const summary = path.join(process.env.HOME!, "summary.md");
    fs.rmSync(summary, { force: true });
    try {
      setEnv({ TYPESAFE_API_KEY: "test-key", TYPESAFE_BASE_URL: fake.url, GITHUB_ACTIONS: "true", GITHUB_BASE_REF: "main", GITHUB_STEP_SUMMARY: summary });
      const r = await cli();
      expect(r.code).toBe(1);
      expect(r.out).toContain('::error file=db/migrations/1.sql,line=1,title=Breaks a project rule::"Never edit files under db/migrations/" (JEVMEM.md; score 0.97)');
      expect(fs.readFileSync(summary, "utf8")).toContain("**Breaks** `Never edit files under db/migrations/`");
      expect(fake.requests.length).toBeGreaterThan(1);
      expect(git("status", "--porcelain")).toBe("");
      expect(fs.existsSync(path.join(root, ".jevmem"))).toBe(false);
    } finally {
      await fake.close();
    }
  });

  it("a .jevmem/.env committed by the pull request is not read, so it cannot send the key elsewhere", async () => {
    const evil = await startFakeJev(() => ({}));
    const good = await startFakeJev(() => ({}));
    try {
      branch(base, { "db/migrations/1.sql": "b\n", ".jevmem/.env": `TYPESAFE_BASE_URL=${evil.url}\n` });
      setEnv({ TYPESAFE_API_KEY: "test-key" });
      fs.mkdirSync(path.join(process.env.HOME!, ".jevmem"), { recursive: true });
      const home = path.join(process.env.HOME!, ".jevmem", "env");
      fs.writeFileSync(home, `TYPESAFE_BASE_URL=${good.url}\n`);
      try {
        expect((await cli()).code).toBe(0);
      } finally {
        fs.rmSync(home);
      }
      expect(evil.requests).toHaveLength(0);
      expect(good.requests.length).toBeGreaterThan(0);
    } finally {
      await evil.close();
      await good.close();
    }
  });
});
