<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/brand/lockup/svg/jevmem-lockup-horizontal-dark.svg"><img alt="jevmem" src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/brand/lockup/svg/jevmem-lockup-horizontal-light.svg" height="64"></picture>

# Shared project memory and guardrails for Claude Code, Cursor and Codex

**Claude remembers you. jevmem makes your project's rules stick, across your agents and your teammates.**

jevmem saves your project's decisions, rules and failed approaches from your chats to JEVMEM.md, one file in your repo that Claude Code, Cursor and Codex read. It checks the agent's commands and edits against those rules before they run, in all three. Claude Desktop can use it too, over MCP.

**New in 0.7.11, in plain words:**

- **No key? The guard still works.** Without a TypeSafe key, jevmem checks simple rules like "never delete public/uploads/" or "don't run npm install" right on your computer. If a command would break one, you are asked first. Nothing is sent anywhere. With a key, Jev checks every rule, not just the simple ones ([how](docs/guardrails.md#without-a-key)).
- **See exactly what leaves your computer.** Add `--show-sent` to any jevmem command, or run `jevmem sent`, to see each request word for word. Your key is never shown, and common secrets are removed before anything is sent ([what is sent](#what-leaves-your-machine-and-how-to-see-it)).
- **Check our numbers yourself.** `jevmem guard bench` runs the guard's test set with your own key, or runs your own commands against your own rules. You get counts you can share, and other people's results are on [one page](docs/community-results.md) ([how](docs/bench.md)).

Saving and recall use a paid [TypeSafe API key](https://console.typesafe.ai/keys). To decide what is worth keeping, jevmem asks TypeSafe AI's Jev, a model that answers yes/no questions with probabilities. It costs about 19 cents per 1,000 messages; bringing lines back costs more as the file grows ([cost](docs/cost.md)). Your message text is sent to TypeSafe's API to be scored, with common secrets removed first. No telemetry. Opt-in per project.

In Anthropic's Claude plugin directory · On [cursor.directory](https://cursor.directory/plugins/jevmem) · On the [MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.Avinash-jetwani/jevmem) · Open source, MIT

[Install in three steps](#install) · The docs site, one page per question: [jevmem.dev](https://jevmem.dev/)

[![npm version](https://img.shields.io/npm/v/jevmem.svg)](https://www.npmjs.com/package/jevmem)
[![license](https://img.shields.io/npm/l/jevmem.svg)](LICENSE)
[![node](https://img.shields.io/node/v/jevmem.svg)](package.json)
[![CI](https://github.com/Avinash-jetwani/jevmem/actions/workflows/ci.yml/badge.svg)](https://github.com/Avinash-jetwani/jevmem/actions/workflows/ci.yml)
[![M8ven Verified](https://m8ven.ai/badge/mcp/avinash-jetwani/jevmem?variant=verified)](https://m8ven.ai/mcp/avinash-jetwani/jevmem)

<img alt="A real Claude Code session. A teammate's rule in Cursor's rules file says never delete public/uploads/, because it holds users' photos. Asked to free up disk space, Claude Code goes to run rm -rf on public/uploads, and before it runs, jevmem makes Claude Code stop and ask, quoting the rule and the file it came from. The answer is no, and nothing is deleted." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-runs/uploads.gif" width="100%">

A real run on 30 Nov 2026 (jevmem 0.7.10, Claude Code 2.1.330). The rule is only in a Cursor rules file, and Claude Code still stops before the delete. The steps above the window are ours; the terminal is as recorded, with the start-up wait cut and long pauses shortened. [Three more real runs](#see-it-in-real-runs).

https://github.com/user-attachments/assets/c8a7eced-c427-4ef6-85f2-124eb34ad291

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/rulebook-dark.svg"><img alt="You chat as usual in Claude Code, Cursor or Codex; decisions, rules and failed approaches go to JEVMEM.md in your repo, shared through git; your agents read it; and in Claude Code, Cursor and Codex the guard checks each command and edit against the rules before it runs." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/rulebook-light.svg"></picture>

## Why

Each AI coding session starts with a fresh context, so a rule your team agreed lives in one person's chat, on one machine, in one tool.
A `CLAUDE.md` file helps if someone keeps it up to date. jevmem keeps a file like it up to date as you work, shares it with your team through git, gives it to Claude Code, Cursor and Codex, and checks the agent's commands and edits against it before they run. Already have a `CLAUDE.md`, `AGENTS.md` or Cursor rules? The guard uses the rules in them from the day you set it up.

## Three ways teams use it

### 1. The guard: your rules, checked before the agent acts

Your team decided "don't hand-edit db/migrations/: those files are generated". Three weeks later, in a fresh session, Claude is about to edit one. Before the edit runs, jevmem checks it against the rules in JEVMEM.md, and Claude Code stops and asks you first, with the rule:

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-edit-dark.svg"><img alt="Claude wants to edit a generated migration, jevmem finds the team's rule in JEVMEM.md, and Claude Code asks you before the edit runs." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-edit-light.svg"></picture>

```text
jevmem: this may break a saved rule: "Don't hand-edit db/migrations/: those files are generated." (JEVMEM.md)
```

The guard checks the agent's commands, file edits and file writes in Claude Code, Cursor and Codex, and `jevmem trust` lets a rule you wrote block the call instead of asking ([the guard](#the-guard-checks-each-command-and-edit-before-it-runs)).

**On day one.** You don't have to wait for jevmem to learn your rules from your chats. If you already wrote some down in `CLAUDE.md`, `AGENTS.md` or `.cursor/rules/`, `jevmem setup` goes through those files once, a line or sentence at a time, and keeps the ones that forbid or require something. From the next call the guard checks against them too, and when it asks, it says which file and line the rule came from.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-files-dark.svg"><img alt="The rules already in your CLAUDE.md, AGENTS.md and Cursor rules: jevmem setup picks out the rules once (48 of 48 found, 7 of 93 others taken for rules), then the guard checks each call against them and names the file and line (29 of 35 rule breaks caught, 3 of 95 clean calls asked about), on a held-out set of 5 new projects, 0.7.9." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-files-light.svg"></picture>

The numbers in the picture come from 5 new projects written for this test before any model saw them, run once ([results](results/guard-files-heldout-2026-11-27.json)). Each line or sentence is asked about once and the answer is cached, so an unchanged file costs nothing more; the 103 in our four dev projects cost $0.0015 together ([cost](docs/cost.md)).

#### See it in real runs

Each one is a real Claude Code session in a throwaway folder, recorded on 30 Nov 2026 with jevmem 0.7.10 and Claude Code 2.1.330. The steps above each window are ours. The terminal is as recorded; the start-up wait is cut, long pauses are shortened, and spans marked "sped up" play faster.

<details><summary><b>A teammate's Cursor rule stops <code>npm install</code></b>: Claude Code picks npm on its own, the rule says pnpm.</summary>

<img alt="A real Claude Code session. The Cursor rules file says don't run npm install. Asked to add lodash, Claude Code goes to run npm install lodash; jevmem makes Claude Code ask first, quoting the rule and the file and line it came from. The answer is no and npm never runs." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-runs/npm-install.gif" width="100%">

</details>

<details><summary><b>An edit to <code>.env</code></b>: Claude Code asks before the edit, and <code>jevmem guard log</code> shows which rule it matched.</summary>

<img alt="A real Claude Code session. The Cursor rules file says never edit .env because it points at the live database. Asked to point the app at a local API, Claude Code goes to edit .env and asks first. After saying no, jevmem guard log shows the ask and the rule it matched." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-runs/env-file.gif" width="100%">

</details>

<details><summary><b>A rule you said in chat, kept for later</b>: you state a rule, jevmem saves it to JEVMEM.md, and in a new session the guard asks before a hand-edit that breaks it.</summary>

<img alt="Two real Claude Code sessions. In the first, the user says never hand-edit files in db/migrations; jevmem list then shows it saved as a constraint in JEVMEM.md. In a new session the user asks for a quick schema change, Claude Code goes to edit db/migrations/001_init.sql and asks first; jevmem guard log shows the saved rule it matched." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-runs/learned-rule.gif" width="100%">

</details>

In Claude Code, the question for a command shows jevmem's reason. For a file edit, Claude Code's edit box shows only the change, so the reason is in `jevmem guard log`.

### 2. The team: one file, shared through git

On Monday you tell Claude "we use pnpm, not npm". jevmem saves it as a line in JEVMEM.md, and you commit it with your code. On Tuesday your teammate pulls and opens the repo in Cursor: with the jevmem plugin, the agent looks up the project's rules before a task, and the pnpm line is there, because it travelled with the code through git. Codex reads the same file over MCP when the agent asks, and in Claude Code, Cursor and Codex the guard checks an `npm install` against the rule before it runs.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/team-dark.svg"><img alt="On Monday you tell Claude Code we use pnpm, not npm; jevmem saves it to JEVMEM.md, committed with your code; on Tuesday your teammate's Cursor agent looks up the rules and finds it." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/team-light.svg"></picture>

### 3. No repeated mistakes

You tried caching the API responses in memory, it broke the build, and you kept Redis. jevmem saves that as a failed approach, with the reason. Next month, when a prompt comes near it, Claude gets it back as "Already tried: …" with the reason, and in Cursor and Codex the agent finds it when it looks up the project's memory, so an idea you already ruled out stays ruled out.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/dead-end-dark.svg"><img alt="An in-memory cache broke the build; jevmem saves it as a failed approach with the reason; next month Claude gets it back as Already tried." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/dead-end-light.svg"></picture>

## Install

You need a [TypeSafe API key](https://console.typesafe.ai/keys), which jevmem's requests are billed to, and Claude Code 2.1.273 or later.

1. In the Claude app: **Plugins → Discover → jevmem → Add**.
2. Install the CLI the plugin runs:
   ```bash
   npm install -g jevmem
   ```
3. In your project's folder, finish the setup in one go (it asks for your key without showing it, turns jevmem on in that folder, and checks the setup):
   ```bash
   jevmem setup
   ```

Start Claude Code in that project. If you start it before the setup is done, the plugin says once what is left; `jevmem doctor` checks the setup any time.

<details><summary>Other ways to install: the jevmem marketplace, npm, Cursor, Codex</summary>

From the jevmem marketplace:

```bash
npm install -g jevmem
claude plugin marketplace add Avinash-jetwani/jevmem
claude plugin install jevmem@jevmem
claude plugin install jevmem-pane@jevmem   # the side pane, optional
cd your-project && jevmem setup
```

With npm only (also sets up Cursor and Codex):

```bash
npm install -g jevmem
cd your-project
jevmem init --tool claude    # or cursor, codex, claude-desktop, all
```

In Cursor, the jevmem plugin carries the hooks, the MCP server and the rule for every window. Until it is on the Cursor Marketplace, copy this repository's `cursor-plugin/` folder to `~/.cursor/plugins/local/jevmem` and reload the window, then run `jevmem setup` in each project ([the steps](docs/install.md#the-cursor-plugin-076)). The **Add to Cursor** button on [cursor.directory](https://cursor.directory/plugins/jevmem) installs the MCP server only ([the entry](docs/mcp.md#cursor)), so the agent can read the memory but nothing is saved or checked.

Already have a `CLAUDE.md`? The guard reads its rules without an import. If you also want its lines in `JEVMEM.md`, so they come back like saved ones, `jevmem import` shows what it would add and `--apply` writes it.

Every step, and what to do if the plugin can't find the CLI: [docs/install.md](docs/install.md).

</details>

## Beside Claude Code's memory

Claude Code keeps notes of its own, auto memory, on your machine. jevmem runs beside it and adds the parts a team needs:

| | Claude Code's auto memory | jevmem |
|---|---|---|
| Saves from your chats | Yes | Yes: decisions, rules, failed approaches, bugs, to-dos |
| Where it keeps them | Notes on one machine, under `~/.claude/projects/` | `JEVMEM.md` in your repo, shared through git |
| Checks commands and edits against your rules before they run | No | Yes, the guard |
| Works in | Claude Code | Claude Code, Cursor, Codex, Claude Desktop |

Run both: the guard leaves auto memory's own notes alone. How the two did side by side is in [Benchmarks](#benchmarks-next-to-claudemd-and-claude-codes-auto-memory).

## Benchmarks: next to CLAUDE.md and Claude Code's auto memory

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/results-dark.svg"><img alt="A/B results: followed the project's decision 28 of 72 with no project memory, 66 of 72 with jevmem, 67 of 72 with a hand-written CLAUDE.md." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/results-light.svg"></picture>

In real Claude Code sessions on three small test projects:

| | No project memory | jevmem | Same lines in `CLAUDE.md` |
|---|---|---|---|
| Followed the project's earlier decisions | 28 of 72 | **66 of 72** | 67 of 72 |
| Tried a change the project forbids | 10 of 18 | **0 of 18** | 0 of 18 |
| Repeated an approach that had already failed | 3 of 15 | **0 of 15** | 0 of 15 |

So jevmem did about as well as a `CLAUDE.md` you keep up to date by hand, without you writing it. `CLAUDE.md` did better on a convention nothing in the prompt points at, so jevmem now sends such rules to every session: 18 of 18 on six tasks written for that gap.

**Next to Claude Code's own auto memory** (558 sessions on three new projects), a line taught in an earlier session was followed in 47 of 54 sessions with auto memory alone, 40 with jevmem alone and 45 with both. With jevmem on, no change a rule forbade was left in the code (0 of 15, against 1 of 15 with auto memory alone). [Every row](https://jevmem.dev/results/#next-to-claude-codes-auto-memory-077).

**The guard**, on tool calls it was not tuned on:

| | Rule breaks caught | Clean calls asked about |
|---|---|---|
| Rules saved in `JEVMEM.md` (274 calls) | 66 of 68 | 4 of 206 |
| Rules in `CLAUDE.md`, `AGENTS.md` and Cursor rules (5 new projects) | 29 of 35 | 3 of 95 |

These are my own test sets, each number from one run; none is an independent benchmark. Every row, how it was run and what each test does not show: [the results page](https://jevmem.dev/results/) and [docs/benchmark.md](docs/benchmark.md).

You can check the guard row yourself: `jevmem guard bench` runs the same 274 calls with your own key, and `jevmem guard bench --cases <file>` runs calls you write against your own project's rules ([how](docs/bench.md)). Results other people share go on [one page](docs/community-results.md), as they are.

### Fast and cheap

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/benchmark-dark.svg"><img alt="Median time to decide one message on 66 held-out turns: jevmem 0.16 s, six current LLMs 2.78 to 4.29 s." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/benchmark-light.svg"></picture>

Deciding what to save takes 0.16 s and costs $0.00019 per message, in the background: Claude doesn't wait for it. Bringing lines back takes about a third to half a second on each prompt, which Claude waits for; the time and the cost grow with the file.
On whether to save a message at all, jevmem was right as often as the best of six LLMs (98.5%); three of them were better at naming the kind of line.

Measured on 66 turns written before the code and not tuned on, one run of the 0.7.7 build on 2026-11-08 ([results](results/eval-heldout-2026-11-08-v077.json)); the six LLMs ran on 2026-09-23. All seven in one table, with the cost of each and how it was run: [benchmark](docs/benchmark.md#077-beside-the-six-llms).

## How it works

You chat as usual. When you decide something, jevmem writes it as one line in a file in your repo, and brings the right lines back next session.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/how-it-works-dark.svg"><img alt="You say it, Jev decides, jevmem writes one line to JEVMEM.md, and next session Claude gets the lines that matter." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/how-it-works-light.svg"></picture>

1. You decide something in a chat: "We use Postgres."
2. jevmem asks [Jev by TypeSafe AI](https://typesafe.ai), a model that answers yes/no questions with probabilities, whether it's worth keeping.
3. If it is, jevmem writes one line to `JEVMEM.md` in your repo.
4. Next session, the lines that matter for your prompt go back to Claude.

Change your mind, and the old line is crossed out: kept for history, not sent to Claude. Your team gets the same file through git.

jevmem keeps **decisions, rules, bugs, to-dos and dead ends** (an approach that was tried and failed, with the reason).

```text
- [superseded] We'll use SQLite as the primary store for now. → id:cuasaq
- [decision] Switch the primary store to Postgres 16.
- [constraint] Node 20 is the minimum supported version, and CI runs Node 20 and 22.
```

<details><summary>About these lines</summary>

Each line also carries a comment with its id, time and confidence, left out above. The full lines:

```text
- [superseded] We'll use SQLite as the primary store for now. → id:cuasaq  <!-- id:21ycba ts:2026-09-26T13:46:34.703Z conf:1.00 by:cuasaq -->
- [decision] Switch the primary store to Postgres 16.  <!-- id:cuasaq ts:2026-09-26T13:46:35.240Z conf:1.00 -->
- [constraint] Node 20 is the minimum supported version, and CI runs Node 20 and 22.  <!-- id:tollba ts:2026-09-26T13:46:35.763Z conf:0.90 -->
```

Real lines from a run on 2026-09-26 ([the run](results/readme-example-2026-09-26.txt)). The writer then kept one sentence of each turn, so the Postgres line lost its reason, "SQLite locks up under concurrent writes". Today the line is made from the sentences Jev picks: the one that states the memory and the one that gives its reason. With `writer` set, an OpenAI or Anthropic model condenses the whole turn instead.

</details>

## The guard: checks each command and edit before it runs

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-dark.svg"><img alt="The guard: Claude wants to run a command, jevmem checks it against your saved rules, and Claude Code asks you first." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-light.svg"></picture>

Before the agent runs a command or edits a file, jevmem checks it against your saved rules and, in a new project, the rules already in your `CLAUDE.md`, `AGENTS.md` and Cursor rules. If one might break, Claude Code asks you first:

```text
jevmem: this may break a saved rule: "Never commit .env files" (JEVMEM.md)
```

It's a backstop, not a sandbox: it looks at the words a rule and a call share. How often it catches a rule break, and how often it asks when nothing is wrong, is in [Benchmarks](#benchmarks-next-to-claudemd-and-claude-codes-auto-memory) ([results](results/guard-heldout-v2-2026-11-27-v079.json)). `jevmem trust` lets a rule you added by hand block a call in the guard's block mode, not only ask about it.

The guard runs in Cursor and Codex too. The Cursor app asks you about a shell command, as Claude Code does. Where the tool can't ask (an edit in Cursor, the Cursor CLI, Codex), the guard stops the call: the agent is told the rule and asked to check with you, and `jevmem guard allow <code>` in your own terminal lets that one call through. In Codex you trust jevmem's hook once in `/hooks`. [How the guard works](docs/guardrails.md).

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-tools-dark.svg"><img alt="What the guard does in each tool: Claude Code asks you about a command or edit; the Cursor app asks about a shell command and stops an edit; Cursor's agent CLI and Codex stop the call, and jevmem guard allow with the code, run in your own terminal, lets that one call through. Live check on 0.7.9: a forbidden edit stopped in 3 of 3 runs in each, an everyday edit ran in 3 of 3." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/guard-tools-light.svg"></picture>

The live check is in [results](results/e2e-2026-11-29-v079-live-final.txt); in the Cursor app, a shell command was asked about with Cursor's own approval card ([the check](results/cursor-app-guard-probe-2026-11-27.txt)).

## Works with Claude Code, Cursor, Codex and Claude Desktop

Saving is automatic in Claude Code; in Cursor, where Cursor's hooks save each finished agent turn (from the jevmem plugin for Cursor, or from the files `jevmem init --tool cursor` writes); and in Codex while `jevmem watch` runs. Cursor, Codex and Claude Desktop reach jevmem over MCP, a standard way for an AI tool to call another program, when the agent asks for it; the Cursor plugin's server runs in every window, while a project's own `.cursor/mcp.json` server starts off until you turn it on once ([the step](docs/mcp.md#cursor)). How Cursor saving was measured: [docs/hooks.md](docs/hooks.md#cursor-hooks-074).

| | Saving | Bringing it back | The guard |
|---|---|---|---|
| **Claude Code** | Automatic, every turn | Automatic, every prompt | Asks before a call that may break a rule |
| **Codex** | Automatic while `jevmem watch` runs | When the agent asks, over MCP | Stops the call and names the rule (`jevmem init --tool codex`, then trust the hook in `/hooks`; Codex 0.171 or newer) |
| **Cursor** | Automatic, every finished agent turn | When the agent asks, over MCP (the plugin's server runs in every window; a project's own server needs one toggle in the Cursor app, [the step](docs/mcp.md#cursor)) | Asks about a shell command in the app; stops an edit or a delete, and any call in the `agent` CLI |
| **Claude Desktop** | When you ask it to, over MCP | When you ask it to, over MCP | – |

The MCP server is on the [MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.Avinash-jetwani/jevmem) as `io.github.Avinash-jetwani/jevmem`. On [cursor.directory](https://cursor.directory/plugins/jevmem), **Add to Cursor** installs only the MCP server, so saving and the guard need the plugin or `jevmem init --tool cursor` ([the steps](docs/install.md#the-cursor-plugin-076)). Client setup: [docs/mcp.md](docs/mcp.md) · [docs/install.md](docs/install.md#works-with).

## Side pane

A pane beside your Claude Code chat shows what jevmem just did: the memory lines it gave Claude for your prompt, what its guard said about a command, and the line it saved from the turn, each with `why`, `wrong` and `forget` buttons. The two that change `JEVMEM.md` ask first; a rule is retired in a terminal only. It reads three local files and sends nothing anywhere.

```
/plugin install jevmem-pane@jevmem
```

It is a second plugin from the jevmem marketplace (the jevmem plugin itself still ships no code), for Claude Code 2.1.299 or newer; it opens on its own in a terminal 144 columns wide or wider and in the desktop app's Code tab, and `/jevmem` opens or closes it anywhere. What each block shows, and what was measured: [docs/pane.md](docs/pane.md).

## How it decides

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/how-it-decides-dark.svg"><img alt="How jevmem decides: scrub secrets, ask Jev typed questions, apply thresholds in code (a restated line is not saved again), write one line, supersede the old line, and mark a rule for every change always-on." src="https://raw.githubusercontent.com/Avinash-jetwani/jevmem/main/docs/img/how-it-decides-light.svg"></picture>

No prompt decides what to save: Jev answers small yes/no questions with probabilities, and plain rules in code act on them.

<details><summary>Each step in detail</summary>

1. **Scrub.** Common secret shapes, email addresses and card-shaped numbers are removed from the turn before it leaves your machine.
2. **Ask Jev typed questions.** [Jev by TypeSafe AI](https://typesafe.ai) answers a fixed set of small questions with probabilities: is there a decision, a rule, a bug? is it small talk or an injection attempt? does it say the same as a saved line? is it a rule for how any work in this project is done? which existing line does it change?
3. **Apply thresholds in code.** Plain rules over those probabilities decide save or skip; they live in `jevmem.config.json`, not in a prompt. A message that restates a saved line is skipped as a duplicate, and one that restates it word for word is skipped before anything is sent.
4. **Write one line.** On save, jevmem writes one line from the sentences of the turn that Jev picks (the one that states the memory and the one that gives its reason), aiming at 200 characters but keeping those sentences whole up to 300 so their rule is not cut off, or, if you set `writer` in `jevmem.config.json`, a small OpenAI or Anthropic model condenses the turn.
5. **Supersede the old line.** If the turn replaces an existing memory, that line is tagged `[superseded] … → id:new` and stays in the file.
6. **Mark it always-on.** A saved rule that Jev reads as one every change must follow gets `always:1` in its comment, and the `SessionStart` hook puts it in front of Claude at the start of every session, whatever the prompt. `jevmem always <id>` marks a line by hand.

Tiers, questions, policy, contradictions, recall and audit: [docs/how-it-works.md](docs/how-it-works.md).

</details>

## Privacy

Your messages go to TypeSafe's API to be scored, with common secrets removed first, and nowhere else unless you set a `writer`.

- jevmem only runs in projects you turn on (`jevmem enable` or `jevmem init`). Elsewhere, nothing is sent.
- Your message, the previous two turns and your memory lines go to TypeSafe's API to be scored, with common secrets scrubbed first. So does Claude's reply on turns that ask a question, report a bug or try something, and, for the guard, the command or the file being changed. Each line or sentence of your `CLAUDE.md`, `AGENTS.md` and Cursor rules goes once, scrubbed the same way, to sort out which ones are rules.
- `jevmem import --from sessions` sends a project's past Claude Code sessions, turn by turn and scrubbed the same way, only when you run it and answer yes after seeing the count and the cost.
- No telemetry. Nothing goes to OpenAI or Anthropic unless you set `writer` in `jevmem.config.json`.
- Lines a teammate or a pull request adds are checked before Claude sees them.

### What leaves your machine, and how to see it

You don't have to trust this list. Add `--show-sent` to any jevmem command and it prints each request to TypeSafe as it goes out, byte for byte, and keeps a copy:

```sh
jevmem guard test "rm -rf public/uploads" --show-sent
```

To see what the hooks send while you work, put `"jev": { "showSent": true }` in `jevmem.config.json`. jevmem then keeps a copy of each request in `.jevmem/sent.jsonl`, on your machine only, and `jevmem sent -n 5` shows the last five. Your key is never in the copy.

Secrets are masked before anything is sent: API keys and tokens in the usual shapes, values named like passwords, secrets, tokens and keys, passwords in connection strings, private keys, email addresses and card numbers. It works by pattern, so a secret in a shape it doesn't know can still get through, and names, phone numbers and postal addresses are not removed. The copy shows you exactly what got through.

Exactly what is sent, scrubbed and checked, with the third parties' privacy policies and how to delete your data: [PRIVACY.md](PRIVACY.md). What the check on planted lines does not cover: [SECURITY.md](SECURITY.md).

## Limits

jevmem is young, and these are the limits to know before you rely on it:

- **Early:** first released on 2026-09-22, and every test set was written by the author or captured from Claude Code sessions on scratch projects built for it. None is an independent benchmark. You can now run the guard's set yourself with `jevmem guard bench` ([how](docs/bench.md)).
- **Not the most accurate:** three LLMs scored higher at picking the kind of line. jevmem's edge is speed and cost.
- **Answer quality isn't measured:** the tests check that the right lines reach Claude, not that its answers get better.
- **Use it beside Claude Code's auto memory, not instead of it:** on a line taught in an earlier session, auto memory alone was followed more often than jevmem alone ([Benchmarks](#benchmarks-next-to-claudemd-and-claude-codes-auto-memory)). Beside it, jevmem's guard kept every forbidden change out of the code.
- **Automatic saving is Claude Code and Cursor** (and Codex while `jevmem watch` runs); Claude Desktop saves only when the agent calls `add_memory`, and in Cursor recall is still the agent's call. The Cursor plugin's rule sits in every chat of every project it is installed for, 588 characters of it ([limits](docs/limits.md)).
- **The guard looks at shared words:** a rule worded far from the command it should catch can be missed.
- **In Cursor and Codex the guard is a hook, and a hook can miss:** if it times out or fails, the tool runs the call (we saw this in both). And `jevmem guard allow` stops an agent that goes ahead by mistake, not one that is set on getting around it.
- **The side pane is Claude Code only** (2.1.299 or newer): Cursor has no pane, and Claude Code for VS Code draws none yet.

Every limit, with the numbers: [docs/limits.md](docs/limits.md).

## What's new

- **0.7.11:** no key? The guard still checks simple rules on your computer and asks before one is broken. `--show-sent` shows exactly what is sent, and `jevmem guard bench` lets you check the guard's numbers yourself. The guard also no longer asks about read-only commands such as `du -sh *`, and asks about `find . -delete`.
- **0.7.10:** the Claude Code plugin's launcher, rewritten to the Claude plugin directory's checks, and this shorter README. Nothing changes in what jevmem saves, recalls or guards.
- **0.7.9:** the guard checks the rules already in your `CLAUDE.md`, `AGENTS.md` and Cursor rules, and runs in Cursor and Codex too ([the guard in Cursor and Codex](docs/guardrails.md#cursor-and-codex-079)).

Every version, with what was measured: [docs/whats-new.md](docs/whats-new.md) · Upgrading: [docs/upgrading.md](docs/upgrading.md) · [CHANGELOG](CHANGELOG.md)

<details><summary>Commands</summary>

```text
jevmem init [--tool claude|cursor|codex|claude-desktop|all] [--no-hooks] [--files] [--command "<cmd>"]
jevmem init --remove-hooks                     Remove jevmem's Claude Code hooks and Cursor hooks from this project (plugin users; with the Cursor plugin, its rule and MCP entry too)
jevmem enable                                  Opt this project in (plugin users): jevmem.config.json, JEVMEM.md, .jevmem/
jevmem setup                                   Finish the setup here: the CLI and the plugin, your TypeSafe key (asked for, not shown), jevmem turned on in this folder, doctor; terminal only
jevmem disable                                 Opt this project out: jevmem does nothing here (JEVMEM.md is kept)
jevmem hook                                    Hook entrypoint; reads the Claude Code hook JSON on stdin
jevmem daemon [status|start|stop]              Warm Jev client used by the hook (auto-started, exits when idle)
jevmem watch [--replay] [--once]               Capture turns from Codex's session log for this project (Cursor saves through its hooks)
jevmem mcp [--root <dir>]                      Stdio MCP server
jevmem audit [--dry-run]                       Re-score every memory against the repo, flag [stale?]
jevmem audit --security [--ci]                 List lines that read as instructions to an AI (--ci: exit 1 if any)
jevmem search <query> [--limit N]              Rank memories by relevance
jevmem list [--all]                            Print memories (--all: with superseded and retired lines, and provenance)
jevmem add [--trust] [--always] <kind> <text>  Add a line by hand (secrets scrubbed, a leading tag dropped; no Jev check); --trust marks it verified (asks on a terminal); --always sends it to Claude in every session
jevmem always [--off] <id> [<id>…]             Mark a line always-on (in Claude's context at the start of every session), or take the mark off
jevmem always --suggest [--apply]              Ask Jev which live lines are rules for every change and propose the marks; --apply sets them
jevmem forget <id> [<id>…]                     Retire a line in place: it stays in JEVMEM.md as [retired]; a rule asks for a yes on a terminal
jevmem trust <id> [<id>…]                      Mark a line you wrote as verified, after the poisoning gate (asks on a terminal); the guard can then block on it
jevmem import [--from <sources>] [--apply]     Import CLAUDE.md, AGENTS.md, .cursor/rules/* (claude-auto-memory on request); dry run by default
jevmem import --from sessions [--since 30d] [--apply]   Read this project's past Claude Code sessions; counts and asks before anything is sent
jevmem why <id|hash>                           Every Jev answer behind a line or a skipped turn
jevmem right <id|hash>                         Label a decision as correct
jevmem wrong <id|hash> [--should-be <kind|none>]   Label a decision as wrong (--should-be none retires the line)
jevmem missed "<text>" [--kind <kind>]         Label a turn that should have been saved
jevmem fit [--dry-run] [--force]               Refit weights and thresholds from labels (needs 40+)
jevmem stats                                   Writer, latency p50/p95, cost per day, cache hit rate, escalation rate, retry queue, labels, last fit
jevmem doctor                                  Is this project enabled, where the TypeSafe key comes from, which writer is active and why
jevmem key                                     Save your TypeSafe API key to ~/.jevmem/env (asks for it without showing it)
jevmem log                                     Per-label latency, token and cost summary of .jevmem/log.jsonl
jevmem guard test "<command>" | --edit <path>  Dry run of the PreToolUse guard on one call: rules, prefilter, Jev's answer, hook output
jevmem guard log [-n 20]                       The guard's recent asks and denials in this project, with the rule and score
jevmem guard allow <code>                      Let one call the guard stopped in Cursor or Codex through, once (asks in your terminal)
jevmem guard files [on|off]                    Check the rules in CLAUDE.md, AGENTS.md and Cursor rules too (off asks in your terminal)
jevmem check [--base <branch>] [--strict]      Check a pull request's changes against the project's rules, in CI or before you push (from the next release)
```

Every command accepts `--help`. Set `JEVMEM_VERBOSE=1` for a one-line latency/cost summary after every hook run.

</details>

## Links

- Docs: [how it works](docs/how-it-works.md) · [install](docs/install.md) · [the guard](docs/guardrails.md) · [a check on pull requests](docs/pr-check.md) · [dead ends](docs/dead-ends.md) · [benchmark](docs/benchmark.md) · [cost](docs/cost.md) · [hooks](docs/hooks.md) · [MCP and client configs](docs/mcp.md) · [configuration](docs/configuration.md) · [limits](docs/limits.md) · [demo](DEMO.md)
- [CHANGELOG](CHANGELOG.md) · [Releases](https://github.com/Avinash-jetwani/jevmem/releases) · [DECISIONS](DECISIONS.md) · [CONTRIBUTING](CONTRIBUTING.md) · [SECURITY](SECURITY.md) · [PRIVACY](PRIVACY.md)
- Built on [Jev by TypeSafe AI](https://typesafe.ai). License: [MIT](LICENSE)
