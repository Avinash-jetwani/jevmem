import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli-main.js";
import { clashKey, dropped, formatLint, gist, jevClashes, lintMemory, MAX_PAIRS, namedPaths, namedScripts, readNumbered, stances } from "../src/lint.js";
import { startFakeJev } from "./fakejev.js";
import { mockJev } from "./helpers.js";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-lint-")));
const put = (root: string, f: string, text = "x\n") => {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), text);
};
const sh = (root: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString();
const commit = (root: string, msg = "c") => (sh(root, "add", "-A"), sh(root, "commit", "-q", "-m", msg));
/** One memory line; a day later than the one before it. */
const mem = (...ls: (string | [kind: string, text: string, meta?: string])[]) =>
  ls.map((l, i) => {
    const [kind, text, meta] = typeof l === "string" ? ["constraint", l, ""] : l;
    return `- [${kind}] ${text}  <!-- ${/\bid:/.test(meta ?? "") ? "" : `id:m${i} `}ts:2026-01-0${i + 1}T00:00:00.000Z conf:1.00 ${meta ?? ""} -->`;
  }).join("\n") + "\n";
const found = (root: string, content: string) => lintMemory(root, content).findings.map((f) => f.check);
const lint2 = (a: string, b: string) => lintMemory(tmp(), mem(a, b)).findings;

async function run(argv: string[], cwd: string) {
  let out = "";
  let err = "";
  const code = await main(argv, { out: (s) => void (out += s), err: (s) => void (err += s), cwd });
  return { code, out, err };
}

describe("lines against lines", () => {
  it.each([
    ["Use npm to install packages", "Never use npm"],
    ["Always commit the lockfile", "Never commit the lockfile"],
    ["Run `npm install` after a pull", "Use pnpm, not npm"],
    ["Use pnpm instead of yarn", "Use yarn for installs"],
    ["Use moment for dates", "Don't use moment; use date-fns"],
    ["Prefer axios over fetch", "Never use axios"],
    ["Use Redis for sessions", "Never use Redis for sessions"],
    ["Request timeout is 30 seconds in the API client", "Request timeout is 60 seconds in the API client"],
  ])("clash: %s / %s", (a, b) => {
    for (const f of [lint2(a, b), lint2(b, a)]) {
      expect(f.map((x) => x.check)).toEqual(["clash"]);
      expect(f[0]!.message).toContain("m1 is the newer line");
    }
  });

  it.each([
    ["Use pnpm, never npm", "Never use npm"],
    ["Use Redis for sessions", "Never use Redis for the job queue"],
    ["Use npm", "Never run `npm publish` from a laptop"],
    ["Use pnpm", "Don't use pnpm in the legacy folder"],
    ["Use pnpm because npm installs broke the lockfile", "Use npm audit in CI"],
    ["Use Redis for sessions", "Use Postgres for analytics, not Redis"],
    ["The API listens on port 3000", "The admin app listens on port 3001"],
    ["Run tests before pushing", "Never run tests in parallel"],
    ["Never commit .env", "Commit messages use the imperative"],
    ["Use the shared logger", "Never use the console"],
    // Sentences from this repository's own docs, read as rules: prose that names a thing beside a "no" or a "not".
    ["Run `jevmem enable` in a project", "A call Claude Code refuses is not a jevmem result"],
    ["Run `jevmem enable` in a project", "No memory: no jevmem, no `CLAUDE.md`"],
    ["The dry run prints the lines", "The doctor command says where the key was found and never prints it"],
  ])("no clash: %s / %s", (a, b) => {
    expect(lint2(a, b)).toEqual([]);
    expect(lint2(b, a)).toEqual([]);
  });

  it.each([
    ["Metrics go to Prometheus", "Drop Prometheus and send metrics to Datadog"],
    ["Transactional email is sent through Postmark", "Switch transactional email from Postmark to Amazon SES"],
    ["Log with Serilog in structured JSON", "Replace Serilog with OpenTelemetry"],
  ])("a newer line moves away from what an older one builds on: %s / %s", (older, late) => {
    const f = lint2(older, late);
    expect(f.map((x) => x.check)).toEqual(["clash"]);
    expect(f[0]!.message).toContain("moves away from");
    // The other way round in time, the name came back after it was dropped.
    expect(lint2(late, older)).toEqual([]);
  });

  it.each([
    ["Orders are stored in Postgres", "Use Redis for queues instead of Postgres"],
    ["Orders are stored in Postgres", "Never drop Postgres tables by hand"],
    ["Orders are never stored in Mongo", "Drop Mongo"],
  ])("…and does not: %s / %s", (older, late) => expect(lint2(older, late)).toEqual([]));

  it("duplicates: the same words, whatever the punctuation, quotes, articles or kind; a different number or order is not one", () => {
    expect(lint2("Use `pnpm` for installs.", "Use pnpm for installs").map((f) => f.check)).toEqual(["duplicate"]);
    expect(lint2("The build must run on Node 22", "Build runs on Node 22")).toEqual([]);
    expect(lint2("Never edit the generated client", "Don't edit generated client").map((f) => f.check)).toEqual(["duplicate"]);
    expect(lint2("Copy staging to local", "Copy local to staging")).toEqual([]);
  });

  it("history is left out: superseded and retired lines, bugs, dead ends and to-dos do not clash", () => {
    for (const kind of ["bug", "dead-end", "todo"]) expect(lintMemory(tmp(), mem([kind, "Use npm"], "Never use npm")).findings).toEqual([]);
    expect(lintMemory(tmp(), mem(["superseded", "Use npm → id:m1", "by:m1"], "Never use npm")).findings).toEqual([]);
    expect(lintMemory(tmp(), mem(["retired", "Use npm", "was:constraint"], "Never use npm")).findings).toEqual([]);
  });

  it("reads a line's stance and gist", () => {
    expect(stances("Use pnpm, not npm")).toEqual([{ term: "pnpm", forbids: false, scope: [] }, { term: "npm", forbids: true, scope: [] }]);
    expect(stances("Never run `docker compose down -v` on staging")).toEqual([{ term: "docker compose down -v", forbids: true, scope: ["stag"] }]);
    expect(stances("Never edit files by hand")).toEqual([]);
    expect(gist("You must not commit the .env file")).toEqual(gist("Never commit .env file"));
    expect(dropped("Move background jobs off Celery to Dramatiq").map((d) => d.name)).toEqual(["Celery"]);
  });
});

describe("the file itself", () => {
  it("names a line jevmem does not read, with its line number, and leaves the header, prose and code alone", () => {
    const content = "# JEVMEM.md\n\nPeople: edit freely.\n\n```\n- not a memory line\n```\n- [constraint] Never touch db/ by hand\n" + mem("Use tabs") + "- Deploy on Fridays only\n";
    const r = lintMemory(tmp(), content);
    expect(r.live).toBe(1);
    expect(r.findings.map((f) => [f.check, f.lines[0]!.line, f.lines[0]!.text])).toEqual([["unread", 8, "Never touch db/ by hand"], ["unread", 10, "Deploy on Fridays only"]]);
  });

  it("two lines with one id, and a line replaced by one that is not in the file", () => {
    expect(found(tmp(), mem(["constraint", "Use tabs", "id:aa"], ["decision", "Ship on Mondays", "id:aa"]))).toEqual(["same-id"]);
    const r = lintMemory(tmp(), mem(["superseded", "Use tabs → id:zz", "by:zz"]));
    expect(r.findings.map((f) => f.check)).toEqual(["lost-successor"]);
    expect(r.findings[0]!.message).toContain("replaced by zz");
  });

  it("a replaced line that is live again beside the line that replaced it is reported once; one brought back on purpose is not", () => {
    const back = mem(["superseded", "Use npm → id:m1", "by:m1"], "Never use npm", "Use npm");
    expect(found(tmp(), back)).toEqual(["back-again"]);
    // npm → pnpm → npm again: the line in force says what the first one said.
    expect(found(tmp(), mem(["superseded", "Use npm → id:m1", "by:m1"], ["superseded", "Use pnpm → id:m2", "by:m2"], "Use npm"))).toEqual([]);
    // Two lines that replaced each other do not hang the check.
    expect(found(tmp(), mem(["superseded", "Use npm → id:m1", "by:m1"], ["superseded", "Use pnpm → id:m0", "by:m0"]))).toEqual([]);
  });
});

describe("lines against the repository", () => {
  const repo = () => {
    const root = tmp();
    sh(root, "init", "-q");
    put(root, "src/legacy/a.ts", "export const a = 1;\n".repeat(20));
    put(root, "src/legacy/b.ts", "export const b = 2;\n".repeat(20));
    put(root, "src/app/[slug]/page.tsx");
    put(root, "src/auth/login.ts");
    put(root, "db/schema.sql");
    put(root, "config.old.yaml");
    put(root, ".gitignore", "dist/\n.env\n");
    put(root, "Makefile", "build test: deps\n\techo\ndeps:\n\techo\n");
    put(root, "package.json", JSON.stringify({ name: "demo", version: "1.0.0", engines: { node: ">=20" }, scripts: { "db:migrate": "x", lint: "x" }, dependencies: { pg: "^8.0.0", moment: "^2.0.0", express: "^4.0.0" } }, null, 2));
    commit(root);
    fs.mkdirSync(path.join(root, "src/old"), { recursive: true });
    fs.renameSync(path.join(root, "src/legacy"), path.join(root, "src/core"));
    fs.rmSync(path.join(root, "db"), { recursive: true });
    fs.rmSync(path.join(root, "config.old.yaml"));
    put(root, "package.json", JSON.stringify({ name: "demo", version: "2.0.0", engines: { node: ">=22" }, scripts: { lint: "x" }, dependencies: { pg: "^8.0.0" } }, null, 2));
    commit(root);
    return root;
  };
  const root = repo();
  const msgs = (text: string, kind = "constraint") => lintMemory(root, mem([kind, text])).findings.map((f) => `${f.check}: ${f.message}`);

  it("a deleted path names the commit; a moved one says where it went", () => {
    const hash = sh(root, "rev-parse", "--short", "HEAD").trim();
    expect(msgs("Never edit src/legacy/ by hand")[0]).toMatch(new RegExp(`^missing-path: \`src/legacy/\` is gone: moved to \`src/core/\` in ${hash} \\(\\d{4}-\\d\\d-\\d\\d\\)$`));
    expect(msgs("Start reading at `src/legacy/a.ts:12`")[0]).toContain("`src/legacy/a.ts` is gone: moved to `src/core/a.ts`");
    expect(msgs("Schema changes go through db/schema.sql")[0]).toContain("`db/schema.sql` is gone: deleted in");
    expect(msgs("Settings live in config.old.yaml")[0]).toContain("`config.old.yaml` is gone: deleted");
    expect(msgs("Never edit src/legacy/**")[0]).toContain("moved to `src/core/`");
  });

  it("a path that was never there is reported only when it is plainly a path here", () => {
    expect(msgs("Never edit src/generated/client.ts")).toEqual(["missing-path: `src/generated/client.ts` is not in the repository"]);
    for (const quiet of ["Handle read/write and client/server errors", "Branch from origin/main", "Pin actions/checkout.yml", "Built on Node.js and Next.js", "See https://example.com/src/x.ts", "Follow example.com/docs/a.md", "New screens go in src/screens/", "Send JSON as application/json", "Call src/{name}/index.ts"]) expect(msgs(quiet)).toEqual([]);
  });

  it("says nothing about a path that is there, ignored by git, or named as gone, or whose absence is the rule", () => {
    for (const quiet of ["Login is in auth/login.ts", "Login is in `src/auth/login`", "Pages are src/app/[slug]/page.tsx", "Never edit dist/ by hand", "The key is in .env", "We removed src/legacy/ in the rewrite", "Never add files under src/legacy/", "Read core/a.ts first"]) expect(msgs(quiet)).toEqual([]);
    for (const kind of ["bug", "dead-end", "todo"]) expect(msgs("The crash is in src/legacy/a.ts", kind)).toEqual([]);
  });

  it("scripts, make targets and packages the repository no longer has", () => {
    expect(msgs("Run `npm run db:migrate` after a pull")).toEqual(["missing-script: `npm run db:migrate`: no package.json here has a script named `db:migrate`"]);
    expect(msgs("Migrate with pnpm db:migrate.")).toHaveLength(1);
    expect(msgs("Deploy with `make release`")).toEqual(["missing-script: `make release`: no Makefile here has a target named `release`"]);
    expect(msgs("Use moment for dates")).toEqual(["removed-package: `moment` was taken out of package.json and no package.json here lists it now"]);
    expect(msgs("Routes use `express`")).toHaveLength(1);
    for (const quiet of ["Run npm run lint", "Run `make test` first", "Make sure to make release notes", "Use pg for Postgres", "Use express checkout for guests", "Don't use moment", "Use date-fns instead of moment", "Use version 2 of the API", "Never run npm run scripts in CI", "`just deploy` ships it"]) expect(msgs(quiet)).toEqual([]);
  });

  it("reads a package.json written without indentation", () => {
    const r = tmp();
    sh(r, "init", "-q");
    put(r, "package.json", '{"dependencies":{\n"moment": "^2.0.0"\n}}\n');
    commit(r);
    put(r, "package.json", '{"dependencies":{}}\n');
    commit(r);
    expect(found(r, mem("Use moment for dates"))).toEqual(["removed-package"]);
  });

  it("reads names without backticks when git shows they were a script, target or package here", () => {
    const r = tmp();
    sh(r, "init", "-q");
    put(r, "Makefile", "seed:\n\techo\nbuild:\n\techo\n");
    put(r, "package.json", JSON.stringify({ name: "d", scripts: { codegen: "tsx gen.ts", test: "vitest" }, dependencies: { redux: "^5.0.0", next: "^15.0.0" } }, null, 2));
    commit(r);
    put(r, "Makefile", "build:\n\techo\n");
    put(r, "package.json", JSON.stringify({ name: "d", scripts: { test: "vitest" }, dependencies: {} }, null, 2));
    commit(r);
    for (const [text, check] of [["make seed gives you demo data", "missing-script"], ["Run pnpm codegen after a schema change", "missing-script"], ["State is redux, one slice per screen", "removed-package"], ["Pages are built with `next`", "removed-package"]] as const) expect(found(r, mem(text))).toEqual([check]);
    for (const quiet of ["Make sure every form has a label", "make build before a release", "Run pnpm outdated weekly", "State is zustand, not redux", "Use next for the button label", "Use zustand instead of redux", "Do the next step first"]) expect(found(r, mem(quiet))).toEqual([]);
  });

  it("works from a subfolder and in a folder that is not a git repository, and says when history is missing", () => {
    expect(lintMemory(path.join(root, "src"), mem("Never edit src/legacy/ by hand", "Login is in auth/login.ts")).findings).toHaveLength(1);
    const plain = tmp();
    put(plain, "src/a.ts");
    const r = lintMemory(plain, mem("Never edit src/b.ts", "Never edit src/a.ts"));
    expect(r.findings.map((f) => f.message)).toEqual(["`src/b.ts` is not in the repository"]);
    expect(r.history).toBe(false);
    expect(formatLint(r)).toContain("Git's full history is not here");
  });

  it("a name from the file reaches git as a path, never as an option or a pattern", () => {
    expect(namedPaths("Never edit --output=x/y.ts or -rf/a.ts").map((p) => p.path)).toEqual([]);
    expect(msgs("Never edit `:(exclude)src/a.ts`")).toEqual([]);
    expect(namedScripts("npm run build:* and `npm run -w web lint`").map((s) => s.name)).toEqual([]);
  });
});

describe("CLAUDE.md, AGENTS.md and Cursor rules", () => {
  const files = (o: Record<string, string>) => {
    const root = tmp();
    for (const [f, t] of Object.entries(o)) put(root, f, t);
    return root;
  };

  it("a clash between two files names each by file and line, and no line is called newer", () => {
    const root = files({ "CLAUDE.md": "# Demo\n\n- Never use npm in this repository.\n", "AGENTS.md": "- Use npm for installs.\n" });
    const r = lintMemory(root, mem("Run `npm install` after a pull"));
    expect(r.files).toEqual([{ file: "CLAUDE.md", statements: 1 }, { file: "AGENTS.md", statements: 1 }]);
    expect(r.findings.map((f) => [f.check, f.lines.map((l) => l.file ?? "JEVMEM.md")])).toEqual([["clash", ["JEVMEM.md", "CLAUDE.md"]], ["clash", ["CLAUDE.md", "AGENTS.md"]]]);
    expect(formatLint(r)).toContain("  CLAUDE.md line 3  Never use npm in this repository.\n  AGENTS.md line 1  Use npm for installs.");
    expect(formatLint(r)).not.toContain("newer");
    expect(formatLint(r)).toContain("1 live line and 1 statement in CLAUDE.md, 1 statement in AGENTS.md checked, 2 findings.");
  });

  it("the same rule in two files is not a repeat; twice in one file it is; a linked AGENTS.md is read once", () => {
    const same = "- Keep handlers thin and testable.\n";
    expect(found(files({ "CLAUDE.md": same, "AGENTS.md": same }), mem("Keep handlers thin and testable"))).toEqual([]);
    expect(found(files({ "CLAUDE.md": same + "\n## More\n\n" + same }), "")).toEqual(["duplicate"]);
    const root = files({ "CLAUDE.md": same });
    fs.symlinkSync("CLAUDE.md", path.join(root, "AGENTS.md"));
    expect(lintMemory(root, "").files).toEqual([{ file: "CLAUDE.md", statements: 1 }]);
  });

  it("a Cursor rule for some files may differ from the rule for the rest, and a stale path in one is found", () => {
    const root = files({ "CLAUDE.md": "- Never use npm.\n", ".cursor/rules/legacy.mdc": "---\nglobs: legacy/**\nalwaysApply: false\n---\n- Use npm here.\n- Start from src/gone/index.ts.\n", "src/a.ts": "x" });
    expect(lintMemory(root, "").findings.map((f) => [f.check, f.lines[0]!.file])).toEqual([["missing-path", ".cursor/rules/legacy.mdc"]]);
  });

  it("works with no JEVMEM.md, and needs one of the files", async () => {
    const root = files({ "CLAUDE.md": "- Always use npm here.\n- Never use npm here.\n" });
    expect(await run(["lint", "--ci"], root)).toMatchObject({ code: 1, out: expect.stringContaining("CLAUDE.md line 2  Never use npm here.") });
    expect((await run(["lint"], tmp())).err).toContain("no JEVMEM.md, CLAUDE.md, AGENTS.md or .cursor/rules");
  });
});

describe("Jev, with --jev", () => {
  const read = (content: string) => readNumbered(content).memories;

  it("asks one question per pair of standing lines, scrubbed, and reports those at the threshold", async () => {
    const jev = mockJev(() => ({ [clashKey("m0", "m1")]: 0.92 }));
    const r = await jevClashes(jev, read(mem("Indent with tabs", "Two spaces per level", ["bug", "Tabs broke the YAML"], "Set DB_PASSWORD=hunter2secret locally")));
    expect(r).toMatchObject({ asked: 3, left: 0 });
    expect(r.findings.map((f) => [f.check, f.p, f.lines.map((l) => l.id)])).toEqual([["clash", 0.92, ["m0", "m1"]]]);
    expect(Object.keys(jev.calls[0]!.questions).sort()).toEqual([clashKey("m0", "m1"), clashKey("m0", "m3"), clashKey("m1", "m3")].sort());
    expect(JSON.stringify(jev.calls[0]!.state)).not.toContain("hunter2");
    expect(JSON.stringify(jev.calls[0]!.state)).not.toContain("YAML");
  });

  it("asks at most MAX_PAIRS, the pairs that share words first, and says how many it left out", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `- [constraint] ${i === 7 || i === 31 ? `Invoices stay immutable ${i}` : `Topic${i} subject${i}`}  <!-- id:q${i} ts:2026-01-01T00:00:00Z -->`).join("\n");
    const jev = mockJev(() => ({}));
    const r = await jevClashes(jev, read(lines));
    expect(r).toMatchObject({ asked: MAX_PAIRS, left: 780 - MAX_PAIRS });
    expect(Object.keys(jev.calls[0]!.questions)[0]).toBe(clashKey("q7", "q31"));
  });
});

