/**
 * The guard in Cursor and Codex (0.7.9; docs/guardrails.md, "Cursor and Codex").
 *
 * Each tool's payload becomes the guard's own PreToolUse inputs (Bash, Edit, Write), so `evaluateGuard` stays one code
 * path; its decision is then said the way each tool can hear it. Measured on 2026-11-27 (test/fixtures/cursor-guard,
 * test/fixtures/codex, results/cursor-app-guard-probe-2026-11-27.txt):
 *
 * - Cursor: a shell command arrives as `beforeShellExecution` (`command`), which can answer allow, deny or ask; the
 *   Cursor app shows an approval card for "ask", with jevmem's reason, while the `agent` CLI (`CURSOR_INVOKED_AS=agent`)
 *   with `--force` runs the call. A create or an edit arrives as `preToolUse` `Write` with the whole new file, and a
 *   delete as `preToolUse` `Delete`; `preToolUse` can only allow or deny ("ask" is not enforced). The agent sees
 *   `user_message` on a deny. `{}` lets the call run (jevmem never answers "allow").
 * - Codex: `PreToolUse` with `Bash` (`tool_input.command`) or `apply_patch` (the patch in `tool_input.command`).
 *   `permissionDecision: "deny"` stops the call and the agent sees the reason; "ask" is not supported (the call runs).
 *
 * Where the tool cannot ask, an ask becomes a stop: the call is denied with a reason that tells the agent to name the
 * rule to the user and ask whether to go ahead, and a one-time code the user (not the agent) can run in their own
 * terminal, `jevmem guard allow <code>`, to let that exact call through once within 10 minutes. The agents' shells
 * have no terminal (measured in Cursor's app and CLI and in `codex exec`), and the tamper check stops any call that
 * runs `jevmem guard allow`.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CONFIG_FILE } from "./config.js";
import { evaluateGuard, defaultMakeJev, readGuardConfig, type GuardDecision, type GuardInput, type GuardTrace } from "./guardrail.js";
import { recordGuardCall, shorten } from "./guardlog.js";
import { scrubSecrets } from "./scrub.js";

export type GuardHost = "cursor" | "codex";

/** How long a pass from `jevmem guard allow` lasts, and how long a stopped call's code can be allowed. */
export const PASS_MS = 10 * 60_000;
export const STOP_MS = 60 * 60_000;

const passesFile = (root: string) => path.join(root, ".jevmem", "guard-passes.json");

/** A path for the shell: in single quotes unless it needs none. */
const shq = (p: string) => (/^[A-Za-z0-9_./@%+=:,-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);

/**
 * A Cursor `Write` of a file that exists, as the Edit of the lines that change: the changed middle, with one line of
 * context when the change only inserts. Null when nothing changes.
 */
export function writeAsEdit(current: string, next: string): { old: string; new: string } | null {
  if (current === next) return null;
  const a = current.split("\n");
  const b = next.split("\n");
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let j = 0;
  while (j < a.length - s && j < b.length - s && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  let ea = a.length - j;
  let eb = b.length - j;
  if (s === ea) {
    // A pure insertion: the replaced text must not be empty, so take a neighbouring line with it.
    if (s > 0) s--;
    else if (ea < a.length) {
      ea++;
      eb++;
    }
  }
  return { old: a.slice(s, ea).join("\n"), new: b.slice(s, eb).join("\n") };
}

export interface PatchFile {
  op: "add" | "update" | "delete";
  path: string;
  moveTo?: string;
  /** add: the content; update: the hunks, each as the text before and after. */
  content?: string;
  hunks?: { old: string; new: string }[];
}

/** Codex's apply_patch text, file by file (`*** Add File`, `*** Update File` with `*** Move to` and hunks, `*** Delete File`). */
export function parsePatch(patch: string): PatchFile[] {
  const out: PatchFile[] = [];
  let cur: PatchFile | null = null;
  let hunk: { old: string[]; new: string[] } | null = null;
  const closeHunk = () => {
    if (cur && hunk && (hunk.old.length || hunk.new.length)) (cur.hunks ??= []).push({ old: hunk.old.join("\n"), new: hunk.new.join("\n") });
    hunk = null;
  };
  const close = () => {
    closeHunk();
    if (cur) out.push(cur);
    cur = null;
  };
  for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
    const head = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (head) {
      close();
      cur = { op: head[1]!.toLowerCase() as PatchFile["op"], path: head[2]!.trim() };
      if (cur.op === "add") cur.content = "";
      continue;
    }
    if (/^\*\*\* (Begin|End) Patch/.test(line) || line === "*** End of File") {
      if (/^\*\*\* End Patch/.test(line)) close();
      continue;
    }
    if (!cur) continue;
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move) {
      cur.moveTo = move[1]!.trim();
      continue;
    }
    if (cur.op === "add") {
      if (line.startsWith("+")) cur.content = (cur.content ? cur.content + "\n" : "") + line.slice(1);
      continue;
    }
    if (cur.op === "update") {
      if (line.startsWith("@@")) {
        closeHunk();
        hunk = { old: [], new: [] };
        continue;
      }
      hunk ??= { old: [], new: [] };
      if (line.startsWith("-")) hunk.old.push(line.slice(1));
      else if (line.startsWith("+")) hunk.new.push(line.slice(1));
      else if (line.startsWith(" ") || line === "") {
        hunk.old.push(line.slice(1));
        hunk.new.push(line.slice(1));
      }
    }
  }
  close();
  return out;
}

