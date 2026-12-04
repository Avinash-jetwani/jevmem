# Guard results from other people

Every guard number in the README comes from my own test sets. This page collects results that other people ran with their own key, on the published set or on calls they wrote about their own projects.

To add yours, run [`jevmem guard bench`](bench.md) and paste the block at the end of its output into a [new issue](https://github.com/Avinash-jetwani/jevmem/issues/new?template=guard_result.yml). I add each one here as it is, including results that look worse than mine.

## On the published set (`guard-heldout-v2`, 274 calls)

For comparison, my own first run of the command, on 4 Dec 2026 with jevmem 0.7.11 and my own key: it caught 66 of 68 calls that break a rule and asked about 3 of 206 clean calls. In block mode it denied 65 of 68 and blocked none of the 206 clean calls. 158 of the 274 calls shared nothing with any rule and were never sent, so 116 requests went to Jev ([summary](../results/guard-bench-2026-12-04-v0711.json)). The README's row comes from the same set on 27 Nov (jevmem 0.7.9), when 4 clean calls were asked about, so Jev's answers can differ a little from one run to the next.

| Date | Who | jevmem | Caught (ask mode) | Clean calls asked about | Link |
|---|---|---|---|---|---|
| | No results yet | | | | |

## On people's own projects

| Date | Who | jevmem | Calls | Caught (ask mode) | Clean calls asked about | Link |
|---|---|---|---|---|---|---|
| | No results yet | | | | | |
