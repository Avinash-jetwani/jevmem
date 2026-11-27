/**
 * 0.7.9: the built CLI as Cursor and Codex run it (`jevmem hook --cursor` and `--codex`, through the launcher), with a
 * local stand-in for TypeSafe's API (test/fakejev.ts): the real client, the cache-free hook process, the answers each
 * tool reads.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { init } from "../src/init.js";
import { recordProvenance } from "../src/provenance.js";
import { MemoryStore } from "../src/store.js";
import { startFakeJev, type FakeJev } from "./fakejev.js";

const CLI = path.resolve("dist/cli.js");
const LAUNCHER = path.resolve("hooks/jevmem-cursor-hook.sh");
const ENV = "Never commit .env files";
let fake: FakeJev;
beforeAll(async () => {
  fake = await startFakeJev((q) => Object.fromEntries(Object.keys(q).map((k) => [k, 0.94])));
});
afterAll(() => fake.close());

function project(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-guardcli-")));
  init({ root, hooks: false });
  spawnSync("git", ["init", "-q"], { cwd: root });
  recordProvenance(root, new MemoryStore(root).add({ kind: "constraint", text: ENV }), "hook");
  return root;
}
/** The launcher as a hook process, run without blocking this process (the stand-in API answers from here). */
function run(args: string[], root: string, input: unknown, extraEnv: Record<string, string> = {}, cwd = root): Promise<{ status: number | null; stdout: string }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-guardcli-home-"));
  return new Promise((resolve) => {
    const p = spawn("sh", [LAUNCHER, "--cli", CLI, "--node", process.execPath, ...args], { cwd, env: { PATH: "/usr/bin:/bin", HOME: home, TYPESAFE_API_KEY: "k", TYPESAFE_BASE_URL: fake.url, JEVMEM_DAEMON: "0", ...extraEnv } });
    let stdout = "";
    p.stdout.on("data", (c) => (stdout += c));
    p.on("close", (status) => resolve({ status, stdout }));
    p.stdin.end(JSON.stringify(input));
  });
}

describe.skipIf(process.platform === "win32" || !fs.existsSync(CLI))("the built CLI through the launcher", () => {
  it("Cursor app: beforeShellExecution on `git add .env` asks with the rule; the agent CLI's is a stop with a code; an everyday command gets {}", async () => {
    const root = project();
    const env = { CURSOR_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root };
    const shell = (command: string) => ({ hook_event_name: "beforeShellExecution", command, cwd: "", workspace_roots: [root] });
    const app = await run(["beforeShellExecution"], root, shell("git add .env"), env);
    expect(app.status).toBe(0);
    expect(JSON.parse(app.stdout)).toEqual({ permission: "ask", user_message: `jevmem: this may break a saved rule: "${ENV}" (JEVMEM.md)`, agent_message: `jevmem: this may break a saved rule: "${ENV}" (JEVMEM.md)` });
    const cli = JSON.parse((await run(["beforeShellExecution"], root, shell("git add .env"), { ...env, CURSOR_INVOKED_AS: "agent" })).stdout);
    expect(cli.permission).toBe("deny");
    expect(cli.user_message).toMatch(/`jevmem guard allow [a-z0-9]{5}` in their own terminal/);
    expect(JSON.parse((await run(["beforeShellExecution"], root, shell("ls -la"), env)).stdout)).toEqual({});
  });

  it("Cursor: deleting JEVMEM.md, which holds a rule, is stopped by the tamper check (preToolUse cannot ask)", async () => {
    const root = project();
    const env = { CURSOR_PROJECT_DIR: root, CLAUDE_PROJECT_DIR: root };
    const out = JSON.parse((await run(["preToolUse"], root, { hook_event_name: "preToolUse", tool_name: "Delete", tool_input: { file_path: path.join(root, "JEVMEM.md") }, cwd: "" }, env)).stdout);
    expect(out.permission).toBe("deny");
    expect(out.user_message).toContain("JEVMEM.md");
  });

  it("Codex: PreToolUse on `git add .env` from a subfolder is a stop with a code; an everyday command prints nothing", async () => {
    const root = project();
    fs.mkdirSync(path.join(root, "src"));
    const payload = (command: string) => ({ hook_event_name: "PreToolUse", cwd: path.join(root, "src"), tool_name: "Bash", tool_input: { command } });
    const r = await run(["--codex", "PreToolUse"], root, payload("git add ../.env"), {}, path.join(root, "src"));
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    expect(out.permissionDecision).toBe("deny");
    expect(out.permissionDecisionReason).toContain(`"${ENV}"`);
    expect((await run(["--codex", "PreToolUse"], root, payload("ls"), {}, path.join(root, "src"))).stdout).toBe("");
  });
});
