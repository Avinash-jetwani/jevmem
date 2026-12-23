# Configuration

`jevmem.config.json` (all keys optional; these are the defaults):

```json
{
  "memoryFile": "JEVMEM.md",
  "thresholds": {
    "importanceMin": "useful",
    "contentMin": 0.5,
    "deadEndMin": 0.7,
    "chitChatMax": 0.5,
    "injectionMax": 0.5,
    "metaMax": 0.5,
    "instructionMax": 0.5,
    "contradictionMin": 0.7,
    "staleBelow": 0.4,
    "duplicateMin": 0.7,
    "alwaysMin": 0.7,
    "recallTopK": 5,
    "recallMin": 0.05,
    "recallChoiceMin": 0.1,
    "recallRelevanceMin": 0.8
  },
  "jev": { "model": "jev-1.16.0", "timeoutMs": 2000, "recallTimeoutMs": 1000, "maxIdsPerCall": 200, "maxRecallCandidates": 60,
           "maxRecallLines": 250, "usdPerMillionTokens": 0.042, "cache": true, "zeroDataRetention": "auto",
           "askAboutReply": true, "showSent": false },
  "writer": { "provider": "none", "maxChars": 200, "timeoutMs": 8000 },
  "daemon": { "enabled": true, "idleMinutes": 30 },
  "tiers": {
    "mode": "auto",
    "borderline": { "kindNoulScope": "max", "kindNoulLow": 0.3, "kindNoulHigh": 0.7, "kindConfidenceMin": 0.6,
                    "contradictionMin": 1.01, "importanceConfidenceMin": 0.5, "injectionLow": 0.3, "injectionHigh": 0.7,
                    "sureSkipChitChatMin": 0.9 },
    "tier2ExamplesPerSide": 1,
    "tier1Thresholds": { "...": "written by `jevmem fit` from tier-1 labels; omit to use `thresholds`" }
  },
  "weights": { "...": "written by `jevmem fit`; omit to use the hand-set defaults" },
  "guard": { "mode": "ask", "askMin": 0.5, "blockMin": 0.97, "budgetMs": 2000, "maxCandidates": 3, "files": true },
  "alwaysOn": { "mode": "always", "maxLines": 40 }
}
```

