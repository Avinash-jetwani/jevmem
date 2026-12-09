---
path: /gemini-vs-jev/
description: Google's Gemini Decision 1 and TypeSafe's Jev on jevmem's guard tests, 3 runs each with two question wordings. Rule breaks caught, time per check, cost, and where Gemini did better.
order: 13
---
# Is Google's Gemini Decision 1 better than Jev for jevmem's guard?

Not in this test. With jevmem's questions, both models caught about the same rule breaks on the guard's two held-out test sets (66 of 68 each, and 29 against 28 of 35), and Jev answered 2 to 3 times faster at a lower cost per check. With plain questions, Gemini held up better (2026-12-09, 3 runs each; [results](../../results/gemini-vs-jev-2026-12-09.json)).

{{include docs/gemini-vs-jev.md}}