describe("jevmem lint", () => {
  it("prints the findings, changes no file, writes no .jevmem, and exits 1 only with --ci", async () => {
    const root = tmp();
    const content = mem("Use npm", "Never use npm");
    put(root, "JEVMEM.md", content);
    const r = await run(["lint"], root);
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(r.out).toContain("2 live lines checked, 1 finding.");
    expect(r.out).toContain("  line 1  m0  [constraint] Use npm\n  line 2  m1  [constraint] Never use npm\n    one line forbids what the other says to do; m1 is the newer line");
    expect((await run(["lint", "--ci"], root)).code).toBe(1);
    const json = JSON.parse((await run(["lint", "--json"], root)).out);
    expect(json).toMatchObject({ live: 2, findings: [{ check: "clash", lines: [{ line: 1, id: "m0" }, { line: 2, id: "m1" }] }] });
    expect(fs.readdirSync(root)).toEqual(["JEVMEM.md"]);
    expect(fs.readFileSync(path.join(root, "JEVMEM.md"), "utf8")).toBe(content);
  });

  it("a clean file exits 0 with --ci; no file, a wrong argument and --jev without a key or a turned-on project do not pass", async () => {
    const root = tmp();
    expect(await run(["lint", "--ci"], root)).toMatchObject({ code: 2, out: "" });
    expect((await run(["lint"], root)).code).toBe(1);
    put(root, "JEVMEM.md", mem("Use tabs"));
    expect(await run(["lint", "--ci"], root)).toMatchObject({ code: 0 });
    expect((await run(["lint", "--fix"], root)).err).toContain("usage: jevmem lint");
    expect((await run(["lint", "--jev"], root)).err).toContain("isn't enabled");
    put(root, "jevmem.config.json", "{}");
    expect(await run(["lint", "--jev", "--ci"], root)).toMatchObject({ code: 2, err: expect.stringContaining("needs a TypeSafe key") });
  });

  it("--jev sends only the lines' text, skips pairs already found, and a failed request is not a clean result", async () => {
    const root = tmp();
    put(root, "jevmem.config.json", JSON.stringify({ jev: { cache: false } }));
    put(root, "JEVMEM.md", mem("Use npm", "Never use npm", "Indent with tabs"));
    let fail = false;
    const fake = await startFakeJev((q) => (fail ? { status: 400 } : Object.fromEntries(Object.keys(q).map((k) => [k, 0.1]))));
    Object.assign(process.env, { TYPESAFE_API_KEY: "test-key", TYPESAFE_BASE_URL: fake.url });
    try {
      const r = await run(["lint", "--jev"], root);
      expect(r.code).toBe(0);
      expect(r.out).toContain("Jev was asked about 2 pairs of rules.");
      expect(Object.keys(fake.requests[0]!.questions)).not.toContain(clashKey("m0", "m1"));
      expect(Object.keys(fake.requests[0]!.state)).toEqual(["project_rules"]);
      const before = fake.requests.length;
      await run(["lint"], root);
      expect(fake.requests).toHaveLength(before);
      fail = true;
      expect(await run(["lint", "--jev", "--ci"], root)).toMatchObject({ code: 2, out: "" });
    } finally {
      delete process.env.TYPESAFE_API_KEY;
      delete process.env.TYPESAFE_BASE_URL;
      await fake.close();
    }
  });
});
