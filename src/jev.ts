import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TypeSafeClient, type Questions, type SystemOneResult, type EntryType } from "@typesafe-ai/sdk";
import { scrubSecrets } from "./scrub.js";

export interface JevCallOptions {
  /** Short label written to the log, e.g. `decide`, `recall`, `search`, `audit`. */
  label: string;
  /** Decide tier (1 = broad set, 2 = atomic set). Part of the cache key and the log. */
  tier?: 1 | 2;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface JevLogEntry {
  ts: string;
  label: string;
  ok: boolean;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  questions: number;
  model?: string;
  error?: string;
  /** True when the answer came from `.jevmem/cache/` and no request was made. */
  cacheHit?: boolean;
  /** Where the call ran, when known. */
  via?: "inline" | "daemon";
  tier?: 1 | 2;
  /**
   * Set on entries that record an event rather than a Jev call (the poisoning gate withholding a line, the retry
   * queue, a guard decision). They carry no cost and are left out of every latency/cost summary.
   */
  event?: "withheld" | "queued" | "retried" | "dequeued" | "dropped" | "plugin-standdown" | "cursor-plugin-standdown" | "guard" | "guard-config" | "writer-fallback" | "served" | "retired" | "duplicate" | "always";
  memoryId?: string;
  injection?: number;
  detail?: string;
  /** Queue events: the turn hash, and failed attempts so far. */
  turn?: string;
  attempts?: number;
}

/** Anything that can answer a batch of Jev questions. The real client and test mocks both implement it. */
export interface JevCaller {
  call<Q extends Questions>(state: EntryType, questions: Q, opts: JevCallOptions): Promise<SystemOneResult<Q>>;
  /** Log entries recorded by this caller (most recent last). */
  readonly log: JevLogEntry[];
  /** The model requests name; the questions and cut-offs that differ by Jev release read it (src/model.ts). */
  readonly model?: string;
}

export interface CreateJevOptions {
  apiKey?: string;
  model?: string;
  root?: string;
  usdPerMillionTokens?: number;
  /** Default per-call timeout; per-call `timeoutMs` overrides. */
  timeoutMs?: number;
  /** Set to disable writing `.jevmem/log.jsonl`. */
  noLogFile?: boolean;
  /** Cache identical (model, tier, state, questions) → answers under `.jevmem/cache/`. Needs `root`. Default true. */
  cache?: boolean;
  /** Send `zeroDataRetention: true` in every request body. `"auto"`: only when the base URL is a Vercel AI Gateway. */
  zeroDataRetention?: boolean | "auto";
  baseURL?: string;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /**
   * Keep a copy of every request exactly as it goes out (URL, headers without the key, body) in
   * `.jevmem/sent.jsonl` (`jev.showSent` in jevmem.config.json, or `JEVMEM_SHOW_SENT=1`); `jevmem sent` shows them.
   */
  showSent?: boolean;
}

// ---------------------------------------------------------------------------------------------
// What leaves your machine: a copy of each request, as sent

/** One request as it went out: the URL, the headers (the key replaced), and the body, byte for byte. */
export interface SentEntry {
  ts: string;
  /** What asked: `guard`, `decide`, `recall`, `gate`, … */
  label: string;
  url: string;
  headers: Record<string, string>;
  /** The request body as sent (JSON text). */
  body: string;
}

/** Requests kept in `.jevmem/sent.jsonl`; past twice this many lines, the oldest are dropped. */
export const SENT_KEEP = 200;
export const sentFile = (root: string) => path.join(root, ".jevmem", "sent.jsonl");

/** Turned on by `JEVMEM_SHOW_SENT=1` (and `--show-sent` on the command line). */
export function showSentFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.JEVMEM_SHOW_SENT === "1" || env.JEVMEM_SHOW_SENT === "true";
}

/** `"jev": { "showSent": true }` in the project's jevmem.config.json. */
function configShowSent(root: string): boolean {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "jevmem.config.json"), "utf8"))?.jev?.showSent === true;
  } catch {
    return false;
  }
}

let sentPrinter: ((entry: SentEntry) => void) | null = null;
/** `--show-sent`: print each request as it goes out, besides keeping it. */
export function setSentPrinter(fn: ((entry: SentEntry) => void) | null): void {
  sentPrinter = fn;
}

function recordSent(root: string | undefined, entry: SentEntry): void {
  try {
    sentPrinter?.(entry);
  } catch {
    /* printing is best effort */
  }
  if (!root) return;
  try {
    const file = sentFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + "\n");
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    if (lines.length > SENT_KEEP * 2) fs.writeFileSync(file, lines.slice(-SENT_KEEP).join("\n") + "\n");
  } catch {
    /* a lost copy never stops the request */
  }
}

export function readSent(root: string): SentEntry[] {
  try {
    return fs
      .readFileSync(sentFile(root), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as SentEntry);
  } catch {
    return [];
  }
}

