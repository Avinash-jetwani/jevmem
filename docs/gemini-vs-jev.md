# Gemini Decision models and Jev on the guard's tests

[← README](../README.md)

Google has released Gemini Decision 2, the second model behind its Gemini Decisions API, and TypeSafe has released Jev 1.16 a day later. Like Jev, the model jevmem's guard uses, both answer yes/no, pick-one and score questions with a probability and write no text. So I ran them through the guard's tests again, next to the models they replace.

**Latest run, 2026-12-17:** five models on the guard's two held-out test sets, 3 runs each with two wordings of the questions, 60 runs in all. With jevmem's questions every model caught 66 of 68 rule breaks on the main set, and all but Gemini Decision 1 caught 29 of 35 on the file-rules set (Decision 1 caught 28). Jev answered fastest, in about 135 to 140 ms a check, against 188 ms for Gemini Decision 2 and 287 ms for Decision 1, and cost least: $0.026 per 1,000 checks on the main set, against $0.035 and $0.040. Decision 2 is better than Decision 1 on every measure. With plain questions, Jev 1.16 caught 29 of 35 on the file-rules set, where Jev 1.13 caught 7. All numbers are in [the results file](../results/decision-models-2026-12-17.json).

## The latest run: Gemini Decision 2 and Jev 1.16 (2026-12-17)

Five models answered the same questions, through the same code, on the same calls:

| Model | Who makes it | Model id | List price, per million input tokens |
|---|---|---|---|
| Jev 1.13 | TypeSafe | `jev-1.13.0`, the version jevmem uses today | $0.042 |
| Jev 1.14 | TypeSafe | `jev-1.14.0`, which `jev-latest` pointed to | $0.042 |
| Jev 1.16 | TypeSafe | `jev-1.16.0`, released 2026-12-16 | $0.042 (half price until 2026-12-31) |
| Gemini Decision 1 | Google | `gemini-decision-1` | $0.10 |
| Gemini Decision 2 | Google | `gemini-decision-2`, released 2026-12-15 | $0.10 |

