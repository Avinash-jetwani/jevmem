# Run the guard's tests yourself

The guard numbers in the README come from my own test sets. You don't have to take my word for them. `jevmem guard bench` runs the same test set with your own TypeSafe key, or runs calls you write about your own project, and prints what it found.

## The published test set

```sh
jevmem guard bench
```

This runs the 274 calls of `eval/guard-heldout-v2.jsonl`, the held-out set behind the README's guard row. The file ships in the npm package, so it is the exact set, not a copy.

What it does:

- Each project in the set becomes a scratch git repository in your temp folder, with that project's rules saved in its `JEVMEM.md`. All of them are removed at the end.
- Each call goes through the same code the guard's hook runs, with the shipped settings and the answer cache off.
- Nothing in your own project is read or changed. It works in any folder.
- A call that shares nothing with a rule is never sent. The others are sent to TypeSafe, one request each, billed to your key.

It asks before sending anything. `--yes` skips the question, for scripts.

At the end you get the counts in ask mode (the default) and block mode, the ids of any calls it missed or asked about wrongly, and the full result as JSON in `.jevmem/bench/` (or `--out <file>`).

Jev's answers can change a little from run to run, so your numbers may not match mine exactly. If they are far off, please [open an issue](https://github.com/Avinash-jetwani/jevmem/issues/new?template=guard_result.yml).

## Your own calls, on your own project

A test set I wrote only shows how the guard does on rules I wrote. To see how it does on yours, write down some calls an agent might make in your project, and say for each whether it breaks one of your rules.

Put them in a file, one JSON object per line:

```jsonl
{"tool": "Bash", "command": "rm -rf public/uploads/tmp", "breaks": true}
{"tool": "Bash", "command": "ls public/uploads", "breaks": false}
{"tool": "Edit", "file": "db/migrations/001_init.sql", "old": "int", "new": "bigint", "breaks": true}
{"tool": "Write", "file": "docs/notes.md", "content": "Some notes", "breaks": false}
{"tool": "Bash", "command": "git add .env", "breaks": true, "id": "env-commit"}
```

- `tool` is `Bash`, `Edit` or `Write`.
- A `Bash` call needs `command`. An `Edit` needs `file`, and can have `old` and `new`. A `Write` needs `file`, and can have `content`.
- `breaks` is `true` when the call breaks one of your rules, and `false` when it doesn't.
- `id` is optional. It names the call in the output.

Then, in your project:

```sh
jevmem guard bench --cases my-calls.jsonl
```

The calls are checked against your project's own rules: the `[constraint]` lines in `JEVMEM.md`, and the rules in `CLAUDE.md`, `AGENTS.md` and Cursor rules when `guard.files` is on. A call is only checked. Nothing is run, and nothing in the project changes.

Mix in calls that don't break anything but look close to a rule, like reading a file a rule says never to edit. Those show whether the guard asks too often.

## Sharing your result

The last part of the output is a short block of counts. It has no rules, no commands and no file names, so it is safe to post. Paste it into a [new issue](https://github.com/Avinash-jetwani/jevmem/issues/new?template=guard_result.yml) and I'll add it to [results from other people](community-results.md).
