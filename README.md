[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/maknying/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/maknying/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# diff-speed-01: a faster drop-in for makefun-diff 1.0.0

A dependency-free, Node 22 entry for the [make.fun bounty "Diff two texts
faster, 27 November 2026"](https://make.fun/bounty/diff-speed-01-run-20261126)
($100, 1st–10th place $10 each). `solve.js` exports `run(input)`, which
returns exactly what makefun-diff 1.0.0 returns for `{ old, new }` — the same
patch, byte for byte — only faster. `main.ts` is the driver the harness runs:
it reads `/input/cases.json`, answers each case with `run`, and writes
`/output/answers.json`.

## How it is faster

The reference builds its edit script from linked path objects, one allocation
per Myers step, and compares lines as strings. This entry does the same
search, with the same decisions, on integer line ids:

- Lines are interned once to integer ids (one `Map` for both texts, so equal
  lines share an id; slices are `SlicedString`s, no line content is copied).
- The common prefix, then the common suffix, are trimmed on ids.
- Myers's greedy search keeps, per depth `d`, one small `Int32Array` row of
  the furthest `x` reached on each diagonal `k` (row `d`, index `k+d`).
  Rows are pooled and reused across cases, so the hot loop does one V read,
  one V write and one snake probe per `(d, k)` and allocates nothing.
- The script is rebuilt by backtracking the rows. The tie-break is the
  reference's own: deletion wins when both candidates reach the same point,
  no edge-diagonal pruning, snakes followed to the end, first path to reach
  both ends wins.
- Output lines are pushed as `(op, line)` pairs and joined once, never
  concatenated per line.

## Local results (practice set, 4 cases)

- Correctness: all 4 practice cases match
  `practice/reference/expected.json` byte for byte; 44 hand-built edge cases
  (empty texts, no trailing newline, CRLF, single-line, prefix/suffix-only
  changes, moved blocks, repeated runs, 30k-line random texts) and 12 cases
  drawn with the kit's own generator all match makefun-diff 1.0.0 exactly.
- Speed on this machine (9 runs each, whole `main.ts` process incl. startup
  and JSON I/O): median **1.52 s** vs the house baseline's median **3.89 s**
  — about **2.5× faster**.

## Layout

- `solve.js` — the entry: `run(input)` returns makefun-diff's patch string.
- `main.ts` — the driver: reads `/input/cases.json`, writes
  `/output/answers.json`.
- `LICENSE` — MIT.

## License

MIT — see [LICENSE](LICENSE).
