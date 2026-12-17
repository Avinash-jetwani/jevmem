---
path: /jev/
description: jevmem uses Jev, a model by TypeSafe AI, to decide what in a Claude Code chat is worth saving, which saved lines a prompt needs, and whether a command may break a saved rule.
order: 4
---
# What is Jev used for in coding agents, and how does jevmem use it?

In jevmem, Jev (a model by TypeSafe AI) is what decides: it scores each message of a Claude Code chat so that jevmem can tell whether it holds a decision, a rule or a failed approach worth saving, it picks the saved lines that bear on your next prompt, and it judges whether a command or a file edit may break a saved rule.

Deciding what to save takes 0.16 s and costs $0.00019 per message, and was right on save or skip for 98.5% of 66 held-out turns (jevmem 0.7.7, one run on 2026-11-08, [results](../../results/eval-heldout-2026-11-08-v077.json)). This page covers only what jevmem does with Jev. What Jev itself is: [TypeSafe's docs](https://docs.typesafe.ai) and [their launch post](https://typesafe.ai/blog/introducing-system-one-models-and-jev).

## How jevmem asks Jev

{{include README.md#how-it-decides}}

## The three places jevmem calls Jev

- **After each turn, to decide what to save.** One request of small typed questions; a second, larger set only when the first is unsure. Thresholds in `jevmem.config.json` turn the probabilities into save or skip ([how it works](../../docs/how-it-works.md#the-decider-two-tiers-srcdecidets-srcquestionsts-srccombinets)). Since 0.7.0 one of the questions asks whether the message restates a saved line, so that it is not saved twice, and since 0.7.1 one asks whether it is a rule for how any work in this project is done, which marks the line always-on.
- **On each prompt, to pick the lines to bring back.** Each live line, up to 250 of them, is asked about on its own, and at most five go to Claude ([the read side](../../docs/how-it-works.md#the-read-side-one-call-per-prompt-srcrecallts)).
- **Before a Bash, Edit or Write call, to check it against your rules.** Only for a call that shares a path, a command or enough words with a saved rule ([the guard](guard.md)).

Jev also checks lines that jevmem did not write on your machine, such as a teammate's or a pull request's, before they reach Claude ([what leaves your machine](privacy.md)). The same questions run when you ask for them: `jevmem trust` asks that check about one line you wrote (0.7.0), `jevmem always --suggest` asks the always-on question about each rule-like line (0.7.1), and `jevmem import --from sessions` decides each past turn of the project's Claude Code sessions (0.7.1). The `SessionStart` hook, which puts the always-on lines in front of Claude, makes no call.

## Why Jev and not an LLM

{{include docs/benchmark.md#why-jev-and-not-an-llm}}

## Fast and cheap, measured

{{include README.md#fast-and-cheap}}

## A local model in Jev's place

jevmem was tried once against a local model server, Ollaya 0.9.0, on an Apple M4 with 16 GB, on 2026-10-02, next to a Jev run of the same set the same afternoon. On the 66 held-out turns, in jevmem's default mode, Jev was right on save or skip for 65/66 at a median of 0.23 s a turn; `winnow:e4b` for 60/66 at 28.5 s; `laya:typed-decisions` for 19/66. This was one run each on one Mac, with two models, on a set written for Jev's behaviour ([Jev](../../results/local-model-2026-10-02-jev.json), [winnow:e4b](../../results/local-model-2026-10-02-winnow-e4b.json), [laya:typed-decisions](../../results/local-model-2026-10-02-laya-typed-decisions.json)). A local model is not a supported mode ([FAQ](faq.md#can-jevmem-run-on-a-local-model)).

## Google's Gemini Decision models in Jev's place

Google's Gemini Decision 1 and Decision 2 answer the same kinds of questions. On the guard's two held-out test sets, 3 runs each on 2026-12-17, both caught about as many rule breaks as Jev with jevmem's questions, and both answered more slowly and cost more per check. Decision 2 was faster and cheaper than Decision 1. With questions cut down to a bare line, Jev 1.16 held up best, and Jev 1.13 worst ([the full comparison](gemini-vs-jev.md)).

## Set it up

Jev needs a TypeSafe API key, and jevmem sends message text to TypeSafe to be scored, with common secrets scrubbed first. The four steps: [install](install.md).
