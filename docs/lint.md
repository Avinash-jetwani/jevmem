[← README](../README.md)

# Find rules that clash or are out of date

*After 0.7.11: not in a published version yet.*

A rules file grows, and some of it stops being right. Someone switches from npm to pnpm and the old line stays. A folder moves and the rule about it doesn't. Two branches each add a rule and git merges both. The agent then reads all of it.

`jevmem lint` reads `JEVMEM.md` and the `CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md` and `.cursor/rules` files beside it, and tells you which lines to look at. A clash between two of those files is found too. In a project with only a `JEVMEM.md`:

```text
$ jevmem lint
JEVMEM.md: 5 live lines checked, 4 findings.

Rules that clash (1)
  line 9  k3v9qa  [decision] Run `npm install` after a pull
  line 10  p7d2mx  [constraint] Use pnpm, not npm
    one line says to use `npm install` and the other forbids `npm`; p7d2mx is the newer line

Rules that name something that is gone (2)
  line 11  t4w8zn  [constraint] Never edit src/legacy/ by hand
    `src/legacy/` is gone: moved to `src/core/` in 4071e7a (2026-12-18)
  line 12  c6r1ye  [preference] Use moment for dates
    `moment` was taken out of package.json and no package.json here lists it now

Problems in the file (1)
  line 14  [constraint] Never push on a Friday
    jevmem does not read this line: it has no id comment. Add it with `jevmem add <kind> "<text>"` and take this one out

Nothing was changed. `jevmem forget <id>` retires a line of JEVMEM.md you no longer want.
```

It needs no TypeSafe key, sends nothing, and never changes a file. You decide what to do with each line.

## What it checks

| | What it reports |
|---|---|
| Clash | One rule says to use what another forbids; the same rule with and without "never"; the same rule with two different numbers; a newer line that drops or replaces something by name while an older one still builds on it; a replaced line that is live again after a merge |
| Gone | A rule names a file or folder that was deleted or moved (with the commit, and the new place when git can tell), a `package.json` script, a `make` or `just` target, or an npm package that is no longer there |
| Repeated | Two lines of one file that say the same thing. The same rule in `CLAUDE.md` and `AGENTS.md` is not reported, since each is there for a different agent |
| The file | A line jevmem does not read because it has no id comment; two lines with one id; a line replaced by one that is not in the file |

Superseded and retired lines are history, so they are left out. So are bugs, dead ends and to-dos in the clash and gone checks, since they describe the past or something not built yet.

## What it doesn't catch

It reads plain wording and stays quiet when it isn't sure. "Indent with tabs" next to "Two spaces per level" is a clash it can't see. A clean result means nothing obvious is wrong, not that every rule agrees.

- A path that git never had is reported only when it clearly belongs to a folder in your repo.
- Removed packages are looked up in the git history of `package.json`, so other languages are not covered.
- In a shallow clone, as most CI jobs use, a deleted file can be missed. The output says so.
- A rule that says in one part of a sentence that a file is gone and names it in another can be reported anyway: "We stopped using DVC, there is no dvc.yaml any more".
- In the instruction files, headings, code blocks, tables and statements under three words are skipped. A Cursor rule with `globs` is not compared with rules for other files.

## Ask Jev as well

```sh
jevmem lint --jev
```

This also asks Jev, for each pair of rules, whether both can be followed. It finds clashes the plain check can't read. It needs your TypeSafe key and an enabled project, and it sends the text of those rules, from `JEVMEM.md` and the instruction files, with secrets removed. At most 600 pairs are asked, the ones that share words first, and the output says when some were left out. To see what is sent, add `--show-sent`.

## How well it works

**Clashes.** The test uses sets written earlier for a different question, so nothing in them was made for this check. In each, a chat message reverses one saved line and leaves the others standing. The held-out set was run once, after the check was finished.

| Held-out set | Plain check | With Jev |
|---|---|---|
| Reversed lines caught | 7 of 17 | 14 of 17 |
| False alarms on the other pairs | 0 of 476 | 0 of 476 |

On the set it was built with, the plain check caught 10 of 33 and Jev 25 of 33, with no false alarms on 347 other pairs. These are chat messages, worded more loosely than most saved rules. The plain check also raised no false clash on the 264 rule lists in our test data. All of these sets are written by the author, not by outside users ([dev](../results/lint-dev-2026-12-22-jev.json), [held-out](../results/lint-heldout-2026-12-22-jev.json), [script](../scripts/eval-lint.mjs)).

On the instruction files of five held-out projects (145 statements), written to have no contradictions, neither check raised a false clash; Jev was asked about 1,518 pairs. How many real clashes it catches in such files is not measured ([results](../results/lint-files-heldout-2026-12-22-jev.json)).

The Jev numbers above are from Jev 1.13. New projects now use Jev 1.16, run once on the same sets: it caught 31 of 33 on the set the check was built with and 14 of 17 on the held-out set (1.13 in the same session: 25 and 15), with no false alarms on the other pairs, and raised one false clash on the held-out instruction files, where 1.13 raised none ([results](../results/jev-1.16-heldout-2026-12-22.json)).

**Things that are gone.** A separate Claude agent wrote nine small projects as they were before and after a change, with rules for each, from a description of the question and without seeing the check. Three were used to improve it. The other six were run once, at the end:

| Held-out set, six projects | |
|---|---|
| Rules that name something gone, caught | 59 of 60 |
| Rules that still hold, reported by mistake | 4 of 108 |

All four mistakes were rules that say themselves that the file is gone, as in the DVC example above. These are made-up projects with two commits each, so a real repository with years of history may do worse ([results](../results/lint-gone-heldout-2026-12-22.json), [script](../scripts/eval-lint-gone.mjs)).

## In CI and scripts

`--ci` exits with 1 when something is found and 2 when the check could not run. In GitHub Actions, check out with `fetch-depth: 0` so git's history is there. `--json` prints the same findings as JSON.

## lint or audit?

They answer different questions. `jevmem lint` compares your rules with each other and with what is in the repo, for free. [`jevmem audit`](how-it-works.md#audit-one-noul-per-memory-srcauditts) asks Jev whether each line still looks true and marks the doubtful ones `[stale?]` in the file.