/** The guard's inputs for one Cursor or Codex payload; [] for a call the guard does not check. */
export function toolInputs(host: GuardHost, payload: any, root: string): GuardInput[] {
  const event = String(payload?.hook_event_name ?? "");
  const base = (p: any) => (typeof p?.cwd === "string" && p.cwd ? path.resolve(root, p.cwd) : root);
  const cwd = base(payload);
  const bash = (command: string): GuardInput => ({ hook_event_name: "PreToolUse", cwd, tool_name: "Bash", tool_input: { command } });
  const abs = (p: string) => path.resolve(cwd, p);
  const rel = (p: string) => {
    const r = path.relative(root, abs(p));
    return r && !r.startsWith("..") && !path.isAbsolute(r) ? r : abs(p);
  };
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (host === "cursor") {
    if (event === "beforeShellExecution") return str(payload.command).trim() ? [bash(str(payload.command))] : [];
    if (event !== "preToolUse") return [];
    const tool = str(payload.tool_name);
    const ti = payload.tool_input ?? {};
    // Shell commands are checked once, in beforeShellExecution (it can ask in the app). A preToolUse for Shell, which the
    // registered matcher Write|Delete should keep away, gets {} whether or not Cursor honours the matcher.
    if (tool === "Shell") return [];
    const file = str(ti.file_path);
    if (!file) return [];
    if (tool === "Delete") return [bash(`rm -- ${shq(rel(file))}`)];
    if (tool !== "Write") return [];
    const content = str(ti.content ?? ti.contents);
    let current: string | null = null;
    try {
      current = fs.readFileSync(abs(file), "utf8");
    } catch {
      current = null;
    }
    if (current === null) return [{ hook_event_name: "PreToolUse", cwd, tool_name: "Write", tool_input: { file_path: abs(file), content } }];
    const e = writeAsEdit(current, content);
    return e ? [{ hook_event_name: "PreToolUse", cwd, tool_name: "Edit", tool_input: { file_path: abs(file), old_string: e.old, new_string: e.new } }] : [];
  }
  // Codex
  if (event !== "PreToolUse") return [];
  const tool = str(payload.tool_name);
  const command = str(payload.tool_input?.command);
  if (tool === "Bash" || tool === "exec_command") return command.trim() ? [bash(command)] : [];
  if (tool !== "apply_patch") return [];
  const out: GuardInput[] = [];
  for (const f of parsePatch(command)) {
    if (f.op === "add") out.push({ hook_event_name: "PreToolUse", cwd, tool_name: "Write", tool_input: { file_path: abs(f.path), content: f.content ?? "" } });
    else if (f.op === "delete") out.push(bash(`rm -- ${shq(rel(f.path))}`));
    else {
      for (const h of f.hunks ?? []) if (h.old !== h.new) out.push({ hook_event_name: "PreToolUse", cwd, tool_name: "Edit", tool_input: { file_path: abs(f.path), old_string: h.old, new_string: h.new } });
      if (f.moveTo) out.push(bash(`mv -- ${shq(rel(f.path))} ${shq(rel(f.moveTo))}`));
    }
  }
  return out;
}

