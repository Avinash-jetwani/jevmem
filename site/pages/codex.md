---
path: /codex/
description: Run jevmem init --tool codex in your project and keep jevmem watch running. watch saves from each Codex turn. Codex's agent looks saved lines up through jevmem's MCP server, and since 0.7.9 Codex's hooks run the guard.
order: 8
---
# How do I use jevmem in Codex?

Run `jevmem init --tool codex` in your project, then keep `jevmem watch` running while you work: `init` registers jevmem's MCP server in `~/.codex/config.toml` and adds a section to the project's `AGENTS.md`, and `watch` reads Codex's session log for the project and decides, turn by turn, what to save, as jevmem does in Claude Code.

Saving is automatic in Codex only while `jevmem watch` runs; without it, a line is saved when Codex's agent calls `add_memory`. Bringing lines back is up to the agent: the `AGENTS.md` section tells it to call `search_memory`. The check behind each save is the one a Claude Code turn gets: on 66 held-out turns it was right on save or skip for 98.5% (jevmem 0.7.1, one run on 2026-10-13, [results](../../results/eval-heldout-2026-10-13-v071.json)). Those turns were given to the decider directly; nothing has been measured inside Codex.

**The guard** (since 0.7.9): `jevmem init --tool codex` also writes `.codex/hooks.json` and a small launcher at `.codex/hooks/jevmem-hook.sh`, both free of any path of your computer, so they can be committed. Before Codex runs a command or applies a patch, jevmem checks it against the project's rules: `JEVMEM.md` and, in a new project, the rules in `CLAUDE.md`, `AGENTS.md` and Cursor rules. Codex can't ask you from a hook, so a call that may break a rule is stopped: the agent is told the rule and asked to check with you, and `jevmem guard allow <code>` in your own terminal lets that one call through. Codex runs a project's hooks only in a trusted project after you review them: open `/hooks` in the Codex CLI (or Settings → Hooks in the Codex app) and trust jevmem's hook once. Hooks need Codex 0.171 or newer, the one in the ChatGPT app; older Codex CLIs from npm run none ([the guard in Codex](../../docs/guardrails.md#cursor-and-codex-079)).

<picture><source media="(prefers-color-scheme: dark)" srcset="../../docs/img/guard-tools-dark.svg"><img alt="What the guard does in each tool: Claude Code asks you about a command or edit; the Cursor app asks about a shell command and stops an edit; Cursor's agent CLI and Codex stop the call, and jevmem guard allow with the code, run in your own terminal, lets that one call through. Live check on 0.7.9: a forbidden edit stopped in 3 of 3 runs in each, an everyday edit ran in 3 of 3." src="../../docs/img/guard-tools-light.svg"></picture>

## Set it up

1. Install the CLI:
   ```bash
   npm install -g jevmem
   ```
2. Save your [TypeSafe API key](https://console.typesafe.ai/keys) (paste it when asked; it isn't shown):
   ```bash
   jevmem key
   ```
3. In your project's folder:
   ```bash
   jevmem init --tool codex
   ```
   `~/.codex/config.toml` is the only file outside the project that `init` edits. It prints the file, a backup path and the exact lines before it writes, and keeps the backup.
4. While you work in Codex, keep this running in the project's folder:
   ```bash
   jevmem watch
   ```

`init` also creates `JEVMEM.md`, `jevmem.config.json` and a gitignored `.jevmem/` folder in the project. Every install path: [install](install.md).

## The MCP config, if you write it yourself

{{include docs/mcp.md#codex}}

## What the agent can call

{{include docs/mcp.md#mcp-server only}}

## What is automatic in each tool

{{include docs/install.md#works-with}}
