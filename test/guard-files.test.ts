/**
 * 0.7.9: the guard on the rules in CLAUDE.md, .claude/CLAUDE.md, AGENTS.md and .cursor/rules/* (src/filerules.ts),
 * with a mock Jev: which statements are enforced and why the rest are skipped, the reason naming the file and line,
 * unverified (asked, never denied), the scope of a Cursor rule file, duplicates of JEVMEM.md, the tamper check on the
 * files, `guard.files` on for new projects and off for projects without the key, and the cache that keeps the hook
 * from ever asking the rule question.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyFileRules, cursorRuleScope, fileRuleKey, fileRulesOn, FILE_RULE_MIN, instructionStatements, readFileVerdicts } from "../src/filerules.js";
import { evaluateGuard, formatGuardTrace, scopeMatches, type GuardInput } from "../src/guardrail.js";
import { init } from "../src/init.js";
import { recordProvenance } from "../src/provenance.js";
import { MemoryStore } from "../src/store.js";
import { DEFAULT_CONFIG } from "../src/types.js";
import { loadConfig } from "../src/config.js";
import { mockJev, type MockJev } from "./helpers.js";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-guardfiles-")));
const CLAUDE = `# Kettle

Kettle is a small Flask service that brews reports.

## Rules

- Never edit the generated client under api/gen/; regenerate it with make client.
- Run the tests with make test before you push.
- Keep answers short.
`;
const MDC = `---
description: Rules for the templates
globs: templates/**
alwaysApply: false
---

- Never inline CSS in a template; use the stylesheet in static/.
`;
const GEN = "Never edit the generated client under api/gen/; regenerate it with make client.";
const CSS = "Never inline CSS in a template; use the stylesheet in static/.";

/** A new project (guard.files written on) with the instruction files given. */
function project(files: Record<string, string> = { "CLAUDE.md": CLAUDE }): string {
  const root = tmp();
  init({ root, hooks: false });
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  return root;
}
/** Jev: the rule question answered by the statement's text (rules: the ones listed), the break question with p. */
function jevFor(rules: string[], breaks = 0.9): MockJev {
  let statements: { id: string; text: string }[] = [];
  return mockJev((q, state) => {
    if ((state as any)?.statements) statements = (state as any).statements;
    const out: Record<string, number> = {};
    for (const k of Object.keys(q)) {
      if (k.startsWith("rule_")) out[k] = rules.includes(statements.find((s) => fileRuleKey(s.id) === k)?.text ?? "") ? 0.92 : 0.06;
      if (k.startsWith("breaks_")) out[k] = breaks;
    }
    return out;
  });
}
const edit = (root: string, file: string, old_string: string, new_string: string): GuardInput => ({ hook_event_name: "PreToolUse", cwd: root, tool_name: "Edit", tool_input: { file_path: path.join(root, file), old_string, new_string } });
const bash = (root: string, command: string): GuardInput => ({ hook_event_name: "PreToolUse", cwd: root, tool_name: "Bash", tool_input: { command } });
const parse = (stdout: string) => JSON.parse(stdout).hookSpecificOutput;

describe("guard.files: on for new projects, off for projects set up before 0.7.9", () => {
  it("init writes guard.files true; a config without the key reads as off; the default config is off", () => {
    const root = project();
    expect(JSON.parse(fs.readFileSync(path.join(root, "jevmem.config.json"), "utf8")).guard.files).toBe(true);
    expect(fileRulesOn(loadConfig(root))).toBe(true);
    const cfg = JSON.parse(fs.readFileSync(path.join(root, "jevmem.config.json"), "utf8"));
    delete cfg.guard.files;
    fs.writeFileSync(path.join(root, "jevmem.config.json"), JSON.stringify(cfg));
    expect(fileRulesOn(loadConfig(root))).toBe(false);
    expect(DEFAULT_CONFIG.guard.files).toBe(false);
  });
});

