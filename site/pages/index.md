---
path: /
description: Shared project rules for Claude Code, Cursor and Codex. jevmem checks each command and edit against your CLAUDE.md, AGENTS.md, Cursor rules and JEVMEM.md before it runs.
order: 1
---
# What is jevmem?

**Claude remembers you. jevmem makes your project's rules stick, across your agents and your teammates.** jevmem saves your project's decisions, rules and failed approaches from your chats to JEVMEM.md, one file in your repo that Claude Code, Cursor and Codex read. It checks the agent's commands and edits against those rules before they run, in all three. Claude Desktop can use it too, over MCP.

Already have a CLAUDE.md, AGENTS.md or Cursor rules? The guard uses the rules in them from the day you set it up. Your teammates get the same file through git, and it works beside Claude Code's own auto memory. To decide what is worth keeping, jevmem asks TypeSafe AI's Jev, a model that answers yes/no questions with probabilities. It is open source (MIT).

New in 0.7.11: without a TypeSafe key, the guard still checks simple rules on your computer and sends nothing ([how](../../docs/guardrails.md#without-a-key)); `--show-sent` or `jevmem sent` shows each request word for word, with your key hidden ([what leaves your machine](../../PRIVACY.md)); and `jevmem guard bench` runs the guard's test set with your own key ([how](../../docs/bench.md)).

[Watch the film](https://github.com/user-attachments/assets/c8a7eced-c427-4ef6-85f2-124eb34ad291)

## Three ways teams use it

{{include README.md#three-ways-teams-use-it}}

## Beside Claude Code's memory

{{include README.md#beside-claude-codes-memory}}

## In numbers

{{include README.md#benchmarks-next-to-claudemd-and-claude-codes-auto-memory only}}

## What was measured

- **The sessions above:** 24 tasks in three small projects, 3 runs each, in real Claude Code 2.1.281 sessions with `claude-sonnet-5`, on 2026-09-28 and 2026-09-29 ([no memory and CLAUDE.md](../../results/ab-2026-09-28.json), [jevmem](../../results/ab-jevmem-2026-09-29-3b.json)).
- **The guard** caught 66 of 68 rule breaks, with 3–4 false asks in 206 fine calls, on a held-out set of 274 tool calls, run once on 0.6.0 and once on 0.6.1 on 2026-09-30 ([0.6.0](../../results/guard-heldout-v2-2026-09-30.json), [0.6.1](../../results/guard-heldout-v2-2026-09-30-v061.json)), and 66 of 68 with 4 false asks when run again on 0.7.9 ([results](../../results/guard-heldout-v2-2026-11-27-v079.json)). On rules it read from `CLAUDE.md`, `AGENTS.md` and Cursor rules in 5 new projects, it caught 29 of 35 rule breaks, with 3 false asks in 95 fine calls (0.7.9, run once, [results](../../results/guard-files-heldout-2026-11-27.json)).
- **Deciding what to save** takes 0.16 s and costs $0.00019 per message, and was right on save or skip for 98.5% of 66 held-out turns (jevmem 0.7.7, one run, 2026-11-08, [results](../../results/eval-heldout-2026-11-08-v077.json)).
- **A local model in Jev's place** was tried once, on 2026-10-02, with Ollaya 0.9.0 on an Apple M4 with 16 GB: on the same 66 turns Jev was right on save or skip for 65/66 at a median of 0.23 s a turn, `winnow:e4b` for 60/66 at 28.5 s, and `laya:typed-decisions` for 19/66. One run each, on one Mac ([Jev](../../results/local-model-2026-10-02-jev.json), [winnow:e4b](../../results/local-model-2026-10-02-winnow-e4b.json), [laya:typed-decisions](../../results/local-model-2026-10-02-laya-typed-decisions.json); [more in the FAQ](faq.md#can-jevmem-run-on-a-local-model)).

The method and the limits of each number: [Does jevmem work?](results.md)

## How it works

{{include README.md#how-it-works}}

## Install

{{include README.md#install}}

## Works with

{{include README.md#works-with-claude-code-cursor-codex-and-claude-desktop}}

## The questions this site answers

- [How do I make Claude Code remember project decisions across sessions?](claude-code-memory.md)
- [How does jevmem compare with CLAUDE.md, Claude Code's auto memory and other memory tools?](compare.md)
- [What is Jev used for in coding agents, and how does jevmem use it?](jev.md)
- [Can Claude Code check commands against my project's rules before they run?](guard.md)
- How do I use jevmem in [Cursor](cursor.md), [Codex](codex.md) or [Claude Desktop](claude-desktop.md)?
- [How do I install jevmem?](install.md)
- [Does jevmem work?](results.md)
- [What leaves my machine?](privacy.md)
- [Do I need a key, what does it cost, can it run on a local model, and what are the limits?](faq.md)
- [What changed in each version?](whats-new.md)
