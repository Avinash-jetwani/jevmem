# Shared rule packs

[← README](../README.md)

> **Not released yet.** This comes with the first release after 0.7.11.

`JEVMEM.md` belongs to one repository. A shared rule pack is for the rules that hold in all of them: the package manager your team uses, the files nobody edits by hand, how a commit is written. You keep those rules in one place, and each repository uses them beside its own `JEVMEM.md`.

## Set one up

1. **Keep the rules in a repository.** A pack is an ordinary `JEVMEM.md`, so any repository that uses jevmem can be one. For a separate rules repository:

   ```sh
   mkdir team-rules && cd team-rules && git init
   jevmem init --no-hooks
   jevmem add constraint "Never run npm install; use pnpm."
   jevmem add --always preference "Every log line goes through the shared logger."
   ```

   Commit it and push it where your team can read it.

2. **Use it in each project.** In a project where jevmem is on:

   ```sh
   jevmem pack add github:your-org/team-rules
   ```

   This copies the rules to `jevmem-packs/team-rules.md` and names the pack in `jevmem.config.json`. Commit both.

The source can be `github:owner/repo`, an `https://` or `git@` address, or a folder on your computer. `--ref` picks a branch, a tag or a commit, `--file` a file other than `JEVMEM.md`, and `--name` the pack's name here. A private repository is read with the git sign-in you already have.

## What a pack does in your project

- **The guard** checks calls against the pack's `[constraint]` lines too. When one matches, the question names the copy and the line: `jevmem-packs/team-rules.md line 6`. Without a TypeSafe key, the plain rules are checked on your computer, as your own are.
- **Recall, search and the MCP tools** bring the pack's lines back like your own, marked with the pack's name.
- **Always-on lines** in the pack go to the agent at the start of each session.

Four kinds of line are shared: `constraint`, `preference`, `decision` and `dead-end`. To-dos, bugs and architecture facts stay behind, since they describe the repository they came from.

If a project's own `JEVMEM.md` already says the same thing, its own line is used.

## When the shared rules change

```sh
jevmem pack update           # get the rules again and show what changed
jevmem pack update --check   # change nothing; exit 1 if a copy is out of date (for CI)
```

Nothing updates by itself. The new rules arrive as a change to `jevmem-packs/`, so somebody sees them in a diff before they apply. If the source can't be read, the copy stays as it is.

Change the rules at the source, not in the copy. A copy edited by hand still works, but `jevmem doctor` and `--check` say so, and the next update replaces it.

## When one rule doesn't fit a project

```sh
jevmem pack list             # the rules and their ids
jevmem pack skip s9e562b4    # switch this one off in this project
jevmem pack skip s9e562b4 --off
jevmem pack remove team-rules
```

The skipped id is kept in `jevmem.config.json`, so it holds for everyone in the project, and it still holds if the rule is reworded at the source. `skip` and `remove` need a terminal.

## Safety

A pack's text comes from another repository, so jevmem treats it with the same care as a line that arrived in a pull request.

- Each line goes through the [poisoning gate](../SECURITY.md#memory-poisoning) before an agent sees it or Jev checks a call against it. `pack add` and `pack update` ask the gate at once when there is a key; a teammate's clone asks on the first prompt or after the first turn.
- A line the gate withholds is never served or enforced, but its text is still in the copy. `pack add`, `pack update` and `pack list` name it, so you can look before you commit.
- The guard asks about a pack's rule and never denies on one, in `block` mode too.
- The [tamper check](guardrails.md#the-tamper-check) asks before an agent edits a rule out of the copy, deletes it, changes `packs` in `jevmem.config.json`, or runs `jevmem pack skip`, `remove` or `update`.
- An address with a token in it is refused, because `jevmem.config.json` is committed. So are `http://` and `git://`, which are not encrypted.

Only `jevmem pack add` and `jevmem pack update` contact the source, with your own `git`, and only when somebody runs them. No hook does.

## Limits

- Saying "we use npm in this project after all" saves a line in this project's `JEVMEM.md`, but it does not switch off a pack's rule. Use `jevmem pack skip`.
- `jevmem trust`, `forget` and `always` work on the project's own lines, not on a pack's.
- `jevmem audit` does not mark a pack's lines as stale. `jevmem audit --security` does check them.
- A jevmem without this feature ignores the packs.