/** The project of a payload: Cursor names it; Codex gives the session's folder, searched upward to the git root. */
export function toolRoot(host: GuardHost, payload: any, env: NodeJS.ProcessEnv = process.env): string {
  if (host === "cursor") {
    for (const c of [env.CURSOR_PROJECT_DIR, env.CLAUDE_PROJECT_DIR, Array.isArray(payload?.workspace_roots) ? payload.workspace_roots[0] : undefined]) if (c && fs.existsSync(c)) return c;
    return process.cwd();
  }
  let dir = typeof payload?.cwd === "string" && payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd();
  const start = dir;
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE))) return dir;
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return start;
    dir = up;
  }
}

/** The call's identity for a pass: the tool and its input, whatever the event. */
export function callKey(host: GuardHost, payload: any): string {
  const tool = String(payload?.tool_name ?? (payload?.hook_event_name === "beforeShellExecution" ? "Shell" : ""));
  const input = payload?.hook_event_name === "beforeShellExecution" ? { command: payload.command } : (payload?.tool_input ?? {});
  const body = tool === "Shell" || tool === "Bash" || tool === "exec_command" ? `shell|${String(input.command ?? "").trim()}` : `${tool}|${JSON.stringify(input)}`;
  return crypto.createHash("sha256").update(`${host}|${body}`).digest("hex");
}

/** The code a stopped call is allowed by: 5 letters and digits from its key. */
export function stopCode(key: string): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let n = BigInt(`0x${key.slice(0, 16)}`);
  let out = "";
  for (let i = 0; i < 5; i++) {
    out += alphabet[Number(n % BigInt(alphabet.length))];
    n /= BigInt(alphabet.length);
  }
  return out;
}

interface Passes {
  stops: Record<string, { key: string; ts: string; host: GuardHost; summary: string; reason: string }>;
  passes: Record<string, { until: string; code: string }>;
}

export function readPasses(root: string): Passes {
  try {
    const raw = JSON.parse(fs.readFileSync(passesFile(root), "utf8"));
    return { stops: raw?.stops && typeof raw.stops === "object" ? raw.stops : {}, passes: raw?.passes && typeof raw.passes === "object" ? raw.passes : {} };
  } catch {
    return { stops: {}, passes: {} };
  }
}

function writePasses(root: string, p: Passes): void {
  const now = Date.now();
  for (const [c, s] of Object.entries(p.stops)) if (now - Date.parse(s.ts) > STOP_MS) delete p.stops[c];
  for (const [k, v] of Object.entries(p.passes)) if (Date.parse(v.until) < now) delete p.passes[k];
  try {
    fs.mkdirSync(path.dirname(passesFile(root)), { recursive: true });
    const tmp = `${passesFile(root)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(p));
    fs.renameSync(tmp, passesFile(root));
  } catch {
    /* best effort */
  }
}

/** A pass for this call, used once: true when the user allowed it with `jevmem guard allow` in the last 10 minutes. */
export function takePass(root: string, key: string, now = Date.now()): boolean {
  const p = readPasses(root);
  const pass = p.passes[key];
  if (!pass || Date.parse(pass.until) < now) return false;
  delete p.passes[key];
  writePasses(root, p);
  return true;
}

/** `jevmem guard allow <code>`: the stopped call it names, or null. Records the pass when `grant` is true. */
export function allowStop(root: string, code: string, grant: boolean, now = Date.now()): { summary: string; reason: string; host: GuardHost } | null {
  const p = readPasses(root);
  const s = p.stops[code.trim().toLowerCase()];
  if (!s || now - Date.parse(s.ts) > STOP_MS) return null;
  if (grant) {
    p.passes[s.key] = { until: new Date(now + PASS_MS).toISOString(), code };
    delete p.stops[code.trim().toLowerCase()];
    writePasses(root, p);
  }
  return { summary: s.summary, reason: s.reason, host: s.host };
}

/** The reason a stopped call carries: the rule, what the agent should do, and the user's one-time code. */
export function stopReason(reason: string, code: string): string {
  return `${reason.replace(/[.\s]+$/, "")}. Do not retry this call or work around it: tell the user the rule and ask whether to go ahead. If they agree, they can let this one call through by running \`jevmem guard allow ${code}\` in their own terminal; then send the same call again, unchanged.`;
}

const SEVERITY: Record<GuardDecision, number> = { none: 0, warn: 1, ask: 2, deny: 3 };

/** What the tool reads: Cursor's flat JSON, Codex's hookSpecificOutput, or nothing. */
export function toolOutput(host: GuardHost, decision: GuardDecision, reason: string, context: string | null, opts: { canAsk: boolean; code?: string }): string {
  const stop = decision === "ask" && !opts.canAsk;
  const text = stop ? stopReason(reason, opts.code ?? "") : reason;
  if (host === "cursor") {
    if (decision === "deny" || stop) return JSON.stringify({ permission: "deny", user_message: text, agent_message: text });
    if (decision === "ask") return JSON.stringify({ permission: "ask", user_message: text, agent_message: text });
    return "{}";
  }
  if (decision === "deny" || stop) return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: text } });
  if (decision === "warn" && context) return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: context } });
  return "";
}

