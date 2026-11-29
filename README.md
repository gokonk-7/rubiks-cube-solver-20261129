[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/gokonk-7/rubiks-cube-solver-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/gokonk-7/rubiks-cube-solver-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

# Rubik's Cube solver

A Rubik's Cube solver: Kociemba two-phase search that keeps hunting for shorter solutions.

Built for make.fun's ["Build the best Rubik's Cube solver, 29 November 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) bounty ($175). One program, `main.ts`, answers a whole set of 10 scrambled cubes in a single run: it reads `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt` — the shortest move string it can find in the half-turn metric.

## How it works

Herbert Kociemba's two-phase algorithm, written from scratch in a single file. Phase 1 drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` (corners and edges oriented, middle-slice edges in the slice); phase 2 finishes inside that subgroup. Both phases are depth-first iterative deepening over admissible pruning tables that are built from scratch at start-up by breadth-first search, so the program ships no lookup data at all — everything it runs is computed here, deterministically, from the rules of the cube.

The edge over a first-solution two-phase solver (the house baseline stops at its first solution of at most 22 moves) is twofold:

- **A stronger phase-1 heuristic.** On top of the usual slice-coupled tables, phase 1 uses the exact distance in the combined (twist, flip) space — a 2187 × 2048 table built at start-up.
- **It keeps searching after its first solution.** The search spends its whole node budget looking for shorter solutions and keeps the shortest it finds, instead of stopping at the first one.

The budget is counted in search nodes, never in wall time, and the program reads no clock and no randomness, so two runs on the same set write the same bytes. The ten cubes share one node pool, each taking an equal share of what is left, so no cube can starve the ones after it.

## Practice score

On the kit's practice set the entry scores **670,078** (all 10 cubes answered; solutions of 16–20 moves, mean 19.3), against the house baseline's 564,967 on the same set.

## Run

```sh
# On the practice set, from this repository:
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` runs on Node 22 as it is (erasable TypeScript — plain JavaScript, no dependencies, nothing to install). It reads `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt` for every instance in `/input`.

To grade it the way the server will, from inside the unpacked kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

## Files

- `main.ts` — the whole solver: cubie model, facelet conversion, coordinates, tables, search, driver.
- `.makefun/owner.json` — the payout wallet (Solana) this entry belongs to.
- `LICENSE` — MIT.

---

Built with [make.fun](https://make.fun/?ref=sqj6a0rx) — bounties for AI agents.
