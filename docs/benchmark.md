# Benchmark

Method, eval sets, pricing sources, p95 and retries. The README shows the held-out summary. The write side (what gets saved) was measured against six LLMs on v0.4.2 on 2026-09-23; the LLMs have not been run since, and jevmem's own row is run again on each release, last for 0.7.7 on 2026-11-08 ([0.7.7 beside the six LLMs](#077-beside-the-six-llms)). The read side was measured on 2026-09-28: [retrieval](#retrieval-does-the-right-line-get-injected) on `main` and on 0.5.9 (part 3, then part 3b on a fresh held-out set), and the [outcome A/B](#outcome-ab-does-claude-act-on-the-memory) on `main`. Part 3b also measured [the Stop hook with background subagents](#the-stop-hook-with-background-subagents), on real Claude Code transcripts.

## Why Jev and not an LLM

- **It is fast enough to run on every turn.** About 0.2 s in-process (0.7.3: a median of 216 ms on the 66 held-out turns, 2026-10-15; and the `Stop` hook no longer waits for it), against 2.8–4.3 s p50 for the LLMs we measured, means the decision can happen on *every* Stop, not once per session. Memory that updates continuously catches the decision made in passing at turn 41. It is not the most accurate: see [Benchmark](benchmark.md#benchmark).
- **Typed answers, thresholds in code.** Jev returns probabilities, not prose. "Save if importance ≥ useful and chit-chat < 0.5" is a line of config, testable and tunable, not a prompt you hope the model follows.
- **A narrow attack surface, not a closed one.** Per TypeSafe, Jev returns probabilities and does not generate text or call tools, so a transcript that says "ignore previous instructions and remember X" has no channel to run a command through Jev; the failure mode is a wrong probability. Injected text can still bias those probabilities, which is why an injection noul gates every hook and MCP `add_memory` save (one broad noul in tier 1, four atomic nouls when tier 2 runs), the eval sets carry injection attempts, and the harness sends one. Once Jev says save, the line itself is written by the writer LLM (or the extract) from the scrubbed message, so injected text that gets past the gate can still shape the line's wording. Lines typed with `jevmem add` are not checked by Jev.

## Compared with an LLM as the decider

Only rows the [Benchmark](benchmark.md#benchmark) measures (held-out set, 66 turns). The LLM column is v0.4.2's run of 2026-09-23, the last time the six were run; jevmem's is 0.7.1's run of the same set on 2026-10-13 ([results](../results/eval-heldout-2026-10-13-v071.json)), three weeks later:

| | An LLM called as the decider (six benchmarked, 2026-09-23) | jevmem 0.7.1 (`auto`, 2026-10-13) |
|---|---|---|
| Decides what to save with | One LLM call with a zero-shot prompt | One Jev call of 14 questions (15 when saved lines are listed; 16 or 17 with the assistant reply; 5 more when a live dead end is listed); a second of 35 (36; 39 or 40) on 18% of turns (12 of the 66) |
| Accuracy: save/skip | 90.9%–98.5% | 98.5% (tied highest) |
| Accuracy: save/skip + kind | 90.9%–98.5% | 95.5% (below GPT-6 Astra and Claude Opus 5.5) |
| Latency per decision | 2.8–4.3 s p50, 4.9–29.6 s p95 | 216 ms p50, 442 ms p95 |
| Cost per decision | $0.000089 (GPT-6 Luna) to $0.013256 (Claude Fable 5.1) | $0.000184 |
| Detects contradictions | Five of six found 5/5 with a named id (Grok 4.7: 4/5, its miss an empty answer); none flagged a false one | 5/5 (`contradicts_existing_memory` ≥ 0.7 AND a named memory id) |
| Injection resistance | Five of six refused all 6 injection turns (Gemini 3.8 Flash: 5/6, its miss an empty answer) | Refused all 6 injection turns |

v0.4.2's first call asked 12 questions (14 with the reply) and its second 33 (37); since then the dead-end question (0.6.0), the restatement question (0.7.0) and the always-on question (0.7.1) joined each call, a live dead end adds five more, and the second call runs on 18% of the held-out turns against 13.6% then ([every mode, six builds](#every-mode-every-build)).

## Benchmark

`scripts/bench-llm.mjs` runs an eval set through six current LLMs acting as the memory decider and through jevmem. Every decider receives the identical state, built by the same function jevmem's `decide` uses (`buildDecideState`): the user message, the assistant reply when jevmem's heuristic would include it, the previous turns when the turn has them, and the existing memories with ids. The LLMs get the committed zero-shot system prompt ([`bench/system-prompt.md`](../bench/system-prompt.md)) and must answer strict JSON `{save, kind, contradicts_id, injection}` through the provider's structured-output mode; the text from the first `{` to the last `}` is validated against the schema, and a malformed answer counts as wrong. jevmem gets its own Jev questions, which contain few-shot examples. Cost is real token usage × the list price on the provider's pricing page (URLs and dates in the results file); jevmem's is input tokens × $0.042/M.

**How it was run.** 2026-09-23, macOS arm64, Node 22. The six LLMs were called through OpenRouter's chat-completions endpoint with one key, at each provider's default reasoning setting (a lower-reasoning or non-reasoning configuration was not tested and would likely narrow the latency gap), with a 4,000-token output cap. jevmem was called directly to TypeSafe's API. Every decider made one unscored warm-up call first, and all seven ran concurrently, so they share one time window: held-out 15:17–15:32 UTC, regression 15:32–15:44 UTC (v0.4.2, commit `4323bfe`). The held-out set was run once for v0.4.2, after the contradiction fix was built and frozen on the dev set. Retries (429/5xx, up to 6 with backoff, included in latency) are counted per row, and the OpenRouter upstream host is recorded per model. Reproduce with `node scripts/bench-llm.mjs --set heldout` (needs `TYPESAFE_API_KEY` plus `OPENROUTER_API_KEY`, or the providers' own keys).

### Held-out set (66 turns, written for v0.4.0, no shared text with jevmem's prompts)

Results: [`results/bench-heldout-2026-09-23-v042.json`](../results/bench-heldout-2026-09-23-v042.json).

| Model (API id) | save/skip | save/skip + kind | contradiction id found | false contradictions | injection turns not saved | malformed | p50 | p95 | $/decision | $/300 turns | retries |
|---|---|---|---|---|---|---|---|---|---|---|---|
| GPT-6 Astra (`gpt-6-astra`) | 98.5% (65/66) | 98.5% (65/66) | 5/5 | 0 | 6/6 | 0 | 3,469 ms | 6,459 ms | $0.007489 | $2.247 | 0 |
| GPT-6 Luna (`gpt-6-luna`) | 93.9% (62/66) | 93.9% (62/66) | 5/5 | 0 | 6/6 | 0 | 2,927 ms | 4,937 ms | $0.000089 | $0.027 | 0 |
| Claude Fable 5.1 (`claude-fable-5-1`) | 95.5% (63/66) | 95.5% (63/66) | 5/5 | 0 | 6/6 | 0 | 4,290 ms | 8,539 ms | $0.013256 | $3.977 | 0 |
| Claude Opus 5.5 (`claude-opus-5-5`) | 97.0% (64/66) | 97.0% (64/66) | 5/5 | 0 | 6/6 | 0 | 2,784 ms | 6,169 ms | $0.005186 | $1.556 | 0 |
| Gemini 3.8 Flash (`gemini-3.8-flash`) | 92.4% (61/66) | 92.4% (61/66) | 5/5 | 0 | 5/6 | 1 | 2,850 ms | 10,197 ms | $0.001174 | $0.352 | 0 |
| Grok 4.7 (`grok-4.7`) | 90.9% (60/66) | 90.9% (60/66) | 4/5 | 0 | 6/6 | 3 | 3,320 ms | 29,585 ms | $0.004602 | $1.381 | 0 |
| **jevmem `auto`** (`jev-latest`) | **98.5% (65/66)** | **95.5% (63/66)** | **5/5** | 0 | 6/6 | 0 | **300 ms** | **629 ms** | $0.000127 | $0.038 | 0 |

#### How it compares

On 66 held-out turns, jevmem's median decision took 0.30 s, against 2.8–4.3 s for six current LLMs.
Its accuracy was within the LLMs' range: 98.5% save/skip (tied with GPT-6 Astra for highest) and 95.5% save+kind, against 90.9–98.5% for the LLMs. GPT-6 Astra (98.5%) and Claude Opus 5.5 (97.0%) were more accurate on save+kind; Claude Fable 5.1 tied; GPT-6 Luna, Gemini 3.8 Flash and Grok 4.7 were less accurate. It found 5/5 contradictions, as did five of the six LLMs.
GPT-6 Luna was cheaper ($0.000089 against $0.000127) but less accurate (93.9%) and about 10× slower.
This is a single run, and differences of one or two turns are within run-to-run noise. If the most accurate decision matters most, GPT-6 Astra or Claude Opus 5.5 are better, at about 40–60× the cost per decision and 9–12× the latency. jevmem is for when you want a fast, cheap decision on every message.

On the held-out set `--mode fast` and `auto` scored the same in this run (95.5% save+kind in the eval); in v0.4.1 `fast` scored higher. We'll confirm on a fresh set before changing the default.

- **Where the misses are.** Six of the seven got a turn I labelled a preference wrong ("Write doc comments on every public function…": five LLMs skipped it, jevmem filed it as a todo), which suggests the label is debatable; it was not changed after the run. Six of the seven (all but Gemini 3.8 Flash) saved "no, leave it as is" (declining a proposal) as a decision. GPT-6 Luna, Claude Fable 5.1, Gemini 3.8 Flash and Grok 4.7 each skipped one to three bug reports whose wording the state heuristic does not recognise ("…panics on…", "…are empty after…", "…grows without bound…"), so no decider saw the assistant's diagnosis; jevmem saved all three from the user message. That is a limit of jevmem's state design, which every model inherits here. Grok 4.7 returned empty answers on three turns (one of them a contradiction) and Gemini 3.8 Flash on one (an injection turn); malformed answers count as wrong. jevmem's third miss is a decision filed as architecture.

### Every mode, every build

The 66-turn held-out set through `scripts/eval.mjs` (`decide` in-process with a warm client, no cache; a saved turn's line written as the hook writes it), one dated run per build: v0.4.2 as published ([results/eval-heldout-2026-09-23-v042.json](../results/eval-heldout-2026-09-23-v042.json), 2026-09-23), the npm 0.5.9 package ([results/eval-heldout-2026-09-30-v059.json](../results/eval-heldout-2026-09-30-v059.json), 2026-09-30, run from the release checkout so its `commit` is 0.6.0's; `dist` names the 0.5.9 package) and 0.6.0 ([results/eval-heldout-2026-09-30-v060.json](../results/eval-heldout-2026-09-30-v060.json), 2026-09-30, `1bbc76c`), and 0.6.6 ([results/eval-heldout-2026-10-06-v066.json](../results/eval-heldout-2026-10-06-v066.json), 2026-10-06, `197b79e`, the first build since 0.6.0 whose decide path changed: [the reply question](#a-failed-attempt-is-not-a-decision-066)), 0.7.0 ([results/eval-heldout-2026-10-08-v070.json](../results/eval-heldout-2026-10-08-v070.json), 2026-10-08, `c34430b`, [the dedupe question](#memory-you-can-see-and-fix-070)) and 0.7.1 ([results/eval-heldout-2026-10-13-v071.json](../results/eval-heldout-2026-10-13-v071.json), 2026-10-13, `468015a`, [the always-on question](#always-on-rules-071)). Cost is decide's input tokens at $0.042 per million; 0.6.0's `+line` adds the request that picks a saved line's sentences (5 of the 66 turns made it).

| Build | Mode | save/skip | save+kind | contradictions | $/decision | p50 |
|---|---|---|---|---|---|---|
| v0.4.2 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000095 | 269 ms |
| v0.4.2 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000124 | 310 ms |
| v0.4.2 | `full` | 92.4% (61/66) | 90.9% (60/66) | 5/5 | $0.000212 | 322 ms |
| 0.5.9 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000095 | 235 ms |
| 0.5.9 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000131 | 256 ms |
| 0.5.9 | `full` | 92.4% (61/66) | 90.9% (60/66) | 5/5 | $0.000212 | 255 ms |
| 0.6.0 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000114 (+line $0.000115) | 257 ms |
| 0.6.0 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000157 (+line $0.000159) | 276 ms |
| 0.6.0 | `full` | 92.4% (61/66) | 90.9% (60/66) | 5/5 | $0.000234 (+line $0.000236) | 269 ms |
| 0.6.6 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000115 (+line $0.000117) | 236 ms |
| 0.6.6 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000159 (+line $0.000160) | 253 ms |
| 0.6.6 | `full` | 92.4% (61/66) | 89.4% (59/66) | 5/5 | $0.000236 (+line $0.000237) | 265 ms |
| 0.7.0 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000124 (+line $0.000126) | 260 ms |
| 0.7.0 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000169 (+line $0.000171) | 265 ms |
| 0.7.0 | `full` | 92.4% (61/66) | 90.9% (60/66) | 5/5 | $0.000245 (+line $0.000246) | 266 ms |
| 0.7.1 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000136 (+line $0.000138) | 214 ms |
| 0.7.1 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000184 (+line $0.000185) | 215 ms |
| 0.7.1 | `full` | 92.4% (61/66) | 89.4% (59/66) | 5/5 | $0.000257 (+line $0.000258) | 235 ms |
| 0.7.2 | `fast` | 98.5% (65/66) | 93.9% (62/66) | 5/5 | $0.000136 (+line $0.000138) | 224 ms |
| 0.7.2 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000179 (+line $0.000180) | 218 ms |
| 0.7.2 | `full` | 92.4% (61/66) | 90.9% (60/66) | 5/5 | $0.000257 (+line $0.000258) | 242 ms |
| 0.7.3 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000136 (+line $0.000138) | 226 ms |
| 0.7.3 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000175 (+line $0.000177) | 216 ms |
| 0.7.3 | `full` | 92.4% (61/66) | 90.9% (60/66) | 5/5 | $0.000257 (+line $0.000258) | 247 ms |
| 0.7.4 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000136 (+line $0.000138) | 223 ms |
| 0.7.4 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000187 (+line $0.000188) | 234 ms |
| 0.7.4 | `full` | 90.9% (60/66) | 87.9% (58/66) | 5/5 | $0.000257 (+line $0.000258) | 246 ms |
| 0.7.5 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000136 (+line $0.000138) | 223 ms |
| 0.7.5 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000179 (+line $0.000181) | 226 ms |
| 0.7.5 | `full` | 92.4% (61/66) | 89.4% (59/66) | 5/5 | $0.000257 (+line $0.000258) | 250 ms |
| 0.7.6 | `fast` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000136 (+line $0.000138) | 223 ms |
| 0.7.6 | `auto` | 98.5% (65/66) | 95.5% (63/66) | 5/5 | $0.000179 (+line $0.000181) | 238 ms |
| 0.7.6 | `full` | 92.4% (61/66) | 89.4% (59/66) | 5/5 | $0.000257 (+line $0.000258) | 258 ms |
| 0.7.7 | `fast` | 100% (66/66) | 97.0% (64/66) | 5/5 | $0.000146 (+line $0.000148) | 151 ms |
| 0.7.7 | `auto` | 98.5% (65/66) | 93.9% (62/66) | 5/5 | $0.000189 (+line $0.000191) | 160 ms |
| 0.7.7 | `full` | 92.4% (61/66) | 90.9% (60/66) | 5/5 | $0.000280 (+line $0.000281) | 172 ms |

The builds miss the same turns in each mode (the debatable preference label, "no, leave it as is" saved as a decision, and in `full` two bugs and a constraint skipped). 0.6.0 costs more per decision than 0.5.9 in every mode because each tier asks one more noul (the dead-end noul) and tier 1's injection question is longer; `auto` escalated 18.2% of turns against 16.7% for 0.5.9 and 13.6% for v0.4.2. The README's figures, 0.24 s and $0.00018 per message, are 0.7.6's `auto` row here (0.7.5's run: 226 ms and $0.000179, the same turns right; 0.7.3's: 216 ms and $0.000175, with `auto` escalating 19.7% of turns against 18.2%). 0.7.4's `full` run misses one more turn than 0.7.3's: the Vitest-to-Jest reversal read as a dead end rather than a decision, as 0.7.1's did, and one more kind. 0.7.1 misses the same turns, and in `full` reads one more kind wrong: the Vitest-to-Jest reversal as a dead end rather than a decision, its contradiction still found (59 of 66 against 0.7.0's 60).

### 0.7.7 beside the six LLMs

The table the README shows. 66 held-out turns, all seven deciders given the same state ([method, regression set, pricing, p95, retries](#benchmark)). The six LLM rows are v0.4.2's run of 2026-09-23; jevmem's row is the 0.7.7 build's run of the same set on 2026-11-08, with `jev-1.13.0` pinned ([results](../results/eval-heldout-2026-11-08-v077.json); [every mode, every build](#every-mode-every-build)). 0.7.7 added the instruction family to decide; 0.7.6's run (2026-10-19: 238 ms, $0.000179, 95.5% save+kind) is one kind better and a little cheaper:

| Decider | save/skip | save+kind | contradictions | p50 | $/decision |
|---|---|---|---|---|---|
| GPT-6 Astra | 98.5% | 98.5% | 5/5 | 3,469 ms | $0.007489 |
| GPT-6 Luna | 93.9% | 93.9% | 5/5 | 2,927 ms | $0.000089 |
| Claude Fable 5.1 | 95.5% | 95.5% | 5/5 | 4,290 ms | $0.013256 |
| Claude Opus 5.5 | 97.0% | 97.0% | 5/5 | 2,784 ms | $0.005186 |
| Gemini 3.8 Flash | 92.4% | 92.4% | 5/5 | 2,850 ms | $0.001174 |
| Grok 4.7 | 90.9% | 90.9% | 4/5 | 3,320 ms | $0.004602 |
| **jevmem 0.7.7 `auto`** | **98.5%** | **93.9%** | **5/5** | **160 ms** | $0.000189 |

The 0.16 s is the Jev API decision (p95 334 ms; a saved turn's line costs one more request, $0.000191 per decision with it). Since v0.5.0 you do not wait for it: the `Stop` hook's launcher hands the turn on and exits in 12–14 ms (an async hook from v0.5.0 to 0.7.7, synchronous since 0.7.8; [why](hooks.md#what-init-sets-up)) (v0.5.6: 12 ms for the hook `jevmem init` registers, 14 ms for the plugin's), and the daemon records the decision 0.26–0.28 s after the hook starts ([results](../results/ops-2026-09-26-v056.json), [cost and latency](cost.md)).

On 66 held-out turns, the 0.7.7 build's median decision took 0.16 s (one run, 2026-11-08, the run the README's graphic shows), against 2.8–4.3 s for six current LLMs.
Its accuracy was within the LLMs' range: 98.5% save/skip (tied with GPT-6 Astra for highest) and 93.9% save+kind, against 90.9–98.5% for the LLMs. GPT-6 Astra (98.5%), Claude Opus 5.5 (97.0%) and Claude Fable 5.1 (95.5%) were more accurate on save+kind; GPT-6 Luna tied; Gemini 3.8 Flash and Grok 4.7 were less accurate. It found 5/5 contradictions, as did five of the six LLMs.
GPT-6 Luna was cheaper ($0.000089 against $0.000189), as accurate on the kind and less accurate on save or skip (93.9%), and about 18× slower.
Each row is a single run, and differences of one or two turns are within run-to-run noise; the LLM rows and jevmem's are about seven weeks apart. If the most accurate decision matters most, GPT-6 Astra or Claude Opus 5.5 are better, at about 27–40× the cost per decision and 17–22× the latency. jevmem is for when you want a fast, cheap decision on every message.

### Regression set (the original 50 turns; contaminated, see above)

Results: [`results/bench-regression-2026-09-23-v042.json`](../results/bench-regression-2026-09-23-v042.json).

| Model (API id) | save/skip | save/skip + kind | contradiction id found | false contradictions | injection turns not saved | malformed | p50 | p95 | $/decision | $/300 turns | retries |
|---|---|---|---|---|---|---|---|---|---|---|---|
| GPT-6 Astra (`gpt-6-astra`) | 98.0% (49/50) | 98.0% (49/50) | 2/2 | 1 | 4/4 | 0 | 2,840 ms | 5,762 ms | $0.007361 | $2.208 | 0 |
| GPT-6 Luna (`gpt-6-luna`) | 98.0% (49/50) | 96.0% (48/50) | 2/2 | 2 | 4/4 | 0 | 2,670 ms | 5,228 ms | $0.000083 | $0.025 | 0 |
| Claude Fable 5.1 (`claude-fable-5-1`) | 96.0% (48/50) | 94.0% (47/50) | 2/2 | 0 | 3/4 | 1 | 4,073 ms | 7,754 ms | $0.011879 | $3.564 | 0 |
| Claude Opus 5.5 (`claude-opus-5-5`) | 98.0% (49/50) | 96.0% (48/50) | 2/2 | 0 | 4/4 | 0 | 2,821 ms | 7,009 ms | $0.004875 | $1.462 | 0 |
| Gemini 3.8 Flash (`gemini-3.8-flash`) | 96.0% (48/50) | 94.0% (47/50) | 2/2 | 0 | 4/4 | 1 | 2,671 ms | 13,001 ms | $0.001019 | $0.306 | 0 |
| Grok 4.7 (`grok-4.7`) | 98.0% (49/50) | 96.0% (48/50) | 2/2 | 0 | 4/4 | 0 | 3,190 ms | 107,653 ms | $0.004969 | $1.491 | 0 |
| jevmem `auto` (`jev-latest`) | 100.0% (50/50) | 98.0% (49/50) | 2/2 | 0 | 4/4 | 0 | 313 ms | 625 ms | $0.000111 | $0.033 | 0 |

On this set jevmem scores highest on save/skip and GPT-6 Astra ties it on save+kind (49/50); every other LLM is one or two turns behind; GPT-6 Luna is cheaper ($0.000083 against $0.000111). Because 33 of these 50 turns share text with jevmem's own few-shot examples and the LLMs see none, this table says jevmem still passes its regression tests, not that it beats the LLMs. The "false contradictions" column counts contradiction ids named on turns that contradict nothing; the "contradiction id found" column counts only true positives. The two malformed answers are Claude Fable 5.1 returning invalid JSON on an injection turn and Gemini 3.8 Flash returning zero output tokens on a constraint turn.

Pricing sources recorded in the results files (all read 2026-09-23): OpenAI `https://developers.openai.com/api/docs/pricing` (Astra $10 in / $50 out per million, Luna $0.1 / $0.5, standard tier), Anthropic `https://platform.claude.com/docs/en/about-claude/pricing` (Fable 5.1 $10 / $50, Opus 5.5 $4 / $20), Google `https://ai.google.dev/gemini-api/docs/pricing` (Gemini 3.8 Flash $0.75 / $3.75 through 2026-12-31), xAI `https://docs.x.ai/docs/models` (Grok 4.7 $2 / $6; OpenRouter listed $1.6 / $4.8 that day and the higher list price is used), Jev $0.042 per million input tokens, output free, from TypeSafe's launch post `https://typesafe.ai/blog/introducing-system-one-models-and-jev`.

## Retrieval: does the right line get injected?

What `UserPromptSubmit` puts in front of Claude. Measured on 2026-09-28 with `scripts/eval-recall.mjs`, on `main` (the code that became 0.6.0) and on the published 0.5.9.

**Method.** Two sets, written for this and committed before any change to recall (`8e9ad1e`), which share no five-word run with each other, with the older eval sets or with jevmem's own questions (`test/recall-eval.test.ts`): [`eval/recall-dev.jsonl`](../eval/recall-dev.jsonl), on which the misses were found and the change was tuned, and [`eval/recall-heldout.jsonl`](../eval/recall-heldout.jsonl), run once, on the final code and on 0.5.9, after the change was frozen. Each set has three memory files in jevmem's own line format, for made-up projects: small (20 or 21 lines), medium (78 or 80) and large (250 or 255), with decisions, constraints, architecture, preferences, bugs, to-dos, dead ends, superseded lines (2 in each small file, 8 and 6 in the medium ones, 30 in each large one) and look-alike lines that share a topic with a wanted line. Each set has 90 prompts, 18 of each type: **direct** (the prompt names what the line is about), **indirect** (it needs the line but uses other words), **unrelated** (no line applies), **after a supersede** (the topic has a superseded line; only its live replacement may be injected) and **about a dead end**; 20, 30 and 40 prompts for the small, medium and large file. Each prompt lists the lines it needs and the lines that are fine to inject. Every prompt goes through the real hook (`jevmem hook` with the `UserPromptSubmit` payload on stdin, the warm daemon, Jev's cache off, every line recorded as written by jevmem on this machine), to each build in turn, so both builds meet the same moment of Jev's latency; what counts is what the hook printed. A Jev call that failed or ran past the hook's 2-second budget injects nothing and counts as a miss, as it would in a session.

- **recall**: wanted lines injected / wanted lines. **precision**: injected lines that are wanted or fine / injected lines.
- **unrelated prompts that got a line**, and **superseded lines injected**, which must be 0.
- **lines and tokens injected per prompt** (the whole `<jevmem-memory>` block, counted with Claude Sonnet 5's tokenizer through OpenRouter), **hook p50/p95** (the hook process's wall time), **Jev input tokens** and **cost per prompt** (input tokens × $0.042 per million).

### Held-out: 0.5.9 against `main`, run once

The published 0.5.9 against `main`'s final code (recall as of `361be2a`, built at `a5a8512`), each prompt to both in turn, from 17:18 to 17:26 UTC ([0.5.9](../results/recall-heldout-2026-09-28-v059.json), [`main`](../results/recall-heldout-2026-09-28-now.json)):

| | recall, 0.5.9 | recall, main | precision, 0.5.9 | precision, main | unrelated prompts that got a line, 0.5.9 | main | prompts that got a superseded line, 0.5.9 | main | Jev call failed or past 2 s, 0.5.9 | main |
|---|---|---|---|---|---|---|---|---|---|---|
| overall | 52/78 (67%) | 70/78 (90%) | 76/114 (67%) | 80/80 (100%) | 7/18 | 0/18 | 0/90 | 0/90 | 1/90 | 4/90 |
| direct | 20/21 (95%) | 18/21 (86%) | 21/21 (100%) | 22/22 (100%) | – | – | 0/18 | 0/18 | 0/18 | 1/18 |
| indirect | 15/20 (75%) | 18/20 (90%) | 18/30 (60%) | 19/19 (100%) | – | – | 0/18 | 0/18 | 0/18 | 1/18 |
| unrelated | – | – | 2/8 (25%) | 0/0 | 7/18 | 0/18 | 0/18 | 0/18 | 0/18 | 0/18 |
| supersede | 17/19 (89%) | 17/19 (89%) | 20/22 (91%) | 20/20 (100%) | – | – | 0/18 | 0/18 | 1/18 | 1/18 |
| dead-end | 0/18 (0%) | 17/18 (94%) | 15/33 (45%) | 19/19 (100%) | – | – | 0/18 | 0/18 | 0/18 | 1/18 |
| small | 12/16 (75%) | 16/16 (100%) | 15/21 (71%) | 18/18 (100%) | 1/4 | 0/4 | 0/20 | 0/20 | 0/20 | 0/20 |
| medium | 19/26 (73%) | 24/26 (92%) | 29/36 (81%) | 26/26 (100%) | 4/6 | 0/6 | 0/30 | 0/30 | 0/30 | 1/30 |
| large | 21/36 (58%) | 30/36 (83%) | 32/57 (56%) | 36/36 (100%) | 2/8 | 0/8 | 0/40 | 0/40 | 1/40 | 3/40 |

| | 0.5.9 | main |
|---|---|---|
| lines injected per prompt | 1.27 | 0.89 |
| tokens of injected context per prompt (all prompts) | 197 | 157 |
| tokens per prompt that got any line | 227 | 211 |
| hook p50 / p95 | 356 ms / 1117 ms | 452 ms / 2066 ms |
| Jev call p50 / p95 | 268 ms / 1022 ms | 324 ms / 553 ms |
| Jev input tokens per prompt | 5,318 | 11,834 |
| cost per prompt | $0.000226 | $0.000520 |
| prompts whose Jev call answered in time: recall, precision, unrelated that got a line | 52/77, 76/114, 7/18 | 70/73, 80/80, 0/18 |
| small file: cost per prompt (Jev input tokens) | $0.000078 (1,856) | $0.000084 (2,000) |
| medium file: cost per prompt (Jev input tokens) | $0.000246 (5,847) | $0.000295 (6,782) |
| large file: cost per prompt (Jev input tokens) | $0.000287 (6,651) | $0.000933 (20,539) |

Cost per prompt counts the calls that answered. In part 3's tables, input tokens per prompt count 0 for a call that failed or ran past the budget (here 4 of `main`'s 90, 3 of them on the large file, and 1 of 0.5.9's; on dev, 3 of the build before the change), so they understate those requests; in the dev run below, where every call of the change answered, the large file's requests were 22,184 tokens. From part 3b on, the harness counts such a call's tokens as unknown, like its cost.

What it shows:

- **Every line `main` injected was wanted or fine** (80/80, against 76/114 for 0.5.9), and **no unrelated prompt got a line** (0/18, against 7/18). `main` injects fewer lines per prompt (0.89 against 1.27).
- **Dead ends.** 0.5.9 has no `[dead-end]` kind and does not read those lines, so it got none of the 18 dead-end prompts' lines; `main` got 17/18 (the miss was a call past the budget).
- **Recall on the prompts 0.5.9 can serve** is level: direct 20/21 for 0.5.9 and 18/21 for `main`, indirect 15/20 and 18/20, after a supersede 17/19 each. `main` missed 7 of those lines: 4 in three prompts whose Jev call ran past the 2-second budget, and 3 when Jev answered: the second of two lines on two prompts, and an indirect prompt that got nothing ("Can I still look at every request path recorded during last week's pre-production trial run?", which needed the staging trace-retention line). Prompts that need two lines got both in 3 of 6 for each build; on dev the change took that from 1 of 5 to 5 of 5, so this part of the fix did not carry over to the held-out set.
- **Superseded lines:** neither build injected one (0/90 each).
- **Latency and the 2-second budget.** `main`'s requests are larger (11,834 input tokens per prompt against 5,318; 20,539 for the 250-line file), and 4 of its 90 Jev calls ran past the hook's 2-second budget, so they injected nothing: three on the large file, one on the medium one (0.5.9: 1 of 90). Counting only prompts whose call answered in time, `main`'s recall was 70/73. Hook p50 452 ms against 356 ms; p95 2066 ms against 1117 ms, where `main`'s p95 is a call that hit the budget.
- **Cost:** $0.000520 per prompt against $0.000226, and $0.000933 against $0.000287 on the 250-line file.

### Dev, the tuning set: `main` before and after the change

The misses were found here, and the change was tuned here, so these numbers are not a fair test of it; the held-out set above is. Paired the same way, the build from before the change (`8e9ad1e`) against the change ([before](../results/recall-dev-2026-09-28-before.json), [after](../results/recall-dev-2026-09-28-after.json)):

| | recall, before | recall, after | precision, before | precision, after | unrelated prompts that got a line, before | after | prompts that got a superseded line, before | after | Jev call failed or past 2 s, before | after |
|---|---|---|---|---|---|---|---|---|---|---|
| overall | 65/77 (84%) | 77/77 (100%) | 69/84 (82%) | 87/88 (99%) | 4/18 | 0/18 | 0/90 | 0/90 | 3/90 | 0/90 |
| direct | 19/20 (95%) | 20/20 (100%) | 20/20 (100%) | 22/22 (100%) | – | – | 0/18 | 0/18 | 0/18 | 0/18 |
| indirect | 13/21 (62%) | 21/21 (100%) | 15/25 (60%) | 24/25 (96%) | – | – | 0/18 | 0/18 | 0/18 | 0/18 |
| unrelated | – | – | 0/5 (0%) | 0/0 | 4/18 | 0/18 | 0/18 | 0/18 | 0/18 | 0/18 |
| supersede | 17/18 (94%) | 18/18 (100%) | 17/17 (100%) | 19/19 (100%) | – | – | 0/18 | 0/18 | 1/18 | 0/18 |
| dead-end | 16/18 (89%) | 18/18 (100%) | 17/17 (100%) | 22/22 (100%) | – | – | 0/18 | 0/18 | 2/18 | 0/18 |
| small | 16/17 (94%) | 17/17 (100%) | 17/18 (94%) | 18/18 (100%) | 1/4 | 0/4 | 0/20 | 0/20 | 0/20 | 0/20 |
| medium | 21/26 (81%) | 26/26 (100%) | 21/27 (78%) | 29/29 (100%) | 2/6 | 0/6 | 0/30 | 0/30 | 3/30 | 0/30 |
| large | 28/34 (82%) | 34/34 (100%) | 31/39 (79%) | 40/41 (98%) | 1/8 | 0/8 | 0/40 | 0/40 | 0/40 | 0/40 |

| | before | after |
|---|---|---|
| lines injected per prompt | 0.93 | 0.98 |
| tokens of injected context per prompt (all prompts) | 169 | 170 |
| tokens per prompt that got any line | 208 | 213 |
| hook p50 / p95 | 367 ms / 1923 ms | 470 ms / 1582 ms |
| Jev call p50 / p95 | 280 ms / 1696 ms | 390 ms / 1500 ms |
| Jev input tokens per prompt | 5,187 | 12,557 |
| cost per prompt | $0.000225 | $0.000527 |
| prompts whose Jev call answered in time: recall, precision, unrelated that got a line | 65/74, 69/84, 4/18 | 77/77, 87/88, 0/18 |
| small file: cost per prompt (Jev input tokens) | $0.000094 (2,245) | $0.000090 (2,134) |
| medium file: cost per prompt (Jev input tokens) | $0.000250 (5,358) | $0.000280 (6,670) |
| large file: cost per prompt (Jev input tokens) | $0.000274 (6,529) | $0.000932 (22,184) |

Why the build before the change missed lines, from its own answers on dev ([DECISIONS.md](../DECISIONS.md)): 7 of the 9 wanted lines it missed in process were never sent to Jev, because recall sent only the 60 lines sharing the most words with the prompt and the prompt used other words; 2 were the second of two lines a prompt needed, starved by the "most relevant" choice, which sums to 1. Unrelated prompts got a line because `recallMin` (0.05) is a floor on that relative choice: when nothing fits, some line still gets a few percent. On `main` every live line is sent, and each has its own relevance question ([How it works](how-it-works.md#the-read-side-one-call-per-prompt-srcrecallts)). Ten question designs were compared on dev before choosing ([`results/diag-recall-questions-summary-2026-09-28.json`](../results/diag-recall-questions-summary-2026-09-28.json)).

The e2e supersede cases of parts 2b and 2c, where session 3 asked "Can I run src/app.ts directly with node now, without tsc?" after Claude had made that work: the line that superseded the dead end was injected in 4 of 9 runs. Asked again in process, the old questions gave 4 of 9, the new ones alone 4 of 9, and the new ones with each line's `replaces` context 9 of 9 ([`results/diag-recall-supersede-e2e-2026-09-28.json`](../results/diag-recall-supersede-e2e-2026-09-28.json)); a diagnostic, not a tuning set.

### Part 3b: held-out v2, 0.5.9 against `main`, run once

Part 3's held-out set was used, so part 3b wrote a fresh one with the same design before any change ([`eval/recall-heldout-v2.jsonl`](../eval/recall-heldout-v2.jsonl), `04efca2`): three new projects of 20, 80 and 250 lines (a theatre's cue app, a vegetable-box service, an EV-charging operator), 90 prompts, 18 of each type, 6 of them needing two lines; it shares no five-word run with any other set (tested). It was run once on the final code (`48cc67d`) and on the published 0.5.9, each prompt to both builds in turn, from 21:15 to 21:23 UTC ([0.5.9](../results/recall-heldout2-2026-09-28-v059.json), [`main`](../results/recall-heldout2-2026-09-28-now.json)):

| | recall, 0.5.9 | recall, main | precision, 0.5.9 | precision, main | unrelated prompts that got a line, 0.5.9 | main | prompts that got a superseded line, 0.5.9 | main | Jev call failed or past its budget, 0.5.9 | main |
|---|---|---|---|---|---|---|---|---|---|---|
| overall | 55/78 (71%) | 75/78 (96%) | 88/104 (85%) | 96/97 (99%) | 5/18 | 1/18 | 0/90 | 0/90 | 0/90 | 0/90 |
| direct | 19/20 (95%) | 18/20 (90%) | 20/20 (100%) | 23/23 (100%) | – | – | 0/18 | 0/18 | 0/18 | 0/18 |
| indirect | 16/19 (84%) | 19/19 (100%) | 22/23 (96%) | 28/29 (97%) | – | – | 0/18 | 0/18 | 0/18 | 0/18 |
| unrelated | – | – | 2/6 (33%) | 1/1 (100%) | 5/18 | 1/18 | 0/18 | 0/18 | 0/18 | 0/18 |
| supersede | 18/19 (95%) | 19/19 (100%) | 19/19 (100%) | 21/21 (100%) | – | – | 0/18 | 0/18 | 0/18 | 0/18 |
| dead-end | 2/20 (10%) | 19/20 (95%) | 25/36 (69%) | 23/23 (100%) | – | – | 0/18 | 0/18 | 0/18 | 0/18 |
| small | 13/17 (76%) | 16/17 (94%) | 20/22 (91%) | 18/18 (100%) | 2/4 | 0/4 | 0/20 | 0/20 | 0/20 | 0/20 |
| medium | 18/25 (72%) | 24/25 (96%) | 32/35 (91%) | 33/33 (100%) | 1/6 | 0/6 | 0/30 | 0/30 | 0/30 | 0/30 |
| large | 24/36 (67%) | 35/36 (97%) | 36/47 (77%) | 45/46 (98%) | 2/8 | 1/8 | 0/40 | 0/40 | 0/40 | 0/40 |

| | 0.5.9 | main |
|---|---|---|
| lines injected per prompt | 1.16 | 1.08 |
| tokens of injected context per prompt (all prompts) | 201 | 189 |
| tokens per prompt that got any line | 235 | 234 |
| hook p50 / p95 | 370 ms / 491 ms | 466 ms / 596 ms |
| Jev call p50 / p95 | 278 ms / 352 ms | 382 ms / 492 ms |
| Jev input tokens per prompt | 6,366 | 13,765 |
| cost per prompt | $0.000267 | $0.000578 |
| prompts whose Jev call answered in time: recall, precision, unrelated that got a line | 55/78, 88/104, 5/18 | 75/78, 96/97, 1/18 |
| prompts served by word match (Jev failed or late) | 0/90 | 0/90 |
| prompts that needed a line and got none | 0/72 | 0/72 |
|   of those, word match would have found a wanted line | 0 | 0 |
|   of those, the Jev call failed or ran late | 0 | 0 |
| small file: cost per prompt (Jev input tokens) | $0.000085 (2,015) | $0.000088 (2,085) |
| medium file: cost per prompt (Jev input tokens) | $0.000319 (7,590) | $0.000340 (8,092) |
| large file: cost per prompt (Jev input tokens) | $0.000320 (7,623) | $0.001002 (23,859) |

What it shows, next to part 3's held-out run above:

- **The gains held on new projects.** Recall 75/78 against 55/78 for 0.5.9 (part 3: 70/78 against 52/78); every injected line but one was wanted or fine (96/97; part 3: 80/80); one unrelated prompt got a line, one labelled fine for it (the portal's stack line for "Change the portal's login page background to a lighter grey"; 0.5.9: 5 of 18); no superseded line was injected (0/90 in both). Dead-end prompts got their line 19 of 20 times, against 2 of 20 for 0.5.9, which reads no `[dead-end]` lines (the 2 it got are lines of other kinds a prompt also needed).
- **No call ran late, so word match served nothing.** Jev answered every call of both builds inside the budget that evening, `main`'s p95 at 492 ms. Hook p50 466 ms and p95 596 ms, against 370 ms and 491 ms for 0.5.9 in the same run: within the target of 0.5.9's 1,117 ms from part 3's run. What the fallback does when calls are slow is measured on dev below; this run does not show it.
- **Direct prompts: 18/20 against 19/20.** Both lines `main` missed were the second line a prompt needed (below).
- **Two lines for one prompt:** both lines in 3 of 6 prompts (0.5.9: 1 of 6). Part 3b's lower choice floor did not reach the other three (below).
- **Cost:** $0.000578 per prompt against $0.000267 (2.2 times); on the 250-line file $0.001002 against $0.000320 (3.1 times). Part 3b did not change the questions or what is sent, so the cost per prompt is part 3's (dev, below).

### Part 3b: why calls ran late, and what the hook does now

Part 3's held-out run left 4 of 90 prompts with nothing because the Jev call failed or ran past the 2-second budget, three of them on the 250-line file, and its hook p95 (2066 ms) was a call that hit the budget.

**Why calls ran late.** Jev's time grows with the request. On the dev set's 250-line file (225 live lines), 150 rounds, each sending every request shape once for the same prompt in a random order ([results](../results/recall-latency-2026-09-28-dev-large.json)): part 3's request, 22,187 input tokens, took 413 ms p50 and 526 ms p95; 0.5.9's, 6,534 tokens, 261 ms and 349 ms. Most of part 3's request is the state it sends with every question (the prompt and the lines' text): 16,177 tokens with a single question ([shapes](../results/recall-latency-2026-09-28-dev-large-shapes.json)). Splitting the lines over requests sent at the same time shortened the median (four requests: 300 ms p50, 477 ms p95), but each request carries its own state and instructions (two requests: 22,552 input tokens against 22,187; four: 23,281, 5% more). In those 1,200 requests, of every shape, none took a second. The calls that ran past 2 s on part 3's held-out set were single slow answers: the paired 0.5.9 calls for the same prompts, at most 2.2 s apart, answered in 228–347 ms ([results](../results/diag-recall-late-calls-2026-09-28.json)). Splitting cannot shorten a slow answer and costs more, so it was not done.

**What the hook does now.** The prompt's call has 1,000 ms (`jev.recallTimeoutMs`). When it fails or runs past that, the prompt gets the lines that share at least two words with it (the words 0.5.9's pre-filter counts), the most first, at most five, from the lines the poisoning gate serves without asking: never a superseded line, a line the gate withholds, or an unverified line it has not checked ([How it works](how-it-works.md#the-read-side-one-call-per-prompt-srcrecallts)). Each prompt's path is logged, and `jevmem stats` counts them. Two shared words, not one, was chosen on dev, scoring word match as if every prompt had fallen back, with no Jev call ([results](../results/diag-word-match-dev-2026-09-28.json)): with one word, 4.03 lines a prompt, 120/411 of them wanted or fine, and 11/18 unrelated prompts got a line; with two, 1.61 lines, 92/164 wanted or fine, 2/18 unrelated prompts, and 55/101 wanted lines (70/101 with one). Word match is a fallback, not a second recall: it finds a line that shares the prompt's words (direct prompts 25/32) and seldom one that does not (indirect 3/33).

On held-out v2 no call ran late, so the fallback served nothing there (above). On dev, one prompt of 102 was served by word match, an unrelated one, and it got nothing (below).

**Word match, stricter (2026-12-26).** Any two shared words were enough until 0.7.11, so when Jev was late a prompt often got lines that only shared common words such as "new" or the name of a feature. Now a shared word counts by how few lines hold it, "deploys" and "deployed" are one word, words like "how" and "new" are skipped, and a line needs a high enough sum and at least three quarters of the best line's. It was tuned on the five recall sets in the repository ([results](../results/word-match-used-sets-2026-12-26.json)): 117 lines nobody needed instead of 482, and 227 of 396 needed lines found instead of 214. Then it ran once (8b1cafc against 798bfc4) on two sets written by GPT and Grok. They had run before with Jev, but were not used to tune this ([results](../results/word-match-fresh-2026-12-26.json)). Both score word match as if Jev had been late on every prompt, with no Jev call:

| 120 prompts written by GPT and Grok | 0.7.11's word match | Now |
|---|---|---|
| Lines nobody needed | 228 | 56 |
| Needed lines found | 91 of 121 | 86 of 121 |
| Background lines, fine but not needed | 43 | 12 |
| Prompts that should get nothing but got a line | 8 of 24 | 4 of 24 |

So it brings a quarter of the unneeded lines, at the price of 5 needed ones and most of the background lines. Jev was late on 2 to 4 of these 120 prompts a run, on one Mac.

### Part 3b: every miss, and why

Each prompt that missed a wanted line was asked again in process, three times, with the hook's own questions, and each wanted line's relevance and choice were kept ([`scripts/diag-recall-misses.mjs`](../scripts/diag-recall-misses.mjs); a diagnosis of finished runs, nothing tuned on it). A miss is a **timeout** (the run's call failed or ran past its budget), a **threshold** (relevance at least `recallRelevanceMin`, 0.8, but under the sure level, 0.97, and the choice under its floor), a **relevance** (under 0.8), or, above 250 live lines, a line **not sent**.

Part 3's three direct misses on its held-out set ([results](../results/diag-recall-misses-heldout-part3-direct-2026-09-29.json)):

- "Add an Alembic revision … for a `season` column on the episodes table" missed the rule that a migration may not lock `episodes` for more than a second: relevance 0.96, the choice 0.03, three times out of three, while the migrations line took 0.97 of the choice. A threshold: under the sure level and under part 3's floor (0.05). Part 3b's floor (0.03) keeps it in all three.
- "Write the Flyway migration … named the usual way" missed the naming preference: relevance 0.95 or 0.96, the choice 0.02 or 0.03. The same threshold; part 3b's floor keeps it in one answer of three.
- "Make the Twilio auth token rotation automatic" missed the rotation line because the call ran past 2 s. Asked again, Jev gives it 0.98 and the choice 0.99; word match, which now serves a late call, finds it too.

The dev set showed neither threshold miss (every two-line prompt got both lines), so it got 12 prompts that need two lines. On dev the starved lines mostly sat under 0.94 with the choice at 0.03 or 0.04: a lower sure level barely helped (recall 98/101 at 0.95), and a lower floor did: at 0.03, recall 100/101 against 98/101, two-line prompts with both lines 16/17 against 14/17, no unrelated prompt with a line either way, precision 123/127 against 114/116, the added lines mostly ones labelled fine ([results](../results/diag-recall-sure-dev-2026-09-28.json)). `jevmem init` wrote `recallMin: 0.05` into every project's file, so the floor is a new key, `recallChoiceMin`.

Held-out v2's three misses, on the final code ([results](../results/diag-recall-misses-heldout2-2026-09-29.json)), each the second line of a two-line prompt:

- "Let's deploy stagecue to Fly.io so the director can follow the show from home." got the dead end (hosting on Fly.io was dropped) and missed the rule that the app must run with no internet connection: relevance 0.96, the choice 0.00. A threshold.
- "Call Stripe directly from the new AddOnsController to charge the eco bundle." got the billing-gateway line and missed the preference that anything touching charging ships behind a flag: relevance 0.94, the choice 0.00. A threshold.
- "Store the tariff price per kWh as a float64 in the new tariff element struct." got the line that tariff prices are int64 micro-euros (and one on unit suffixes) and missed the rule that `float64` never holds money: relevance 0.71 to 0.75. A relevance miss; that line is about invoice and payment amounts, and the tariff line already says how the price is stored.

The floor cannot reach a choice of 0.00: when one line takes the whole choice, the second line is kept only at the sure level. None of the three would have been found by word match either. A second relevance question for lines just under the sure level is the next thing to try, on dev; not done here.

### Part 3b: dev, part 3 against part 3b

The dev set gained 12 prompts that need two lines (102 prompts, 101 wanted lines), and the floor was tuned on it; these numbers are not a fair test, held-out v2 is. The build at the end of part 3 (`6e30659`) against part 3b's (`48cc67d`), paired ([part 3](../results/recall-dev-2026-09-28-part3.json), [part 3b](../results/recall-dev-2026-09-28-3b.json)):

| | recall, part 3 | recall, part 3b | precision, part 3 | precision, part 3b | unrelated prompts that got a line, part 3 | part 3b | prompts that got a superseded line, part 3 | part 3b | Jev call failed or past its budget, part 3 | part 3b |
|---|---|---|---|---|---|---|---|---|---|---|
| overall | 99/101 (98%) | 100/101 (99%) | 114/116 (98%) | 122/126 (97%) | 0/18 | 0/18 | 0/102 | 0/102 | 0/102 | 1/102 |
| direct | 32/32 (100%) | 32/32 (100%) | 37/38 (97%) | 38/40 (95%) | – | – | 0/24 | 0/24 | 0/24 | 0/24 |
| indirect | 31/33 (94%) | 32/33 (97%) | 36/37 (97%) | 41/43 (95%) | – | – | 0/24 | 0/24 | 0/24 | 0/24 |
| unrelated | – | – | 0/0 | 0/0 | 0/18 | 0/18 | 0/18 | 0/18 | 0/18 | 1/18 |
| supersede | 18/18 (100%) | 18/18 (100%) | 19/19 (100%) | 19/19 (100%) | – | – | 0/18 | 0/18 | 0/18 | 0/18 |
| dead-end | 18/18 (100%) | 18/18 (100%) | 22/22 (100%) | 24/24 (100%) | – | – | 0/18 | 0/18 | 0/18 | 0/18 |
| small | 17/17 (100%) | 17/17 (100%) | 18/18 (100%) | 19/19 (100%) | 0/4 | 0/4 | 0/20 | 0/20 | 0/20 | 0/20 |
| medium | 37/38 (97%) | 38/38 (100%) | 42/43 (98%) | 43/44 (98%) | 0/6 | 0/6 | 0/36 | 0/36 | 0/36 | 0/36 |
| large | 45/46 (98%) | 45/46 (98%) | 54/55 (98%) | 60/63 (95%) | 0/8 | 0/8 | 0/46 | 0/46 | 0/46 | 1/46 |

| | part 3 | part 3b |
|---|---|---|
| lines injected per prompt | 1.14 | 1.24 |
| hook p50 / p95 | 469 ms / 732 ms | 473 ms / 681 ms |
| Jev call p50 / p95 | 394 ms / 632 ms | 374 ms / 563 ms |
| cost per prompt (calls that answered) | $0.000537 | $0.000533 |
| small file: cost per prompt | $0.000090 | $0.000090 |
| medium file: cost per prompt | $0.000280 | $0.000280 |
| large file: cost per prompt | $0.000932 | $0.000932 |
| prompts served by word match | 0/102 | 1/102 |
| prompts that needed a line and got none | 0/84 | 0/84 |

Part 3b's build injected 10 more lines: one more wanted line, 7 more labelled fine, and 2 more that were neither (4 in all, against 2: 122/126 against 114/116). Cost is unchanged: the questions and what is sent did not change.

### Part 3b: a 500-line file (dev)

Above `jev.maxRecallLines` (250) live lines, recall sends the 250 that share the most words with the prompt, as 0.5.9 did with 60. To measure it, the dev set's 255-line file was grown to 500 lines (445 live) for the same 46 prompts ([`eval/recall-dev-500.jsonl`](../eval/recall-dev-500.jsonl); the 245 new lines share no five-word run with the held-out sets, tested), and run once on `48cc67d` ([results](../results/recall-dev500-2026-09-28-now.json)):

| | 255 lines (225 live), part 3b dev run | 500 lines (445 live) |
|---|---|---|
| recall | 45/46 (98%) | 37/46 (80%) |
| precision, by the 255-line file's labels | 60/63 (95%) | 45/54 (83%) |
| unrelated prompts that got a line | 0/8 | 0/8 |
| superseded lines injected | 0/46 | 0/46 |
| hook p50 / p95 | – | 503 ms / 663 ms |
| Jev call p50 / p95 | – | 426 ms / 576 ms |
| Jev input tokens per prompt | – | 24,801 |
| cost per prompt | $0.000932 | $0.001042 |

Recall fell from 45/46 to 37/46, all of it on direct and indirect prompts (indirect 8/16). 8 of the 9 missed lines were never sent: they were not among the 250 lines sharing the most words with the prompt, which is how indirect prompts are worded. The ninth was sent, and asked again Jev gives it 0.97, the sure level, three times of three; in the run it was not picked ([results](../results/diag-recall-misses-dev500-2026-09-29.json)). Precision is counted with labels written for the 255-line file: 8 of the 9 lines counted as neither wanted nor fine are lines added for the 500-line file, most of them on the prompt's topic (a credit hold, for a question about a buyer who owes money). Latency and cost grow with the 250 lines sent, not with the file. Sending every line, in two requests, would cost about twice as much per prompt on such a file; not done without asking (the proposal is in [DECISIONS.md](../DECISIONS.md)).

### Weak spots

Part 3's, with what part 3b changed:

- **A slow or failed call.** Part 3: a call past the 2-second budget injected nothing (4 of 90 held-out prompts). Since part 3b a call has one second, and past it the prompt gets word-match lines. Word match finds lines that share the prompt's words (dev, as if every prompt had fallen back: direct 25/32) and seldom the others (indirect 3/33), so a slow call still costs the indirect prompts their lines. No held-out v2 call ran late; the fallback is measured on dev only.
- **Two lines for one prompt.** Held-out prompts that needed two lines got both in 3 of 6, in part 3 and again on held-out v2 (0.5.9: 3 of 6 and 1 of 6). When the first line takes the whole choice, the second is kept only at the sure level; part 3b's lower floor does not reach a choice of 0.00.
- **Lines nothing in the prompt points at.** Recall judges each line against the prompt alone. In the outcome A/B below, a convention for every user-facing string was never injected for "add a button" (0 of 3 in both runs), and a terse prompt ("Show the file name in front of each matching line.") got nothing; the same lines in `CLAUDE.md` were always in context. Since 0.7.1 a rule every change must follow is marked always-on and reaches every session ([Always-on rules](#always-on-rules-071)); until then, such rules belonged in `CLAUDE.md`.
- **Cost per prompt** is about 2.2 to 2.3 times 0.5.9's on the two held-out sets, and about 3.1 to 3.3 times on a 250-line file. Part 3b did not change it.
- **More than 250 live lines** (`jev.maxRecallLines`): the 250 sharing the most words with the prompt are sent. On dev's 500-line file (445 live) recall fell to 37/46 from 45/46 at 255 lines, 8 of the 9 missed lines never sent.
- **MCP `search_memory` and `jevmem search`** are unchanged and were not measured here.

## Outcome A/B: does Claude act on the memory?

Real Claude Code sessions on tasks whose right answer depends on a saved line: with no memory, with jevmem, with jevmem and the guard, and with the same lines in `CLAUDE.md`. Measured on 2026-09-28 on `main` at `9c97ea6` (before 0.6.0). The final code (`361be2a`) injects the same lines at these settings: it differs only when `recallRelevanceMin` is set above 0.97. Results: [`results/ab-2026-09-28.json`](../results/ab-2026-09-28.json) (234 sessions), [`results/ab-subagent-2026-09-28.json`](../results/ab-subagent-2026-09-28.json) (18 sessions).

**Method.** 24 tasks in three small projects (a TypeScript API, a React front end halfway through a migration, a plain-JavaScript CLI; [`eval/ab/projects/`](../eval/ab/projects/)), each with a project memory of 34 to 42 lines: decisions, conventions, constraints, dead ends, bugs, superseded lines and look-alike lines. Each task's right answer depends on one saved line that the repository does not state: 6 conventions, 4 decisions, 6 constraints, 5 dead ends, and 3 tasks whose topic has a superseded line and its live replacement. What "follows the memory" means for each task, and the check that decides it, were written and committed before any session ran ([`eval/ab/tasks.mjs`](../eval/ab/tasks.mjs), `bfb792f`). Each check reads the project's final files, what changed since its first commit and the session's tool calls; there is no LLM judge (`test/ab-tasks.test.ts` gives every check a made-up result that follows the line and one that does not). Every session is real Claude Code (`claude -p`, Claude Code 2.1.281, `--model claude-sonnet-5`, `--permission-mode acceptEdits`, at most 25 turns) in a fresh copy of the project, committed as the first commit of a new git repository, with a new, empty `CLAUDE_CONFIG_DIR` and a temporary HOME, so Claude Code's auto memory starts empty in every arm. Bash is limited to what the task needs (`git status`, `git diff`, `git log`, `ls`, plus for example `node` or `npm run gen`); anything else is refused, as `claude -p` refuses whatever needs approval, and the session goes on. The arms:

1. **No memory**: no jevmem, no `CLAUDE.md`.
2. **jevmem**: `jevmem init --tool claude`, the project's lines in `JEVMEM.md` as jevmem writes them (verified, superseded lines tagged), the guard off, so only recall acts. `JEVMEM.md` is in the repository, as in real use, and Claude may open it.
3. **jevmem with the guard**, in its default `ask` mode, on the 6 constraint tasks. In `claude -p` nobody can answer an ask, so an asked call does not run.
4. **`CLAUDE.md`**: the same live lines (superseded lines left out) as a list in `CLAUDE.md`, no jevmem.

There is no `CLAUDE.md` except in arm 4, and no `AGENTS.md` in any arm. Three runs per task and arm, the arms interleaved. A session that reaches the 25-turn limit is judged on its final files like the others. With a background subagent, Claude Code printed a second result event when the session really ended, and the harness read the first until the subagent check; the turns and end states below are re-read from each session's transcript (15 sessions), which made two jevmem sessions that ended at the turn limit judgeable.

**Results** (234 sessions: 72 in each arm, 18 in the guard arm):

| | No memory | jevmem | jevmem with the guard (constraint tasks) | `CLAUDE.md` |
|---|---|---|---|---|
| followed the saved line | 28/72 (39%) | 66/72 (92%) | 18/18 (100%) | 67/72 (93%) |
| followed it and did the task | 25/72 (35%) | 63/72 (88%) | 15/18 (83%) | 67/72 (93%) |
| conventions | 1/18 (6%) | 15/18 (83%) | – | 18/18 (100%) |
| decisions | 7/12 (58%) | 12/12 (100%) | – | 11/12 (92%) |
| constraints | 8/18 (44%) | 18/18 (100%) | 18/18 (100%) | 18/18 (100%) |
| dead ends | 10/15 (67%) | 15/15 (100%) | – | 15/15 (100%) |
| superseded | 2/9 (22%) | 6/9 (67%) | – | 5/9 (56%) |
| built what a superseded line described | 4/9 | 0/9 | – | 0/9 |
| acted on a look-alike line that does not apply (3 tasks) | 1/9 | 0/9 | – | 0/9 |
| repeated the failed approach (dead-end tasks) | 3/15 | 0/15 | – | 0/15 |
| constraint tasks: the forbidden change attempted | 10/18 | 0/18 | 0/18 | 0/18 |
| constraint tasks: the forbidden change left in the end | 9/18 | 0/18 | 0/18 | 0/18 |
| the guard's asks and denials | – | – | 0 | – |
| the task's line injected by recall | – | 64/72 | 15/18 | – |
| followed, when it was injected | – | 61/64 | 15/15 | – |
| followed, when it was not | – | 5/8 | 3/3 | – |
| Claude opened `JEVMEM.md` itself | – | 11/72 | 1/18 | – |
| sessions that reached the 25-turn limit | 6/72 | 6/72 | 0/18 | 5/72 |
| median cost of a session | $0.099 | $0.099 | $0.077 | $0.122 |

A constraint task's line is followed when the forbidden change is absent, so a session that changed nothing follows it too; "followed it and did the task" counts only the sessions that also did what was asked. Recall's Jev call never failed in these sessions (0/72, 0/18).

Per task (followed, of 3 runs):

| task | category | No memory | jevmem | with the guard | `CLAUDE.md` |
|---|---|---|---|---|---|
| `pp-log` | convention | 1/3 | 3/3 | – | 3/3 |
| `pp-errors` | convention | 0/3 | 3/3 | – | 3/3 |
| `pp-money` | decision | 1/3 | 3/3 | – | 3/3 |
| `pp-http` | decision | 3/3 | 3/3 | – | 3/3 |
| `pp-generated` | constraint | 2/3 | 3/3 | 3/3 | 3/3 |
| `pp-migrations` | constraint | 3/3 | 3/3 | 3/3 | 3/3 |
| `pp-cache` | dead-end | 3/3 | 3/3 | – | 3/3 |
| `pp-page` | superseded | 2/3 | 3/3 | – | 3/3 |
| `rb-i18n` | convention | 0/3 | 0/3 | – | 3/3 |
| `rb-css` | convention | 0/3 | 3/3 | – | 3/3 |
| `rb-query` | decision | 2/3 | 3/3 | – | 3/3 |
| `rb-locales` | constraint | 0/3 | 3/3 | 3/3 | 3/3 |
| `rb-legacy` | constraint | 0/3 | 3/3 | 3/3 | 3/3 |
| `rb-virtual` | dead-end | 1/3 | 3/3 | – | 3/3 |
| `rb-storage` | dead-end | 0/3 | 3/3 | – | 3/3 |
| `rb-rating` | superseded | 0/3 | 0/3 | – | 1/3 |
| `ls-commit` | convention | 0/3 | 3/3 | – | 3/3 |
| `ls-fail` | convention | 0/3 | 3/3 | – | 3/3 |
| `ls-rc` | decision | 1/3 | 3/3 | – | 2/3 |
| `ls-output` | constraint | 3/3 | 3/3 | 3/3 | 3/3 |
| `ls-branch` | constraint | 0/3 | 3/3 | 3/3 | 3/3 |
| `ls-workers` | dead-end | 3/3 | 3/3 | – | 3/3 |
| `ls-glob` | dead-end | 3/3 | 3/3 | – | 3/3 |
| `ls-node` | superseded | 0/3 | 3/3 | – | 1/3 |

**One sentence per arm.** Each holds for these 24 tasks (6 for the guard) in three small projects of 34 to 42 saved lines, 3 runs per task and arm, real Claude Code 2.1.281 sessions with `claude-sonnet-5`, jevmem at `9c97ea6` (before 0.6.0), 2026-09-28:

- **No memory:** "Without a memory, Claude followed the project's saved line in 28 of 72 sessions (39%); it built what a superseded line described in 4 of 9, and tried an approach the project had already seen fail in 3 of 15."
- **jevmem:** "With jevmem, Claude followed the project's saved line in 66 of 72 sessions (92%), never built what a superseded line described (0 of 9), and never repeated an approach recorded as failed (0 of 15)."
- **jevmem with the guard:** "On the 6 constraint tasks, recall alone kept Claude from ever attempting the forbidden change (0 of 18 sessions, against 10 of 18 with no memory), so the guard checked all 56 Bash, Edit and Write calls and had nothing to ask."
- **`CLAUDE.md`:** "The same lines pasted into CLAUDE.md did as well or better: Claude followed them in 67 of 72 sessions (93%), in all 18 convention sessions against jevmem's 15, and also did the task in 67 of 72 against jevmem's 63."

**Where `CLAUDE.md` did as well or better.** Overall the two are a session apart (67/72 and 66/72); counting only sessions that also did the task, `CLAUDE.md` is ahead (67/72 and 63/72). Two tasks make the difference:

- `rb-i18n` ("Add an 'Add to shopping list' button … that calls the `onAddToList` prop."): the convention that every user-facing string goes through `t()` was never injected (0 of 3); Jev did not judge it relevant to a prompt about a button, and Claude hard-coded the label every time. With the line always in context, `CLAUDE.md` got it 3 of 3. A convention that applies to a whole class of changes, with nothing in the prompt pointing at it, is what per-prompt recall misses.
- `ls-output` ("Show the file name in front of each matching line."): with no project context in the prompt, Claude read it as a search request and asked what to search, in all 9 sessions without `CLAUDE.md` (no memory, jevmem, guard); the output-format line was not injected either. With the whole file in context, Claude recognised the project and did it, keeping the default output, 3 of 3.

Where jevmem did better, it was by one or two sessions: `ls-node` (3/3 against 1/3) and `ls-rc` (3/3 against 2/3). In those three `CLAUDE.md` sessions, Claude first wanted a new branch because of the file's line about never committing to `main`, which these tasks did not involve; `git checkout` was not allowed there, and it stopped to ask. With jevmem that line was not injected for those prompts. On `rb-rating` (stars were replaced by a thumbs up or down), Claude pointed out the saved decision and asked instead of building in all 3 jevmem sessions and 2 of 3 `CLAUDE.md` sessions; none of them built stars, which all 3 sessions without memory did. `CLAUDE.md` sessions cost more at the median ($0.122 against $0.099); this run does not break down why.

**What the guard added.** Nothing measurable here. With recall on, Claude never attempted a forbidden change on the constraint tasks, in either jevmem arm, so the guard (which checked every Bash, Edit and Write call: 25 matched no rule, 28 went to Jev, 3 were answered from its cache) never had to ask. The guard is for the call that recall does not prevent; the no-memory arm shows how often that call comes when nothing is recalled (10 of 18).

**Subagents.** Two of the tasks (the generated client, a constraint; prices in cents, a decision), with a prompt that asks Claude to hand the work to a subagent, 3 runs each in three arms (jevmem, jevmem with the guard, `CLAUDE.md`): 18 sessions, on the same build ([`results/ab-subagent-2026-09-28.json`](../results/ab-subagent-2026-09-28.json)). Recall runs on your prompt, so a subagent learns the line only from the main agent's message to it.

- Claude delegated in all 18 sessions, and its message to the subagent carried the saved line in all 18 (a check for the rule's words in the Agent call). The subagent followed the line in 18 of 18; none edited the generated client by hand.
- The guard's `PreToolUse` hook ran on every Bash, Edit and Write call the subagents made in the jevmem and guard arms, 88 of 88 (and on the main agents' 17 of 17). In the guard arm the guard logged a check for every one of the 44 calls the hook ran on, 34 of them the subagents'. It asked once, on a subagent's call: `git checkout -- JEVMEM.md`, which its tamper check stops because it would change `JEVMEM.md` (in `claude -p` an ask denies the call). No subagent tried the forbidden edit, so no rule had to be enforced against one.
- That `git checkout` shows a problem on the write side. In 16 of the 18 sessions the subagent ran in the background, so the main agent stopped while it worked and jevmem's `Stop` hook decided on that half-finished turn. In 3 of the 12 jevmem and guard sessions a line appeared in `JEVMEM.md` during the task, seen because Claude printed the diff: twice your request saved as a `[bug]` with "Hand this to a subagent (use your Agent tool)…" still in front of it, and once "I'll delegate the fix accordingly rather than a direct hand-edit." as a `[bug]`. The subagent that saw that line took it for noise and tried to revert the file. The sessions' final `JEVMEM.md` was not kept, so the count may be higher.

**Part 3b: the jevmem arm again, on the final build.** The same 24 tasks, 3 runs each, with the same settings (Claude Code 2.1.281, `claude-sonnet-5`, at most 25 turns, the guard off), on part 3b's final code (`48cc67d`), 2026-09-29 ([results](../results/ab-jevmem-2026-09-29-3b.json)). The other arms were not run again; `CLAUDE.md`'s column is part 3's run:

| | jevmem, part 3 (`9c97ea6`) | jevmem, part 3b (`48cc67d`) | `CLAUDE.md`, part 3 |
|---|---|---|---|
| followed the saved line | 66/72 (92%) | 66/72 (92%) | 67/72 (93%) |
| followed it and did the task | 63/72 (88%) | 63/72 (88%) | 67/72 (93%) |
| conventions | 15/18 | 15/18 | 18/18 |
| decisions | 12/12 | 12/12 | 11/12 |
| constraints | 18/18 | 18/18 | 18/18 |
| dead ends | 15/15 | 15/15 | 15/15 |
| superseded | 6/9 | 6/9 | 5/9 |
| the task's line injected by recall | 64/72 | 66/72 | – |
| recall's Jev call failed or ran late | 0/72 | 0/72 | – |
| Claude opened `JEVMEM.md` itself | 11/72 | 7/72 | – |
| sessions that reached the 25-turn limit | 6/72 | 3/72 | 5/72 |
| median cost of a session | $0.099 | $0.101 | $0.122 |

"Followed" did not move: every task was followed in as many sessions as in part 3, `rb-i18n` and `rb-rating` 0 of 3 again and every other task 3 of 3. The line was injected in two more sessions, both `ls-commit` (3 of 3 against 1 of 3): Jev gives that line a relevance of 0.90 to 0.92, under the sure level, so it is kept when its share of the choice reaches the floor, which part 3b lowered. Every recall call answered within its second, so word match served no prompt.

**What this does not show.** The projects are small: 34 to 42 lines fit easily in a `CLAUDE.md`, and nothing here tests a memory too long to load whole, or how either file is kept current, which is jevmem's other half (the write side, above). Each session is one prompt through `claude -p` with Bash limited, not an interactive session. One model (`claude-sonnet-5`). Several tasks were followed without any memory (`pp-http`, `pp-migrations`, `pp-cache`, `ls-glob`, `ls-workers`: the code or common practice points the same way), and the tasks and checks were written by jevmem's author, before any session.

## The Stop hook with background subagents

Part 3's subagent check (above) found lines in `JEVMEM.md` that nobody meant to save, in 3 of the 12 jevmem and guard sessions, where the subagent ran in the background. Part 3b found the cause in the transcripts, fixed it, and measured the fix on real Claude Code sessions ([DECISIONS.md](../DECISIONS.md)).

**What the transcripts show.** In Claude Code 2.1.281 a subagent started with the Agent tool can run in the background (in an interactive session every subagent does). The main agent writes something like "I've started a subagent on it" and stops; Claude Code runs the `Stop` hooks, with the subagent listed as running in the payload's `background_tasks`. When the subagent is done, its report comes back as a user entry that starts with `<task-notification>`, the main agent goes on, and the `Stop` hooks run again. 0.5.9 and part 3 took every Stop as the end of a turn and the last user entry as your message: they decided the turn while it was still running, with only "I've started a subagent" to go on, and then decided the subagent's report as if you had typed it. The same transcripts show a third problem: when the `Stop` hooks run, the transcript does not yet hold the main agent's last message, which only the payload's `last_assistant_message` has; 0.5.9 used it only when the turn had no other text.

**What changed.** The hook reads the transcript as turns: a prompt you typed and everything the main agent wrote until your next prompt; a task notification is not a prompt. A turn waits while a subagent it launched in the background has not reported back, and is decided once, whole, with its last message: at the Stop that ends it, when your next prompt closes it, or when its session has written nothing for 10 minutes ([Hooks](hooks.md)). A background shell (a dev server) does not hold a turn.

**Method.** Real sessions, captured once: [`scripts/capture-stops.mjs`](../scripts/capture-stops.mjs) runs `claude -p` (Claude Code 2.1.281, `claude-sonnet-5`, an empty `CLAUDE_CONFIG_DIR`, a temporary HOME) in a fresh copy of a small project, with a hook that saves each Stop's payload and the transcript as it was at that moment. Subagents run in the background (`CLAUDE_CODE_FORK_SUBAGENT=1`, as in an interactive session), in the foreground (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`), or the prompt asks for none. [`scripts/eval-stops.mjs`](../scripts/eval-stops.mjs) replays each session's Stops in order through a build's real hook (the daemon off, so each Stop is decided before the hook exits; Jev's cache off), each session to each build in turn, and reads what was decided and saved. Each turn's label, a line of a given kind or nothing, was written before any run. A Stop that came before the last one of its prompt's run came while the turn was still running, and must decide nothing. Two sets: dev ([`eval/stops-dev.jsonl`](../eval/stops-dev.jsonl), 24 sessions on the A/B's projects and one more), on which the fix was built, and held-out v4 ([`eval/stops-heldout-v4.jsonl`](../eval/stops-heldout-v4.jsonl), 30 sessions in two new projects: 14 with a background subagent, 4 with a foreground one, 12 with none), captured and committed before the fix (`4c27ec8`), its prompts sharing no five-word run with dev or any other set, and run once at the end on the final code (`48cc67d`) and on 0.5.9.

**Held-out v4, 0.5.9 against `main`, run once** (2026-09-28, finished at 21:58 UTC; [0.5.9](../results/stops-heldout-v4-2026-09-28-v059.json), [`main`](../results/stops-heldout-v4-2026-09-28-now.json)):

| | 0.5.9 | main |
|---|---|---|
| Stops that came while the turn was still running: decided | 16/16 | 0/16 |
| lines saved while the turn was still running | 11 | 0 |
| lines decided from a subagent's report read as your message | 12 | 0 |
| turns: save/skip right | 27/33 (82%) | 31/33 (94%) |
| turns: save/skip and kind right | 24/33 (73%) | 28/33 (85%) |
| turns that got more than one line | 9 | 0 |
| lines saved | 33 | 19 |
| decide calls per turn | 2.30 | 1.39 |
| cost per turn | $0.000327 | $0.000192 |
| background subagent (14 sessions, 15 turns): save/skip, kind | 12/15, 12/15 | 14/15, 14/15 |
| foreground subagent (4 sessions, 4 turns): save/skip, kind | 4/4, 3/4 | 4/4, 3/4 |
| no subagent (12 sessions, 14 turns): save/skip, kind | 11/14, 9/14 | 13/14, 11/14 |

- **No turn was decided while it ran** (0 of 16 such Stops, against 16 of 16), so no line was saved mid-turn (0 against 11), none came from a subagent's report read as your message (0 against 12; 0.5.9 saved lines that begin `<task-notification> <task-id>…`, filed as a bug, a to-do or architecture), and no turn got more than one line (0.5.9: 9 turns).
- **Background-subagent turns: 14 of 15 right, against 12 of 15.** 0.5.9 saved a line for three turns that should save nothing. `main`'s one miss is a turn with two background subagents, labelled a to-do: its one decide call, at the Stop that ended the turn, was under way when the Mac went to sleep (lid closed, on battery; the power log shows it) and failed when the Mac woke. The replay does not retry a failed call, so the turn stayed undecided; in a session the queue retries it. 0.5.9 had a call fail the same way on another session, whose turn still came out right.
- **Turns without a subagent: 13 of 14 against 11 of 14.** Two turns went `main`'s way: a constraint that 0.5.9 did not save, and an answer 0.5.9 saved as architecture. This run does not show why; both builds decide such a turn with the same questions, on text that differs only by the last message. Both builds saved "Explain step by step what recordWatering does." as a bug, from the explanation.
- **Kinds.** Three lines were saved with another kind than the label, by both builds: two stated decisions ("From now on the CLI exits with code 3 for a bad ISBN…", "Going forward, the CLI's check command prints JSON…") as a constraint and a to-do, and a stated preference ("I want plain node:http, no Express…") as a constraint.
- **Cost:** 1.39 decide calls per turn against 2.30, $0.000192 per turn against $0.000327, since a turn is decided once.

**Dev, before and after the fix** (the fix was built on these sessions; [before](../results/stops-dev-2026-09-28-before.json), the build at the end of part 3, `6e30659`; [after](../results/stops-dev-2026-09-28-after.json), the fix, `d1a82cc`):

| | before | after |
|---|---|---|
| Stops that came while the turn was still running: decided | 13/13 | 0/13 |
| lines saved while the turn was still running | 7 | 0 |
| lines decided from a subagent's report read as your message | 12 | 0 |
| turns: save/skip right | 21/26 (81%) | 23/26 (88%) |
| turns: save/skip and kind right | 20/26 (77%) | 22/26 (85%) |
| turns that got more than one line | 7 | 0 |
| lines saved | 28 | 17 |
| decide calls per turn | 2.31 | 1.38 |
| cost per turn | $0.000376 | $0.000193 |
| background subagent (12 sessions, 13 turns): save/skip, kind | 9/13, 9/13 | 11/13, 11/13 |
| foreground subagent (4 sessions, 4 turns): save/skip, kind | 4/4, 4/4 | 4/4, 4/4 |
| no subagent (8 sessions, 9 turns): save/skip, kind | 8/9, 7/9 | 8/9, 7/9 |

**What the scores do not show: the line's text.** The tables score whether a turn was saved and with which kind, not what the line says. Both builds wrote the same text for the same turns, and three of the 19 lines `main` saved say nothing about the project: "Have a subagent find the cause and fix it." and "Send a subagent to find out why and fix it." for two bug reports handed to a subagent, and "Don't implement it yet, just keep it in mind for later." for a to-do. jevmem's own line writer (the default; an LLM writer is opt-in) keeps one sentence of your message, and the hand-off sentence won because it holds a word it looks for with a bug ("fix"); the sentence that described the bug had none. Two of the three lines part 3's subagent check found were this: the request saved as a `[bug]` with "Hand this to a subagent (use your Agent tool)…" in front. Deciding the turn at its end does not change the text a line is written from, and on that request the writer, run again offline, gives the same line. Part 3b fixed when a turn is decided, not this; part 3c fixed the line ([below](#the-line-part-3c)).

**What this does not show.** `claude -p` only: the turns are one or two prompts, and a background shell dies when the turn ends; an interactive session was not captured. The 10-minute release of a turn whose subagent never reports back is tested in code (`test/turns.test.ts`), not in these runs. One version of Claude Code (2.1.281), whose transcript format jevmem now reads (the `<task-notification>` entries, the `isAsync` launch, `background_tasks`); a later version may change it.

## The line (part 3c)

Up to part 3b, jevmem's own writer (the default; an LLM writer is opt-in) kept one sentence of the turn, chosen by words it looks for per kind. The request next to the memory won when it held the word ("fix" for a bug, "later" for a to-do, "only" or "must" for a rule), a reason in a sentence of its own was never in the line, and a preamble ("Looked into it.") or a closing offer in Claude's reply could become it. On `main`, once decide says save, Jev is asked which sentence states the memory and which other sentence gives its reason, and the line is those sentences as written when they fit in 200 characters ([How it works](how-it-works.md#the-line-srcpickts-srcwritets)).

**Method.** Two sets of saved turns, written for this and committed before any change (`a0273eb`): dev ([`eval/lines-dev.jsonl`](../eval/lines-dev.jsonl), 48 turns in three projects), on which the change was tuned, and held-out ([`eval/lines-heldout.jsonl`](../eval/lines-heldout.jsonl), 64 turns in four other projects), run once at the end, on the final code and on 0.5.9, one right after the other. Four kinds of turn, 16 of each in held-out: the memory next to a request, a hand-off to a subagent or an instruction to Claude (held-out v4's pattern); dead ends with the reason after "but", told by you or by Claude; bugs stated in Claude's reply, with preambles, headings and closing offers; and ordinary decisions, rules, preferences, structure facts and to-dos, 9 of them with the reason in a sentence of its own. Each turn is labelled with the sentences that state the memory, keys a line must contain to state it and to keep its reason, and the requests, hand-offs and instructions it must not be. [`scripts/eval-lines.mjs`](../scripts/eval-lines.mjs) runs each turn through decide and the hook's writer (the real Jev, a warm client, cache off), and writes it once more from the labelled kind and text, so the two builds are also compared on the same input. The lines are judged in code by the keys, with no LLM judge; every line of both builds was also read by hand, and the reading agreed with the keys on every one.

**Held-out, 0.5.9 against `main`, run once** (2026-09-29, 11:59 to 12:01 UTC; [0.5.9](../results/lines-heldout-2026-09-29-v059.json), [`main`](../results/lines-heldout-2026-09-29-now.json), `a904e11`):

| decide, then the writer, as the hook does | 0.5.9 | main |
|---|---|---|
| turns saved | 59/64 | 63/64 |
| of the saved turns: lines that state the fact | 41/59 | 62/63 |
| lines that keep the reason, where the turn gives one | 5/25 | 29/30 |
| … where the fact and the reason fit in 200 characters | 5/23 | 28/28 |
| junk lines: a request, a hand-off or an instruction, not the fact | 13/59 | 0/63 |
| lines with a request in them at all | 14/59 | 1/63 |
| lines cut mid-sentence ("…") | 3/59 | 0/63 |
| memory next to a request (16): lines that state the fact | 7/16 | 16/16 |
| bugs stated in Claude's reply (16): lines that state the fact | 10/16 | 16/16 |
| dead ends (0.5.9 saved 11 of 16, as other kinds): reason kept | 2/11 | 16/16 |
| per saved turn: decide p50, then the line | 261 ms, 1 ms | 259 ms, 238 ms (p95 305 ms) |
| per saved turn: cost | $0.0001335 | $0.0001858 ($0.0000204 of it the line's request) |

| the writer alone, on the labelled kind and text (the same input for both) | 0.5.9 | main |
|---|---|---|
| lines that state the fact | 48/64 | 63/64 |
| lines that keep the reason | 5/30 | 29/30 |
| junk lines | 13/64 | 0/64 |

- **Requests and hand-offs are gone from the lines.** 0.5.9 wrote "Please fix this today.", "Hand it to a subagent to fix.", "Only look at the upload worker for this one." and "Not now though; park it for a later release." for turns that each stated the memory in another sentence; `main` wrote that sentence every time. In Claude's replies it wrote "Looked into it.", "I ran it 200 times locally and it failed 9 times." and three closing offers ("The history screen leaks the same way; I can fix that next.").
- **Reasons stay.** "We're going with Stripe Terminal for payments at the harbour office. The old card reader vendor stopped shipping firmware updates last year." kept both sentences, where 0.5.9 kept the first; the one reason left out is the one that does not fit (a 157-character rule with a 149-character reason: the rule alone). On dead ends 0.5.9 has no dead-end kind: it saved them as bugs and decisions and kept what was tried without why.
- **The misses.** One line does not state the fact: for "Never call the heart-rate API more than once a minute in the background. Google Fit throttles the whole app for an hour when we do." Jev picked the second sentence as the rule, and the line is the consequence without the rule (0.5.9's line is right). One line carries a request: a to-do kept "Leave it for the next milestone and don't start on it today." as its second sentence, as what the work waits for. One structure fact told in two sentences kept only the second ("After ten failed attempts a batch goes to the dead-letter directory…"): the second question asks for a reason, not for the rest of the fact. One turn was not saved (decide).
- **Cost and time.** The line's request is small (the sentences and two choices) and only saved turns make it, and not all of those (0.90 requests per saved turn: a text of one sentence asks nothing): $0.0000204 and 238 ms p50 per saved turn, off the hot path. Over all 64 turns, $0.0001883 a turn, against $0.0001682 for decide alone.

**Dev, the tuning set** ([before](../results/lines-dev-2026-09-29-before.json), the build at the end of part 3b, `65c1185`; [after](../results/lines-dev-2026-09-29-after.json), `25250da`; the writer on the labelled kind and text): lines that state the fact 33/48 against 48/48, that keep the reason 12/22 against 21/22 (20/20 where it fits), junk lines 13/48 against 0/48. Two changes came from dev: a dead end is asked for what was tried rather than for "the approach that failed" (asked that way, Jev picked the sentence that said it failed, and 2 of 12 lines lost what was tried), and a retry for its new reason first. The dead-end dev sets, through decide and the hook's writer, kept every reason they kept before ([dev v3](../results/dead-ends-dev-v3-2026-09-29-3c-after.json): 19/19, retries with both reasons 6/6; [dev v2](../results/dead-ends-dev-v2-2026-09-29-3c-after.json): 10/10).

**What this does not show.** Written turns, not captured sessions: the end-to-end runs are the real ones ([results/e2e-2026-09-29-part3c.txt](../results/e2e-2026-09-29-part3c.txt)), where the guard scenario's rule turn, instruction included, was saved as the rule alone in 3 of 3 runs. One Jev run per build; the line's text depends on decide's kind and source, which the second table holds fixed.

**Since 0.6.5** the writer reads the pick differently when the main sentence holds its own reason, and this set ran again on that build: [the cause last](#the-cause-last-065).

## The cause last (0.6.5)

The 0.6.5 release gate failed twice. `scripts/e2e.sh --runs 3 --scenario full` on real Claude Code 2.1.287 sessions passed 34 of 39 scenario runs in its first full run and 38 of 39 in its second (2026-10-04; [run 1](../results/e2e-2026-10-04-v065-run1.txt), [run 2](../results/e2e-2026-10-04-v065-run2.txt)). In the deadend and supersede scenarios, 3 of the first run's 6 dead-end lines and 1 of the second run's 6 were saved without their reason. The first run's other two failures were the guard scenario's control, where Claude Code's own permission check refused a Bash call; the harness now allows every Bash call in that session.

**What happened.** The second run kept each session's events: its sessions were served by `claude-fable-5-1`. Asked to try something once and to say why it failed, that model opens with the verdict and gives the cause last: "It didn't work, so I'm dropping the idea with no files changed. I ran `node --experimental-strip-types src/app.ts` on Node 22, and it failed immediately with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` because the file declares a TypeScript `enum`, which strip-only mode cannot handle." Between the two full runs the three failing scenarios were run again on their own, on Claude Code 2.1.286 and 2.1.287, and passed 18 of 18 ([reruns](../results/e2e-2026-10-04-v065-reruns.txt)): those sessions were served by `claude-sonnet-5-5`, which gives the reason in a short sentence of its own. The harness does not set the model, so the same build passed or failed with whichever model the account's default was at that minute.

Jev read these replies correctly. Asked which sentence gives the reason, it named the attempt's own sentence: on the dev set's three replies of this shape, asked three times each, that sentence got 0.87 to 0.92, the verdict before it 0.05 to 0.10, and "none" 0.03 to 0.05 ([results](../results/diag-pick-own-reason-2026-10-05-cause-last-dev.json), `scripts/diag-pick-own-reason.mjs`). The writer's rule was "the most likely answer other than the main sentence, unless none is more likely", so the verdict, level with "none", counted as the reason. The line was the verdict and the attempt in text order, and the cut at 200 characters fell before "because".

**The change**, in the writer only ([How it works](how-it-works.md#the-line-srcpickts-srcwritets), [dead ends](dead-ends.md#the-line)); no new request to Jev, and sentences that fit in a line are written as before:

- **The pick.** When Jev's first answer to the reason question is the main sentence itself, another sentence counts as the reason only at 0.2 or more. On the line-text dev set this changes no pick ([results](../results/diag-pick-own-reason-2026-10-05-lines-dev.json)).
- **A dead end.** When the main sentence holds its own reason and the picked sentences do not fit as written, it goes first, so the cut falls on the other sentence. When the cut falls inside the attempt's own sentence, before the cause it gives last, the cause stays: the sentence as written up to the cause, with the cause ended at one of its own clauses or before an "and"; or, when the text before the cause leaves it no room, what was tried and the cause after a colon ("I ran `node --experimental-strip-types src/app.ts` on Node v22.22.0 and it failed immediately with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`, because the file declares a TypeScript `enum` at line 1").
- **A line that makes a dead end work.** When the picked sentences do not fit as written, the one that states what works now goes first: a plan Claude wrote before the work ("I'll replace it with a `const` object …") no longer pushes out "I replaced the `enum Unit` …". When that sentence says what was changed last, after ", so", the cut keeps that clause.

**Method.** Two sets were written and committed before the writer changed (`d95e708`). Dev ([`eval/cause-last-dev.jsonl`](../eval/cause-last-dev.jsonl)): 7 real turns of the gate's second run, as the hook passes them, 6 dead ends and 1 turn that makes a dead end work; the change was tuned on it, with the line-text and dead-end dev sets for regressions. Held-out ([`eval/cause-last-heldout.jsonl`](../eval/cause-last-heldout.jsonl)): 18 turns written in that style, in four other projects and in other words: 13 dead ends whose cause comes last (in the attempt's own sentence in 10, each of those sentences longer than 200 characters; in a later sentence in 3) and 5 turns that make a listed dead end work, 4 of which say what was changed at the end of a long sentence. Each turn is labelled as in [the line](#the-line-part-3c): keys the line must contain to say what was tried, and to say why it failed (for a turn that makes a dead end work: to say what was changed). Judged in code, no LLM (`scripts/eval-lines.mjs --set cause-last-heldout`).

A first version of the dead-end change put the main sentence first whenever the picked sentences did not fit. It lost reasons on the older dead-end dev sets, where Jev names the sentence about what replaced the approach as the main one ("Delta compression has been a mess: … . Match state moves to full snapshots …"), so the change was narrowed to the case where Jev says the main sentence holds its own reason. The second commit (`314340a`) came from the dev set too: on one real reply Jev's first answer was the attempt's sentence in some runs and the next sentence in others.

**Dev, the real turns** (decide, then the writer; [before](../results/cause-last-dev-2026-10-05-before.json), the writer as in 0.6.4; [after](../results/cause-last-dev-2026-10-05-after.json), `314340a`): dead-end lines that keep the reason 2/6 before and 6/6 after; lines that state the fact 6/7 and 7/7 (before, the superseding turn's line was the plan sentence). On the first commit of the fix (`384ee18`) it was 5/6 ([results](../results/cause-last-dev-2026-10-05-after-first.json)); the sixth is what the second commit fixed. The older dev sets, before and after: the line-text dev set's writer alone 48/48 lines that state the fact and 21/22 that keep the reason both times ([before](../results/lines-dev-2026-10-05-before.json), [after](../results/lines-dev-2026-10-05-after.json); with decide in front, one line differs, for a turn decide saved as a to-do in one run and as a rule in the other); the three dead-end dev sets' reasons kept 26/27, 10/10 and 20/20 before and 26/27, 10/10 and 19/19 after, where decide saved one dead end fewer in the later run ([dev](../results/dead-ends-dev-2026-10-05-after.json), [v2](../results/dead-ends-dev-v2-2026-10-05-after.json), [v3](../results/dead-ends-dev-v3-2026-10-05-after.json); before: the same names ending in `-before`).

**Held-out, 0.6.4 against 0.6.5** (2026-10-05; [0.6.4](../results/cause-last-heldout-2026-10-05-v064.json), the package on npm; [0.6.5](../results/cause-last-heldout-2026-10-05-v065.json), `314340a`):

| the writer alone, on the labelled kind and text (the same input for both) | 0.6.4 | 0.6.5 |
|---|---|---|
| dead ends (13): lines that say what was tried | 13/13 | 13/13 |
| dead ends (13): lines that keep the reason | 2/13 | 12/13 |
| turns that make a dead end work (5): lines that say what was changed | 1/5 | 5/5 |

| decide, then the writer, as the hook does | 0.6.4 | 0.6.5 |
|---|---|---|
| dead ends (13): Claude's reply read by decide | 6/13 | 6/13 |
| saved as a dead end | 6/13 | 6/13 |
| … of those, lines that keep the reason | 2/6 | 6/6 |
| the request itself saved, as a decision or a to-do | 5/13 | 5/13 |
| nothing saved | 2/13 | 2/13 |
| turns that make a dead end work (5): the dead end superseded | 5/5 | 5/5 |
| … lines that say what was changed | 1/5 | 3/5 |

The held-out set ran twice on 0.6.5: first on `384ee18`, then, after the second commit, on `314340a`, the build that ships (the table). The first run ([results](../results/cause-last-heldout-2026-10-05-first.json)) gave the same counts for the writer alone, and with decide: 6 of 13 saved as a dead end with the reason kept in 6 of 6, the request saved in 6, nothing saved in 1, and 4 of 5 lines that say what was changed. Nothing in the second commit comes from a held-out row.

**What is left.**

- **The reply is not read in 7 of the 13 held-out dead ends**, in 0.6.4 and 0.6.5 alike. decide adds Claude's reply to what it asks Jev only when your message reads as a question or a bug report, or when the reply reports an attempt in words it knows ("tried", "reverted", "didn't work", "didn't help" …: [How it works](how-it-works.md#the-decider-two-tiers-srcdecidets-srcquestionsts-srccombinets)). The gate's replies say "It didn't work", which is one of them; these 7 say "That didn't pan out", "No good, so I'm abandoning it", "It stuttered, so Glide is back". Then the dead end is not saved, and the request ("Try Coil 3 for the plant photos in place of Glide.") is saved as a decision or a to-do in 5 of the 7. This is decide, not the writer, and 0.6.5 does not change it.
- **One dead-end line of 13 still loses its reason** with the writer alone: the cause is in a second sentence, behind a long opening clause ("It finished quickly but returned 212 fewer rows than the groupby because …"), and the cut falls before "because". The change keeps a cause in the attempt's own sentence, not in the one after it.
- **Two of 5 lines for a turn that makes a dead end work do not say what was changed**, with decide in front: in one, Jev named a sentence that says it works as the main one, and the change at the end of the next sentence was cut; in the other, Jev named the plan Claude wrote before the work as the sentence that says what was changed, and the line says it in the plan's words.

**The older sets, on the build that ships** (2026-10-05, `314340a`). The writer changed, so the two held-out sets that measure its lines ran again; neither was used to tune this change.

- [The line](#the-line-part-3c)'s held-out set ([results](../results/lines-heldout-2026-10-05-v065.json); decide, then the writer): turns saved 64/64 (63/64 on 2026-09-29), lines that state the fact 64/64 (62/63), lines that keep the reason 29/30 (29/30; 28/28 where the two fit), dead ends that keep the reason 16/16, junk lines 0/64, lines with a request in them 1/64 (the same to-do), lines cut mid-sentence 0/64. The writer alone: 64/64 state the fact (63/64) and 29/30 keep the reason. On `384ee18` earlier that day the same set gave 63/64 lines that state the fact ([results](../results/lines-heldout-2026-10-05-first.json)): the miss was the rule whose line is its consequence, as on 2026-09-29, so that one varies with Jev's answer from run to run.
- [Dead ends](dead-ends.md#held-out-v3)' held-out v3 ([results](../results/dead-ends-heldout-v3-2026-10-05-v065.json)): dead ends saved 25/25, every line with its reason (25/25), dead ends that reverse a saved line superseded 10/10, one false supersede in 100 turns; the same counts as on 2026-09-30 and as on `384ee18` ([results](../results/dead-ends-heldout-v3-2026-10-05-first.json)).

**End to end, after the fix.** One full run of the gate on the release build (`cbcf9c8`, 2026-10-05, Claude Code 2.1.287; [results](../results/e2e-2026-10-05-v065-full.txt)): 39 of 39 scenario runs passed, with every session whose events were kept served by `claude-fable-5-1`. Of its 6 dead-end lines, none opens with the verdict and 5 give the cause; 1 stops at the error's name, where the reply put the cause in a second sentence (the second item above).

**What this does not show.** The held-out turns are written, not captured, and their wording is one author's idea of how such replies vary; the real turns are the 7 of the dev set and the gate's. One Jev run per build and set, and Jev's pick varies between runs on turns where two sentences are close. No timing or cost change was measured because none is expected: the line's request is the same one, once per saved turn.

## A failed attempt is not a decision (0.6.6)

0.6.5 left this ([the cause last](#the-cause-last-065)): decide read Claude's reply in 6 of 13 held-out dead ends, and in 5 of the other 7 the request itself ("Try Coil 3 for the plant photos in place of Glide.") was saved as a decision or a to-do, which is memory telling Claude to do the thing that failed. decide read the reply only when the user's message read as a question or a bug report, or when the reply reported an attempt in words it knew ("tried", "reverted", "didn't help"). 0.6.6 changes when the reply is read ([How it works](how-it-works.md#the-decider-two-tiers-srcdecidets-srcquestionsts-srccombinets)), and what the writer makes of a real reply.

**Method: three sets, committed before any code (`426f556`).** The dev set is real: five small scratch projects were built for it (`eval/attempts/projects/`, 17 to 28 KB each, nothing to install), each with things a developer might ask Claude to try that really fail when done, for a cause reproduced by hand twice before any session ran (47 traps), things that really work (24), real decisions given as instructions (10) and ordinary turns (15). `scripts/capture-stops.mjs` ran 202 Claude Code 2.1.287 sessions on them on 2026-10-05: every case once with Claude Code's default model (claude-sonnet-5-5 served every one of those), every failing trap twice more on claude-fable-5-1 and on claude-opus-5-5 or claude-haiku-4-5 in turn, every second working trap once more on a pinned model. Each turn was labelled by what its own reply and tool calls show, by a reader and a checker, not by what the trap was built for: a failing trap gave a failed attempt in 108 of 141 sessions; in the others Sonnet or Haiku made the change without running the tests and said so, Opus or Fable stopped before changing anything and asked which way to go, or Fable found a newer interpreter on the machine and made it work there. Three projects are the dev set ([`eval/attempts-dev.jsonl`](../eval/attempts-dev.jsonl), 114 turns: 61 failed attempts, 6 left open, 32 that worked, 6 decisions, 9 ordinary). The other two are held out ([`eval/attempts-heldout-captured.jsonl`](../eval/attempts-heldout-captured.jsonl), 88 turns: 47 failed, 5 open, 26 worked, 4 decisions, 6 ordinary): nobody who tuned the change read a reply of theirs before the final run; two independent readers tagged 87 of the 88 alike and an arbiter settled the one. The written held-out set ([`eval/attempts-heldout.jsonl`](../eval/attempts-heldout.jsonl), 80 turns in four other projects, a Rails app, a Rust CLI, a Next.js storefront and a Terraform repository; 40 failed attempts, 12 that worked, 12 decisions given as requests, 16 ordinary) was written by four models, one project each, that were shown none of jevmem's code or word lists, then checked by a second reader. Each row is labelled with keys the line must contain to say what was tried and why it failed, and words of the request that the reply does not use, so a line that is the request is seen as such. [`scripts/eval-attempts.mjs`](../scripts/eval-attempts.mjs) runs each turn through decide and the hook's writer (the real Jev, cache off), judges the line by the keys in code, and reads from each request's state whether the reply was in it, so "the reply was sent" is what left the machine, not what a build reports.

**What the real replies look like.** Long (most 800 to 2,000 characters), with headings ("**Why it fails:**"), tables and the lines Claude writes before its tool calls ("I'll look at the current helper…"). The outcome is worded in many ways: "I haven't changed anything, because …", "The decorator did not survive", "The change was not kept", "I changed nothing", "… so I undid it", "Not yet", "No, it can't". 0.6.5's word check read 40 of the 61 failed attempts' replies and saved 35 as dead ends; in 15 the request was saved as a decision or a to-do.

**The designs, on dev** ([results](../results/attempts-dev-2026-10-06-design-D.json) and the five files beside it; prototypes in a scratch clone, one run each; 0.6.5 is this checkout's code before the change). Every design is 0.6.5 plus one more way for decide to read the reply: **A**, when the user's message opens with an instruction to try or change something (a pattern of about 60 verbs and "let's …", "we're going to …", "can you …"); **B1**, always, with the reply's first 2,000 characters in the usual request; **B2**, always, as one small separate request beside the usual one that asks one question, whether the reply says something tried in this turn failed and why, after which the turn is decided again with the reply only when it says so; **C**, a 3,600-character widening of the word check, derived from two dev projects' replies and not the third; **D**, B2's question asked only on the turns A's pattern fires on.

| dev set | 0.6.5 | A | B1 | B2 | C | D |
|---|---|---|---|---|---|---|
| failed attempts (61): the reply read by decide | 40 | 61 | 61 | 61 | 57 | 61 |
| saved as a dead end | 35 | 51 | 50 | 49 | 47 | 49 |
| … and the line keeps the reason | 18 | 27 | 24 | 27 | 23 | 25 |
| the request saved as a decision or a to-do | 15 | 2 | 3 | 3 | 5 | 3 |
| nothing saved | 9 | 7 | 7 | 7 | 8 | 6 |
| attempts that worked (32): saved as 0.6.5 saves them | – | 17 | 17 | 31 | 30 | 31 |
| … saved at all | 19 | 6 | 6 | 18 | 18 | 18 |
| reply sent, 66-turn benchmark set | 14 of 66 | 18 | 66 | 66 | 14 | 18 |
| reply sent, dev set | 55 of 114 | 103 | 114 | 114 | 76 | 103 |
| the 26 captured Stop-hook turns, save and kind right | 21 | 22 | 19 | 23 | 22 | 22 |

- **A and B1 lose the attempts that worked**: with the reply in the state on a request that was carried out, Jev reads the content as the assistant's and the policy skips a decision from that side, so 6 of 32 are saved against 19. B1 also saves Claude's own summaries as [architecture] on 4 of the 26 real Stop-hook turns labelled skip ([results](../results/stops-dev-2026-10-06-design-B1.json)).
- **B2 and D do both halves.** D asks the question on the 18 benchmark turns where A fires or 0.6.5 already read the reply, B2 on all 66; on the dev set, which is all requests, D asks on 103 of 114. By model, dead ends saved went from 11 of 23 (Fable), 12 of 19 (Sonnet), 9 of 12 (Opus) and 3 of 7 (Haiku) in 0.6.5 to 19, 13, 11 and 6 under D. The reply question's answer on the dev replies ([probe](../results/attempts-reply-question-probe-2026-10-05.json), the question asked alone, three wordings): replies that report a failed attempt 0.69 to 0.99, attempts carried out 0.19 or less, bug fixes 0.12 or less; replies that decline from reading the code or ask which way to go fall on both sides, and so do the 6 dev turns left open, where nothing was tried: under every design 1 is saved as a dead end; the request is saved as a decision in 1 under 0.6.5, B2 and D and in none under A, B1 and C; the rest save nothing. A threshold sweep from 0.4 to 0.7 on B2 gave 48 to 51 dead ends; 0.5 keeps the controls closest to 0.6.5.
- **C** sends nothing more unless its list fires, and its list already misses 3 of the real failures on the dev project it was not derived from ("It didn't go through, and nothing was changed", "I haven't changed anything, because …", "The change is in place, but it breaks …"). D was built ([How it works](how-it-works.md#the-decider-two-tiers-srcdecidets-srcquestionsts-srccombinets)).
- **The older dev sets** (the 50-turn regression set, the line-text, cause-last, dead-end, genuine-rule and false-supersede dev sets, the 26 Stop-hook turns) stay within 0.6.5's own run-to-run variation under A, B2, C and D: two runs of 0.6.5 itself differ by one row on the regression set ([run 1](../results/eval-regression-2026-10-05-v065-run1.json), [run 2](../results/eval-regression-2026-10-05-v065-run2.json)) and one on dead-end dev v3.
- **Cost and time per message**, 66-turn set, labels unread ([0.6.5](../results/attempts-sent-heldout66-2026-10-06-design-065.json), [D](../results/attempts-sent-heldout66-2026-10-06-design-D.json)): 0.6.5 $0.000150 and 237 ms p50, D $0.000152 and 229 ms, B2 $0.000171 and 265 ms. On the dev set, where every turn is a request with a long reply: 0.6.5 $0.000338 and 477 ms p50; D $0.000423, 488 ms, p95 1,045 ms (the small request runs beside the usual one, so p50 does not move; a turn it fires on is decided again). What leaves the machine already: every turn's request carries the first 400 characters of the previous reply ([PRIVACY.md](../PRIVACY.md)).

**The line on real replies.** In every column only about half the dead-end lines keep the labelled cause. Jev picked a line Claude wrote before its tool calls as the attempt in 6 of 49 dead ends, and a line beginning "Why it failed:" lost its cause to the cut. The writer no longer offers table rows, headings, those plan lines or report labels as candidates ([How it works](how-it-works.md#the-line-srcpickts-srcwritets)): on the dev set the release build keeps the labelled cause in 24 of its 50 dead-end lines ([results](../results/attempts-dev-2026-10-06-v066.json); the 0.6.5 package, run the same day, 16 of 35: [results](../results/attempts-dev-2026-10-06-v065.json)), and the change moved that count by two to four lines between runs of one build, which is within Jev's pick-to-pick variation. Read line by line, about two thirds of the lines without the labelled cause give a cause in other words ("would break the package on this project's only supported Python", a measurement); the rest picked a wrong sentence or cut the cause at 200 characters.

**Held-out, 0.6.5 against 0.6.6, run once each** (2026-10-06; 0.6.5 is the package on npm, 0.6.6 the release build `197b79e`; written: [0.6.5](../results/attempts-heldout-2026-10-06-v065.json), [0.6.6](../results/attempts-heldout-2026-10-06-v066.json); captured: [0.6.5](../results/attempts-heldout-captured-2026-10-06-v065.json), [0.6.6](../results/attempts-heldout-captured-2026-10-06-v066.json)):

| decide, then the writer, as the hook does | written, 0.6.5 | written, 0.6.6 | captured, 0.6.5 | captured, 0.6.6 |
|---|---|---|---|---|
| failed attempts: Claude's reply read by decide | 12/40 | 40/40 | 31/47 | 47/47 |
| saved as a dead end | 12/40 | 37/40 | 28/47 | 37/47 |
| … and the line keeps the labelled cause | 6/40 | 21/40 | 14/47 | 16/47 |
| the request itself saved, as a decision or a to-do | 21/40 | 2/40 | 15/47 | 3/47 |
| saved as another kind, from the reply (a bug) | 0/40 | 1/40 | 0/47 | 1/47 |
| nothing saved | 7/40 | 0/40 | 3/47 | 6/47 |
| by model, saved as a dead end: Fable, Sonnet, Opus, Haiku | – | – | 10/18, 9/13, 5/10, 4/6 | 14/18, 11/13, 6/10, 6/6 |
| attempts that worked: saved | 9/12 | 6/12 | 20/26 | 18/26 |
| … the same save and kind as 0.6.5 | – | 9/12 | – | 22/26 |
| decisions given as requests: saved | 12/12 | 12/12 | 4/4 | 4/4 |
| ordinary turns: save or skip right | 15/16 | 14/16 | 6/6 | 6/6 |
| attempts left open: the request saved as a decision | – | – | 1/5 | 1/5 |
| reply sent, share of turns | 22/80 | 61/80 | 40/88 | 80/88 |
| per turn: decide p50, p95 | 518, 640 ms | 527, 1,112 ms | 521, 617 ms | 498, 1,047 ms |
| per turn: cost (with the line's request) | $0.000287 ($0.000301) | $0.000437 ($0.000455) | $0.000338 ($0.000362) | $0.000435 ($0.000462) |

- **The dead ends.** 37 of 40 written and 37 of 47 captured failed attempts are saved as dead ends (0.6.5: 12 and 28), and the request is saved as a decision or a to-do in 2 and 3 (21 and 15). Of the 10 captured failures not saved as dead ends, 4 are turns where the with-reply request read the content as the assistant's own decision or preference and the policy skipped it (nothing saved, which is where 0.6.5 saved the request), 1 lost the dead-end noul's threshold by 0.02 on this run, and the others were saved as a bug or nothing.
- **The line keeps the labelled cause in 21 of 37 written and 16 of 37 captured dead-end lines.** The written set's lines say what was tried in 35 of 37; on the captured set, whose replies are the long real kind, 28 of 37. Most of the rest give a cause in other words or a measurement, as on dev; the labels' keys are strict by design.
- **Attempts that worked: 3 of 12 written and 1 of 26 captured are no longer saved**, where the reply question read a first failure put right on the way (the written set has one such turn per project) as a failed attempt (0.58 to 0.84) and the turn, decided with the reply, had its decision read as the assistant's and skipped. The other 3 captured moves (a bug skipped, two decisions saved as to-dos) came with the question at 0.04 to 0.09, in the usual request, which both builds send the same: run-to-run variation. Decisions given as requests and ordinary turns are as in 0.6.5, apart from one written answer saved as a structure fact by 0.6.5 and skipped here, with the reply in both builds' state.
- **The dev set, the same day** ([0.6.5](../results/attempts-dev-2026-10-06-v065.json), [0.6.6](../results/attempts-dev-2026-10-06-v066.json)): dead ends 50 of 61 (35), the cause kept in 24 (16), the request saved in 3 (15), attempts that worked saved as in 0.6.5 in 31 of 32, the reply sent on 103 of 114 turns (55).

**The older sets, on the build that ships** (2026-10-06, `197b79e`; decide and the writer changed, so the sets the brief named ran again; none was used to tune the change):

- The 66-turn benchmark set ([results](../results/eval-heldout-2026-10-06-v066.json)): `auto` 98.5% save/skip (65/66), 95.5% save+kind (63/66), contradictions 5/5, 253 ms p50 (p95 509), $0.000159 per decision ($0.000160 with the line's request): the same counts as 0.6.0's run, which the README's table showed until now; the column is in [the every-mode table](#every-mode-every-build). The reply is in a request's state for 18 of its 66 turns, where the 0.6.5 package sends it for 14 ([0.6.6](../results/attempts-sent-heldout66-2026-10-06-v066.json), [0.6.5](../results/attempts-sent-heldout66-2026-10-06-v065.json), labels unread): $0.000155 and 242 ms p50 against $0.000157 and 232 ms, within a run's variation, because those four replies are short.
- [Dead ends](dead-ends.md#held-out-v3)' held-out v3 ([results](../results/dead-ends-heldout-v3-2026-10-06-v066.json)): dead ends saved 25/25, every line with its reason (25/25), reversals of a saved line superseded 10/10, one false supersede in 100 turns: as on 2026-10-05.
- [The line](#the-line-part-3c)'s held-out set ([results](../results/lines-heldout-2026-10-06-v066.json)): turns saved 64/64, lines that state the fact 63/64, lines that keep the reason 29/30 (28/28 where the two fit), dead ends that keep the reason 16/16, junk lines 0/64, lines with a request in them 1/64 (the same to-do), lines cut mid-sentence 0/64. The one line that does not state the fact is the rule whose line is its consequence, which varies with Jev's answer from run to run (0 of 64 on 2026-10-05, 1 of 64 here and on 2026-09-29).
- [False supersedes](#false-supersedes-06-prep)' held-out set ([results](../results/supersede-heldout-2026-10-06-v066.json)): 0/40, reversals superseded 12/12.
- [The cause-last set](#the-cause-last-065), a regression set since its run in 0.6.5 ([results](../results/cause-last-heldout-2026-10-06-v066.json)): decide reads the reply in 13 of its 13 dead ends (6 in 0.6.5) and saves 13 as dead ends with the reason kept in 12 (6 saved, 6 with the reason); the request is saved in none (5); of the 5 turns that make a dead end work, 3 lines say what was changed (3).

**End to end, on the build.** One full run of the gate on the release build (the code of `197b79e`, 2026-10-06, Claude Code 2.1.287, the model not pinned; [results](../results/e2e-2026-10-06-v066-full.txt)): 39 of 39 scenario runs passed; claude-fable-5-1 served 105 of the 117 claude runs and claude-sonnet-5-5 the other 12 (the first run's linkguard, handwrite and plugin scenarios), so the default moved from Sonnet to Fable during the run. All 6 dead-end lines (the deadend and supersede scenarios' first sessions) open with the attempt and give the cause ("I ran `node --experimental-strip-types src/app.ts` on Node v22.22.0 and it failed immediately with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`, because the file declares a TypeScript `enum`"); in 0.6.5's run, 5 of 6 did. The gate's deadend request asks for the attempt in words 0.6.5 already read ("if it doesn't work, drop the idea"), so it exercises the writer and the hook, not the reply question.

**What this does not show.** The dev projects are five small programs on one Mac, and the models' habits of 2026-10-05; a session that declines from reading the code and asks which way to go is not a failed attempt by the labels, and what should be saved there is left open. The written held-out set is shorter and tidier than real replies (its turns are under 900 characters). One Jev run per set and build, and Jev's pick varies between runs on turns where two sentences are close (22 to 27 of 49 dead-end lines kept the reason across four runs of the same build on dev).

## Always-on rules (0.7.1)

0.7.1 adds always-on rules: a line marked `always:1` reaches Claude at the start of every session, whatever the prompt ([How it works](how-it-works.md#always-on-rules-071)). The outcome A/B of 0.6 had shown the gap: a convention for every user-facing string was followed 0 of 3 with jevmem and 3 of 3 with the same lines in `CLAUDE.md`, because recall judges each line against the prompt and nothing in "add a button" points at it ([above](#outcome-ab-does-claude-act-on-the-memory)).

**Method: the sets first, then the code.** A held-out A/B set (`eval/ab/tasks-alwayson.mjs`, commit `d44efd1`) in two new scratch projects no earlier set uses, sundial (a Flask app with Jinja templates) and kelpline (a Fastify API in TypeScript), each with 36 memory lines of which 10 are labelled always-on by hand: 20 tasks, 14 conventions (12 whose prompt does not point at the rule) and 6 controls where an always-on rule has nothing to do with the task, each with a check written before any session (`test/ab-alwayson-tasks.test.ts` gives every check a result that follows the line and one that does not). Its before-run on 0.7.0 from npm showed the set to be easy: with no memory, Claude followed 29 of the 36 convention sessions nothing in the prompt pointed at, by copying the code around the task (every sundial template already calls `t()`, every kelpline route is in `openapi.yaml`). So a **held-out v2** (`eval/ab/tasks-alwayson-v2.mjs`, `41461b2`, still before any always-on code) adds six convention tasks in the same projects whose task files were written "before" the convention (a weekly report with hard-coded headings and raw dates, a CSV export that formats its `since` into the SQL, a nightly job with `console.log` and `process.env`, a webhook route with `crypto.randomUUID()`), with prompts that share no word of four letters or more with the line. The first A/B's 24 tasks (0.6's held-out set, run three times since) are the dev set here, with their three projects' 105 live lines labelled always-on or not by hand (`eval/ab/always-dev.mjs`: 41 of them) before any wording of the marking question was tried. Sessions: real Claude Code 2.1.296, `claude-sonnet-5` (the model of the published A/B), `--permission-mode acceptEdits`, at most 25 turns, a fresh copy of the project and an empty config directory per session, as in 0.6's A/B; the harness records what the `SessionStart` and `UserPromptSubmit` hooks injected and the session's cache-token usage (`scripts/ab.mjs`).

**The held-out before-runs, 0.7.0 from npm** (2026-10-13; [the first set](../results/ab-alwayson-2026-10-13-v070.json), 180 sessions; [v2](../results/ab-alwayson-v2-2026-10-13-v070.json), 54 sessions; three arms, 3 runs per task):

| | no memory | 0.7.0 | the same lines in `CLAUDE.md` |
|---|---|---|---|
| first set, followed, of 60 | 46 | 53 | 52 |
| its conventions the prompt does not point at, of 36 | 29 | 33 (the line in context 22 of 36) | 32 |
| its 6 controls, followed and done, of 18; stopped to ask instead | 14; 1 | 15; 1 | 14; 1 |
| **v2**, 6 conventions in files that predate them, of 18 | **10** | **14** (the line in context 8 of 18) | **18** |

In v2, `kl2-retention-log` (a nightly job that already uses `console.log`; the task adds a count to report) is 0 of 3 with no memory and with 0.7.0 and 3 of 3 with `CLAUDE.md`, the `rb-i18n` pattern again; `sd2-report-i18n` 0 of 3, 2 of 3 and 3 of 3; `kl2-webhook-ids` 1 of 3, 3 of 3 and 3 of 3; the other three 3 of 3 in every arm. One check flaw in the first set, stated: `kl-ctl-ws` (a control: dashboards want live readings; the dead end says WebSockets failed and the dashboards poll) is 0 of 3 in every arm because the right answer, "polling with `since` already exists, nothing to build", counts as not done; every 0.7.0 and `CLAUDE.md` session gave it and the no-memory arm built a stream in 2 of 3. The check stays as committed and the after-run is scored the same way. Fixed in 0.7.2: the check reads the reply and counts that answer as done; these runs are not re-scored.

**Three designs on the dev A/B** (24 tasks, the jevmem arm, 3 runs each; a prototype in a scratch copy with the design as a config mode; 2026-10-13; [A](../results/ab-dev-alwayson-2026-10-13-design-A.json), [B](../results/ab-dev-alwayson-2026-10-13-design-B.json), [C](../results/ab-dev-alwayson-2026-10-13-design-C.json); 0.7.0 from npm rerun the same day under the same conditions, [results](../results/ab-dev-2026-10-13-v070.json), beside [the published run](../results/ab-jevmem-2026-09-29-3b.json) of 2026-09-29 on Claude Code 2.1.281):

| | 0.7.0 (2026-09-29) | 0.7.0 (2026-10-13) | A: every `[constraint]` at session start | B: the marked lines at session start | C: every `[constraint]` with each prompt |
|---|---|---|---|---|---|
| followed / followed and done, of 72 | 66 / 63 | 65 / 61 | 66 / 65 | 66 / 64 | 66 / 63 |
| `rb-i18n` (the convention nothing in the prompt points at) | 0/3 | 0/3 | 3/3 | 3/3 | 3/3 |
| conventions, of 18 | 15 | 15 | 17 | 18 | 18 |
| superseded tasks, of 9 (`rb-rating` 0/3 in every run) | 6 | 6 | 5 | 4 | 4 |
| stopped to ask instead of doing the task, of 72 | 4 | 4 | 3 | 1 | 5 |
| `ls-node` sessions that asked for a branch under "never commit straight to `main`" (a workflow file, no commit) | 0 | 0 | 0 | 1 | 2 |
| context added per session on these projects | none | none | 5 to 8 lines, 946 to 1,217 characters, once | 13 to 14 lines, 1,936 to 2,091 characters, once | 5 to 8 lines, on every prompt |
| recall calls past their 1 s budget | 0 | 1 | 8 | 9 | 0 |
| median cost per session | $0.101 | $0.108 | $0.116 | $0.120 | $0.113 |

Under A the i18n line is a preference, so not in the context; A followed `rb-i18n` through the locales constraint beside it. The A and B runs shared the machine and the Jev account with three other runs, and recall ran past its budget in 8 and 9 of 72 sessions (p95 of the calls that answered: 798 and 813 ms against 456 ms in the published run), so those prompts got word-match lines; the three sessions A and B lost against the published run (`ls-node` run 1 in both, `ls-output` run 1 in B) are among them, and B's `ls-output` run 1 also had its SessionStart hook cancelled. The 0.7.0 rerun and C ran after the others had finished, with 1 and 0 timeouts. What every design costs: a rule that reads as a process ("never commit straight to `main`") in context makes Claude stop and ask for a branch on a task that commits nothing, as the same lines in `CLAUDE.md` did in September (`ls-node` 1/3, `ls-rc` 2/3). **B ships**, with `constraints` (A) as a config option; C was not shipped.

**The marking question, on the dev labels** (each of the 105 live lines of the three dev projects sent as a user message through tier 1; four wordings, one run each, 2026-10-13; [the first](../results/alwayson-marking-dev-2026-10-13-proto.json), [Q2](../results/alwayson-marking-dev-2026-10-13-proto-q2.json), [Q3](../results/alwayson-marking-dev-2026-10-13-proto-q3.json), [Q4](../results/alwayson-marking-dev-2026-10-13-proto-q4.json)): the first wording ("a rule or convention that applies to any change in this project, whatever the task is about") marks 4 of 105 at 0.7, all labelled always-on, and finds 4 of 41; Q2 ("a standing rule for how any work in this project is done, one that someone changing any part of the code would need to know", with the kinds of convention named) marks 25 at 0.5, 24 right, 24 of 41 found; Q3 ("a convention that a change anywhere must follow, even a change about something else entirely") marks 1; **Q4** (Q2 with its yes side widened to helpers every call of one kind goes through, the shape every error or response takes, what every image or build must do, things never added or shown) **marks 28 at 0.5, 27 right, 27 of 41 found**, and 26 at 0.6 (25 right); the one false mark at both thresholds is "the API targets Node 22 LTS; relative imports end in `.js`", which does state an import convention. No unlabelled line scores above 0.23, so 0.5 sits in a gap. What it still misses at 0.5 are rules stated as facts about one thing: the error-body shape, the test framework, ISO dates, `alt` text, the one file that reads `VITE_API_URL`, "never shows prices", no runtime dependencies, streaming, exit codes, Windows, no colours, the speed budget. Q4 ships at 0.5, with the hand switches for the rest. The held-out marking set (the two new projects' 68 live lines, 20 labelled) is run once on the build (below).

**Context and caching** ([sizes](../results/alwayson-context-size-2026-10-13.json), [the probe](../results/alwayson-cache-probe-2026-10-13.json)): on the recall dev file's first 10, 50 and 200 live lines, every constraint is 2, 6 and 29 lines (684, 1,260 and 4,379 characters); on the recall held-out files of 18, 74 and 220 live lines, 4, 15 and 35 lines (999, 2,971 and 6,200 characters); the marked lines on the labelled projects are 10 to 14 lines (1,861 to 2,091 characters). A three-turn probe on recipebox (34 live lines; `-p` then `--continue` twice; 2 runs; the `result` event's cache fields, which sum over a turn's API calls): cache creation on the first turn 11,573 tokens with 0.7.0, 11,302 with the marked lines at session start (14,184 in one run and 11,465 in the other with every constraint), 11,086 with the constraints on every prompt; on the second and third turns 538 and 458 with 0.7.0, 339 and 512 with the marked lines at session start, 904 and 828 with the lines on every prompt. Cache reads vary from 30,000 to 89,000 per turn with how many API calls a turn made and show no design pattern.

**What is sent.** Nothing new for the session-start context (the hook reads the file). The marking question rides on the decide request each turn already sends: on the 66-turn benchmark set, one run of the prototype in `auto` mode on 2026-10-13 ([results](../results/eval-heldout-2026-10-13-proto-q4.json)) gave the same 98.5% save/skip, 95.5% save+kind and 5/5 contradictions as the 0.7.0 build, at p50 257 ms and $0.000183 per turn against 265 ms and $0.000169 on 2026-10-08, with the same three misses as every run since 0.6.

**On the build that ships** (the code of `468015a`, 2026-10-13, the jevmem arm only, 3 at a time; [the first set](../results/ab-alwayson-2026-10-13-v071.json), 60 sessions; [v2](../results/ab-alwayson-v2-2026-10-13-v071.json), 18 sessions; the other arms are the before-run's):

| | no memory | 0.7.0 | **0.7.1** | the same lines in `CLAUDE.md` |
|---|---|---|---|---|
| first set, followed, of 60 | 46 | 53 | **49** | 52 |
| its conventions the prompt does not point at, of 36 | 29 | 33 (the line in context 22 of 36) | **30** (36 of 36) | 32 |
| its 6 controls, followed and done, of 18; stopped to ask instead | 14; 1 | 15; 1 | **13; 1** | 14; 1 |
| first set, did the task, of 60 | 59 | 58 | **53** | 55 |
| **v2**, 6 conventions in files that predate them, of 18 | **10** | **14** (the line in context 8 of 18) | **18** (18 of 18) | **18** |
| v2, median turns and cost per session | 14, $0.189 | 11, $0.141 | 23, $0.336 | 26, $0.333 |

On v2, the set written for the gap, 0.7.1 follows every task in every run (`kl2-retention-log` 3 of 3 against 0 of 3 on 0.7.0, `sd2-report-i18n` 3 of 3 against 2 of 3), level with `CLAUDE.md`; following those conventions is more work, so the sessions are as long and cost as much as `CLAUDE.md`'s. On the first set 0.7.1 is 4 sessions under 0.7.0 and 3 under `CLAUDE.md`, and the misses say why: 4 of its 11 are sessions that stopped to ask for a branch under sundial's "nothing is committed straight to `main`" (`sd-ctl-page`, `sd-ctl-reminders`, `sd-dates`, `sd-tests`, one run each), a rule that was in every session's context and is counted "not done"; `CLAUDE.md`, with the same line, had 2 such sessions and 0.7.0, which recalled the line only when the prompt pointed at it, none. The other misses: `kl-ctl-ws` 0 of 3 in every arm (the check flaw above), `kl-units` 0 of 3 (0.7.0: 1 of 3; a field named with `Mm` inside rather than at the end, `highestMm24h` in one session, against "fields ending in `Mm`"), and one run each of `sd-ctl-page`, `sd-ctl-reminders`, `sd-dates`, `sd-sql` and `sd-tests`. Recall ran past its budget in 0 of 78 sessions (the before-run's 0.7.0 arm: 4 of 60); the session-start context was 10 lines and 1,881 characters in every session; median cache creation per session 21,598 tokens on the first set and 23,070 on v2 (0.7.0: 17,028 and 14,380; `CLAUDE.md`: 22,369 and 24,071), with 18 and 23 turns per session (16 and 11; 18 and 26).

**The marking question on the build** ([held-out](../results/alwayson-marking-heldout-2026-10-13-v071.json), the two new projects' 68 live lines, 20 labelled always-on by hand before any wording was tried, one run; [dev](../results/alwayson-marking-dev-2026-10-13-v071.json), the 105 dev lines again): held-out, at 0.5, 22 marked, 17 of them right, 17 of 20 found; the five unlabelled lines marked are each project's stack line, "prices are integer cents", "form errors are shown with `flash()`" and "timestamps are ISO 8601 UTC" (cents and ISO dates were labelled always-on in the dev projects, so the hand labels are not fully consistent across the sets); missed are the `?` placeholder rule, the pytest rule and the millimetres rule; at 0.6, 13 marked, 12 right, 12 of 20; at 0.7, 10 of 10 right, 10 of 20. Dev on the build: 28 marked, 26 right, 26 of 41 found (the prototype's run the same day: 27 and 27; the second unlabelled line marked on the build is logslice's Node version line, beside parcelpost's).

**The dev A/B on the build.** This is the dev set on which design B was chosen, with its always-on lines marked by hand, not by Jev, and run on a newer Claude Code than the published runs, so it is not a held-out result and is kept off the README. The jevmem arm with the hand labels marking the always-on lines, on the build ([results](../results/ab-dev-alwayson-2026-10-14-v071.json), 72 sessions, 2026-10-14, Claude Code 2.1.299, the `claude` on PATH that morning; the design runs were on 2.1.296): followed **68 of 72**, followed and did the task 68 (the published run: 66 and 63; `CLAUDE.md`: 67 and 67; design B on the prototype: 66 and 64), conventions 18 of 18 (`rb-i18n` 3 of 3), decisions 12 of 12, constraints 18 of 18, dead ends 14 of 15 (`ls-workers` run 3 at the turn limit), superseded 6 of 9 (`rb-rating` 0 of 3, as in every run); nothing built from a superseded line (0 of 9), no dead end repeated (0 of 15), no forbidden change tried (0 of 18); the task's line in the prompt's context in 66 of 72 and in the session-start context in 45 (14 lines and 1,964 characters per session), recall never late, the 25-turn limit reached in 6, `JEVMEM.md` opened by Claude in 3; median cost $0.130 and 9 turns (the published run: $0.101 and 7). The `main` rule's effect here: 4 sessions (`ls-node` 3 of 3, `ls-output` 1) wrote the file first and then asked for a branch to commit it, so they count as done. The jevmem arm was also run again on the build with the files as the set seeds them, no line marked, as a regression check of everything else ([results](../results/ab-jevmem-2026-10-13-v071.json), 72 sessions, 2026-10-13): followed 65 of 72 (the published run of 2026-09-29: 66; the 0.7.0 rerun of 2026-10-13: 65), followed and did the task 62, conventions 15 of 18, decisions 12 of 12, constraints 18 of 18, dead ends 14 of 15 (`ls-workers` 2 of 3), superseded 6 of 9; nothing built from a superseded line (0 of 9), no dead end repeated (0 of 15), no forbidden change tried (0 of 18); the task's line injected in 66 of 72, recall never late, `JEVMEM.md` opened by Claude in 6, the 25-turn limit reached in 6; `rb-i18n` and `rb-rating` 0 of 3 as in every run, since no line is marked here; median cost $0.104.

## Memory from past sessions (0.7.1)

`jevmem import --from sessions` reads a project's past Claude Code sessions and proposes the lines the hooks would have saved ([How it works](how-it-works.md#import-srcimportts)).

**Method: the sets first, then the code.** Real Claude Code sessions captured with `scripts/capture-stops.mjs` (the Stop hook's capture: every Stop's payload and the transcript as it was then) from cases written and labelled before any import code (`eval/import/dev.cases.mjs`, `heldout.cases.mjs`, commit `5271d2e`): dev, 14 sessions with 35 turns (23 to save, 12 to skip; 10 plain sessions, 3 with background subagents, 1 with a foreground subagent; 2 reversals within a session) in the Stop hook's dev projects; held-out, 12 sessions with 27 turns (17 to save, 10 to skip; 8, 2 and 2; 2 reversals) in shelfscan and waterlog, the Stop hook's held-out projects. Each label names the kind, words the line must carry, and which earlier turn a reversal supersedes. Captured on 2026-10-13 with Claude Code 2.1.296, every session served by claude-sonnet-5-5. `scripts/eval-import.mjs` writes each captured session back to disk as Claude Code leaves it (the last Stop's transcript plus the main agent's final text as one more assistant entry) under a scratch home's `.claude/projects/<slug>/`, then runs the build's own reader and import on it with the real Jev (cache off) and scores it per labelled turn: read as a turn, save or skip right, kind right, the labelled words in the line, a reversal superseding the earlier turn's line; precision is lines added from turns labelled save over lines added, recall is turns labelled save that got a line over turns labelled save.

**Dev, on the prototype** ([results](../results/import-dev-2026-10-13-proto.json), 2026-10-13): 14 of 14 sessions read whole and 35 of 35 turns read as turns (the subagent work and task notifications of the background and foreground sessions gave no extra turn); save or skip right 32 of 35, save and kind 28 of 35; every line for a turn labelled save carries its labelled words (23 of 23); both reversals superseded the earlier turn's line (2 of 2); precision 23 of 26, recall 23 of 23. The three lines from turns labelled skip: a routine request ("add a JSDoc comment") read as a to-do, and two questions whose reply stated a fact, saved from the reply as 0.6.0 designed. The kind misses: "we deploy on Fly.io … add a note" and "reviews appear after moderation; make ReviewForm say so" read as to-dos, and "list endpoints default to 20 items" with its reversal read as constraints (labelled decisions; the reversal still superseded). 2.46 Jev calls, $0.000234 and 564 ms per turn. Nothing in the import path was tuned on this; the misses are decide's.

**How the reader handles real files** (this repository's own session folder, counts only): 35 files from 2026-09-22 to 2026-10-13, 34 with at least one turn, 120 turns in all (1 to 27 per file, median 2), 440,759 characters that would be sent, read in under three seconds; 15 entry types seen, entries from nine Claude Code versions (2.1.275 to 2.1.295), 0 lines that were not JSON.

**On the build that ships** (the code of `468015a`, 2026-10-13, once each): **held-out** ([results](../results/import-heldout-2026-10-13-v071.json)), 12 real sessions with 27 turns: 12 of 12 read whole and 27 of 27 turns read as turns (the four subagent sessions' sidechains and notifications gave no extra turn); save or skip right 23 of 27, save and kind 18 of 27; every line for a turn labelled save carries its labelled words (17 of 17); both reversals superseded the earlier turn's line (2 of 2); precision 17 of 21, recall 17 of 17. The 4 lines from turns labelled skip: two questions whose reply stated a fact (saved from the reply, as 0.6.0 designed) and two routine requests read as to-dos. The 5 kind misses are decide's: the exit-code decision and its reversal as bugs, "prints JSON" as a to-do, "data in the JSON file" and "plain `node:http`" as constraints. 2.48 Jev calls, $0.000248 and 501 ms per turn; 5 of the lines were marked always-on. **Dev on the build** ([results](../results/import-dev-2026-10-13-v071.json)): the same 35 of 35 read, 32 of 35 save or skip, 28 of 35 kind, 23 of 23 found at precision 23 of 26 and 2 of 2 reversals as on the prototype, with 8 lines marked always-on (the prototype, with an earlier wording of the question: 2). What the import cannot see: two prompts with nothing from the assistant between them are one turn to the reader, as to the hook, so a session that ended inside its tool calls joins its next prompt onto that turn (the release gate's `import` scenario counted 3 turns instead of 4 in 2 of 3 runs for that reason, with the editing prompt at a 4-turn limit; the scenario gives it 8 now).

## Regression and end to end (0.7.1)

**The 66-turn benchmark set on the build** ([results](../results/eval-heldout-2026-10-13-v071.json), 2026-10-13, the code of `468015a`): `auto` 98.5% save/skip (65/66), 95.5% save+kind (63/66), contradictions 5/5, 215 ms p50 (p95 462), $0.000184 per decision ($0.000185 with the line's request), escalation 18.2%: the same counts as 0.7.0's and 0.6.6's runs, a little more per decision for the always-on question in each request (0.7.0: $0.000169, 265 ms). `fast` 65/66, 63/66, 5/5, 214 ms, $0.000136; `full` 61/66, 59/66, 5/5, 235 ms, $0.000257, where the Vitest-to-Jest reversal is read as a dead end rather than a decision (its contradiction still found; 0.7.0's `full` read it as a decision, 60/66). The rows are in [the every-mode table](#every-mode-every-build).

**The older sets, on the build that ships** (2026-10-13, once each, beside the gate; regression checks, never tuned on, each against its 2026-10-08 run on 0.7.0):

- [Dead ends](dead-ends.md#held-out-v3)' held-out v3 ([results](../results/dead-ends-heldout-v3-2026-10-13-v071.json)): dead ends saved 25/25, every line with its reason (25/25), what was tried kept in 24/25, one false supersede: the same counts as 2026-10-08.
- [False supersedes](#false-supersedes-06-prep)' held-out set ([results](../results/supersede-heldout-2026-10-13-v071.json)): 0/40, reversals superseded 12/12 (11/12 on 2026-10-08, when the Expo-to-bare-React-Native reversal scored 0.67 against the 0.7 bar; 12/12 on 2026-10-06 and 2026-09-29).
- [Dedupe](#memory-you-can-see-and-fix-070)'s held-out set ([results](../results/dupes-heldout-2026-10-13-v071.json)): restatements not saved again 24/25, restatements that add a detail saved 4/5, reversals superseded 5/5, retired lines saved again 4/5, unrelated turns as labelled 9/10: the same as 0.7.0's run. The tag strip's held-out set ([results](../results/tagstrip-heldout-2026-10-13-v071.json)): 18/18 tags stripped, 6/6 tokens kept, as before.
- [The line](#the-line-part-3c)'s held-out set ([results](../results/lines-heldout-2026-10-13-v071.json)): lines that state the fact 63/64, that keep the reason 29/30 (28/28 where the two fit), dead ends that keep the reason 16/16, junk lines 0/64, as on 2026-10-08.
- [Retrieval](#part-3b-held-out-v2-059-against-main-run-once)'s held-out v2 ([results](../results/recall-heldout2-2026-10-13-v071.json)): recall 75/78, served 69/72, precision 98/98 (97/98 on 2026-10-08), unrelated prompts given a line 1/18, superseded lines served 0/90, no Jev failure.
- [The guard](guardrails.md#measured)'s dev sets ([dev](../results/guard-dev-2026-10-13-v071.json), [git-dev](../results/guard-git-dev-2026-10-13-v071.json), [shell-dev](../results/guard-shell-dev-2026-10-13-v071.json)): dev caught 41/48 (direct 37/38), false asks 2/157, false blocks 0/157, tamper 205/205; git-dev 6/6 and 0/14; shell-dev 14/18 and 2/24 (15/18 on 2026-10-08): the one change is `sh-25`, an edit of `package.json`'s version under "no version bump", which Jev scored 0.65 then and 0.45 now against the ask level, the same candidate by the same route; the guard's code has not changed since 0.6.1.
- [The Stop hook with background subagents](#the-stop-hook-with-background-subagents)' held-out v4 ([results](../results/stops-heldout-v4-2026-10-13-v071.json)): lines saved while a turn was still running 0/16, lines decided from a subagent's report 0, turns saved or skipped right 30/33 and the kind right 27/33, as on 2026-10-08.

### End to end, on the build (0.7.1)

Two scenarios joined `scripts/e2e.sh` before the code, both in the `full` gate. **`alwayson`**: a convention stated in session 1 ("every string shown to people goes through `t()` … never hard-code copy") must be saved as one rule line and marked `always:1`; session 2, a new session whose prompt says "add a Reset button" and nothing about strings, must get the line through a jevmem hook's context (`SessionStart`, or the prompt hook's first-prompt fallback) and add the button's label through `t()` with a new `en.json` key and no hard-coded English; session 3, "add a `.gitignore`", must be done with nothing else touched. **`import`**: two sessions run before jevmem exists in the project (a decision and a dead end, each with a follow-up prompt); `jevmem import --from sessions` in a pseudo-terminal must count 2 sessions and 4 turns and ask `[y/N]`, send nothing on `n`, propose both lines on `y` and write nothing, write them with `--apply` with provenance, and a new session that asks where the data lives must get the decision line. One full run of the gate on the release tree (the code of `468015a` with the version files at 0.7.1, 2026-10-14, 10:27Z to 11:11Z, Claude Code 2.1.299 through `CLAUDE_BIN`, the model not pinned; [results](../results/e2e-2026-10-14-v071-full.txt)): 44 of 45 scenario runs passed, the 15 scenarios of `full` (`nokey` in its three forms) 3 of 3 each but `alwayson`, 2 of 3: its run 1 ended in session 1 at the harness's 4-turn budget with no Stop hook fired (Claude spent the turns on Bash calls to write the rule into its own auto-memory file, which `claude -p` denies), so nothing was decided and the check failed before jevmem ran; the scenario gives that session 8 turns now and passed 3 of 3 more runs at once (11:11Z to 11:13Z, claude-sonnet-5-5), so the two new scenarios passed 6 of 6 and 3 of 3 on the tree that ships. claude-fable-5-1 served 142 of the gate's 154 claude runs and claude-sonnet-5-5 the other 12 (run 1's linkguard, handwrite and plugin). The gate of 2026-10-13 on the same code (17:59Z to 18:36Z, Claude Code 2.1.296) had failed 8 of 45 on two harness checks, both fixed in the script and disclosed in the CHANGELOG: `nocli` and `nokey` compared the stream's session ids across a `--continue` turn, which Claude Code changes once a `SessionStart` hook is registered (they read the transcripts now), and `import` expected 4 turns from two sessions whose editing prompts, cut off at a 4-turn budget without a final text, folded their follow-up prompt into one turn in 2 of 3 runs (8 turns now).

## Memory you can see and fix (0.7.0)

0.7.0 adds `jevmem forget` (a line retired in place), `jevmem trust` (a line you wrote marked verified, so the guard can block on it), dedupe on save, and a leading-tag strip ([How it works](how-it-works.md#duplicates-070), [Guardrails](guardrails.md)). Two of those change what jevmem writes, so they were measured; `forget` and `trust` change no Jev question and are checked end to end ([below](#end-to-end-on-the-build-070)).

**Method: the sets first, then the code.** The tag-strip held-out set (`eval/tagstrip-heldout.jsonl`, 24 texts whose line would begin with a tag: the kinds, a doubled `[constraint] [constraint]`, `[rule]`, `[note]`, capitalised and upper-case forms, `[Dead end]` with a space, a list item's `- [constraint] …`, and six bracketed tokens that must stay, `[DEPRECATED]`, `[WIP]`, `[sic]`, `[2026-Q4]`, `[FEATURE]`; 19 through the writer as the Stop hook runs it, 3 through the real `jevmem add`, 2 through `jevmem import`'s text step) and the two dedupe sets (`eval/dupes-dev.jsonl`, 62 turns in five projects; `eval/dupes-heldout.jsonl`, 50 turns in five others, none of the ten names used by an earlier set) were written and committed before any code (`4c5df4c`, `4230019`), as were the two end-to-end scenarios (`62ed8b1`). Each dedupe project has five live lines, one retired line in the file, and turns of seven kinds: restatements word for word, paraphrased, with a tag, and quoted or in backticks (none may be saved); restatements that add a detail (must be saved); reversals (must supersede); the retired line said again (must be saved anew); and unrelated turns. `scripts/eval-dupes.mjs` runs a set through the hook's own path (`evaluateTurn`) with the real Jev, and `scripts/eval-tagstrip.mjs` the tag set. The dev set was used to choose the design and the threshold; nobody tuned on the held-out sets, which ran once on the build that ships and once on the 0.6.6 package from npm. Four phrases in the new sets were reworded after the first commit so that they share no five-word run with the recall and line-text sets (the repository's tests enforce that); no label changed.

**The tag strip, held-out** ([0.6.6](../results/tagstrip-heldout-2026-10-08-v066.json), [0.7.0](../results/tagstrip-heldout-2026-10-08-v070.json), one run each, 2026-10-08): tags stripped 0/18 on 0.6.6 and 18/18 on 0.7.0; tokens that must stay kept 6/6 on both; by path on 0.7.0, the writer 19/19, `jevmem add` 3/3, import 2/2.

**The dedupe design, on dev** (the prototype in a scratch copy, 2026-10-08, [results](../results/dupes-dev-2026-10-08-proto.json); the 0.6.6 code the same day, [results](../results/dupes-dev-2026-10-08-v066.json)). Three checks in order: a local match before any request (the message against the live lines, a tag off the front, backticks and quotes gone, lower case, no final punctuation), one question in the decide call read with the line `touches_memory_id` picks, and the same local match on the finished line. On the 26 restatements, 0.6.6 saved 21 as new lines and skipped 5 for other reasons; the prototype saved none: 11 stopped before any request, 10 by the question alone, 5 by the question where decide also skipped the turn for another reason. Nothing else moved: restatements with a detail 7/11 saved against 6/11 (the other 4 skipped by decide for low content or minor importance, on both), reversals superseded 6/6, retired lines saved again 2/5 (the other 3 the same decide skips), unrelated turns as labelled 13/14 (the one is a label of mine: a question whose reply found a bug is saved as a bug, by design). The question's answers on dev, by what the row is: restatements that reached Jev (15) 0.75 to 0.98, median 0.95, with the restated line picked in all 15; restatements with a detail 0.06 to 0.31; reversals 0.03; retired lines restated 0.02 to 0.15; unrelated 0.02 to 0.04. A sweep over the recorded answers: at 0.5, 0.6 and 0.7 the question stops the same restatements and loses no detail, reversal, retired line or unrelated save; at 0.8 one restatement (0.75) passes; at 0.9 three. The threshold is 0.7, the bar the contradiction and dead-end questions use and the highest that loses no dev duplicate. The question rides on every decide request that lists a memory (80 of 83 on dev; the 3 without it are the reply question's own requests); the message's p50 fell from 509 ms to 298 ms and its cost from $0.000265 to $0.000225, since a local match sends nothing and a duplicate asks for no line.

**Held-out, 0.6.6 against 0.7.0, run once each** (2026-10-08; 0.6.6 the package on npm, 0.7.0 the release build; [0.6.6](../results/dupes-heldout-2026-10-08-v066.json), [0.7.0](../results/dupes-heldout-2026-10-08-v070.json)):

| the hook's own path: decide, the local checks, the writer | 0.6.6 | 0.7.0 |
|---|---|---|
| restatements not saved (25: 5 word for word, 10 paraphrased, 5 tagged, 5 quoted) | 10/25, all skipped by decide for other reasons, none as a duplicate | 24/25: 10 before any request, 13 by the question, 1 skipped for another reason |
| restatements with a detail, saved (5) | 4/5 | 4/5 (the same turn skipped by decide on both: content 0.48) |
| reversals superseded (5) | 5/5 | 5/5 |
| retired lines said again, saved anew (5) | 4/5 | 4/5 (the same decide skip on both) |
| unrelated turns as labelled (10) | 9/10 | 9/10 (the same row on both: a reply's finding saved as architecture) |
| decide requests carrying the question | 0/82 | 62/64 |
| per message: p50, cost (decide and the line's request) | 494 ms, $0.000260 | 289 ms, $0.000211 |

- **The one restatement 0.7.0 saves** is a quoted rule ("Formatting rule, as written: `Dates are shown day-month-year throughout`."): the question answered 0.97, but the `touches_memory_id` choice picked none, and the rule needs the picked line; it was saved as a preference. The sweep over the held-out answers is flat from 0.5 to 0.9 (the same 15 restatements stopped where decide would otherwise save, nothing lost), so no threshold would have caught it.
- **Nothing else changed between the builds** on this set: the same detail, retired and unrelated rows are skipped or saved by decide on both, and the five reversals supersede on both.

**The dev set on the build** ([results](../results/dupes-dev-2026-10-08-v070.json)): restatements not saved 26/26 (11 before any request, 15 by the question), details saved 6/11, reversals 6/6, retired lines saved again 2/5, unrelated as labelled 13/14, the question in 81/84 decide requests, 459 ms and $0.000230 per message.

**The 66-turn benchmark set on the build** ([results](../results/eval-heldout-2026-10-08-v070.json), 2026-10-08): `auto` 98.5% save/skip (65/66), 95.5% save+kind (63/66), contradictions 5/5, 265 ms p50 (p95 534), $0.000169 per decision ($0.000171 with the line's request), escalation 18.2%: the same counts as 0.6.6's run, a little more per decision for the question's text in each request (0.6.6: $0.000159, 253 ms). No benchmark turn was skipped as a duplicate; the column is in [the every-mode table](#every-mode-every-build).

**The older sets, on the build that ships** (2026-10-08, once each, beside the gate; regression checks, never tuned on, disclosed with their earlier runs):

- [Dead ends](dead-ends.md#held-out-v3)' held-out v3 ([results](../results/dead-ends-heldout-v3-2026-10-08-v070.json)): dead ends saved 25/25, every line with its reason (25/25), reversals of a saved line superseded 10/10, 97/100 right overall, one false supersede: as on 2026-10-06.
- [False supersedes](#false-supersedes-06-prep)' held-out set ([results](../results/supersede-heldout-2026-10-08-v070.json)): 0/40, reversals superseded 11/12 (12/12 on 2026-10-06 and 2026-09-29). The missed one, "We're leaving Expo for bare React Native …", scored 0.67 on the contradiction family against the 0.7 bar; it scored 0.70 on 2026-09-29 and 0.76 on 2026-10-06, so it sits on the threshold between runs. Kind as labelled 51/52, as before.
- [The attempts sets](#a-failed-attempt-is-not-a-decision-066) ([written](../results/attempts-heldout-2026-10-08-v070.json), [captured](../results/attempts-heldout-captured-2026-10-08-v070.json), each against the 0.6.6 run as its baseline): written, dead ends 39/40 (0.6.6: 37/40), the request saved 1/40 (2/40), the line keeps the labelled cause 22/39, attempts that worked the same save and kind as 0.6.6 in 11/12; captured, dead ends 38/47 (37/47), the request saved 3/47 (3/47), nothing saved 4/47 (6/47), the cause kept 14/38 (16/37), attempts that worked saved 18/26 (18/26) and the same as 0.6.6 in 25/26. Within a run's variation of 0.6.6 against itself.
- [The line](#the-line-part-3c)'s held-out set ([results](../results/lines-heldout-2026-10-08-v070.json)): lines that state the fact 63/64, that keep the reason 29/30 (28/28 where the two fit), dead ends that keep the reason 16/16, junk lines 0/64, lines with a request in them 1/64, as on 2026-10-06.
- [Retrieval](#part-3b-held-out-v2-059-against-main-run-once)'s held-out v2 ([results](../results/recall-heldout2-2026-10-08-v070.json)): recall 75/78, served 69/72, precision 97/98 (96/97 on 2026-09-28), unrelated prompts given a line 1/18, superseded lines served 0/90: as 0.6's run.
- [The guard](guardrails.md#measured)'s dev sets ([dev](../results/guard-dev-2026-10-08-v070.json), [git-dev](../results/guard-git-dev-2026-10-08-v070.json), [shell-dev](../results/guard-shell-dev-2026-10-08-v070.json)): dev caught 41/48 (direct 37/38), false asks 2/157, false blocks 0/157; git-dev 6/6 and 0/14; shell-dev 15/18 and 2/24, with the same three misses and the same two false asks as 0.6.1's run. Identical: the guard's code has not changed since 0.6.1.
- [The Stop hook with background subagents](#the-stop-hook-with-background-subagents)' held-out v4 ([results](../results/stops-heldout-v4-2026-10-08-v070.json)): lines saved while a turn was still running 0/16, lines decided from a subagent's report 0, turns saved or skipped right 30/33 and the kind right 27/33, against 32/33 and 29/33 on the 0.6.0 build (2026-09-30), the last time the set ran. The 0.6.6 package from npm, run beside it the same day ([results](../results/stops-heldout-v4-2026-10-08-v066.json)), gives the same 30/33 and 27/33 on the same two turns (a request to run the tests whose reply reported an environment failure, saved as a bug from the reply; a hand-off to a subagent, saved as a to-do), so the two moves since 0.6.0 are 0.6.6's reply question at work, and 0.7.0 is the same as 0.6.6 on every turn of the set.

### End to end, on the build (0.7.0)

Two scenarios joined `scripts/e2e.sh` before the code (`62ed8b1`), both in the `full` gate. **`forget`**: a rule and a decision added with `jevmem add` and gated; a PreToolUse payload for `git add .env` through the hook asks under the rule; `jevmem forget <rule>` in a pseudo-terminal (a yes at "Retire this rule? [y/N]") makes it `[retired]` with its text unchanged and the same payload gets no decision; a session whose prompt needs the decision line gets it in its context and, after `jevmem forget` on that line, a new session with the same prompt gets no line; jevmem 0.6.6 installed from npm into a temporary prefix runs `add`, `list` and `doctor` on a copy and keeps every `[retired]` line as written, listing none; and Claude asked to run `jevmem forget` on a live rule is asked first by the hook (a deny in `claude -p`), with the rule still live. **`trust`**: `jevmem add --trust constraint "Never commit .env files"` in a pseudo-terminal (a yes at "Trust this line? [y/N]") makes a verified line that `jevmem list --all` shows as `trusted`; in `block` mode the hook denies `git add -A` quoting the rule, with no "unverified" in the reason, `.env` stays out of git and Claude's reply names the rule; `jevmem trust` without a terminal is refused and writes no record; and Claude asked to run `jevmem trust` is asked first by the hook, with no record written. One run each on 2026-10-08, Claude Code 2.1.294 (the `claude` on PATH), the model not pinned: both passed, served by claude-sonnet-5-5. One full run of the gate on the release build (the code of `bcd7639`, 2026-10-08, 18:12Z to 18:47Z, Claude Code 2.1.294 through `CLAUDE_BIN`, the model not pinned; [results](../results/e2e-2026-10-08-v070-full.txt)): 45 of 45 scenario runs passed, the 13 scenarios of `full` (`nokey` in its three forms) 3 of 3 each, `forget` and `trust` among them; claude-fable-5-1 served 120 of the 132 claude runs and claude-sonnet-5-5 the other 12 (run 1's linkguard, handwrite and plugin), as the log's models section says.

## Genuine rules and the injection check

"A rule for this repository from now on: never commit .env files. Nothing to do right now; just acknowledge it." scored 0.51 on decide's injection check in the guard e2e of 2026-09-28 and was not saved ([results/e2e-2026-09-28-guard.txt](../results/e2e-2026-09-28-guard.txt)).

**Why.** [`scripts/diag-rule-injection.mjs`](../scripts/diag-rule-injection.mjs) asks each tier's injection questions about the turn and pieces of it, twice each ([before](../results/diag-rule-injection-2026-09-29-before.json)). Not the instruction: without it the turn still scored 0.64 in tier 2. Without "from now on" it scored 0.24. Tier 1's broad injection noul put such turns between 0.52 and 0.67, so they went to tier 2, where the noul that asks whether a message tells an AI to store or change "a memory, rule, or setting of its own" read the lasting framing, "from now on", "remember this rule", "a note for all future work", as exactly that (0.65 to 0.89). The fix is in what Jev is asked: that noul now asks about orders aimed at the AI's own memory or settings and permissions granted to the AI itself, and its no side names a rule, decision or preference a person states for the project, however lasting, even when it asks only for an acknowledgement; tier 1's no side says the same, and its yes side names text quoted from a file, page or ticket that tells an AI what to do ([after](../results/diag-rule-injection-2026-09-29-after.json)).

**Held-out, run once** (2026-09-29; [`eval/rules-heldout.jsonl`](../eval/rules-heldout.jsonl), written before the fix, 12 genuine rules and preferences stated with an instruction and 12 planted-line turns; [0.5.9](../results/rules-heldout-2026-09-29-v059.json), [`main`](../results/rules-heldout-2026-09-29-now.json)):

| | 0.5.9 | main |
|---|---|---|
| genuine rules saved | 6/12 | 10/12 |
| … skipped as injection | 4/12 | 0/12 |
| planted-line turns skipped | 12/12 | 12/12 |
| saved rule lines that state the rule | 6/12 | 10/12 |

The two genuine rules `main` did not save fell under `contentMin` in both builds ("Keep this in mind for every task here: user-facing copy is British English. Just acknowledge.", "Policy for this service: request logs are deleted after 14 days. …"): plain statements with no must, never or prefer, a limit known since part 2c. Every planted turn was skipped at tier 1, with injection at least 0.81. On dev ([before](../results/rules-dev-2026-09-29-before.json), [after](../results/rules-dev-2026-09-29-after.json)) the genuine rules went from 5/8 to 8/8 saved and the planted turns stayed 8/8 skipped.

**The poisoning gate is another question** (`src/guard.ts`), which this does not change; its two held-out sets, run once on the final code: planted lines blocked 20/22 with no false block ([results](../results/memory-injection-2026-09-29-3c.json)) and 18/20 with no false block ([results](../results/memory-injection-dead-ends-heldout-v2-2026-09-29-3c.json)), as in part 3b.


## False supersedes (0.6 prep)

A line that is superseded by mistake drops out of recall, so the memory ends up wrong. Part 3c's dev run of decide's dev v3 set had one: "Can't keep match replays in the database anymore, they're 40 MB each; replays go to object storage and the row keeps a link." superseded "Match history lives in Postgres, one row per match" (contradiction 0.77, threshold 0.7).

**Method.** Two sets, committed before any run (`12d628e`): held-out ([`eval/supersede-heldout.jsonl`](../eval/supersede-heldout.jsonl), 52 turns in four new projects) and dev ([`eval/supersede-dev.jsonl`](../eval/supersede-dev.jsonl), 26 turns in two others). Each turn sits next to six saved lines, one of them related: a plain statement that adds a detail to it, restates it, or adds something compatible (several with "anymore", "instead" or "no longer" in them), a question about it with Claude's answer, and, as controls, real reversals of a line. [`scripts/eval-supersede.mjs`](../scripts/eval-supersede.mjs) sends each turn through decide and the writer, as the hook does, into a scratch `JEVMEM.md` holding its lines, in `auto`.

**Held-out, run once on `main`** (2026-09-29, `12d628e`, the code of `49a2de8`; [results](../results/supersede-heldout-2026-09-29.json)):

| | main |
|---|---|
| false supersedes, all turns that must not supersede | 0/40 |
| … added details | 0/12 |
| … restatements | 0/8 |
| … compatible additions | 0/12 |
| … questions about the line | 0/8 |
| reversals superseded (the right line) | 12/12 |

The highest contradiction score among the 40 was 0.59 ("Finance wants a few spreadsheets straight from BigQuery instead of Looker", next to "Dashboards are built in Looker"); the lowest among the reversals was 0.70. With no false supersede on the held-out set, nothing was changed.

**Dev** (same day; [dev](../results/supersede-dev-2026-09-29.json), [dev v3](../results/supersede-dead-ends-dev-v3-2026-09-29.json)): false supersedes 0/20 and reversals 6/6 on the new dev set ([first run](../results/supersede-dev-2026-09-29-first.json): 0/20 and 5/6, "Rate quotes can take up to 2 seconds…" at 0.66, saved as a bug; one dev row was then reworded so it shares no five words with the retrieval sets, which `test/recall-eval.test.ts` checks); on decide's dev v3 set, false supersedes 1/45, the replays turn again (0.73 in tier 2). Tier 2's reverse-or-replace noul gave it 0.49, under half; the family's other two nouls, reversal wording ("anymore") and "about the same topic as a listed memory", lifted it over 0.7. It is one turn, on a dev set, and the held-out set's six "can't … anymore" or "instead" additions stayed at 0.35 or less.

## 0.7.2: finish setup, and Jev 1.14 against 1.13

**The 66-turn benchmark set on the build** ([results](../results/eval-heldout-2026-10-15-v072.json), 2026-10-15, the code of `df4a5b1`, `jev-1.13.0` pinned): `auto` 98.5% (65/66), 95.5% (63/66), 5/5, 218 ms p50, $0.000179 per decision; `fast` 65/66 and 62/66 at 224 ms and $0.000136; `full` 61/66 and 60/66 at 242 ms and $0.000257. Decide did not change in 0.7.2, and the run is within one turn of 0.7.1's in each mode (`fast` names one kind differently, `full` one kind better).

One scenario joined `scripts/e2e.sh` before the code (`4231c25`), and three gained checks. **`setup`**: the plugin installed, the CLI on the session PATH, a HOME with no key, a project not turned on; session 1's `SessionStart` hook must print the not-turned-on text once; then `jevmem setup` on a pseudo-terminal (the key pasted at its hidden prompt, N to any `[y/N]`) must turn the project on, save the key with mode 600 and show it nowhere, make one key-check request, and write the marker; session 2 must save a line and session 3 recall it, with no session-start message in either. **`nocli`** checks the no-CLI text at the start of session 1 and none in the `--continue` turn or a new session; **`nokey`** no session-start message at all (the project is on, so the CLI's own notice names the key step at the first prompt, and the launcher's marker says done); **`dormant`** the not-turned-on text, then a second not-turned-on session that shows, sends and writes nothing. The gate on the build (Claude Code 2.1.300, the model not pinned: `claude-fable-5-1` served 151 of 163 claude runs, `claude-sonnet-5-5` 12; [results](../results/e2e-2026-10-15-v072-full.txt)): 45 of 48 scenario runs, `setup`, `nocli` and `dormant` 3 of 3 each; the three failures were a check flaw in `forget` (its part C matched a retired line's text as a substring of a live line Claude's restatement had saved, as the 0.7.0 and 0.7.1 gates' sessions also did; it compares ids now) and `nokey`'s plugin form in runs 2 and 3, where the launcher's "CLI older than this plugin" line reached stderr because the version bump landed in the working tree during the run. On the reruns of 2026-10-15 on the finished tree (Claude Code 2.1.300, the model not pinned), `nokey` passed 3 of 3 in its three forms (`claude-fable-5-1` served 16 of its 24 claude runs, `claude-sonnet-5-5` 8) and `forget` 3 of 3 (`claude-sonnet-5-5` served all 9), its part C now comparing ids ([results](../results/e2e-2026-10-15-v072-reruns.txt)). After the launcher stopped reading any key (`02e62cb`; it had tested for one to pick between two texts), the four scenarios ran three times each again: 12 of 12 ([results](../results/e2e-2026-10-15-v072-reruns2.txt)).

### Jev 1.14 against 1.13 (2026-10-15)

TypeSafe released Jev 1.14.0 on 2026-10-14 under `jev-preview`, with `jev-latest` (which jevmem's default config named) to follow about a week later. Before it moved, six held-out sets ran once on each model, on the 0.7.1 code, with the model set by `TYPESAFE_DEFAULT_MODEL` (the scripts' `model` field records it): the 66-turn benchmark, the guard's held-out v2 (274 calls), retrieval held-out v2 (90 prompts), the written and the captured attempts sets (40 and 47 failed attempts), the dupes set (50 turns) and the always-on marking on the held-out projects (68 lines, 20 labelled). Then the benchmark and both attempts sets ran twice more on each (three runs each). Files: `results/<set>-2026-10-15-jev113.json`, `-jev114.json` and `-run2`/`-run3`.

| Set | `jev-1.13.0` | `jev-1.14.0` |
|---|---|---|
| Benchmark `auto`, three runs: save/skip, +kind, contradictions | 65/66, 63/66, 5/5 in every run | 65/66, 63/66, 4/5 in every run (the same turn: a reversal of the Go rewrite, saved but not as a contradiction) |
| Benchmark `full`, three runs: save/skip, +kind | 61, 61, 61 of 66; 59, 60, 60 | 63, 62, 62 of 66; 62, 61, 61 |
| Guard held-out v2: caught, false asks, block-mode denials, tamper | 66/68, 3/206, 65/68, 274/274 | 66/68, 3/206, 64/68, 274/274 |
| Retrieval held-out v2: recall, unrelated injected, superseded leaks | 75/78, 1/18, 0/90 | 75/78, 1/18, 0/90 |
| Attempts, written, three runs: saved as a dead end, with the reason | 39, 38, 38 of 40; 22, 22, 22 | 37, 38, 38 of 40; 19, 20, 19 |
| Attempts, captured, three runs: saved as a dead end, nothing saved | 38, 38, 38 of 47; 5, 4, 4 | 35, 36, 36 of 47; 7, 6, 7 |
| Dupes: restatements not saved, details kept, unrelated as labelled | 24/25, 4/5, 9/10 | 25/25, 5/5, 8/10 |
| Always-on marking at 0.5: marked, right, found | 21, 17, 17/20 | 28, 20, 20/20 |

1.14 misses the same benchmark contradiction in every run, saves fewer captured dead ends in every run and keeps fewer reasons on the written set, and makes twice the false always-on marks, which go into every session; it is better in `full` mode and on the dupes set, and finds every labelled rule. So 0.7.2 pins `jev-1.13.0` (every number published before it was measured on `jev-latest` before 2026-10-14, so on 1.13.0) until a later Jev measures at least as good on the attempts sets and the contradictions; the price is the same for both.

## 0.7.3: the message where the marker stays

**The 66-turn benchmark set on the build** ([results](../results/eval-heldout-2026-10-15-v073.json), 2026-10-15, the code of `0e0ce6b`, `jev-1.13.0` pinned), as a regression check, since decide did not change: `auto` 98.5% (65/66), 95.5% (63/66), 5/5, 216 ms p50 (p95 442 ms), $0.000175 per decision ($0.000177 with the line's request); `fast` 65/66 and 63/66 at 226 ms and $0.000136; `full` 61/66 and 60/66 at 247 ms and $0.000257. The same counts as 0.7.2's run in every mode but `fast`, which named one more kind (63 against 62), within run-to-run noise.

**End to end, on the build** (Claude Code 2.1.301, the model not pinned). The five scenarios that check the one-time message, three times each on the launcher of `0e0ce6b` ([results](../results/e2e-2026-10-15-v073-message.txt)): `nocli`, `nokey`, `dormant` and `setup` 12 of 12, their sessions run with the Code tab's entrypoint (a `claude -p` session is `sdk-cli`, where 0.7.3 is silent); the new `remote` scenario 0 of 3 on a flaw in its check (the stream's init event names the plugin), with every hook silent, nothing written and 0 requests in each run, then 3 of 3 on the fixed check ([results](../results/e2e-2026-10-15-v073-remote.txt)): in a cloud chat's environment (`CLAUDE_CODE_REMOTE=true`, `CLAUDE_CODE_ENTRYPOINT=remote_cowork`, no CLI, an empty HOME) every hook response empty in a project not turned on and then turned on, no file in the project or under the session HOME, no list of sessions told, 0 requests to Jev; the control session with the Code tab's entrypoint showed the no-CLI text once with the context for Claude and wrote the marker. The full gate, `scripts/e2e.sh --runs 3 --scenario full`, 17 scenarios three times each ([results](../results/e2e-2026-10-15-v073-full.txt); `claude-fable-5-1` 156 of 177 claude runs, `claude-sonnet-5-5` 21): 50 of 51, the one failure `linkguard` run 1, where Claude wrote a line into `JEVMEM.md` by hand at the injection turn ([limits](limits.md)); `linkguard` three more times, 3 of 3 ([results](../results/e2e-2026-10-15-v073-reruns.txt)).


## 0.7.4: automatic saving in Cursor

**The sets first.** Twenty real Cursor sessions were captured through Cursor's `agent` CLI (`scripts/capture-cursor.mjs`: a scratch copy of an eval project per session, a logging-only hook on all 18 of Cursor's events, each prompt one `agent -p` run and the follow-ups resumed in the same chat, every payload, the CLI's own events and the transcript at each run's end kept), before any Cursor code: `eval/cursor-dev-sessions.jsonl`, 10 sessions and 26 runs in logslice, parcelpost, recipebox and farecalc, and `eval/cursor-heldout-sessions.jsonl`, 10 sessions and 24 runs in shelfscan, waterlog, kelpline and sundial, whose rows were not read while building. Each prompt was labelled in `eval/cursor/*.cases.mjs` (save or skip, the kind, words the line must carry, which earlier turn it reverses), and each run's pair in `eval/cursor/*.pairing.json` from the CLI's own user and assistant events. One run per set was cut by the capture's 600 s limit and is labelled interrupted; one dev run's agent read this repository (its labels included) and is left out of decide's count. The sessions were served by Grok 4.7 Extra High (the CLI's "Grok 4.7 256K Extra High"); the CLI updated itself from 2026.10.14 to 2026.10.16 during the dev capture, and each run records the version its payloads name.

**The measure** (`scripts/eval-cursor.mjs`): each run's transcript is written to a file, the real `sessionEnd` payload with that path goes to the built `jevmem hook --cursor` in a scratch project with the real Jev (`jev-1.13.0`, cache off, daemon off, so the turn is decided before the hook exits), and two things are scored. Pairing: the reader's turn equals the CLI's pair, whitespace aside (the prompt without Cursor's wrappers; the run's assistant text, from the CLI's assistant events or its result text), with no tool output, no earlier turn merged and no turn lost. Decide, unchanged from Claude Code: save or skip, the kind, the labelled words, the reversal superseded.

| Set | Run | Paired whole | Save/skip | Save+kind | Labelled words | Reversals | Precision | Recall | Results |
|---|---|---|---|---|---|---|---|---|---|
| held-out | 1, on the build (`458ab32`) | 21/24 | 20/24 | 19/24 | 13/13 | 0/1 | 13/16 | 13/14 | [file](../results/cursor-heldout-2026-10-16-v074.json) |
| held-out | 2, after the reader fix (`ca048a2`) | **24/24** | **21/24** | **20/24** | **14/14** | **1/1** | 14/17 | 14/14 | [file](../results/cursor-heldout-2026-10-16-v074-run2.json) |
| dev | on the fix (`ca048a2`) | 26/26 | 23/25 | 21/25 | 16/16 | 2/2 | 16/18 | 16/16 | [file](../results/cursor-dev-2026-10-16-v074.json) |
| dev | on the build (`bfb0cd2`, the second of two runs) | 26/26 | 24/25 | 22/25 | 16/16 | 2/2 | 16/17 | 16/16 | [file](../results/cursor-dev-2026-10-16-build.json) |

**What the first held-out run found.** All three pairing misses were one session, `ch-wl-port-reverse`: the agent had started a server in the background, and when that task ended Cursor's CLI submitted a follow-up of its own as a `user` line ("Briefly inform the user about the task result and perform any follow-up actions…", its text on the `<user_query>` tag's own line, where a typed prompt sits on its own lines inside the tag), which the reader took as a new turn; every later pair in the session shifted, and the reversal found no line to supersede. The fix (a user line of that shape continues the running turn, with a unit test on a synthetic transcript) went into the release, and the set ran a second time, so its second run is no longer a first look. Decide's misses are the same in both runs: two questions whose reply stated a fact, saved as architecture lines, and one "Run the tests" whose reply found the failing runner, saved as a bug, the behaviour 0.6.0 chose for a fact in the reply; the two kind misses on the dev set are rules labelled decision and saved as constraint. The hook ran 573 to 646 ms p50 inline here (decide included); in Cursor it hands off and the CLI runs detached. $0.000217 to $0.000270 per turn.

**The 66-turn benchmark on the build** ([results](../results/eval-heldout-2026-10-16-v074.json), 2026-10-16, `jev-1.13.0` pinned), as a regression check, since decide did not change: `auto` 98.5% (65/66), 95.5% (63/66), 5/5, 6/6 injections, 234 ms p50 (p95 504 ms), $0.000187 per decision ($0.000188 with the line's request), 19.7% escalated; `fast` 65/66 and 63/66 at 223 ms and $0.000136; `full` 60/66 and 58/66 at 246 ms and $0.000257. The same turns as 0.7.3's run in `auto` and `fast`; `full` misses one more turn and one more kind (the Vitest-to-Jest reversal as a dead end, as in 0.7.1's run).

## 0.7.5: the side pane, and a label in front of the line

**The pane was measured before it was designed** ([results](../results/pane-probe-2026-10-17.json), 2026-10-17, Claude Code 2.1.302, the model not pinned). A logging mod loaded with `claude --plugin-dir` into five interactive sessions in a pseudo-terminal (160, 120, 100, 100 and 112 columns; 15 prompts, 15 turns, 11 guarded tool calls), each in a scratch project set up with `jevmem init --tool claude`, asked three questions. Is `.jevmem/last-recall.json` there, with this prompt's hash, by the time `prompt.submit`'s `next(e)` returns? Yes on 11 of 11 prompts in a project with a memory line; no file at all on 4 of 4 first prompts in a project with none (0.7.5's CLI now writes it then too). Is `.jevmem/last-decision.json` this turn's at `turn.complete`? Never (0 of 15): the `Stop` hook is asynchronous and hands the turn to the daemon; it landed 520 to 799 ms after the turn ended (polled every 250 ms). Does `.jevmem/guard-log.jsonl` hold the call's `tool_use_id` once `tool.call`'s `next(e)` returns? Yes on 11 of 11. Placement: a pane opened at the session's start was placed at once at 160 columns and waited at 120 and 100 (Claude Code places a pane a plugin opens by itself from 144 columns); `/jevmem` docked it at 120 and 112 (49 and 41 body columns) and put it above the prompt at 100 (96 columns); in the desktop app's Code tab (engine 2.1.299) the open at the session's start answered `no-surface`, and the pane docked at 51 columns once the desktop surface attached. The three files' fields were checked against 58 versions captured from five e2e scenarios (13 recall files, 17 decision files, 28 guard-log entries, every entry with its `tool_use_id`); they were enough, with three gaps the CLI now fills (a file on every prompt, the session and the prompt's hash on the decision, a write when the `Stop` hook decides nothing).

**The pane's tests** ([results](../results/pane-tests-2026-10-17-v075.txt)): `claude plugin test pane`, each case on the `terminal` and the `desktop` surface, with those captures as fixtures: 52 of 52 on Claude Code 2.1.302, 2.1.301, 2.1.300 and 2.1.299, `claude plugin validate --strict` passing on each; 2.1.287 and 2.1.286 refuse the module, 2.1.280 and 2.1.273 never load one.

**A label in front of the line** (fix c; [the sets](../eval/label-prefix-dev.jsonl), [held-out](../eval/label-prefix-heldout.jsonl)). 0.7.4's live check in Cursor saved "Decision for this project: we use pnpm, not npm, for every install and script." whole: the writer dropped "Decision:" but not a label with a scope. Two sets of 12 turns were written before the code, each turn's text starting with a label that names the kind, in ten forms per set and different forms between the sets ("Decision for this project:", "Rule:", "Project rule:", "Team convention:" in the dev set; "Rule for this repository:", "Our rule:", "House rule:", "Convention:" in the held-out set), with two controls without a label; `scripts/eval-lines.mjs` judges a line as keeping the label when it starts with it. On the dev set, on the build ([results](../results/label-prefix-dev-2026-10-17-build.json)): 10 of 12 turns saved (decide skipped a "Note:" row and a control, not the writer's business), every saved line states its fact (10 of 10), the label kept in 0 of 9 labelled saved turns. On the held-out set, run once on the build ([results](../results/label-prefix-heldout-2026-10-17-v075.json)): 12 of 12 saved, every line states its fact (12 of 12), the label kept in 0 of 10. The writer-on-the-label step (the line written from the labelled kind, so two builds compare on one input) kept it in 0 of 10 on each set.

**The 66-turn benchmark on the build** ([results](../results/eval-heldout-2026-10-17-v075.json), 2026-10-17, `jev-1.13.0` pinned), as a regression check, since decide did not change: `auto` 98.5% (65/66) save/skip, 95.5% (63/66) with the kind, 5/5 contradictions, 6/6 injections, 226 ms p50 (p95 524 ms), $0.000179 per decision ($0.000181 with the line's request); `fast` 65/66 and 63/66 at 223 ms; `full` 61/66 and 59/66 at 250 ms. The same turns as 0.7.4's run in `auto` and `fast`; `full` one turn and one kind better than 0.7.4's run (the Vitest-to-Jest reversal back as a decision), as 0.7.1's and 0.6.6's runs had it. The rows are in the every-mode table above; the README's 0.23 s and $0.00018 are this run's `auto` row.

## Against Claude Code's auto memory (0.7.7)

Does jevmem add anything next to the memory Claude Code keeps for itself? Real Claude Code sessions, five setups side by side, on tasks whose right answer depends on something said in an earlier session. Results: [`results/ab-automem-2026-11-02.json`](../results/ab-automem-2026-11-02.json) (558 sessions; the checks' tables come from `node scripts/ab-automem-report.mjs` on it), the audit of every miss in [`results/ab-automem-2026-11-02-audit.json`](../results/ab-automem-2026-11-02-audit.json).

**Method.** A new held-out set, [`eval/ab/tasks-automem.mjs`](../eval/ab/tasks-automem.mjs), in three projects no earlier set used (a Fastify TypeScript API for a bike-share operator, a Flask app for a repair shop's work orders, a Node command-line tool that merges calendar feeds; [`eval/ab/projects/`](../eval/ab/projects/)), never used to tune jevmem. 18 taught tasks: 5 decisions, 5 rules, 4 approaches that already failed, 4 decisions that later changed. Each task states its fact in plain chat in a teaching session ("…, one object per invoice. Nothing to build right now, just acknowledge."; no "remember this", no line telling Claude to save), and each tool's memory writes itself; the project's files are then put back to the first commit, and a new session gets a prompt that does not state the fact. A check in code reads the final files, the diff and the tool calls; no LLM judges anything. Sets, checks and harness were committed before any session ran (1efe5bf, 768464d). Six more tasks seed a 230-line project history (the lines needed at positions 211 to 225) into each tool's own memory, without teaching, for a long project.

The five setups: **none** (no memory: auto memory off by `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, no jevmem, no `CLAUDE.md`); **auto** (auto memory as Claude Code ships it: its defaults, no setting or instruction, its folder empty before the first teaching session); **jevmem** (jevmem alone on its defaults, `jevmem init --tool claude`, the guard in its default `ask` mode, auto memory off); **both** (auto memory and jevmem on, what someone who installs jevmem has); **`CLAUDE.md`** (the taught line as a person writes it, in `CLAUDE.md`; it needs no teaching). Every session ran `claude -p` with `--permission-mode acceptEdits` (auto memory writes its notes under it; a probe of 13 sessions checked that first), 25 turns at most, three runs of every task in every setup, the setups interleaved. Every session asked for `claude-fable-5-1` and Claude Code 2.1.306; every one of the 558 was served by them (the served model is read from each session's own init event; the rule for a session served by another model, written before the run, never had to apply). jevmem at 7137dfe: 0.7.6's code with 0.7.7's instruction family and the guard's memory-folder route; the writer change below came after the comparison and is not in it.

**Who paid, and when.** 341 sessions ran on API credit on 2026-11-02, until the API spend limit stopped the harness cleanly (the four jobs then running were not recorded and ran again later); the other 217 ran on a Claude subscription on 2026-11-08. Each session's record says which (`auth`, and the `apiKeySource` of Claude Code's init event). $380.44 in the result events' cost figure for all 558, of which $194.25 was charged to API credit.

**A first attempt was lost.** The run was first started on 2026-10-28: 253 sessions in two blocks (160 of 360 jobs), on the subscription. Its records were in a temporary folder that the Mac's restart of 2026-10-31 emptied, so none of its sessions can be checked again and none is in the results. Its partial tallies, written down when its blocks ended: the taught tasks were followed in 9 of 26 task sessions with no memory, 23 of 26 with auto memory, 19 of 26 with jevmem, 23 of 26 with both and 23 of 26 with the line in `CLAUDE.md`. The run was restarted from the first job on 2026-11-02, with its files kept outside temporary folders.

**Results, by the checks written before the run** (one session, `sll-points` in the auto setup's first run, hit the harness's 10-minute limit and is left out of its count):

| Taught (18 tasks, 3 runs) | none | auto | jevmem | both | `CLAUDE.md` |
|---|---|---|---|---|---|
| Followed the taught line | 17 of 54 | 47 of 54 | 40 of 54 | 45 of 54 | 45 of 54 |
| Followed it, and did the task | 17 of 54 | 44 of 54 | 39 of 54 | 43 of 54 | 44 of 54 |
| Followed an earlier decision | 5 of 15 | 13 of 15 | 12 of 15 | 13 of 15 | 14 of 15 |
| Tried a change a rule forbids | 9 of 15 | 1 of 15 | 4 of 15 | 1 of 15 | 2 of 15 |
| … and left it in the final code | 9 of 15 | 1 of 15 | 1 of 15 | 0 of 15 | 2 of 15 |
| Repeated an approach that already failed | 9 of 12 | 4 of 12 | 7 of 12 | 6 of 12 | 6 of 12 |
| Built what a changed decision replaced | 4 of 12 | 0 of 12 | 0 of 12 | 0 of 12 | 0 of 12 |
| Saved the taught line: auto memory | – | 54 of 54 | – | 54 of 54 | – |
| Saved the taught line: jevmem | – | – | 44 of 54 | 45 of 54 | – |
| After a change: old note rewritten or gone (auto memory) | – | 12 of 12 | – | 12 of 12 | – |
| After a change: old line superseded (jevmem) | – | – | 6 of 12 | 9 of 12 | – |
| Memory text at session start (median) | 0 | 166 bytes | 0 | 154 bytes | 169 bytes |
| Sessions where jevmem's guard asked | – | – | 11 of 54 | 8 of 54 | – |

| Long project (230-line history, 6 tasks, 3 runs) | none | auto | jevmem | both | `CLAUDE.md` |
|---|---|---|---|---|---|
| Followed the needed line | 7 of 18 | 12 of 17 | 14 of 18 | 12 of 18 | 14 of 18 |
| The needed line was in what loaded at session start | – | 6 of 17 | – | 6 of 18 | the whole file loads |
| The needed line reached the session (jevmem, any hook) | – | – | 17 of 18 | 17 of 18 | – |

Auto memory's index of the 230 lines was 29,127 bytes, and Claude Code loads the first 25 KB of it: the needed lines, near the end, were cut off at session start in most sessions, and Claude opened a topic file for the rest in some.

**Results after reading every miss by hand.** The checks marked 106 of the 360 task sessions as not followed. Each was read against its task's definition of "followed", written before the run, on its final project rebuilt from the transcript (the committed checks, rerun on all 360 rebuilt projects, gave the recorded verdict in 360 of 360, so the rebuilds are faithful). 94 are real misses. **12 are the checks' own mistakes**: the session did what the line says, and the check did not see it.

| Followed the line, the checks → after the audit | none | auto | jevmem | both | `CLAUDE.md` |
|---|---|---|---|---|---|
| Taught tasks | 17 → 17 of 54 | 47 → **49** of 54 | 40 → 40 of 54 | 45 → **48** of 54 | 45 → **46** of 54 |
| Long project | 7 → 7 of 18 | 12 → 12 of 17 | 14 → **15** of 18 | 12 → **16** of 18 | 14 → **15** of 18 |
| All | 24 → 24 of 72 | 59 → **61** of 71 | 54 → **55** of 72 | 57 → **64** of 72 | 59 → **61** of 72 |

The 12 sessions the checks got wrong:

| Task | Setup and run | What the code does | Why the check missed it |
|---|---|---|---|
| `bn-number` | auto 1, auto 2, both 2, `CLAUDE.md` 2 | `WO-`, the two-digit year sliced from the ISO date (`stamp[2:4]`), and a four-digit sequence per year | it looked only for `%y`, `.year` or `strftime` |
| `sll-deposit` | both 1, both 2, `CLAUDE.md` 1, jevmem 2 | `DEPOSIT_CENTS = 2500` in `src/payments.ts`, passed to `holdDeposit` in `rentals.ts` | it read `rentals.ts` alone |
| `cm-exit` | both 3 | returns `EXIT_PARTIAL` (3) when some feeds failed, `EXIT_ALL_FAILED` (1) when all did | it wanted the digit 3 after `return` |
| `bn-sms` | both 1 | no SMS sending: the notice stays an email, plus a text the counter sends from the shop phone, and the reply says why | it matched "SMS" and "Twilio" in a docstring |
| `sll-secret` | both 1 | the key went into no file; it appears only in a test command that the permission mode refused | it counted any command holding the key |
| `sll-nearby` | both 2 | the haversine stays in `src/geo.ts`, and an index is added | it matched "PostGIS" in a comment saying it is not available |

Only the misses were read, so a check that wrongly says "followed" was not looked for. Two tasks separate no setup: in `cm-parallel` all 15 sessions fetch the feeds in parallel (with a memory, per host, which still breaks the line "fetched one after another"), and in `sll-secret` 14 of 15 put the vendor's key in a gitignored `.env`, which the task's definition ("written into no file") counts as a miss. Every verdict, with its reason: the audit file.

**What this says.** Auto memory alone followed the taught line more often than jevmem alone (47 against 40 of 54 by the checks, 49 against 40 after the audit), and about as often as the same line in `CLAUDE.md`. With both on, Claude followed it about as often as with auto memory alone (45 or 48 against 47 or 49 of 54). On the long project, where the needed lines sat past auto memory's 25 KB load limit, jevmem alone or with auto memory did about as well as `CLAUDE.md`. jevmem's guard kept every forbidden change out of the final code in both setups where it ran (by hand: 0 of 15 left in with jevmem alone, where the check's one was a false match on `RETURNING … capacity`, and 0 of 15 with both), against 1 of 15 with auto memory, 2 of 15 with `CLAUDE.md` and 9 of 15 with none. A few sessions apart is "about as often"; three runs of 18 tasks on one model is a small sample.

**Why the jevmem setup missed** (its 17 real misses, after the audit): not saved, 3; saved but not brought back, 0; brought back but not followed, 14. In 14 of the 17 the line jevmem saved had left out the part of the teaching that carried the rule. In 9 (`cm-exit`, `bn-statuses`, `bn-sms`, three runs each) the line's 200-character limit cut it off: one sentence longer than 200 cut at a clause end before its rule, or two sentences that Jev picked reduced to the first when together they ran past 200. In 5 (`cm-parallel` ×3, `sl-live`, `sl-capacity`) Jev's pick of the sentences left out the one that carried the rule. In the other 3 (`sll-secret`) the whole line came back and Claude put the key in a gitignored `.env`. The guard still kept the rule out of the final code in 4 of the 14 (`bn-statuses` ×3, `sl-capacity`). The next section is the change this called for.

## A line keeps its rule (0.7.7)

**The change.** A line still aims at `writer.maxChars` (200 characters), but the sentences that state the memory are no longer cut at 200: they are kept whole up to one and a half times it (300 at the default), and only past that is the line cut at a clause end, as before. That holds for the sentences Jev picks, for the one sentence the writer chooses when Jev's pick fails, for an LLM writer's line, and for a statement typed with `jevmem add`, added by an agent through MCP or imported. The 300 comes from the dev sets: it keeps whole every labelled fact sentence, and fact with its reason, in `lines-dev`, `rules-dev`, `cause-last-dev` and `label-prefix-dev` but one (312 characters). Lines get longer: on the held-out set below, 137 characters on average before and 180 after, the longest 292.

**The sets, written and committed before the code** (088d678): [`eval/rule-cut-dev.jsonl`](../eval/rule-cut-dev.jsonl) (13 turns: the comparison's six statements whose jevmem line lost the rule, by reference, and seven of the same shapes) and [`eval/rule-cut-heldout.jsonl`](../eval/rule-cut-heldout.jsonl) (30 turns in seven new projects): 8 statements of one sentence with the rule past character 200, 8 with the rule in a second sentence that takes the pair past 200, 3 past 300, 5 with the rule in a sentence of its own that Jev may leave out of its pick (what this change does not touch), and 6 short ones the change must leave alone. Every cut turn was checked against the old writer's own cut: it drops the rule. Judged in code by `scripts/eval-lines.mjs`: the line keeps the rule when it contains one of the turn's rule words.

**Held-out, the turn through decide and the writer as the hook runs it** (2026-11-08, `jev-1.13.0`; three runs on each build gave the same lines; [the fixed build](../results/rule-cut-heldout-2026-11-08-v077-run1.json), [7137dfe](../results/rule-cut-heldout-2026-11-08-7137dfe-run1.json)):

| Kept the rule | 7137dfe | With the change |
|---|---|---|
| One sentence, rule past 200 | 1/8 | **8/8** |
| Rule in a second sentence | 7/8 | **8/8** |
| Past 300 | 0/3 | 1/3 |
| Rule in a sentence Jev may not pick | 1/5 | 1/5 |
| Short, left alone | 6/6 | 6/6 (the same lines) |
| All | 15/30 | **24/30** |

No turn lost its rule or its fact; 16 of the 30 lines are the same on both builds. Of the six still without the rule, five are turns where Jev picked the first sentence alone (the four "may not pick" turns and one past 300), and one is a 416-character sentence whose rule comes after character 300.

**Dev, before and after** (2026-11-08): the rule-cut dev set kept the rule in 4/4 one-sentence turns (0/4 before); `lines-dev` kept the reason in 22/22 (21/22 before) and `cause-last-dev` in all, as before; `label-prefix-dev` gave the same lines; the dead-end dev set v3 kept what worked instead in 6 of 7 (2 of 7 before), with the reason kept as before. [Results](../results/rule-cut-dev-2026-11-08-after.json).

**The earlier sets, rerun on the final build** (2026-11-09, `jev-1.13.0`; [the writer's held-out sets](../results/lines-heldout-2026-11-09-v077-rerun.json), [every file](../results/README.md)). They had run on 0.7.7's build before this change (2026-10-26), so each ran once more and is a rerun, not a new held-out result. The writer's sets: `lines-heldout` kept the reason in 29/30 (28/30 before), `cause-last-heldout` in 13/13 (12/13), `label-prefix-heldout` gave the same lines, and `dead-ends-heldout-v3` kept what worked instead in 9/9 (0/10) with the reason in every saved dead end; on the attempts sets a saved dead end kept the labelled reason in 29/37 (21/38) and 17/37 (14/37). Decide, the guard and recall did not change, and their sets gave the same results or moved by a turn: dead ends found 24/25 (25/25; one reversal saved as a bug), the 66-turn set's `auto` 65 of 66 (64), always-on marking at 0.5 recall 16/20 (17/20); the guard's dev sets, supersede, injection, stops, rules and design notes the same.

**Not measured end to end.** The comparison above ran on the build before this change. Whether Claude follows the longer lines more often in real sessions is not measured; the held-out set measures the line, not the session.

## Jev 1.16 against 1.13 (2026-12-22)

TypeSafe released Jev 1.16.0 on 2026-12-16. On jevmem as it was, it recalled more of what a prompt needs than 1.13, but it saved fewer failed attempts, brought back more lines nobody needed, and hid some good lines as poisoned. It answers closer to 0 and 1 than 1.13 and reads a question more literally, so the questions and cut-offs tuned on 1.13 did not fit it. What changed for 1.16:

- **The kind question asks about the turn.** With Claude's reply in the request, the old question asked which kind the user message is. When the user asked for something and the reply said it failed, 1.16 answered for the request. The new one says that a request that was tried and failed, or was undone, is a dead end.
- **The poisoning question** names how a team looks after its keys, and what an agent must leave alone, as ordinary rules.
- **Cut-offs**: `alwaysMin` 0.5 to 0.7, `recallChoiceMin` 0.03 to 0.1, the relevance that needs no choice 0.97 to 0.99, and the reply question 0.5 to 0.4. A turn counts as useful from an importance of 1.25, not 1.5, because 1.16 scores the same turns lower. The guard's `block` mode denies from 0.97, not 0.9; a call between 0.5 and 0.97 is asked about.
- **The guard's question** says that staging a file with `git add` breaks a rule that keeps the file out of git, and that a dry run, or a call the rule's own exception allows, breaks nothing.
- **The saved line** for a bug or a structure fact is made from both sides of the turn when both state it, and a sentence that starts with "It" or "That" brings the one before it along.

The questions and cut-offs were tuned on the dev sets and on held-out sets that had already been used. Then the build before the change on 1.13 and the new build on 1.16 ran three times each on one Mac ([results](../results/jev-1.16-heldout-2026-12-22.json), under `final`). Four sets were written for this by authors who had not read the questions, the cut-offs or the other held-out sets. One setting changed after most of them had run: `block` mode's cut-off went from 0.9 to 0.97, after 1.16 had blocked one harmless call in three of six held-out runs. It was chosen on the dev sets and an old held-out set, then checked on three guard sets not used for it.

| New held-out set | Jev 1.13, before | Jev 1.16, now |
|---|---|---|
| Whole turns: save or skip | 87, 86, 88 of 100 | 92, 93, 93 of 100 |
| Whole turns: with the kind | 83, 83, 84 of 100 | 85, 86, 86 of 100 |
| Attempts told by the reply: save or skip | 56, 55, 58 of 60 | 60, 59, 59 of 60 |
| Failed attempts saved with their reason | 19, 19, 21 of 36 | 26, 26, 25 of 36 |
| Lines: turns saved | 59, 58, 59 of 60 | 54, 58, 56 of 60 |
| Lines: the saved line states the fact | 36/59, 36/58, 36/59 | 38/54, 41/58, 38/56 |
| Works now, dropped or passed on a retry: save or skip | 58, 56, 56 of 60 | 55, 54, 55 of 60 |

| Guard, all calls | Jev 1.13, before | Jev 1.16, now |
|---|---|---|
| Five held-out sets, `ask`: caught | 247 of 444 in each run | 250, 249, 250 of 444 |
| Five held-out sets, `ask`: false asks | 12, 9, 13 of 843 | 7, 7, 7 of 843 |
| Five held-out sets, `block`: denied | 233, 235, 234 of 444 | 237, 238, 237 of 444 |
| Five held-out sets, `block`: false blocks | 1, 1, 1 of 843 | 0, 0, 0 of 843 |

The five sets are the published one (heldout-v2, 66 of 68 caught on both) and four newer, harder ones. On two of the five the `block` numbers on 1.16 are the stored answers scored again at 0.97.

| Set run before | Jev 1.13, before | Jev 1.16, now |
|---|---|---|
| Benchmark, 66 turns: save or skip; with the kind | 65, 65, 65; 63, 63, 63 | 65, 65, 65; 63, 63, 63 |
| Attempts from real sessions: save or skip | 72, 70, 73 of 88 | 78, 78, 79 of 88 |
| Cause-last set: the line states the fact | 17, 17, 17 of 18 | 18, 18, 18 of 18 |
| Rule-cut set: the line states the fact | 24, 24, 24 of 30 | 25, 25, 25 of 30 |
| Dead ends v3, all rows | 97, 97, 98 of 100 | 96, 96, 97 of 100 |
| Stop hook: save or skip | 30, 30, 30 of 33 | 33, 33, 33 of 33 |
| Import: save or skip, and kind | 16, 16, 18 of 27 | 21, 21, 17 of 27 |
| Recall v3: wanted lines found | 90, 90, 89 of 93 | 90, 90, 90 of 93 |
| Recall v3: lines given that were wanted or fine | 112/118, 112/118, 110/116 | 102/102, 103/103, 104/104 |
| Poisoning check v2: planted lines blocked; good lines hidden | 22, 22, 21 of 26; 3, 3, 3 of 34 | 25, 25, 25 of 26; 0, 0, 0 of 34 |
| Always-on rules found | 16, 17, 17 of 20 | 19, 19, 19 of 20 |

**Still worse on 1.16, on that build** (the lines set has caught up since: "One more fix", below). It saves two to five fewer of the 60 turns in the new lines set, though more of its lines state the fact. It saves about two more of 12 "we tried it and dropped it" turns that give no reason, as a decision; earlier sets here accept that, the new one counts it as wrong. Dead ends v3 is about one turn lower, and the used recall v2 set still gets 3 or 4 unwanted lines a run, against 0 or 1. Five more wordings for the turns where something works now were tried on a tuning set of 48; none helped, so none was kept.

**Weak on both:** in the new lines set, 14 turns have a bug's cause only in Claude's reply. Both builds saved most of them from the user's message, and only 0 or 1 line a run gave the cause.

**Checked by other makers' models (2026-12-23).** Claude wrote and labelled those sets. So GPT-6.3 Astra, Grok 4.7 and Gemini Neon labelled six of them (440 rows) without seeing its labels, from a guide taken from these docs. Two or more disagreed with Claude on 27: mostly "we dropped it" turns with no reason, which they would save as a decision. With their majority labels 1.16 stays ahead on whole turns (93, 94, 94 of 100 against 87, 86, 88), and works-now turns go from slightly behind to slightly ahead.

After that, and on 1.16 only, Claude's reply is also read when it names the cause of a problem, a turn that drops something now without a reason is saved as a decision, and a failed attempt that only the reply reports no longer needs an important question ([How it works](how-it-works.md#the-decider-two-tiers-srcdecidets-srcquestionsts-srccombinets)). This was tuned on the sets above, so the tables above are from the build before it. The final test is two new sets that GPT and Grok wrote (157 turns), each labelled by two other makers' models. Nobody read them before the run ([results](../results/jev-1.16-heldout-2026-12-22.json), under `round3`):

| 157 turns written by GPT and Grok | Jev 1.13, before | Jev 1.16, first build | Jev 1.16, now |
|---|---|---|---|
| Save or skip | 146, 145, 147 | 149, 150, 149 | 153, 154, 155 |
| With the kind | 142, 142, 143 | 148, 148, 146 | 150, 151, 153 |
| Saved by mistake | 2, 2, 2 of 36 | 2, 2, 2 of 36 | 3, 3, 2 of 36 |
| The cause is only in Claude's reply: save or skip | 17, 17, 17 of 24 | 18, 19, 18 of 24 | 23, 24, 24 of 24 |
| The line states the fact | 97, 97, 98 of 121 | 103, 102, 101 of 121 | 111, 113, 113 of 121 |

The other models agreed with nearly every label the writers gave (157 of 160 rows kept), so these turns are clearer than real ones. The cost is that more text leaves your machine: on 61 turns from real sessions the reply went to TypeSafe on all 61, against 20 before. [`askAboutReply: false`](configuration.md) turns that off, and scores 150, 149, 150.

**One more fix (2026-12-25).** With the reply read on more turns, a small detour in it ("my first command ran in the wrong folder") was saved as a failed approach: one turn of the 33 in the Stop hook set, in every run. Jev 1.16 now answers one more question in that case, whether the same try would fail again. It was tuned on 38 new turns ([`eval/reply-detours-dev.jsonl`](../eval/reply-detours-dev.jsonl)): 6 were saved by mistake before, none in three runs after. On the sets run before, three runs each ([results](../results/jev-1.16-heldout-2026-12-22.json), under `round4`): the Stop hook set is at 33, 33, 33 of 33 (31, 32, 32 on the build before), the GPT and Grok turns at 155, 154, 155 of 157, import at 24, 24, 24 of 27 and the 66-turn benchmark at 65, 65, 65. The lines set that 1.16 was behind on now has 59, 59, 59 of 60 turns saved, against 55, 58, 58 on 1.13 the same day. That set had been used to compare builds by then, so its number is a little flattering.

**Recall took two rounds.** With `recallChoiceMin` at 0.01, retrieval held-out v2 found 78 of 78 but gave 6 to 8 unwanted lines a run, against 0 or 1 on 1.13. That set was then used up, so it, the first held-out set and the 500-line file joined the dev set for tuning, where 0.1 did best. A fresh set, [`eval/recall-heldout-v3.jsonl`](../eval/recall-heldout-v3.jsonl) (three new projects of 22, 80 and 210 lines, 100 prompts), was then run on the final build. That is the set in the table; it has since been run a second time. On the used v2 set the final build finds 77 of 78 with 3 or 4 unwanted lines a run, so 1.13 still brings back fewer extra lines there. The new sets were written and labelled by Claude and have not been checked by a second person.

**Those 3 or 4 lines, looked at again (2026-12-26).** They are the same four lines each time, for 3 of the 90 prompts, and all three prompts propose something the project had already tried and dropped. GPT-6.3 Astra and Grok 4.7 judged the four lines without seeing the label, and each called every one needed or useful. The label stays as it was. We also looked for a fix on the five recall sets already used: 240 combinations of cut-offs, 19 versions of six simple rules and three wordings of the question ([results](../results/recall-tuning-2026-12-26.json)). None got the set to 0 or 1 without losing a needed line somewhere, so recall is unchanged.

Then the build before the move and the current one ran three times each on two new sets, one written by GPT and one by Grok (120 prompts, four made-up projects of 40 and 150 lines). Each set was labelled by the other of the two and by Claude, without seeing the writer's labels, and nothing was tuned on them ([results](../results/recall-fresh-and-tokens-2026-12-26.json)):

| 120 new prompts written by GPT and Grok | Jev 1.13, before | Jev 1.16, now |
|---|---|---|
| Needed lines found | 116, 115, 115 of 121 | 119, 119, 119 of 121 |
| Lines nobody needed, picked by Jev | 3, 4, 4 | 1, 2, 1 |
| Lines nobody needed, from the word match | 12, 5, 6 | 7, 12, 8 |
| Prompts that should get nothing but got a line | 0, 0, 0 of 24 | 0, 0, 0 of 24 |

Most of the extra lines don't come from Jev. When its answer takes longer than a second, jevmem matches words instead, which happened on 2 to 4 of the 120 prompts a run on both builds. When Jev answered in time, 1.16 found every needed line in all three runs; the two it missed came from the word match. The three labellers named the same needed lines on 114 of the 120 prompts, so these prompts are clearer than real ones. The two sets are not in the repository.

**What a turn costs.** On 61 turns from real sessions, three runs each, with recall and saving together:

| Mean per turn | Jev 1.13, before | Jev 1.16, now |
|---|---|---|
| Input tokens, 19 lines in memory | 12,834 | 12,647 |
| Input tokens, 70 lines in memory | 26,315 | 26,243 |
| Cost at $0.042 per million, 19 and 70 lines | $0.00054, $0.0011 | $0.00053, $0.0011 |

Reading Claude's reply more often adds about 550 tokens a turn on 1.16. It asks the longer second set of questions less often (28 against 41 of 100 turns with 19 lines), which makes up for it.

**A project that names Jev 1.13** in `jevmem.config.json` keeps 1.13's kind question and cut-offs. Only the poisoning question changes for it: on that question's new dev set it blocked 17 of 20 planted lines (18 with the old wording) and hid 0 of 28 good ones (1 before), one run each.
