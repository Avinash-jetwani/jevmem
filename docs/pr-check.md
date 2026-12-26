[← README](../README.md)

# Check pull requests against your rules

The guard checks an agent's commands and edits as it works. It can't see a change made by someone who doesn't have jevmem, or by hand. `jevmem check` covers those: it reads what a branch changes and checks it against the project's rules, whoever wrote it.

It uses the rules you already have: the `[constraint]` lines in `JEVMEM.md`, and the rules in `CLAUDE.md`, `AGENTS.md` and `.cursor/rules/`. A project with only a `CLAUDE.md` works too. The rules of a [shared pack](packs.md) count as well.

`jevmem check` comes with the release after 0.7.11.

## On GitHub

Save this as `.github/workflows/project-rules.yml`:

```yaml
name: project rules
on: pull_request

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # the check compares with the base branch
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npx --yes jevmem@latest check
        env:
          TYPESAFE_API_KEY: ${{ secrets.TYPESAFE_API_KEY }}
```

Then add your TypeSafe key as a repository secret named `TYPESAFE_API_KEY` (Settings, then Secrets and variables, then Actions). Without the secret the check still runs, on fewer rules ([below](#without-a-key)).

A broken rule fails the check and is marked on the line in the pull request, with the rule and where it is written. The job's summary lists everything it found.

GitHub doesn't give secrets to a pull request from a fork, so those get the check without a key. Don't switch the workflow to `pull_request_target` to get around that: it would run with your secrets on code you haven't reviewed.

## On your machine

Before you push, in the project:

```sh
jevmem check                  # against origin's default branch
jevmem check --base develop   # against another branch
```

It reads commits, so commit first. In another CI system, run the same command with `--base` set to the branch the change will merge into.

## What it says

```text
1 broken rule, 1 rule that may be broken.

BREAKS     db/migrations/001_init.sql:4
           "Never edit files under db/migrations/; add a new one" (JEVMEM.md; score 0.97)

MAY BREAK  "Handlers never call console.log" (CLAUDE.md line 14)
           src/api/users.ts:12 (score 0.63)
```

(An example, not a real run.)

- **Breaks**: Jev's score is at or above `guard.blockMin` (0.97 unless you changed it; 0.9 on Jev 1.13). The check fails.
- **May break**: the score is at or above `guard.askMin` (0.5). It's a warning, and the check passes. Warnings are listed by rule in the report and the job summary, not marked on the lines. Add `--strict` to fail on these too.

A rule against editing a file by hand, such as "`pnpm-lock.yaml` is generated, don't hand-edit it", is only ever a warning. The change shows that the file is different, not whether a person or a tool wrote it.

| Exit code | Meaning |
|---|---|
| 0 | No broken rule |
| 1 | A broken rule (with `--strict`, also one that may be broken) |
| 2 | The check could not run, or could not check everything |

It can be wrong in both directions, like the guard. To see how it does on your project first, add `continue-on-error: true` to the step and read the results for a while before you make the check required.

`--json` prints the result as JSON.

## What it checks

Each part of the change is checked as the call that would have made it: a changed part of a file as an edit, a new file as a write, a deleted file as a delete, a renamed file as a move. Commit messages are checked against rules about commit messages. A part that shares nothing with any rule is not sent.

- **The rules come from the base branch.** A pull request that deletes a rule and then breaks it is still caught. The report says when a pull request removes or rewords a rule, so a person can look. A new rule counts from the next pull request. The same goes for the settings in `jevmem.config.json`.
- **`guard.mode` doesn't matter here.** It is about the hook. `guard.files` does: when it is off, only `JEVMEM.md` is read.
- **A planted rule is not used.** Lines in `JEVMEM.md` go through the same check for instructions aimed at an AI as everywhere else, and the report lists any it left out.
- **Docs pages** (`.md`, `.rst`, `.txt`) are checked only against rules that name them or are about the docs. A rule about code would match every page that talks about that code.
- **Lock files** (`package-lock.json`, `pnpm-lock.yaml` and the like) are checked by their path and the first part of the change only.

What it can't see: commands someone ran, a force-push, a merge that skipped review, and anything else that doesn't show in the diff. The guard is for those. It also misses what the guard misses: a rule worded far from the code that breaks it.

## How well it does

Measured once on 22 December 2026, with the real Jev and the default settings.

| | Result |
|---|---|
| Edits that break a rule: the check named the rule | 30/37 |
| Edits that break a rule: the check failed | 25/37 |
| Clean edits it flagged | 3/88 |
| Clean edits it failed | 1/88 |

The table is from Jev 1.13, one run. On Jev 1.16, now the default, with `guard.blockMin` at 0.97, three runs each: it named the rule for 30/37 again and failed 23, 24 and 24 of 37, so one or two more are warnings instead of failures. It failed 1/88 clean edits ([results](../results/jev-1.16-heldout-2026-12-22.json)).

These are the labelled edits of the guard's own test sets, each made into a small pull request. The guard had been run on them before, so read this as a check that nothing got lost, not as a fresh test ([results](../results/check-heldout-2026-12-22.json)).

Then the last 30 commits of five public repositories, each checked as a pull request against the rules in that repository. In the two the check had never been run on, vercel/ai and astral-sh/uv, none of the 60 commits failed, and 11 had warnings. In the three we used while changing the check, 3 of 90 failed. Read against the code (by Claude), none of them really broke a rule. The check had missed an exception or a limit written in the lines around the rule, or a time limit set in another file ([results](../results/check-repos-2026-12-22.json)).

So expect some false alarms, and read them before you make the check required.

## Without a key

With no TypeSafe key, it checks the rules simple enough to match by themselves, such as "Never delete anything under public/uploads/" or "Never commit .env files" ([which rules those are](guardrails.md#without-a-key)). What it finds is a warning, because a plain match can't tell an exception from a break; `--strict` makes it fail. Nothing is sent.

## What is sent, and what it costs

For each part that shares something with a rule: the file path, at most 600 characters of new text and 300 of replaced text, and the rules it might break, with common secrets removed first ([PRIVACY.md](../PRIVACY.md)). Also the rules themselves, once per run. Add `--show-sent` to see each request.

The last line of the report says how many requests it made and what they cost. It stops at 2,000 requests in one run and says what it left out; `--max-requests` changes that.
