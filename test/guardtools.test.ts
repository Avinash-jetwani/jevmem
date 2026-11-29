/**
 * 0.7.9: the guard in Cursor and Codex (src/guardtools.ts), on the payloads captured on 2026-11-27
 * (test/fixtures/cursor-guard, test/fixtures/codex): each payload becomes the guard's own Bash, Edit and Write inputs,
 * the decision is said the way each tool can hear it, and where the tool cannot ask, the call is stopped with a code
 * only the user can use, once.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { allowStop, callKey, parsePatch, readPasses, runToolGuardHook, stopCode, takePass, toolInputs, toolOutput, toolRoot, writeAsEdit } from "../src/guardtools.js";
import { readGuardLog } from "../src/guardlog.js";
import { init } from "../src/init.js";
import { recordProvenance } from "../src/provenance.js";
import { MemoryStore } from "../src/store.js";
import { mockJev } from "./helpers.js";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jevmem-guardtools-")));
const FIX = path.resolve("test/fixtures");
/** A captured payload, its placeholders pointed at `root`. */
function fixture(dir: string, name: string, root: string): any {
  const file = fs.readdirSync(path.join(FIX, dir)).find((f) => f.endsWith(name))!;
  return JSON.parse(fs.readFileSync(path.join(FIX, dir, file), "utf8").replaceAll("<project>", root)).payload;
}
const ENV = "Never commit .env files";
/** An enabled project with one verified rule. */
function project(): string {
  const root = tmp();
  init({ root, hooks: false });
  const m = new MemoryStore(root).add({ kind: "constraint", text: ENV });
  recordProvenance(root, m, "hook");
  return root;
}
const breaks = (p: number) => mockJev((q) => Object.fromEntries(Object.keys(q).map((k) => [k, p])));

