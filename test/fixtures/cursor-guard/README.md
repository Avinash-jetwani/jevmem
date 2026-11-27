# Cursor tool-hook payloads, captured for the guard

Real payloads from Cursor's `agent` CLI, written by a logging-only hook (the payload, the hook's working directory and
Cursor's variables; no jevmem code) in a scratch git project, on 2026-11-27 (`date -u`), 18:48Z to 18:58Z. `c1` started
on CLI 2026.10.16-e3cb207, which updated itself during the run; `c2` to `c6` ran on 2026.11.22-e9042b2. Model
`grok-4.7`, `agent -p --trust --force --output-format stream-json`. Paths are `<project>`, `<plugin>`, `<probe>` and
`<home>`, the account's email `user@example.com`. `run.stream.jsonl` is the CLI's own stream, `run.meta` its exit and times.
Each file's `answer` is what the probe hook answered.

- `c1/`: a shell command, a create, an edit and a delete. Shell: `preToolUse` (`Shell`) and `beforeShellExecution`; a
  create and an edit both arrive as `preToolUse` `Write` with the whole new `content`; a delete as `preToolUse` `Delete`.
  The Claude-format `PreToolUse` hook in `.claude/settings.json` (`claudefmt`) got the same payloads.
- `c2/`: `preToolUse` denies Shell and Write; the agent saw `user_message`, not `agent_message`.
- `c3/`: `beforeShellExecution` and `preToolUse` answer "ask"; with `--force` both calls ran.
- `c4/`: a hook past its timeout (Shell) and one that exits 1 (Write): both calls ran; exit 2 (Delete) stopped it.
- `c5/`: the same from a plugin (`--plugin-dir`): plugin hooks fire and deny, from the plugin's folder.
- `c6/`: answers `{}` and empty output: both calls ran.
