# Working on jevmem

Setup, scripts, evals and the release steps are in [CONTRIBUTING.md](CONTRIBUTING.md). Why things are the way they are is in [DECISIONS.md](DECISIONS.md).

## How much to check

- While you work, run the tests for the files you changed: `pnpm vitest run test/<name>.test.ts`. Some tests start `dist/cli.js`, so run `pnpm build` first.
- Before you open a pull request, run `pnpm build && pnpm lint && pnpm test && node scripts/check-claims.mjs` once. The full test suite takes about a minute and a half.
- If something fails, fix it and re-run what failed. If nothing changed since a run passed, use that result.
- Evals, benchmarks and `scripts/e2e.sh` call paid APIs. Run them when the task asks for a measurement or a release, not as an extra check.
- For a bug that is hard to reproduce, or a risky change (hooks, the guard, keys, what gets saved), check as much as you need to. The held-out sets are still run once, as CONTRIBUTING.md says.
- A release follows every step in CONTRIBUTING.md. Nothing here shortens it.

## Scope

- Do what was asked. If you notice other work worth doing, list it at the end and leave it alone.
- Think for yourself when another agent or a review bot objects. Check the objection against the code before you act on it or stop. Another agent's yes is not the maintainer's yes.
- Ask the maintainer before you merge, tag, release, publish or change `plugin/`.

## Reporting

- Before a long task, say in a sentence or two what you plan to do. Give a short update when you start a major part, change the plan or launch something slow.
- End with what changed, what you ran and its result, and what is still weak or unchecked. Use plain words and full sentences.