/** The Cursor and Codex guard hook: `raw` is the hook's stdin. Returns what to print. Never throws. */
export async function runToolGuardHook(host: GuardHost, raw: string, opts: { env?: NodeJS.ProcessEnv; viaPlugin?: boolean; deps?: Parameters<typeof evaluateGuard>[1]; projectHasOwnGuard?: (root: string) => boolean } = {}): Promise<string> {
  const env = opts.env ?? process.env;
  const silent = host === "cursor" ? "{}" : "";
  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return silent;
  }
  try {
    const root = toolRoot(host, payload, env);
    if (!fs.existsSync(path.join(root, CONFIG_FILE))) return silent;
    // The Cursor plugin stands down where the project has its own jevmem guard hooks, so a call is checked once.
    if (opts.viaPlugin && opts.projectHasOwnGuard?.(root)) return silent;
    const inputs = toolInputs(host, payload, root);
    if (!inputs.length) return silent;
    const key = callKey(host, payload);
    const ts = new Date().toISOString();
    if (takePass(root, key)) {
      recordGuardCall(root, { ts, tool: inputs[0]!.tool_name!, route: "allowed", decision: "none" });
      return silent;
    }
    const conf = readGuardConfig(root);
    const total = conf.ok ? conf.cfg.guard.budgetMs : 2000;
    const t0 = performance.now();
    const traces: GuardTrace[] = [];
    for (const input of inputs) {
      const left = total - (performance.now() - t0);
      const share = Math.floor(left / (inputs.length - traces.length));
      traces.push(await evaluateGuard(input, { makeJev: defaultMakeJev, env, root, budgetMs: share, ...opts.deps }));
    }
    const worst = traces.reduce((a, b) => (SEVERITY[b.decision] > SEVERITY[a.decision] ? b : a), traces[0]!);
    if (worst.decision === "none") return silent;
    const reasons = [...new Set(traces.filter((t) => t.decision === worst.decision).map((t) => t.reason).filter(Boolean))];
    const reason = reasons.join(" ");
    const context = traces.map((t) => t.context).filter(Boolean).join(" ") || null;
    const canAsk = host === "cursor" && payload.hook_event_name === "beforeShellExecution" && env.CURSOR_INVOKED_AS !== "agent";
    let code: string | undefined;
    if (worst.decision === "ask" && !canAsk) {
      code = stopCode(key);
      const p = readPasses(root);
      const summary = shorten(scrubSecrets(inputs.map((i) => (i.tool_name === "Bash" ? `Bash: ${String(i.tool_input?.command ?? "")}` : `${i.tool_name} ${path.relative(root, String(i.tool_input?.file_path ?? ""))}`)).join("; ")), 200);
      p.stops[code] = { key, ts, host, summary, reason: shorten(scrubSecrets(reason), 400) };
      writePasses(root, p);
    }
    return toolOutput(host, worst.decision, reason, context, { canAsk, ...(code ? { code } : {}) });
  } catch {
    return silent;
  }
}
