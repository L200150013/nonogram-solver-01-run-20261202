# Nonogram Solver — "Gridlock"

One program, `main.ts` (Node 22, plain JavaScript in a `.ts` file, Node
builtins only, no network, no clock, no randomness). It reads every
`/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt`
(`#` filled, `.` empty, one line per row).

## How it solves

1. **Exact line solving.** For each row and column, two reachability tables
   (blocks that fit before / after every position) enumerate every placement
   consistent with the cells already known; a cell is set only when every
   placement agrees on it. Rows and columns propagate to a fixed point,
   driven by dirty flags so only changed lines are re-solved.
2. **Probing.** When line solving stalls, each unknown cell is tried both
   ways with propagation. A value that contradicts is ruled out; cells both
   trials agree on are forced (compared only over the cells the trials
   actually changed, via their trails). Passes repeat until nothing moves.
3. **Backtracking.** When probing stalls, depth-first search branches over
   the placements of the line with the fewest consistent placements
   (counted, capped at 12); when every line has too many placements it
   branches on one cell of the most constrained line instead. Branch order
   is fixed, so the search is fully deterministic.

## Budgets (work-counted, never wall time)

Per instance, by board size (longest side):

| size | line-solve budget | probing cap |
| ---- | ----------------- | ----------- |
| ≤30  | 120,000 | 80,000 |
| 40–50 | 200,000 | 150,000 |
| 60–70 | 80,000 | 30,000 |

Search nodes: `4,000 + 12 × cells`. A run past its budget writes its best
partial grid in valid format, so the instance is always answered. No
`Date.now`, no `performance.now`, no `Math.random`: two runs write
byte-identical files.

## Verified (practice set, 1 Dec 2026)

- Practice score: **600,000** — 6/10 instances solved (i001–i006); the
  four 60–70 boards (i007–i010) resist line solving, probing and search
  alike (after line solving ~4,020 of ~4,030 cells are still unknown and
  every line has >1,000 placements; even the kit's own reference solver
  fails them in 2,000,000 line solves). Baseline line-guess 1.0.0 scores
  **200,000** on the same set, so this entry beats it by 400,000.
- Determinism: two runs byte-identical on all 10 `solution.txt`
- Runtime: **14.5 s** for the whole practice set locally (wall 60 s)
- Random puzzles (own generator, seeded, filtered non-line-solvable):
  **16/24 solved** — all 16 small/mid boards, 0/8 big boards; slowest
  single puzzle 3.81 s; 24-puzzle set in 26.9 s

## Files

- `main.ts` — the whole solver, single file (21,872 bytes)
- `README.md` — this file (1,874 bytes)
