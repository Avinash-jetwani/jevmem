# Codex hook payloads, captured for the guard

Real payloads from `codex exec` (codex-cli 0.171.0-alpha.13.2, bundled with the ChatGPT app), written by a logging-only
hook in a scratch git project, on 2026-11-27 (`date -u`), 18:55Z to 18:56Z. Run with `--ignore-user-config --ephemeral
--dangerously-bypass-hook-trust -s workspace-write --json`, the hooks given as a session layer (`-c hooks.<Event>=…`),
model `gpt-6.2-sol` (Codex's default). Paths are `<project>` and `<home>`. `run.jsonl` is the exec stream.

- `x1b/`: a shell command and three `apply_patch` calls (add, update, delete): `PreToolUse` `Bash` with
  `tool_input.command`, `apply_patch` with the patch text in `tool_input.command`.
- `x2/`: a deny with a reason (Bash) and exit 2 (apply_patch): both stopped, the agent saw the reason.
- `x3/`: "ask" (Bash) and a hook past its timeout (apply_patch): both calls ran.