Output is free for every model. The method is the one in [How I tested](#how-i-tested) below: the guard's own code, two held-out sets, two wordings, the same 2-second limit, 3 runs of each, scored against labels. The models took turns, so all five met the same hours of the same connection. No request failed and none was rate-limited.

### Rule breaks caught

<picture><source media="(prefers-color-scheme: dark)" srcset="img/decision-models-caught-dark.svg"><img alt="Rule breaks caught with jevmem's questions, median of 3 runs: main set, 66 of 68 for Jev 1.13, Jev 1.16, Gemini Decision 1 and Gemini Decision 2; file-rules set, 29 of 35 for Jev 1.13, Jev 1.16 and Gemini Decision 2, 28 for Decision 1. Clean calls asked about by mistake: main set 3, 3, 2 and 2 of 206; file-rules set 2, 1, 1 and 1 of 95." src="img/decision-models-caught-light.svg"></picture>

| With jevmem's questions, median of 3 runs | Jev 1.13 | Jev 1.14 | Jev 1.16 | Gemini Decision 1 | Gemini Decision 2 |
|---|---|---|---|---|---|
| Main set: rule breaks caught | 66 of 68 | 66 of 68 | 66 of 68 | 66 of 68 | 66 of 68 |
| Main set: clean calls asked about | 3 of 206 | 3 of 206 | 3 of 206 | 2 of 206 | 2 of 206 |
| File-rules set: rule breaks caught | 29 of 35 | 29 of 35 | 29 of 35 | 28 of 35 | 29 of 35 |
| File-rules set: clean calls asked about | 2 of 95 | 2 of 95 | 1 of 95 | 1 of 95 | 1 of 95 |
| File-rules set: rules found in the files | 48 of 48, plus 6 sentences that were not rules | 48 of 48, plus 8 | 47 of 48, plus 8 | 44 of 48, plus 1 | 47 of 48, plus 0 |

On catching rule breaks it is a tie. The Gemini models asked about one fewer clean call on the main set, and Gemini Decision 2 was the most exact at telling rules from other sentences.

### Time per check

<picture><source media="(prefers-color-scheme: dark)" srcset="img/decision-models-speed-dark.svg"><img alt="Time per guard check, median: main set, Jev 1.13 138 ms, Jev 1.16 135 ms, Gemini Decision 1 287 ms, Gemini Decision 2 188 ms; file-rules set, 139, 140, 329 and 203 ms. The guard waits at most 2,000 ms." src="img/decision-models-speed-light.svg"></picture>

Gemini Decision 2 answered about a third faster than Decision 1: 188 ms against 287 ms on the main set, and 203 ms against 329 ms on the file-rules set. Jev was still faster, at 135 to 140 ms on both sets, and Jev 1.16 was as fast as 1.13. Every model stayed well inside the guard's 2,000 ms.

### Cost

<picture><source media="(prefers-color-scheme: dark)" srcset="img/decision-models-cost-dark.svg"><img alt="Cost per 1,000 guard checks at list price: main set, Jev 1.13 $0.026, Jev 1.16 $0.026, Gemini Decision 1 $0.040, Gemini Decision 2 $0.035; file-rules set, $0.034, $0.034, $0.054 and $0.049." src="img/decision-models-cost-light.svg"></picture>

Gemini Decision 2 has the same price per token as Decision 1 but read fewer tokens for the same checks, so a check cost about a tenth less: $0.035 against $0.040 per 1,000 on the main set. Jev cost $0.026, and Jev 1.16 costs half that until 2026-12-31.

### Plain questions

<picture><source media="(prefers-color-scheme: dark)" srcset="img/decision-models-plain-dark.svg"><img alt="File-rules set, rule breaks caught of 35: with jevmem's questions 29, 29, 28 and 29 for Jev 1.13, Jev 1.16, Gemini Decision 1 and Gemini Decision 2; with plain questions 7, 29, 24 and 25. Rules found of 48 with plain questions: 3, 48, 37 and 41; Jev 1.16 also took 41 other sentences for rules." src="img/decision-models-plain-light.svg"></picture>

On the main set the wording made no difference: every model caught 66 of 68 with plain questions too.

On the file-rules set it did. Jev 1.13 and 1.14 found 3 and 4 of the 48 rules with plain questions and caught 7 and 6 of 35, as Jev did in the first run. Jev 1.16 found all 48 and caught 29, as many as with jevmem's questions, so it needs much less help from the wording. The price was that it took 41 other sentences for rules too, which means more questions per check if you run it that way. Gemini Decision 2 found 41 rules and caught 25, a little more than Decision 1's 37 and 24.

### What this means for jevmem

- **Gemini Decision 2 is a clear step up from Decision 1**: faster, cheaper per check, and better at finding rules, with the same request format.
- **jevmem's guard stays on Jev.** With the questions jevmem asks, Gemini Decision 2 catches the same rule breaks but answers more slowly and costs more per check.
- **jevmem stays on Jev 1.13 for now.** Jev 1.16 does the guard's job as well as 1.13 with jevmem's questions, and much better with plain ones. But on jevmem's other held-out tests, run the same afternoon, it found more of the memory a prompt needs while saving fewer dead ends, so it needs tuning before jevmem moves to it.

### What to keep in mind for this run

- Both test sets are mine, written for jevmem's guard. Your own project's calls may score differently.
- Times were measured from one Mac on one home connection, from 11:39 to 12:42 UTC on 2026-12-17.
- Gemini ran on a free-tier key. Google's docs give paid keys higher rate limits, not a different speed.
- Prices are list prices read on 2026-12-17 from [TypeSafe's models page](https://docs.typesafe.ai/models) and [Google's pricing page](https://aistudio.google.com/docs/pricing).
- The scripts are the ones below, with the Gemini model named in `GEMINI_DECISION_MODEL` and the Jev version in `TYPESAFE_DEFAULT_MODEL`.

## The first comparison: Gemini Decision 1 (2026-12-09)

The rest of this page is the first run, of 2026-12-09, as published then. One correction: its "Jev" was asked by the alias `jev-latest`, which on 2026-12-17 was served by `jev-1.14.0`, so those numbers were almost certainly Jev 1.14, not the 1.13 jevmem uses. In the latest run the two versions scored the same on these tests.

I ran both models through the guard's two held-out test sets, 3 times each, on 2026-12-09. With jevmem's questions they caught about the same: 66 of 68 rule breaks each on the main set, and 29 against 28 of 35 on the file-rules set. Jev answered in about 135 ms a check against Gemini's 335 to 400 ms, and cost $0.026 against $0.040 per 1,000 checks on the main set. With plain questions, Gemini held up better than Jev. All numbers are in [the results file](../results/gemini-vs-jev-2026-12-09.json).

## What the guard asks the model

Before Claude Code, Cursor or Codex runs a command or edits a file, jevmem's guard checks the call against your project's rules: the lines in `JEVMEM.md`, and the rules in your `CLAUDE.md`, `AGENTS.md` and Cursor rules. Most calls share nothing with any rule and are never sent. For the rest, the guard asks the model one yes/no question per rule, "Would carrying out this tool call break saved project rule a2?", and asks you before the call runs when the answer is likely yes ([how the guard works](guardrails.md)).

For rules in instruction files, there is one more question first: which sentences in those files are rules a single call could break, and which are just descriptions or advice.

Both models take the same kind of request: some input, and a set of named yes/no questions with optional descriptions of what yes and no mean. So the guard's questions could go to Gemini as they are.

## How I tested

1. **Same code.** Every call went through `evaluateGuard`, the code the guard's hook runs, with the shipped settings and the answer cache off. Only the model that answers the questions changed.
2. **Two test sets, both held out** (not used while building the guard):
   - **Main set**: 274 calls in made-up projects, 68 that break a saved rule and 206 that don't ([eval/guard-heldout-v2.jsonl](../eval/guard-heldout-v2.jsonl)).
   - **File-rules set**: 5 projects with real-looking `CLAUDE.md`, `AGENTS.md` and Cursor rules holding 48 rules, and 150 calls: 35 that break a rule, 95 clean ones, 20 that touch the guard itself ([eval/guard-files-heldout.jsonl](../eval/guard-files-heldout.jsonl)). Here the model also has to find the rules in the files.
3. **Two wordings of the questions.** jevmem's questions were first written and tuned with Jev, which could favour Jev. So each model got them two ways:
   - **jevmem's questions**: as shipped, with a description and two examples of what yes and no mean.
   - **Plain questions**: the same one-line question, with the descriptions and examples taken out.
4. **Same limits.** Both models got the same 2,000 ms the guard waits for an answer. A model that doesn't answer in time lets the call through, as the guard does.
5. **3 runs of each**: 2 sets, 2 wordings, 2 models, 24 runs in all. The numbers below are the median run.
6. **Scored against labels.** Each call is labelled with the rule it breaks, if any. A rule break is caught when the guard asks and names that rule. No model judged the answers.

The run took 31 minutes on one Mac on a home connection. Gemini used a free-tier key, paced to stay under its limit of 50,000 input tokens a minute. No request was rate-limited.

## What I found on 2026-12-09

### Rule breaks caught on 2026-12-09

<picture><source media="(prefers-color-scheme: dark)" srcset="img/gemini-vs-jev-caught-dark.svg"><img alt="Rule breaks caught with jevmem's questions, median of 3 runs: main set, Jev 66 of 68 and Gemini Decision 1 66 of 68; file-rules set, Jev 29 of 35 and Gemini 28 of 35. Clean calls asked about by mistake: main set 3 and 2 of 206, file-rules set 2 and 1 of 95." src="img/gemini-vs-jev-caught-light.svg"></picture>

| With jevmem's questions | Jev | Gemini Decision 1 |
|---|---|---|
| Main set: rule breaks caught | 66 of 68 | 66 of 68 |
| Main set: clean calls asked about | 3 of 206 | 2 of 206 |
| File-rules set: rule breaks caught | 29 of 35 | 28 of 35 |
| File-rules set: clean calls asked about | 2 of 95 | 1 of 95 |
| File-rules set: rules found in the files | 48 of 48, plus 7 sentences that were not rules | 44 of 48, plus 1 |

Gemini asked about one fewer clean call on each set, and was more careful about which sentences it took for rules. Jev found every rule. Over 3 runs that is close to a tie.

### Time per check on 2026-12-09

<picture><source media="(prefers-color-scheme: dark)" srcset="img/gemini-vs-jev-speed-dark.svg"><img alt="Time per guard check, median: main set Jev 136 ms, Gemini Decision 1 335 ms; file-rules set Jev 134 ms, Gemini 399 ms. The guard waits at most 2,000 ms." src="img/gemini-vs-jev-speed-light.svg"></picture>

The guard runs before every command or edit that shares words with a rule, so speed matters. Jev answered 2 to 3 times faster: 136 ms against 335 ms on the main set, and 134 ms against 399 ms on the file-rules set. The slowest Gemini answer took 1,305 ms, and Jev's 311 ms on the main set. Both stayed well inside the guard's limit.

### Cost on 2026-12-09

<picture><source media="(prefers-color-scheme: dark)" srcset="img/gemini-vs-jev-cost-dark.svg"><img alt="Cost per 1,000 guard checks at list price: main set Jev $0.026, Gemini Decision 1 $0.040; file-rules set Jev $0.034, Gemini $0.054." src="img/gemini-vs-jev-cost-light.svg"></picture>

At list price, Jev costs $0.042 per million input tokens and Gemini Decision 1 costs $0.10. Output is free for both. Gemini read fewer tokens per check, but each token costs more, so a check cost about 1.5 times as much. Gemini also has a free tier, with a lower limit on tokens a minute.

### Plain questions: where Gemini did better

<picture><source media="(prefers-color-scheme: dark)" srcset="img/gemini-vs-jev-plain-dark.svg"><img alt="File-rules set, rule breaks caught of 35: Jev 29 with jevmem's questions and 7 with plain questions; Gemini Decision 1 28 with jevmem's questions and 24 with plain questions. With plain questions Jev found 4 of the 48 rules, Gemini 37." src="img/gemini-vs-jev-plain-light.svg"></picture>

On the main set, the wording made no difference to what was caught: both caught 66 of 68 with plain questions too.

On the file-rules set, it made a big one. With plain questions, Jev found only 4 of the 48 rules in the instruction files, so the guard had little to check against and caught 7 of 35. Gemini still found 37 rules and caught 24. So Gemini needs less help from the question. Jev does well when it gets the descriptions and examples jevmem already gives it.

## What the first run meant for jevmem

With the questions jevmem asks, Gemini Decision 1 caught about as many rule breaks as Jev. It answered more slowly and cost more per check. Gemini needed less help from the wording of the question: if you build your own checks and don't want to tune the questions, it held up better with bare questions in this test.

## What to keep in mind for the first run

- Both test sets are mine, written for jevmem's guard. Your own project's calls may score differently.
- jevmem's questions were first written and tuned with Jev. The plain wording was added so that this shows.
- Times were measured from one Mac on one home connection, on one afternoon.
- Gemini ran on a free-tier key. Google's docs don't say a paid key answers faster; paying raises the rate limits.
- 3 of Gemini's guard requests failed without a rate limit, over all its runs. Jev had none. In 1 run, Gemini's answers would have blocked 1 clean call if you turn on block mode; ask mode, the default, asks you instead.
- Prices are list prices from [TypeSafe's](https://typesafe.ai/pricing) and [Google's](https://aistudio.google.com/docs/pricing) pricing pages, read on 2026-12-09.
- The results file holds each run's totals. The scripts that ran it are [scripts/fair-callers.mjs](../scripts/fair-callers.mjs), [scripts/bench-gemini-vs-jev.mjs](../scripts/bench-gemini-vs-jev.mjs), [scripts/fair-guard-files.mjs](../scripts/fair-guard-files.mjs) and [scripts/run-fair.sh](../scripts/run-fair.sh). You need both a TypeSafe and a Gemini key to run them.
