// Shared by the Gemini-vs-Jev fairness runs (measurement only, not product code).
//
// makeCaller({ lib, provider: "jev" | "gemini", wording: "shipped" | "plain" }) returns a JevCaller:
// - provider "jev": jevmem's own createJev (no cache, no log file).
// - provider "gemini": Google's Gemini Decisions API, same interface: gemini-decision-1, or the model named in GEMINI_DECISION_MODEL.
// The Jev version is the one named in TYPESAFE_DEFAULT_MODEL (jev-latest when unset, which TypeSafe moves to new releases).
// - wording "shipped": the questions exactly as jevmem asks them (written and tuned with Jev).
//   wording "plain": every yes/no question keeps its one-line question but loses the extra guidance (the yes/no
//   descriptions and their examples), for both models. Neither model's house style; just the bare question.
// pace(caller): for Gemini's free key (50,000 input tokens a minute), blocks between calls (never inside one, so no
// time limit is touched) until the last minute's tokens are under 38,000.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function loadKeys() {
  for (const f of [path.join(os.homedir(), ".jevmem", "env"), path.resolve(".jevmem/.env")]) {
    try {
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (m && !process.env[m[1]]?.trim()) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    } catch {}
  }
}

export const USD_PER_M = { jev: 0.042, gemini: 0.1 };
const text = (v) => (v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "object" && "what" in v ? `${v.what ?? ""}${v.examples?.length ? " Examples: " + v.examples.join(" ") : ""}` : JSON.stringify(v));

export function plainQuestions(questions) {
  const out = {};
  for (const [k, q] of Object.entries(questions)) out[k] = q.type === "noul" ? { type: "noul", instructions: q.instructions } : q;
  return out;
}

function toGemini(questions) {
  const out = {};
  for (const [k, q] of Object.entries(questions)) {
    const g = { type: q.type, instructions: typeof q.instructions === "string" ? q.instructions : JSON.stringify(q.instructions) };
    if (q.type === "noul" && q.criteria) {
      const t = text(q.criteria.true).trim();
      const f = text(q.criteria.false).trim();
      if (t || f) g.criteria = { ...(t ? { true_description: t } : {}), ...(f ? { false_description: f } : {}) };
    } else if (q.type === "choice") {
      g.criteria = Object.fromEntries(Object.entries(q.criteria).map(([o, d]) => [o, text(d)]));
    } else if (q.type === "score") {
      g.criteria = q.criteria.map((d, i) => text(d) || `level ${i}`);
    }
    out[k] = g;
  }
  return out;
}

const sleepSync = (ms) => ms > 0 && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createGemini(apiKey, model = process.env.GEMINI_DECISION_MODEL || "gemini-decision-1") {
  const log = [];
  const window = [];
  const recent = () => {
    const now = Date.now();
    while (window.length && now - window[0].t > 61_000) window.shift();
    return window.reduce((a, e) => a + e.tokens, 0);
  };
  const caller = {
    log,
    rateLimited: 0,
    pace() {
      while (recent() > 38_000) sleepSync(1000);
    },
    async call(state, questions, opts) {
      // Off the guard's hot path (rule classification), wait out the per-minute limit and retry a 429.
      const offPath = opts.label !== "guard";
      for (let attempt = 0; ; attempt++) {
        if (offPath) while (recent() > 38_000) await sleep(1000);
        const t0 = performance.now();
        const base = { ts: new Date().toISOString(), label: opts.label, questions: Object.keys(questions).length, model };
        const ctl = new AbortController();
        const timer = opts.timeoutMs ? setTimeout(() => ctl.abort(), opts.timeoutMs) : undefined;
        try {
          const res = await fetch("https://generativelanguage.googleapis.com/v1beta/decisions", {
            method: "POST",
            headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({ model, input: JSON.stringify(state), questions: toGemini(questions) }),
            signal: ctl.signal,
          });
          const body = await res.text();
          if (res.status === 429) {
            caller.rateLimited++;
            if (offPath && attempt < 6) {
              log.push({ ...base, ok: false, rateLimited: true, latencyMs: Math.round(performance.now() - t0), inputTokens: 0, outputTokens: 0, costUsd: 0, error: "HTTP 429" });
              await sleep(20_000);
              continue;
            }
          }
          if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`), { status: res.status });
          const j = JSON.parse(body);
          const tok = j.usage?.total_input_tokens ?? 0;
          window.push({ t: Date.now(), tokens: tok });
          log.push({ ...base, ok: true, latencyMs: Math.round(performance.now() - t0), inputTokens: tok, outputTokens: 0, costUsd: (tok / 1e6) * USD_PER_M.gemini });
          return { model, answers: j.answers, usage: { input_tokens: tok, output_tokens: 0 } };
        } catch (err) {
          log.push({ ...base, ok: false, rateLimited: err?.status === 429, latencyMs: Math.round(performance.now() - t0), inputTokens: 0, outputTokens: 0, costUsd: 0, error: String(err?.message ?? err) });
          throw err;
        } finally {
          clearTimeout(timer);
        }
      }
    },
  };
  return caller;
}

export function makeCaller({ lib, provider, wording }) {
  let inner;
  if (provider === "jev") {
    if (!process.env.TYPESAFE_API_KEY?.trim()) throw new Error("no TYPESAFE_API_KEY");
    inner = lib.createJev({ cache: false, noLogFile: true, timeoutMs: 30_000 });
    inner.pace = () => {};
    inner.rateLimited = 0;
  } else if (provider === "gemini") {
    if (!process.env.GEMINI_API_KEY?.trim()) throw new Error("no GEMINI_API_KEY");
    inner = createGemini(process.env.GEMINI_API_KEY.trim());
  } else throw new Error(`provider ${provider}?`);
  if (wording === "shipped") return inner;
  if (wording !== "plain") throw new Error(`wording ${wording}?`);
  return {
    get log() {
      return inner.log;
    },
    get rateLimited() {
      return inner.rateLimited;
    },
    pace: () => inner.pace(),
    call: (state, questions, opts) => inner.call(state, plainQuestions(questions), opts),
  };
}

const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null);
/** Guard requests only: count, failures, latency, tokens, cost per 1,000 checks. */
export function guardStats(log) {
  const reqs = log.filter((e) => e.label === "guard" && !e.event);
  const ok = reqs.filter((e) => e.ok);
  const lat = ok.map((e) => e.latencyMs).sort((a, b) => a - b);
  const tokens = ok.reduce((a, e) => a + e.inputTokens, 0);
  const cost = ok.reduce((a, e) => a + e.costUsd, 0);
  return { requests: reqs.length, ok: ok.length, failed: reqs.length - ok.length, rate_limited: reqs.filter((e) => e.rateLimited).length, p50_ms: pct(lat, 0.5), p95_ms: pct(lat, 0.95), max_ms: lat.at(-1) ?? null, avg_tokens: ok.length ? Math.round(tokens / ok.length) : 0, usd_per_1000_checks: ok.length ? Number(((cost / ok.length) * 1000).toFixed(5)) : 0 };
}
