# Reflection: tools
Source: d949f874
Covers: tools :(exclude)tools/cinematics :(exclude)tools/kiosk-aged :(exclude)tools/*.json
Rule: the code wins. If this file and the code disagree, fix this file.

## Purpose
`tools/` holds the command-line programs that build, check and measure levels. Most run with `vite-node`.
Root `package.json` scripts name the main ones. The nightly review tools sit in `tools/review`.
The tools read the packages. The packages never import the tools.

## Key files and symbols
- `build-levels.ts` (`pnpm levels:build`): sequencer, generator and rater for each level index. It runs one child process per level.
- `build-levels.ts`: `workLevel` builds one slot. `main` runs the pool. It calls `digestLog` after each build.
- `recipe-reroll.ts`: `buildWithRerolls` re-rolls a failed recipe. It uses the recipe register in `packages/sequencer/data`.
- `candidate-digest.ts` (`pnpm levels:digest`): `digestLog` folds `levels/candidates/<pack>.jsonl` into a daily digest. `addCandidate` and `outcome` count results.
- `candidate-log.ts` and `candidate-analysis.ts` (`pnpm levels:analyse`): write and read the candidate log.
- `regress-levels.ts` (`pnpm levels:check`): replays packs and compares results with the pins. `--levels id,id` replays only those levels (full seeds, no cache write). When fewer levels need replaying than there are jobs, each level's bot seeds (`seedTasks` in `check-level.ts`) are spread over the worker processes and merged back in seed order (`mergeSeedResults`), so rows are identical to a one-process run.
- `repin-levels.ts` (`pnpm levels:repin`): rewrites the two version strings in hand-made levels and the shipped pack.
- `reset-levels.ts` (`pnpm levels:reset --yes`): deletes generated packs. `levels-next.ts` (`pnpm levels:next`) builds the next batch.
- `eval-pack.ts` with `eval-lib.ts` (`pnpm levels:eval`): rates a pack and writes per-level files in `levels/eval/<pack>/`. Each file holds the rating detail plus `pulse` (tools/review play shape, oneTaskS, noTaskS, loopMax), `check` (the `levels:check` ladder per rung and the human-view rung, from `check-level.ts`, shared with `regress-levels.ts`) and `digest` (candidate digest summed per level). `EVAL_KEYS` lists the keys the coverage test requires. `pack.json` is never written.
- `play-trace.ts` (`pnpm trace`) and `story-trace.ts` (`pnpm story:trace`): event timelines of one bot run or one story run.
- `start-table.ts` (`pnpm levels:start-table`): median difficulty per pressure bin from the raw log.
- Dev helpers: `try-level.ts`, `layout-map.ts`, `layout-spread.ts`, `guide-follow.ts`, `defence-sample.ts`, `walls-sweep.ts`, `defend-model.ts`, `stress-waves.ts` (sim ms per step at 2x/5x/10x wave size, `pnpm stress:waves`).
- `review/`: `pulse.ts`, `guide.ts`, `telemetry.ts`, `calibrate.ts`, `probe.ts`, `contexts.ts`. Each has a `*-core.ts` with the logic. `review/README.md` lists their inputs and outputs.
- `review/lib.ts`: `Args`, `resolveIn`, `readJson`, `repoRoot`. Review limits live in `review/boredom-limits.json` and `review/probe-limits.json`.
- `check-reflections.ts`: lists stale `docs/modules/*.md` files (`parseHeader`, `--stamp`, `--json`). It always exits 0.
- `symbols.ts`: `refs` and `rename` on one TypeScript language service over `packages/*/{src,test}` and `tools` (`buildService`).

## Invariants
- Tools write only to their documented output folders. Review tools write only under `--out` and the `--history` file.
- The review tools take every limit from the JSON files, not from code.
- `levels:check` must stay clean after `levels:repin`.
- `levels/packs` is served to the client. Raw candidate logs go outside it and stay gitignored.
- Builds are deterministic for a given index, seed and engine version.

## Parametric rules (do not hardcode)
- Boredom and probe limits come from `review/boredom-limits.json` and `review/probe-limits.json`.
- Generator reference stats come from `packages/generator/data/reference.json`. `--calibrate` rewrites them.
- Version strings come from `ENGINE_VERSION` and `CONTENT_VERSION`. Do not type them in a tool.
- Digest bin widths come from the `WIDTHS` table in `candidate-digest.ts`. Raw records age out after `KEEP_DAYS`.

## Known traps
- A `levels:build` run changes `docs/LEVELS.md` unless you pass `--no-doc`.
- A rules change needs a version bump, then `levels:repin`, then `levels:check`. Skip none of them.
- `play-trace.snap.json` is a snapshot. A bot or sim change shows up as a snapshot diff in `play-trace.test.ts`.
- `levels:reset` deletes every generated pack. It needs `--yes`.
- Raw candidate logs grow by megabytes per build. Run `levels:digest` so old records are dropped.
- Tool tests (`*.test.ts` beside the tool) run in the normal `pnpm test`.

## Where to read in big files
- No tool file is over 800 lines. `review/probe.ts` is the largest at about 730 lines. Grep `async function main` and read with offset and limit.
- `build-levels.ts` is about 430 lines. Grep `async function main` for the flow. Grep `function levelsDoc` for the generated doc.
