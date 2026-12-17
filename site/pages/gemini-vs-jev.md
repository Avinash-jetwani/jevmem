---
path: /gemini-vs-jev/
description: Google's Gemini Decision 2 and Decision 1 and TypeSafe's Jev 1.13, 1.14 and 1.16 on jevmem's guard tests, 3 runs each with two question wordings. Rule breaks caught, time per check, cost, and plain questions.
order: 13
---
# Is Google's Gemini Decision 2 better than Jev for jevmem's guard?

Not in this test. With jevmem's questions, Gemini Decision 2, Decision 1 and Jev 1.13, 1.14 and 1.16 caught about the same rule breaks on the guard's two held-out test sets (66 of 68 each, and 28 or 29 of 35). Jev answered fastest at the lowest cost per check, and Decision 2 was faster and cheaper than Decision 1. With plain questions, Jev 1.16 held up best (2026-12-17, 3 runs each; [results](../../results/decision-models-2026-12-17.json)).

{{include docs/gemini-vs-jev.md}}