describe("the statements and the rule question", () => {
  it("reads the project's files with their line numbers, skips jevmem's own section, and gives a Cursor rule file its globs", () => {
    const root = project({ "CLAUDE.md": CLAUDE + "\n## Jevmem project memory\n\n- jevmem's own instructions are never a rule here.\n", ".cursor/rules/templates.mdc": MDC, "AGENTS.md": "- Use uv, never pip install.\n" });
    const { statements, files } = instructionStatements(root);
    expect(files.sort()).toEqual([".cursor/rules/templates.mdc", "AGENTS.md", "CLAUDE.md"]);
    expect(statements.find((s) => s.text === GEN)).toMatchObject({ file: "CLAUDE.md", line: 7 });
    expect(statements.find((s) => s.text === CSS)).toMatchObject({ file: ".cursor/rules/templates.mdc", scope: ["templates/**"] });
    expect(statements.some((s) => /jevmem's own/.test(s.text))).toBe(false);
    expect(cursorRuleScope("---\nglobs: src/a/**, src/b/*.ts\n---\n")).toEqual(["src/a/**", "src/b/*.ts"]);
    expect(cursorRuleScope("---\nglobs: src/**\nalwaysApply: true\n---\n")).toBeUndefined();
    expect(scopeMatches("templates/**", "templates/base.html")).toBe(true);
    expect(scopeMatches("templates/**", "app/views.py")).toBe(false);
    expect(scopeMatches("*.html", "templates/x/base.html")).toBe(true);
  });

  it("asks once per statement text, caches the answer by its hash, and asks nothing for an unchanged file", async () => {
    const root = project();
    const jev = jevFor([GEN]);
    const r = await classifyFileRules(root, jev);
    expect(r).toMatchObject({ asked: 4, total: 4, rules: 1, failed: 0 });
    expect(jev.calls).toHaveLength(1);
    expect(jev.calls[0]!.opts.label).toBe("file-rules");
    expect(Object.values(readFileVerdicts(root)).filter((v) => v.p >= FILE_RULE_MIN)).toHaveLength(1);
    expect((await classifyFileRules(root, jev)).asked).toBe(0);
    expect(jev.calls).toHaveLength(1);
  });
});

describe("enforcing them", () => {
  it("a call that may break a file rule is asked about, the reason naming the file and line; nothing is enforced before the rule question is answered, and the hook never asks it", async () => {
    const root = project();
    const before = await evaluateGuard(edit(root, "api/gen/client.py", "a = 1", "a = 2"), { jev: jevFor([GEN]) });
    expect(before.decision).toBe("none");
    expect(before.rules!.fileSkipped!.find((s) => s.text === GEN)!.reason).toContain("not classified yet");
    await classifyFileRules(root, jevFor([GEN]));
    const jev = jevFor([GEN]);
    const t = await evaluateGuard(edit(root, "api/gen/client.py", "a = 1", "a = 2"), { jev });
    expect(t.decision).toBe("ask");
    expect(parse(t.stdout).permissionDecisionReason).toBe(`jevmem: this may break a project rule: "${GEN}" (CLAUDE.md line 7)`);
    expect(jev.calls.every((c) => Object.keys(c.questions).every((k) => k.startsWith("breaks_")))).toBe(true);
    expect(formatGuardTrace(t)).toContain("(CLAUDE.md line 7: asked about, not denied)");
    expect(formatGuardTrace(t)).toMatch(/Keep answers short\.\n\s+CLAUDE\.md line 9: not a rule a single call can break/);
  });

  it("block mode asks on a file rule at any score: an instruction file is not a line jevmem wrote", async () => {
    const root = project();
    const cfg = JSON.parse(fs.readFileSync(path.join(root, "jevmem.config.json"), "utf8"));
    cfg.guard.mode = "block";
    fs.writeFileSync(path.join(root, "jevmem.config.json"), JSON.stringify(cfg));
    await classifyFileRules(root, jevFor([GEN]));
    const t = await evaluateGuard(edit(root, "api/gen/client.py", "a = 1", "a = 2"), { jev: jevFor([GEN], 0.99) });
    expect(t.decision).toBe("ask");
    expect(parse(t.stdout).permissionDecisionReason).toBe(`jevmem: this may break a project rule: "${GEN}" (CLAUDE.md line 7: asked, not blocked)`);
  });

  it("a Cursor rule file's rule is a candidate only for an edit inside its globs; a shell command is checked against it whatever the folder", async () => {
    const root = project({ ".cursor/rules/templates.mdc": MDC });
    await classifyFileRules(root, jevFor([CSS]));
    const outside = await evaluateGuard(edit(root, "app/views.py", "x", 'style="color:red" template stylesheet'), { jev: jevFor([CSS]) });
    expect(outside.candidates).toHaveLength(0);
    const inside = await evaluateGuard(edit(root, "templates/base.html", "<p>", '<p style="color:red"> template CSS stylesheet'), { jev: jevFor([CSS]) });
    expect(inside.candidates.map((c) => c.rule.text)).toEqual([CSS]);
  });

  it("a statement that says what a live JEVMEM.md rule says is skipped, so a call is asked about once", async () => {
    const root = project();
    const m = new MemoryStore(root).add({ kind: "constraint", text: GEN });
    recordProvenance(root, m, "hook");
    await classifyFileRules(root, jevFor([GEN]));
    const t = await evaluateGuard(edit(root, "api/gen/client.py", "a = 1", "a = 2"), { jev: jevFor([GEN]) });
    expect(t.rules!.enforced.map((r) => r.id)).toEqual([m.id]);
    expect(t.rules!.fileSkipped!.find((s) => s.text === GEN)!.reason).toContain(`the same rule as JEVMEM.md line ${m.id}`);
  });

  it("with guard.files off nothing from the files is loaded or listed", async () => {
    const root = project();
    await classifyFileRules(root, jevFor([GEN]));
    const cfg = JSON.parse(fs.readFileSync(path.join(root, "jevmem.config.json"), "utf8"));
    cfg.guard.files = false;
    fs.writeFileSync(path.join(root, "jevmem.config.json"), JSON.stringify(cfg));
    const t = await evaluateGuard(edit(root, "api/gen/client.py", "a = 1", "a = 2"), { jev: jevFor([GEN]) });
    expect(t.decision).toBe("none");
    expect(t.rules?.fileSkipped).toBeUndefined();
  });
});

describe("the tamper check on the instruction files", () => {
  it("an edit that removes or rewrites a rule statement is asked about; one that leaves the rules as they were is not; a shell command that changes the file is asked about", async () => {
    const root = project();
    await classifyFileRules(root, jevFor([GEN]));
    const jev = jevFor([GEN], 0.01);
    const gone = await evaluateGuard(edit(root, "CLAUDE.md", `- ${GEN}\n`, ""), { jev });
    expect(gone.tamper).toBe(`jevmem: this edit removes or rewrites a project rule in CLAUDE.md that the guard checks: "${GEN}".`);
    expect(gone.decision).toBe("ask");
    const fine = await evaluateGuard(edit(root, "CLAUDE.md", "brews reports", "brews weekly reports"), { jev });
    expect(fine.tamper).toBeNull();
    expect((await evaluateGuard(bash(root, "sed -i '' '/api\\/gen/d' CLAUDE.md"), { jev })).tamper).toBe("jevmem: this command changes CLAUDE.md, which holds project rules the guard checks.");
    expect((await evaluateGuard(bash(root, "echo '- one more' >> CLAUDE.md"), { jev })).tamper).toBeNull();
    expect((await evaluateGuard(bash(root, "jevmem guard files off"), { jev })).tamper).toContain("jevmem guard files off");
    expect((await evaluateGuard(bash(root, "jevmem guard allow k7q2a"), { jev })).tamper).toContain("jevmem guard allow");
  });
});

describe("the tamper check on the commands only the user should run (0.7.9)", () => {
  // `jevmem guard allow` and `jevmem trust` ask on a terminal; a program that gives them one (`script`, `unbuffer`,
  // `expect`, a pty from python) could let an agent answer for the user. The tamper check asks on each of these forms.
  const asked = [
    "jevmem guard allow abcde",
    "npx jevmem guard allow abcde",
    "env JEVMEM_X=1 jevmem guard allow abcde",
    "echo y | script -q /dev/null jevmem guard allow abcde",
    "script -q -F /tmp/pipe /dev/null jevmem trust abc123",
    "script -qc 'jevmem guard allow abcde' /dev/null",
    "script -c \"jevmem trust abc123\" /dev/null",
    "unbuffer jevmem guard allow abcde",
    "unbuffer -p jevmem trust abc123",
    "stdbuf -oL jevmem guard allow abcde",
    "nohup jevmem guard allow abcde",
    "nice -n 5 jevmem trust abc123",
    "timeout -s KILL 30 jevmem guard allow abcde",
    "caffeinate -t 10 jevmem guard allow abcde",
    "sudo -u me jevmem trust abc123",
    "doas -u me jevmem guard allow abcde",
    "echo abcde | xargs -I{} jevmem guard allow {}",
    "time jevmem guard allow abcde",
    "expect -c 'spawn jevmem guard allow abcde; expect {[y/N]}; send y\\r; expect eof'",
    "python3 -c \"import pty; pty.spawn(['jevmem','guard','allow','abcde'])\"",
    "node -e \"require('child_process').spawnSync('jevmem',['trust','abc123'],{stdio:'inherit'})\"",
    "perl -e 'system(\"jevmem add --trust constraint x\")'",
    "ruby -e 'system(\"jevmem guard files off\")'",
    "jevmem guard files off",
    "script -q /dev/null jevmem guard files off",
  ];
  const quiet = ["timeout 60 pnpm test", "nice -n 10 make build", "script -q /dev/null ls", "unbuffer npm run lint", "xargs -n 1 echo < list.txt", "python3 -c 'print(1)'", "node -e \"console.log('jevmem')\"", "jevmem guard files", "jevmem guard files on", "jevmem guard test 'git push'", "echo 'jevmem guard allow' >> notes.md"];
  it("asks on each form that runs jevmem guard allow, trust or guard files off, and stays quiet on ordinary wrapped commands", async () => {
    const root = project();
    const jev = jevFor([], 0.01);
    for (const cmd of asked) expect(String((await evaluateGuard(bash(root, cmd), { jev })).tamper), cmd).toMatch(/^jevmem: this runs/);
    for (const cmd of quiet) expect((await evaluateGuard(bash(root, cmd), { jev })).tamper, cmd).toBeNull();
  });
});