/** A request as `jevmem sent` and `--show-sent` print it: where it went, the headers, and the body, indented. */
export function formatSent(e: SentEntry): string {
  let body = e.body;
  try {
    body = JSON.stringify(JSON.parse(e.body), null, 2);
  } catch {
    /* not JSON: as sent */
  }
  const headers = Object.entries(e.headers).map(([k, v]) => `${k}: ${v}`).join("\n");
  return `--- sent ${e.ts} (${e.label}), ${Buffer.byteLength(e.body)} bytes\nPOST ${e.url}\n${headers}\n\n${body}\n`;
}

/** The label of the call in progress, for the copy of the request (several calls can be in flight in the daemon). */
const currentLabel = new AsyncLocalStorage<string>();

/** Headers as sent, with the key replaced: what else goes out with the body. */
function shownHeaders(h: RequestInit["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  const set = (k: string, v: string) => {
    out[k] = /^authorization$/i.test(k) ? "Bearer <your TypeSafe key, not shown>" : v;
  };
  if (!h) return out;
  if (Array.isArray(h)) for (const [k, v] of h) set(k!, v!);
  else if (h instanceof Headers) h.forEach((v, k) => set(k, v));
  else for (const [k, v] of Object.entries(h as Record<string, string>)) if (v !== undefined) set(k, String(v));
  return out;
}

export function hasJevKey(): boolean {
  return Boolean(process.env.TYPESAFE_API_KEY?.trim());
}

/**
 * Scrub every string in the state (object keys included). Scrubbing the JSON text instead could run a `KEY=value`
 * match on into the string's closing quote and leave JSON that no longer parses.
 */
export function scrubState(state: EntryType): EntryType {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return scrubSecrets(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [scrubSecrets(k), walk(x)]));
    return v;
  };
  return walk(state) as EntryType;
}

export function appendLog(root: string, entry: JevLogEntry): void {
  try {
    const dir = path.join(root, ".jevmem");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "log.jsonl"), JSON.stringify(entry) + "\n");
  } catch {
    /* logging must never break the hook */
  }
}

export interface LogSummary {
  calls: number;
  ok: number;
  cacheHits: number;
  cacheHitRate: number;
  avgLatencyMs: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  totalTokens: number;
  totalCostUsd: number;
  /** USD per calendar day, keyed by YYYY-MM-DD. */
  costPerDay: Record<string, number>;
  /** Decide calls by tier, and the share of tier-1 turns that escalated to tier 2 (null when tier 1 never ran). */
  decideTier1: number;
  decideTier2: number;
  escalationRate: number | null;
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

/** Latency percentiles exclude cache hits (they measure the network, not the cache). Cost includes only real calls. */
export function summarizeLog(entries: JevLogEntry[]): LogSummary {
  entries = entries.filter((e) => !e.event);
  const ok = entries.filter((e) => e.ok);
  const hits = ok.filter((e) => e.cacheHit);
  const net = ok.filter((e) => !e.cacheHit);
  const lat = net.map((e) => e.latencyMs).sort((a, b) => a - b);
  const avg = lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : 0;
  const costPerDay: Record<string, number> = {};
  for (const e of net) {
    const d = e.ts.slice(0, 10);
    costPerDay[d] = (costPerDay[d] ?? 0) + e.costUsd;
  }
  const decideTier1 = ok.filter((e) => e.label === "decide" && e.tier === 1).length;
  const decideTier2 = ok.filter((e) => e.label === "decide" && e.tier === 2).length;
  return {
    calls: entries.length,
    ok: ok.length,
    decideTier1,
    decideTier2,
    escalationRate: decideTier1 ? Math.min(1, decideTier2 / decideTier1) : null,
    cacheHits: hits.length,
    cacheHitRate: ok.length ? hits.length / ok.length : 0,
    avgLatencyMs: Math.round(avg),
    p50LatencyMs: percentile(lat, 0.5),
    p95LatencyMs: percentile(lat, 0.95),
    totalTokens: net.reduce((a, e) => a + e.inputTokens + e.outputTokens, 0),
    totalCostUsd: net.reduce((a, e) => a + e.costUsd, 0),
    costPerDay,
  };
}

// ---------------------------------------------------------------------------------------------
// Answer cache

export function cacheDir(root: string): string {
  return path.join(root, ".jevmem", "cache");
}

export function cacheKey(model: string, state: EntryType, questions: Questions, tier?: number): string {
  return crypto.createHash("sha256").update(JSON.stringify({ model, tier: tier ?? null, state, questions })).digest("hex").slice(0, 40);
}

function readCache(root: string, key: string): unknown | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(cacheDir(root), key + ".json"), "utf8"));
  } catch {
    return null;
  }
}

let writesSincePrune = 0;
function writeCache(root: string, key: string, value: unknown): void {
  try {
    const dir = cacheDir(root);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, key + ".json"), JSON.stringify(value));
    if (++writesSincePrune >= 50) {
      writesSincePrune = 0;
      pruneCache(root, 1000);
    }
  } catch {
    /* cache is best effort */
  }
}