`thresholds.alwaysMin` and `alwaysOn` are new in 0.7.1 ([How it works](how-it-works.md#always-on-rules-071)): a saved rule whose always-on question is at `alwaysMin` is marked always-on and goes into Claude's context at the start of every session; `alwaysOn.mode` is `always` (the marked lines), `constraints` (every live `[constraint]` line instead) or `off`, and `maxLines` caps the session-start context. A `jevmem.config.json` from before 0.7.1 has neither key and gets these defaults.

`thresholds.deadEndMin`, `thresholds.recallRelevanceMin`, `thresholds.recallChoiceMin`, `jev.maxRecallLines`, `jev.recallTimeoutMs` and `guard` are new in 0.6.0; 0.5.10 accepts them in the file and does nothing with them, and a file written by an earlier version has none of them and gets the defaults. `thresholds.duplicateMin` is new in 0.7.0: the restatement question's answer at or above which a turn that says the same as a listed live line is not saved ([How it works](how-it-works.md#duplicates-070)); a file written by an earlier version has no such key and gets 0.7. `jev.askAboutReply` is new in 0.6.6: with `true`, a turn whose message reads as a request to try or change something gets one small extra request that asks whether Claude's reply reports a failed attempt and why, and is decided with the reply when it does; on Jev 1.16 every turn with a reply of 80 characters or more gets it, and it also asks whether the reply names the cause of a problem ([How it works](how-it-works.md#the-decider-two-tiers-srcdecidets-srcquestionsts-srccombinets), [PRIVACY.md](../PRIVACY.md)); `false` reads the reply only as 0.6.5 did. A file written by an earlier version has no such key and gets `true`.

`jev.showSent` (off by default) keeps a copy of every request to TypeSafe, exactly as it was sent, in `.jevmem/sent.jsonl`, and `jevmem sent` shows the last ones; the key is never in the copy. It is read at each request, so the daemon follows a change without a restart. `--show-sent` on any command prints the requests that command sends ([Privacy](../README.md#what-leaves-your-machine-and-how-to-see-it)).

`jev.model` names the Jev model every request uses. The default is `jev-1.16.0`, and the thresholds above are the ones tuned for it. From 0.7.2 to 0.7.11 it was `jev-1.13.0`. `jevmem init` writes the model and the thresholds into `jevmem.config.json`, so a project set up before keeps the ones in its file, and jevmem keeps asking Jev 1.13 and 1.14 the question about the kind of memory, and uses the two built-in cut-offs, that were tuned on 1.13. To move it, set `"model": "jev-1.16.0"`, `"alwaysMin": 0.7`, `"recallChoiceMin": 0.1` and the guard's `"blockMin": 0.97` there, all four together ([benchmark](benchmark.md#jev-116-against-113-2026-12-22)). The default names a version, not the `jev-latest` alias: TypeSafe moves the alias to each new release (to 1.14.0 about a week after 2026-10-14), and 1.14 measured worse than 1.13 on the attempts held-out sets and the benchmark's contradictions in every one of three runs ([benchmark](benchmark.md#jev-114-against-113-2026-10-15)). A `jevmem.config.json` written before 0.7.2 says `"model": "jev-latest"` and follows the alias; `jevmem doctor` says so, and setting it to `jev-1.16.0` with the two thresholds pins the project.

Recall (since 0.6.0): each prompt's call names every live line, up to `jev.maxRecallLines` (beyond it, the lines sharing the most words with the prompt), and asks Jev per line whether it bears on the prompt. A line is injected when that answer is at least `recallRelevanceMin` and either the "most relevant" choice gives it `recallChoiceMin` (0.1) or the answer is 0.99 or more; `recallTopK` lines at most. `recallRelevanceMin` above 1 turns recall off. The choice's floor was `recallMin` (0.05) until part 3b lowered it, so that a second line the first crowds out of the choice is kept; every file `jevmem init` wrote holds `"recallMin": 0.05`, so the floor has a key of its own and the prompt hook no longer reads `recallMin`. The prompt's Jev call has `jev.recallTimeoutMs` (1,000 ms; `jev.timeoutMs`, 2,000 ms, stays for the Stop hook's calls); when the call fails or runs past it, the prompt gets the lines that share at least two words with it, the most first, `recallTopK` at most, from the lines the poisoning gate serves without asking. `jevmem stats` counts the prompts served each way. `jev.maxRecallCandidates` now caps only MCP `search_memory` and `jevmem search`; until now it also capped recall, at 60 lines picked by shared words. A project set up with `jevmem init` or `jevmem enable` has every default written into its file, including `"maxRecallCandidates": 60` and `"recallMin": 0.05`, which is why recall's cap is a new key. How this was measured: [Benchmark: retrieval](benchmark.md#retrieval-does-the-right-line-get-injected).

`guard` (since 0.6.0) sets the PreToolUse guard: `mode` is `ask`, `block`, `warn` or `off`; Jev's score must reach `askMin` for the guard to act and `blockMin` to deny in `block` mode; `budgetMs` is the hook's own time budget (2,000 ms, at most 2,500; it was 1,000 until the guard's trial, and a file written before then keeps 1,000 until it is changed); `maxCandidates` caps the rules asked about per call. When Jev fails or does not answer within the budget, a rule that matched the call on more than keywords is asked about, never denied ([Guardrails: when Jev is late](guardrails.md#when-jev-is-late)). An unknown mode or an out-of-range value makes the guard stand aside (no decision, logged). A `blockMin` below `askMin` is refused, and the guard uses the defaults for both (0.5 and 0.97), which `jevmem doctor` and `jevmem guard test` show. In `block` mode only a rule jevmem wrote on this machine can deny; a rule from an unverified line is asked about. See [Guardrails](guardrails.md). `files` (0.7.9) has the guard check the rules in `CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md` and `.cursor/rules/*` as well, asked about and never denied ([Guardrails: rules from your instruction files](guardrails.md#rules-from-your-instruction-files-079)); `jevmem init`, `enable` and `setup` write `true` in a new project, and a file written by an earlier version has no such key, which is off until `jevmem guard files on`. `local` (`auto` or `off`, default `auto`) sets what the guard does with no TypeSafe key: `auto` asks about calls that break a plain rule, matched on this machine with nothing sent, and `off` has the guard do nothing without a key, as before ([Guardrails: without a key](guardrails.md#without-a-key)). `reach` (`matched` or `wide`, default `matched`) sets which rules Jev is asked about: the ones that share something with the call, or every rule ([Guardrails: asking about every rule](guardrails.md#asking-about-every-rule)).

`packs` (after 0.7.11) lists the [shared rule packs](packs.md) this project uses. `jevmem pack` writes it:

```json
"packs": [{ "name": "team-rules", "from": "github:your-org/team-rules", "ref": "main", "except": ["s9e562b4"] }]
```

`ref`, `file` and `except` are optional.

### The one-line writer

`writer.provider` is `"none"` by default: jevmem writes each line itself from the turn, and no text goes to OpenAI or Anthropic (since 0.6.0: from the sentences Jev picks, one more request per saved turn with the same TypeSafe key, within `jev.timeoutMs`; [How it works](how-it-works.md#the-line-srcpickts-srcwritets)). Set `"openai"` or `"anthropic"` (or the shorthand `"writer": "openai"`) to have that provider condense the turn into the line; it then also needs `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. Nothing else turns the LLM writer on: a key in your environment is not enough, and `JEVMEM_WRITER` can only turn it off. Projects set up before v0.5.4 have `"provider": "auto"`, which now means `"none"`; jevmem says so once. `jevmem doctor` and `jevmem stats` show the active writer and why.

`writer.maxChars` (200) is the length a line aims at. Since 0.7.7 the sentences that state the memory, from any writer and from `jevmem add`, `add_memory` or `jevmem import`, are kept whole up to one and a half times it (300 at the default), and only a longer line is cut at a clause end; a smaller `maxChars` lowers both ([why](benchmark.md#a-line-keeps-its-rule-077)).

#### OpenAI-compatible endpoints

With `"writer": "openai"`, `OPENAI_BASE_URL` points the writer at any OpenAI-compatible chat-completions endpoint instead of api.openai.com, with `OPENAI_API_KEY` as that endpoint's key and `JEVMEM_WRITER_MODEL` as its model id (for example `openai/gpt-5-mini` on OpenRouter). Since 0.6.0:

- A reasoning model (a `gpt-5*` or `o`-series id, with or without a provider prefix such as `openai/`) is asked for `reasoning_effort: "minimal"` on every endpoint, as OpenRouter documents the parameter. Before, jevmem asked only api.openai.com, and through OpenRouter gpt-5-mini spent its 1,000 completion tokens on reasoning and returned an empty line for 14 of 29 dev dead ends (7 of 29 in part 2's run); with it, 0 of 29 ([results](../results/dead-ends-writer-dev-2026-09-27-gpt-5-mini-2b.json)).
- An endpoint that rejects `reasoning_effort` with a 400 that names it gets the request once more without it.
- When the endpoint fails or returns an empty line, jevmem writes the line itself.
- Every such case is logged to `.jevmem/log.jsonl`, and `jevmem doctor` and `jevmem stats` list them under failures ("writer fallbacks"). `jevmem doctor` also shows the endpoint.

0.5.8, like 0.5.7, asks only api.openai.com for minimal reasoning, and falls back without saying so.

`usdPerMillionTokens` is applied to input tokens only. `injectionMax` gates two things: a turn is not saved when its injection family reaches it, and an unverified memory line is not served to an agent when the poisoning gate's noul reaches it ([SECURITY.md](../SECURITY.md#memory-poisoning)).

Environment:

| Variable | Purpose |
|---|---|
| `TYPESAFE_API_KEY` | Jev. Required for decisions, recall, search, audit and MCP `add_memory`. Also read from `<project>/.jevmem/.env` and `~/.jevmem/env` (by the MCP server too since 0.5.8; 0.5.7 and earlier read only its environment); the plugin's key setting comes first. |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | Used only when `writer` in `jevmem.config.json` is `"openai"` or `"anthropic"`. |
| `JEVMEM_WRITER` | `none` turns the LLM writer off. Other values are ignored: only the config turns it on. |
| `JEVMEM_WRITER_MODEL` | Override the model (defaults: `gpt-5-mini` with minimal reasoning, `claude-haiku-4-5-20251001`). |
| `OPENAI_BASE_URL` | Any OpenAI-compatible chat-completions endpoint (OpenRouter, Groq, Ollama…) for the `openai` writer. See [below](#openai-compatible-endpoints). |
| `JEVMEM_VERBOSE` | `1` prints the Jev latency/cost line after each hook run. |
| `JEVMEM_DEBUG` | `1` appends every raw hook payload (and whether the key was found) to `.jevmem/hook-debug.log`. Set it under `"env"` in `.claude/settings.local.json` to debug the desktop app. |
| `JEVMEM_DAEMON` | `0` disables the warm daemon (hook runs inline), `1` forces it on. |
| `JEVMEM_CACHE` | `0` disables the answer cache. |
| `JEVMEM_SHOW_SENT` | `1` keeps a copy of each request to TypeSafe in `.jevmem/sent.jsonl`, as `jev.showSent` does. |
| `JEVMEM_ROOT` | Project root for `jevmem mcp` when the client has no working directory (same as `--root`). |
| `TYPESAFE_BASE_URL` | Route Jev through a proxy or gateway. A Vercel AI Gateway URL adds the `zeroDataRetention: true` request field automatically. |
| `JEVMEM_LIVE` | `1` enables the live Jev test in `pnpm test`. |