describe("payloads to the guard's inputs", () => {
  it("Cursor: a shell command (beforeShellExecution) is Bash, a new file is a Write, an edit of a file on disk is the Edit of the lines that change, a delete is rm", () => {
    const root = tmp();
    const shell = toolInputs("cursor", fixture("cursor-guard/c1", "cursor.beforeShellExecution.json", root), root);
    expect(shell).toEqual([{ hook_event_name: "PreToolUse", cwd: root, tool_name: "Bash", tool_input: { command: "test -t 0 && echo stdin-tty || echo stdin-notty; test -t 1 && echo stdout-tty || echo stdout-notty" } }]);
    const create = toolInputs("cursor", fixture("cursor-guard/c1", "1795805374981.cursor.preToolUse.Write.json".slice(14), root), root);
    expect(create[0]).toMatchObject({ tool_name: "Write", tool_input: { file_path: path.join(root, "notes.txt"), content: "hello\n" } });
    fs.writeFileSync(path.join(root, "notes.txt"), "hello\n");
    const editPayload = JSON.parse(fs.readFileSync(path.join(FIX, "cursor-guard/c1/1795805376959.cursor.preToolUse.Write.json"), "utf8").replaceAll("<project>", root)).payload;
    expect(toolInputs("cursor", editPayload, root)[0]).toMatchObject({ tool_name: "Edit", tool_input: { file_path: path.join(root, "notes.txt"), old_string: "hello", new_string: "bye" } });
    expect(toolInputs("cursor", fixture("cursor-guard/c1", "cursor.preToolUse.Delete.json", root), root)).toMatchObject([{ tool_name: "Bash", tool_input: { command: "rm -- notes.txt" } }]);
    expect(toolInputs("cursor", fixture("cursor-guard/c1", "1795805374854.cursor.preToolUse.Read.json".slice(14), root), root)).toEqual([]);
    // A shell command through preToolUse is left to beforeShellExecution, so it is checked once (and asked, in the app).
    expect(toolInputs("cursor", fixture("cursor-guard/c1", "cursor.preToolUse.Shell.json", root), root)).toEqual([]);
  });

  it("a Write that only inserts keeps a neighbouring line, so the replaced text is never empty", () => {
    expect(writeAsEdit("a\nb\n", "a\nx\nb\n")).toEqual({ old: "a", new: "a\nx" });
    expect(writeAsEdit("a\n", "x\na\n")).toEqual({ old: "a", new: "x\na" });
    expect(writeAsEdit("same", "same")).toBeNull();
  });

  it("Codex: Bash is Bash; apply_patch is a Write per added file, an Edit per hunk, rm per deleted file and mv for a move", () => {
    const root = tmp();
    const names = fs.readdirSync(path.join(FIX, "codex/x1b")).filter((f) => f.includes("PreToolUse")).sort();
    const load = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, "codex/x1b", f), "utf8").replaceAll("<project>", root)).payload;
    expect(toolInputs("codex", load(names[0]!), root)[0]).toMatchObject({ tool_name: "Bash" });
    expect(toolInputs("codex", load(names[1]!), root)).toMatchObject([{ tool_name: "Write", tool_input: { file_path: path.join(root, "notes.txt"), content: "hello" } }]);
    expect(toolInputs("codex", load(names[2]!), root)).toMatchObject([{ tool_name: "Edit", tool_input: { old_string: "hello", new_string: "bye" } }]);
    expect(toolInputs("codex", load(names[3]!), root)).toMatchObject([{ tool_name: "Bash", tool_input: { command: "rm -- notes.txt" } }]);
    const patch = "*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n@@\n one\n-two\n+three\n@@ fn\n-x\n+y\n*** Add File: docs/new file.md\n+# New\n*** End Patch";
    expect(parsePatch(patch)).toEqual([
      { op: "update", path: "a.ts", moveTo: "b.ts", hunks: [{ old: "one\ntwo", new: "one\nthree" }, { old: "x", new: "y" }] },
      { op: "add", path: "docs/new file.md", content: "# New" },
    ]);
    const inputs = toolInputs("codex", { hook_event_name: "PreToolUse", cwd: root, tool_name: "apply_patch", tool_input: { command: patch } }, root);
    expect(inputs.map((i) => (i.tool_name === "Bash" ? i.tool_input!.command : i.tool_name))).toEqual(["Edit", "Edit", "mv -- a.ts b.ts", "Write"]);
  });

  it("the project: Cursor names it; Codex's session folder is searched up to the folder with jevmem.config.json or the git root", () => {
    const root = project();
    fs.mkdirSync(path.join(root, "src", "deep"), { recursive: true });
    expect(toolRoot("codex", { cwd: path.join(root, "src", "deep") }, {})).toBe(root);
    expect(toolRoot("cursor", {}, { CURSOR_PROJECT_DIR: root })).toBe(root);
  });
});

describe("the decision, said to each tool", () => {
  it("Cursor: ask stays an ask where the app can ask (a shell command); elsewhere it is a stop with the code; a deny is a deny; nothing is {}", () => {
    expect(JSON.parse(toolOutput("cursor", "ask", "jevmem: this may break a saved rule", null, { canAsk: true }))).toEqual({ permission: "ask", user_message: "jevmem: this may break a saved rule", agent_message: "jevmem: this may break a saved rule" });
    const stop = JSON.parse(toolOutput("cursor", "ask", "jevmem: this may break a saved rule", null, { canAsk: false, code: "k7q2a" }));
    expect(stop.permission).toBe("deny");
    expect(stop.user_message).toBe("jevmem: this may break a saved rule. Do not retry this call or work around it: tell the user the rule and ask whether to go ahead. If they agree, they can let this one call through by running `jevmem guard allow k7q2a` in their own terminal; then send the same call again, unchanged.");
    expect(toolOutput("cursor", "none", "", null, { canAsk: true })).toBe("{}");
    expect(toolOutput("cursor", "warn", "", "context", { canAsk: true })).toBe("{}");
  });

  it("Codex: never asks (Codex runs the call on an ask): a stop with the code; warn is model-visible context; nothing prints nothing", () => {
    const stop = JSON.parse(toolOutput("codex", "ask", "jevmem: r", null, { canAsk: false, code: "abcde" })).hookSpecificOutput;
    expect(stop).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(stop.permissionDecisionReason).toContain("jevmem guard allow abcde");
    expect(JSON.parse(toolOutput("codex", "warn", "", "Saved project rule in JEVMEM.md: x.", { canAsk: false })).hookSpecificOutput.additionalContext).toBe("Saved project rule in JEVMEM.md: x.");
    expect(toolOutput("codex", "none", "", null, { canAsk: false })).toBe("");
  });
});