/** Keep at most `max` entries; drops the oldest fifth when over. */
export function pruneCache(root: string, max: number): number {
  try {
    const dir = cacheDir(root);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    if (files.length <= max) return 0;
    const withTime = files.map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t);
    const drop = withTime.slice(0, Math.max(1, Math.floor(files.length / 5)));
    for (const d of drop) fs.unlinkSync(path.join(dir, d.f));
    return drop.length;
  } catch {
    return 0;
  }
}

export function isVercelGateway(baseURL: string | undefined): boolean {
  const u = (baseURL ?? process.env.TYPESAFE_BASE_URL ?? "").toLowerCase();
  return u.includes("ai-gateway.vercel.sh") || u.includes("gateway.vercel") || u.includes("vercel.sh");
}

export function readLog(root: string): JevLogEntry[] {
  try {
    return fs
      .readFileSync(path.join(root, ".jevmem", "log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as JevLogEntry);
  } catch {
    return [];
  }
}

/** Real Jev caller: one `POST /v1/systemone` per `call`, secrets scrubbed, latency and cost logged. */
export function createJev(opts: CreateJevOptions = {}): JevCaller {
  const send = opts.fetch ?? globalThis.fetch;
  // Asked at each request, so a long-running daemon follows the project's config as it is now.
  const show = () => opts.showSent === true || showSentFromEnv() || (opts.root !== undefined && configShowSent(opts.root));
  // The copy is made from the bytes handed to the network, after the SDK has built the request.
  const recording = (url: string, init?: RequestInit) => {
    if (show()) recordSent(opts.root, { ts: new Date().toISOString(), label: currentLabel.getStore() ?? "jev", url, headers: shownHeaders(init?.headers), body: typeof init?.body === "string" ? init.body : String(init?.body ?? "") });
    return send(url, init);
  };
  const client = new TypeSafeClient({
    apiKey: opts.apiKey,
    baseURL: opts.baseURL,
    defaultModel: opts.model ?? process.env.TYPESAFE_DEFAULT_MODEL ?? "jev-latest",
    timeout: opts.timeoutMs ?? 10_000,
    // The hook path has its own hard deadline; the SDK's retries would blow through it.
    retry: { maxRetries: 1 },
    logLevel: "off",
    fetch: recording,
  });
  const usdPerM = opts.usdPerMillionTokens ?? 0.042;
  const useCache = (opts.cache ?? true) && Boolean(opts.root) && process.env.JEVMEM_CACHE !== "0";
  const zdr = opts.zeroDataRetention === true || (opts.zeroDataRetention !== false && isVercelGateway(opts.baseURL));
  const log: JevLogEntry[] = [];
  return {
    log,
    model: client.defaultModel,
    async call(state, questions, callOpts) {
      const t0 = performance.now();
      const base = { ts: new Date().toISOString(), label: callOpts.label, questions: Object.keys(questions).length, ...(callOpts.tier ? { tier: callOpts.tier } : {}) };
      const safeState = scrubState(state);
      const key = useCache && callOpts.label !== "prewarm" ? cacheKey(client.defaultModel, safeState, questions, callOpts.tier) : null;
      if (key) {
        const hit = readCache(opts.root!, key) as SystemOneResult<any> | null;
        if (hit) {
          const entry: JevLogEntry = { ...base, ok: true, latencyMs: Math.round(performance.now() - t0), inputTokens: hit.usage?.input_tokens ?? 0, outputTokens: hit.usage?.output_tokens ?? 0, costUsd: 0, model: hit.model, cacheHit: true };
          log.push(entry);
          if (opts.root && !opts.noLogFile) appendLog(opts.root, entry);
          return { ...hit, cacheHit: true } as any;
        }
      }
      try {
        const res = await currentLabel.run(callOpts.label, () => client.systemOne(
          // Extra request fields are forwarded by the SDK; Vercel AI Gateway honours `zeroDataRetention`.
          { state: safeState, questions, ...(zdr ? { zeroDataRetention: true } : {}) } as any,
          { timeout: callOpts.timeoutMs ?? opts.timeoutMs, signal: callOpts.signal, retry: callOpts.timeoutMs ? { maxRetries: 0 } : undefined },
        ));
        if (key) writeCache(opts.root!, key, { model: res.model, answers: res.answers, usage: res.usage });
        // Jev is billed on input tokens only ($0.042/M by default; output tokens are free per TypeSafe's launch post).
        const entry: JevLogEntry = {
          ...base,
          ok: true,
          latencyMs: Math.round(performance.now() - t0),
          inputTokens: res.usage.input_tokens,
          outputTokens: res.usage.output_tokens,
          costUsd: (res.usage.input_tokens / 1_000_000) * usdPerM,
          model: res.model,
          cacheHit: false,
        };
        log.push(entry);
        if (opts.root && !opts.noLogFile) appendLog(opts.root, entry);
        return res;
      } catch (err) {
        const entry: JevLogEntry = {
          ...base,
          ok: false,
          latencyMs: Math.round(performance.now() - t0),
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        };
        log.push(entry);
        if (opts.root && !opts.noLogFile) appendLog(opts.root, entry);
        throw err;
      }
    },
  };
}