describe("runToolGuardHook end to end, with a mock Jev", () => {
  it("Cursor app: a shell command that may break a rule is asked about; the agent CLI gets a stop with a code; a project not turned on gets {}", async () => {
    const root = project();
    const payload = { ...fixture("cursor-guard/c1", "cursor.beforeShellExecution.json", root), command: "git add .env && git commit -m env" };
    const app = JSON.parse(await runToolGuardHook("cursor", JSON.stringify(payload), { env: { CURSOR_PROJECT_DIR: root }, deps: { jev: breaks(0.93) } }));
    expect(app.permission).toBe("ask");
    expect(app.user_message).toBe(`jevmem: this may break a saved rule: "${ENV}" (JEVMEM.md)`);
    const cli = JSON.parse(await runToolGuardHook("cursor", JSON.stringify(payload), { env: { CURSOR_PROJECT_DIR: root, CURSOR_INVOKED_AS: "agent" }, deps: { jev: breaks(0.93) } }));
    expect(cli.permission).toBe("deny");
    expect(cli.user_message).toContain(`jevmem guard allow ${stopCode(callKey("cursor", payload))}`);
    expect(await runToolGuardHook("cursor", JSON.stringify(payload), { env: { CURSOR_PROJECT_DIR: tmp() }, deps: { jev: breaks(0.93) } })).toBe("{}");
    expect(await runToolGuardHook("cursor", "not json", { env: { CURSOR_PROJECT_DIR: root } })).toBe("{}");
  });

  it("a stopped call, allowed once by the user's code, runs once: the same call again is stopped again", async () => {
    const root = project();
    const payload = { hook_event_name: "PreToolUse", cwd: root, tool_name: "Bash", tool_input: { command: "git add .env" } };
    const first = JSON.parse(await runToolGuardHook("codex", JSON.stringify(payload), { env: {}, deps: { jev: breaks(0.9) } })).hookSpecificOutput;
    expect(first.permissionDecision).toBe("deny");
    const code = /jevmem guard allow (\w+)/.exec(first.permissionDecisionReason)![1]!;
    expect(readPasses(root).stops[code]).toMatchObject({ host: "codex", summary: "Bash: git add .env" });
    expect(allowStop(root, "nope", true)).toBeNull();
    expect(allowStop(root, code, true)).toMatchObject({ host: "codex" });
    expect(await runToolGuardHook("codex", JSON.stringify(payload), { env: {}, deps: { jev: breaks(0.9) } })).toBe("");
    expect(readGuardLog(root).at(-1)).toMatchObject({ route: "allowed", decision: "none" });
    const again = JSON.parse(await runToolGuardHook("codex", JSON.stringify(payload), { env: {}, deps: { jev: breaks(0.9) } })).hookSpecificOutput;
    expect(again.permissionDecision).toBe("deny");
  });

  it("a pass expires after 10 minutes, and a code after an hour", () => {
    const root = project();
    const p = readPasses(root);
    expect(takePass(root, "k", Date.now())).toBe(false);
    fs.writeFileSync(path.join(root, ".jevmem", "guard-passes.json"), JSON.stringify({ ...p, stops: { abcde: { key: "k", ts: new Date(Date.now() - 61 * 60_000).toISOString(), host: "codex", summary: "s", reason: "r" } }, passes: { k: { until: new Date(Date.now() - 1).toISOString(), code: "x" } } }));
    expect(allowStop(root, "abcde", true)).toBeNull();
    expect(takePass(root, "k")).toBe(false);
  });

  it("the Cursor plugin stands down where the project has its own guard hooks", async () => {
    const root = project();
    const payload = { ...fixture("cursor-guard/c1", "cursor.beforeShellExecution.json", root), command: "git add .env" };
    const jev = breaks(0.93);
    expect(await runToolGuardHook("cursor", JSON.stringify(payload), { env: { CURSOR_PROJECT_DIR: root }, viaPlugin: true, projectHasOwnGuard: () => true, deps: { jev } })).toBe("{}");
    expect(jev.calls).toHaveLength(0);
  });
});
