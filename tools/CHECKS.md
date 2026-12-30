# Check scripts index

Look here before writing a new check: each entry says what question the script answers, what it takes and what it writes. A one-off check written a second time gets promoted into this index under its purpose heading. `tools/checks-index.test.ts` fails when a script is missing from this file or an entry names a file that no longer exists.

Run any script as `pnpm exec vite-node <file> -- <args>` unless a `pnpm` command is given. Paths in the inputs are relative to this folder (`game/`).

## When the calculator and the sim disagree

Goal: the defend calculator and the sim give the same answer for the same level, within the settled margin of 1.25 (ratio of calculator to sim, either way).

Reasons and limits. The game outranks the sim, and the sim outranks the math, so a gap is first read as the calculator being wrong. It can also be the sim that is wrong against the game, or both. The strongest available model works out which side is wrong, from the sim's own events and the code it names, and proposes one of three things: a calculator fix, a sim fix, or, where the gap cannot be closed, a bias flag. A bias flag records the direction (calculator high or low), the size (the ratio) and a link to the evidence, in the ops repo's `docs/decisions/models.md`. Flagged gaps are listed as rows in `tools/calc-sim-gaps.json` (set `known: true` once the flag is recorded) and checked by `tools/calc-sim-gap.ts`, which exits 1 on a gap that is over its limit and not yet recorded. Set a round limit before starting (how many fix attempts, then flag): without one the loop chases noise below the margin.

## 1. Defend-rates calculator and tuner

- `tools/tune-defend.ts` — Tunes one defend level's waves unattended (soft-counter check, mix, rate, Pilot/Cadet/Captain scale, pad re-check, boss goal). Input: `-- manifest.json [--level 21] [--no-modes] [--no-gate] [--no-soft] [--axis s7|rate] [--keep-shapes]`. Output: the tuned manifest and a per-step report.
- `tools/defend-model.ts` — No-sim filter for defend candidates: plays the defend economy forward as a small fluid model. Input: `-- --level file.json [--level ...] [--slack 0.3] [--json]`. Output: per-level prediction table (or JSON).
- `tools/fit-defend-model.ts` — Fits the model's eta, presence and per-rung skill to the bot-measured rho in `levels/eval`. Input: `[--write]`. Output: fitted numbers and the error; read-only unless `--write`.
- `tools/rate-modes.ts` — Rates the Cadet/Pilot/Captain fixtures per family. Input: none (reads `packages/rater/test/fixtures/modes`). Output: one line per family and mode with D, feasibility, win rate, margin.
- `tools/defend-model-sim.ts` — Does the fight model predict every hard counter the sim shows on Levels 10, 15 and 21. Input: none. Output: model-vs-sim table per shaped wave.
- `tools/defend-ruler.ts` — Coverage and leak ruler for the tuned defend levels; run before every tuning run. Input: `-- [--levels 10,15,21] [--manifest file.json ...] [--dials 1,0.1] [--seeds 1,2] [--no-leak]`. Output: pass or fail per check; exits 1 on any fail.
- `tools/defend-break.ts` — The breaking wave-volume multiplier of each fixed strategy on one manifest, then refits eta_s and h. Input: `-- manifest.json [--seed 1] [--iterations 6] [--lo 0.25] [--hi 60] [--json out.json]`. Output: report only.
- `tools/defend-spread.ts` — Does a manifest's waves spread the bot ladder (good wins with margin, weaker rungs lose). Input: `-- manifest.json [--gap 20] [--max-live 2] [--coin-towers] [--cps 1.5]`. Output: pass or fail with the 12 run results.
- `tools/defend-gap.ts` — Re-places a manifest's waves with the gap rule and replays each rung. Input: `-- manifest.json [--coin-towers] [--gap 20] [--target 0.5] [--no-fit] [--place-only] [--json out.json]`. Output: win/loss, margin, judgmentShare, strategyGap per rung.
- `tools/defend-judgment.ts` — One manifest replayed per rung, then judgmentShare and strategyGap. Input: `-- manifest.json [--coin-towers] [--gap 20] [--max-live 2] [--off]`. Output: report only.
- `tools/defend-sides.ts` — Random attack sides: sideReadTime and wrongSideShare per rung and strategy. Input: `-- manifest.json [--seed 1] [--off]`. Output: report only.
- `tools/defend-timing.ts` — Do the strategy bots build before the waves arrive. Input: `-- manifest.json`. Output: first purchase tick, first wave tick and breaking multiplier per strategy.
- `tools/defence-sample.ts` — One line per defend level and bot rung: wins, length, stars, kill share, ladder left, gate broken. Input: `-- file.json [...]`. Output: table.
- `tools/guard-death-smoke.ts` — Smoke run of the guard-death rule on defend Level 10, rule on and off. Input: `-- [--level 10] [--seeds 1,2]`. Output: per-bot results.
- `tools/rerate-margin.ts` — Replay-only re-rating of every defend level of the s1 pack. Input: `-- <out.json> [--only id,id]`. Output: JSON with D, F, rungs that pass, win rate and margin per rung.
- `tools/make-mode-fixtures.ts` — Writes hand-made Cadet and Captain copies of three shipped levels (the mode dials only). Input: none. Output: fixture files under the rater tests.
- `tools/walls-sweep.ts` — Latin-hypercube bot sweep over the defend knobs, walls on or off. Input: `-- [--points 120] [--seeds 3] [--levels 10,21,...] [--walls off|on|both] [--jobs N] [--out levels/sweeps/walls-sweep.jsonl] [--audit]`. Output: JSONL of points.
- `tools/peak-alive.ts` — Peak simultaneously alive hostiles per wave. Input: `-- a.json b.json ...`. Output: one line per file and wave.
- `tools/drone-probe.ts` — Drone troop diagnostic per wave: alive, distance to nearest hostile, spawns, docks, deaths, kills. Input: a manifest path. Output: per-wave table.

## 2. Sim runners and level checks

- `tools/regress-levels.ts` — Replays the bot ladder over a pack and checks stars, wins and goals against the pinned results. Command: `pnpm levels:check`. Input: `[--pack levels/packs/s1 | levels/story | --all] [--jobs N] [--seeds 10] [--others 3] [--strict-stars]`. Output: pass or fail per level; exits 1 on a regression.
- `tools/regress-quick.ts` — The `--quick` mode of the level check: fewer seeds, only named or changed levels, no cache. Input: `--levels a,b`. Output: as `levels:check`; never the check that ships a slice.
- `tools/check-level.ts` — The one-level ladder replay shared by `levels:check` and `levels:eval`. Input: library, no command. Output: per-level check result.
- `tools/eval-pack.ts` — Rates every level of a pack and writes the evaluation files. Command: `pnpm levels:eval`. Input: `[pack] [--only id,id] [--seeds 10] [--others 3] [--table [--bar 0.4]]`. Output: `levels/eval/<pack>/<id>.json` and `index.json`.
- `tools/eval-lib.ts` — Writer behind `levels:eval`. Input: library. Output: the eval files.
- `tools/play-trace.ts` — Compact deterministic event timeline for one bot run of one level. Command: `pnpm trace`. Input: `--level <file|id> --seed <n> [--bot good] [--out file.json] [--idle 10]`, or `--candidate <jsonl> --line <n>`. Output: trace JSON and text.
- `tools/story-trace.ts` — Plays a story level headless through the real story director. Command: `pnpm story:trace`. Input: `<levelId> [--seed n]`. Output: `docs/story-trace/<levelId>.txt`.
- `tools/stress-waves.ts` — Sim cost when waves are 2x, 5x and 10x the size. Command: `pnpm stress:waves`. Input: `-- [--level file --mult 1,2,5,10 --out file --maxSeconds 200]`. Output: ms per step and a top-5 profile as JSON.
- `tools/record-run.ts` — Headless bot run written as play records, one per line. Input: `-- --level file --profile good --seed 1 [--mode pilot] --out run.jsonl`. Output: JSONL records.
- `tools/replay-run.ts` — Replays a recorded run from its inputs and checks the end state. Input: `-- --records run.jsonl --level file`. Output: match or mismatch.
- `tools/decision-log.ts` — One plain sentence per bot action for one run. Input: `-- --level file --profile floor --seed 1 --out file.txt`. Output: text log.
- `tools/all-level-hashes.ts` — Replay hashes of every non-story level in each mode; the gate for engine slices (diff before and after must be empty). Input: none. Output: one hash line per level, mode and seed.
- `tools/story-hashes.ts` — Bot replay hashes of story Levels 1-5; diff before and after a bot change. Input: none. Output: one line per level, profile and seed.
- `tools/story-lint.ts` — Warnings for what the bot-win check cannot see in a hand-built story level; wired into `levels:check` for `levels/story`. Input: library. Output: warnings only.
- `tools/nav-bench.ts` — Faster or identical: replays sampled levels with the good bot and hashes the results. Input: `-- [--n 8] [--seeds 2]`. Output: total ms and a hash.
- `tools/check-reflections.ts` — Warns when `docs/modules/*.md` lag behind the code they cover. Command: `pnpm reflections:check`. Input: `[--json] | --stamp <file>...`. Output: warnings; always exits 0.
- `tools/concepts.ts` — Writes the generated game concepts file (id, registry, Mars name, linked ids). Command: `pnpm concepts:build`. Input: none. Output: `docs/concepts.generated.json`; `tools/concepts-lib.ts` builds it and `tools/concepts.test.ts` fails when it is stale.
- `tools/concepts-lib.ts` — Builds the concepts list that `tools/concepts.ts` writes and the test reads. Command: none (imported). Input: content and the Mars skin. Output: the list.
- `tools/symbols.ts` — Exact references and safe renames over the monorepo. Input: `refs <symbol> [--in file]` or `rename <symbol> <new> --in file [--write]`. Output: reference list or rename diff.
- `tools/calc-sim-gap.ts` — Flags rows where the defend calculator and the sim differ by more than the settled margin. Input: `-- [rows.json]` (default `tools/calc-sim-gaps.json`). Output: one line per row; exits 1 on an unrecorded gap.
- `tools/calc-sim-gap-core.ts` — The pure `flagGaps(rows, opts)` the CLI uses (ratio, direction calc-high/calc-low/match, flagged over the limit, default 1.25). Import this one from tests and other tools.
- `tools/calc-sim-gaps.json` — The rows `tools/calc-sim-gap.ts` reads; the file's `note` says where bias flags are recorded.
- `tools/guide-follow.ts` — Plays a level the way a player who follows only the guide arrow would. Input: `-- <level.json> [--seconds 600] [--quiet]`. Output: log of every change of step (outside the tools typecheck).
- `tools/try-level.ts` — Generates, or only builds and plays, one level of the sequence with verbose logs. Input: `-- --index 7 [--build-only] [--p 0.3] [--out file.json]`. Output: log and optional manifest.

## 3. Review and probe tools (`pnpm review:*`)

See `tools/review/README.md` for how the nightly review uses these.

- `tools/review/pulse.ts` — The nightly bot sweep: stars per profile, rater metrics and fun proxies per level. Command: `pnpm review:pulse`. Input: `-- --out <dir> [--packs ...] [--seeds 3] [--history file.jsonl] [--jobs N] [--only id,id]`. Output: `pulse.json` and `candidates-pulse.json`.
- `tools/review/pulse-core.ts` — The pure part of the pulse: per-level comparison with history and candidate findings. Input: library. Output: findings.
- `tools/review/telemetry.ts` — Aggregates the player telemetry batches per level. Command: `pnpm review:telemetry`. Input: `-- --in <dir> --out <dir> [--since YYYY-MM-DD] [--include-dev]`. Output: `telemetry-agg.json` and candidate findings.
- `tools/review/telemetry-core.ts` — The pure part of the telemetry command. Input: library. Output: aggregates and findings.
- `tools/review/calibrate.ts` — Which measured proxies go with a thumbs-down, and suggested new limits. Command: `pnpm review:calibrate`. Input: `-- --pulse f --telemetry f --out <dir> [--limits file]`. Output: `calibration.json`.
- `tools/review/calibrate-core.ts` — The pure part of the calibration (rank correlation, best-split limits). Input: library. Output: calibration data.
- `tools/review/probe.ts` — Plays levels in a real browser at phone size and measures what the screen shows. Command: `pnpm review:probe`. Input: `-- --out <dir> --levels <id,...> [--story ids] [--base url] [--throttle 4]`. Output: probe samples and findings.
- `tools/review/probe-core.ts` — The judging half of the probes: a sample plus limits to findings. Input: library. Output: findings.
- `tools/review/probe-types.ts` — Data shapes shared by the in-page probes and the runner. Input: types only. Output: none.
- `tools/review/contexts.ts` — Do level changes pile up WebGL contexts. Command: `pnpm review:contexts`. Input: `-- [--base url] [--levels story-L001,...] [--play 240] [--max 2] [--out file.json]`. Output: context counts after each change.
- `tools/review/guide.ts` — The guide-arrow follower over the story levels and the first pack levels. Command: `pnpm review:guide`. Input: `-- --out <dir> [--story dir] [--pack dir] [--first 10] [--seconds 600] [--only ids]`. Output: `guide.json` and `candidates-guide.json` (outside the tools typecheck).
- `tools/review/guide-core.ts` — Turns the arrow record into stalls, loops and gaps. Input: library. Output: findings.
- `tools/review/guide-walk.ts` — The walker behind `review:guide`; reaches into the client package. Input: library. Output: arrow timeline.
- `tools/review/arrow-audit.ts` — Does the guide arrow point at what the goal names, and when does it start. Input: library over the walker's record. Output: warnings.
- `tools/review/lib.ts` — Shared argument parsing, candidate shape, limits file and statistics for the review commands. Input: library. Output: none.
- `tools/review/pad-visibility-gen.ts` — Pad visibility per shipped level from the generator's measurement. Input: `-- <out.json>`. Output: JSON per level of hidden, partly and visible pads.
- `tools/review/pad-visibility.cjs` — The same measurement in the running renderer, with the game's own occlusion test. Input: `--base http://127.0.0.1:<port>/` (with `NODE_PATH=<game>/node_modules`). Output: JSON per level.
- `tools/review/occluder-dump.cjs` — Dumps what the renderer treats as a pad occluder, per placed model. Input: a running game. Output: occluder JSON for the table script.
- `tools/review/occluder-table.cjs` — Folds an occluder dump into `packages/generator/data/occluders.json`. Input: the dump file. Output: the occluder table.

## 4. Level building, packs and supply

- `tools/build-levels.ts` — Builds a pack of generated levels in parallel. Command: `pnpm levels:build`. Input: see the header; flags such as `--jobs`. Output: `levels/packs/<pack>` files, candidate logs.
- `tools/pool-recipe-keys.ts` — How many distinct recipe keys (family, secondary, goal, mechanics) the pack slots hold, and the largest group; a pool level fills only a slot of its own key. Input: `-- --from 6 --to 21 [--offset 0]`. Output: key count and groups; read-only.
- `tools/coverage-lib.ts` — Pure helpers for the coverage rules: which objective kinds, modules and resources lack text, a sim test, a bot behaviour, a source or a use. Used by `tools/coverage-rules.test.ts` (`pnpm test`). Input: none. Output: lists of uncovered names; read-only.
- `tools/levels-next.ts` — Plans the next batch of levels ahead of the player. Command: `pnpm levels:next`. Input: `--cleared N [--played json] [--ahead 20] [--batch 20] [--min 10] [--jobs N] [--dry-run]`. Output: the batch plan or the builds.
- `tools/repin-levels.ts` — Pins hand-made levels and the shipped pack to the running engine and content versions. Command: `pnpm levels:repin`. Input: none. Output: edited version strings; `levels:check` must stay clean after.
- `tools/reset-levels.ts` — Starts the level supply over (deletes generated packs). Command: `pnpm levels:reset --yes`. Output: empty pack index.
- `tools/recipe-reroll.ts` — Re-roll loop of the pack builder for failed slots. Input: library. Output: the recipe register.
- `tools/variety-pass.ts` — Rebuilds levels whose signature matches an earlier one. Input: library. Output: rebuilt levels.
- `tools/candidate-log.ts` — Compact, gzipped candidate log rows. Input: library. Output: log rows.
- `tools/candidate-digest.ts` — Folds the raw candidate log into small daily files. Command: `pnpm levels:digest`. Output: `levels/candidates/digest/<date>.<pack>.json`.
- `tools/candidate-analysis.ts` — Failure causes and search noise from the candidate logs. Command: `pnpm levels:analyse`. Input: `-- --run`. Output: report.
- `tools/start-table.ts` — Median D per goal and pressure bin, for the search's starting point. Command: `pnpm levels:start-table`. Input: `<raw log> [...]`. Output: `packages/generator/data/start.json`.
- `tools/night-pack.ts` — Stamps the night-lighting setting onto a built pack. Input: `-- [levels/packs/s1]`. Output: edited pack.
- `tools/retitle-pack.ts` — One-off: unique titles for a built pack. Input: `-- [levels/packs/s1]`. Output: edited titles.
- `tools/flatten-scrap.ts` — Sets the flat scrap model on every scrap heap that hides a pad. Input: `-- [--write]`. Output: change list.
- `tools/gen-timing.ts` — Times one call of the generator's per-level pipeline by stage. Input: `-- --levels 6,15,20 --json out.json` (needs a temporary local hook). Output: stage timings.
- `tools/layout-timing.ts` — Times the generator's layout step and counts thrown salts. Input: `-- [--p 0.5] [--l20 40] [--json out.json]`. Output: timings.
- `tools/layout-map.ts` — One level's layout as a coarse character map. Input: `-- --index 50 [--p 0.5]`. Output: text map.
- `tools/layout-spread.ts` — How far stations and pads sit from the core and what they serve. Input: `-- [--from 1] [--to 60] [--p 0.5]`. Output: table.
- `tools/wall-free-scratch.ts` — Scratch build of wall-free defend levels. Input: `-- --slots 21,33,45 --out <dir> [--seeds 3]`. Output: manifests and run results.
- `tools/wall-free-still.ts` — Top-down still of a wall-free defend manifest. Input: `-- <manifest.json> <out.png>`. Output: PNG.
- `tools/handoff.ts` — Places the crash site in story Levels 1-5 from the film's set. Input: see the header. Output: edited level files.
- `tools/relayout.ts` — Places the crash site in story Levels 1-5 from the agreed layout. Input: none. Output: edited level files.

## 5. Pads, plots and wavefront placement

- `tools/pad-life.ts` — Are pads visible for their whole life; measure or repair. Input: `-- measure [--levels ids] [--out f.json]` or `-- repair --levels ids --out-dir <dir>`. Output: JSON or repaired level files.
- `tools/pad-plan.ts` — Before and after top-down plan of a pad repair as SVG. Input: `-- <before.json> <after.json> <out.svg> [title]`. Output: SVG.
- `tools/pad-rate.ts` — Rates level files the way the pack build does. Input: `-- <label> <file.json> [...]`. Output: one JSON line per file.
- `tools/pad-gen-rate.ts` — How many layouts come out on the first draw and how many still hide a pad. Input: `-- [--n 60] [--p 0.3]`. Output: rates.
- `tools/pad-hidden-list.ts` — Which pads are hidden, and by what, on the first 60 layouts. Input: `-- [--n 60] [--p 0.3] [--json out.json]`. Output: list.
- `tools/wavefront-check.ts` — Runs the stand-alone wavefront placement over shipped levels with the site checks on and off. Input: `-- [--per 1] [--l20 20] [--json out.json]`. Output: table.
- `tools/wavefront-trace-review.ts` — Replays a level's placement trace over many seeds and checks the agreed rules. Input: `-- --level s1-L020 --seeds 20`. Output: rule results.
- `tools/wavefront-replay.ts` — Pad-replay viewer for the placement loop. Input: `-- --level s1-L020 --seed 1 --out file.html`. Output: one HTML file.
- `tools/wavefront-load.ts` — Shared helpers for the wavefront tools. Input: library. Output: none.
- `tools/wavefront-convert.ts` — Re-export of the generator's wavefront converter. Input: library. Output: none.
- `tools/wavefront-svg.ts` — Scratch: wavefront layouts as SVG. Input: see the file. Output: SVG.

## 6. Build and asset tools

- `tools/build-models.ts` — Meshy GLB to phone GLB. Command: `pnpm models:build`. Input: `[-- <names>] [--src <dir>]`. Output: phone GLBs.
- `tools/build-plots.ts` — Works every building's plot out of the look file and model fits. Command: `pnpm plots:build`. Output: `packages/content/data/plot.json`.

## 7. Defend-rates investigations: one-off, kept for reproduction

Each of these answered one question in the defend-rates plan (S2 to S9, outpost-ops issues 517 to 525, 538) and is kept so the number can be reproduced. Inputs are in each file's header comment. If one of these is needed a second time, move it to section 1 or 2 with its question, input and output.

- `tools/rates-s2-chain.ts` — one-off, kept for reproduction: the guard replacement chain timed tick by tick on Levels 10, 15, 21.
- `tools/rates-s2-optc.ts` — one-off, kept for reproduction: replacement pricing option (c) next to (a) and (b).
- `tools/rates-s2-prices.ts` — one-off, kept for reproduction: defence prices on the shared count.
- `tools/rates-s2-warlord.ts` — one-off, kept for reproduction: the commander against the armoured warlord.
- `tools/rates-s3-spot.ts` — one-off, kept for reproduction: sim kills per second of a tier-3 tower and a guard against the pairing table.
- `tools/rates-s3-tables.ts` — one-off, kept for reproduction: writes the unit pairing table as markdown for Levels 10, 15, 21.
- `tools/rates-s4-inspect.ts` — one-off, kept for reproduction: what the wave-window calculator reads for one level.
- `tools/rates-s4-known-answer.ts` — one-off, kept for reproduction: predicted largest holdable size per class on Level 10 against the exp-guards rows.
- `tools/rates-s4-lead.ts` — one-off, kept for reproduction: whether the raider 1.35 is set by something guards and drones share.
- `tools/rates-s4-pairing-dump.ts` — one-off, kept for reproduction: prints the pairing rows the calculator reads.
- `tools/rates-s4-shots.ts` — one-off, kept for reproduction: who the attackers actually shoot, by attacker type and target kind.
- `tools/rates-s4-tables.ts` — one-off, kept for reproduction: calculator B windows for Levels 10, 15, 21.
- `tools/rates-s4-waves.ts` — one-off, kept for reproduction: lists each wave and the tower pads per lane.
- `tools/rates-s5-chain.ts` — one-off, kept for reproduction: fits the guard replacement chain to the measured runs.
- `tools/rates-s5-lag.ts` — one-off, kept for reproduction: the kill to pickup lag and deaths per wave as bots play.
- `tools/rates-s5-tables.ts` — one-off, kept for reproduction: calculator C tables for Levels 10, 15, 21.
- `tools/rates-s5-walk.ts` — one-off, kept for reproduction: the real walks behind the chain fit (shared by the S5 scripts).
- `tools/rates-s6-force-pick.ts` — one-off, kept for reproduction: sim outcome when the judgment bot's pick is forced from judgment K.
- `tools/rates-s6-gaps.ts` — one-off, kept for reproduction: the judge's pick margins, used to choose the hysteresis margin.
- `tools/rates-s6-hold.ts` — one-off, kept for reproduction: the good bot on a pack level with picks, margins and timeline.
- `tools/rates-s6-measure.ts` — one-off, kept for reproduction: the guard-death replacement chain as bots play it.
- `tools/rates-s6-sim-timeline.ts` — one-off, kept for reproduction: sim event timeline for a fixed strategy.
- `tools/rates-s6-strat-truth.ts` — one-off, kept for reproduction: sim ground truth for the three fixed strategies.
- `tools/rates-s6sim-measure.ts` — one-off, kept for reproduction: does a replacement guard taking the lowest free post change what a defend level does.
- `tools/rates-s7-audit-approach.ts` — one-off, kept for reproduction: approach time to first tower coverage, two chord ends.
- `tools/rates-s7-audit-probe.ts` — one-off, kept for reproduction: compiled values the calculator's fixed inputs stand in for.
- `tools/rates-s7-audit-sens.ts` — one-off, kept for reproduction: how much run-level inputs move the outputs.
- `tools/rates-s7-b-cmdr.ts` — one-off, kept for reproduction: commander-only bot against the tower window's low rate.
- `tools/rates-s7-b-gap.ts` — one-off, kept for reproduction: the S4 known-answer cell measured in the sim.
- `tools/rates-s7-b-lib.ts` — one-off, kept for reproduction: shared pieces for the Part B sim confirmation.
- `tools/rates-s7-b-repl.ts` — one-off, kept for reproduction: guard deaths per wave and death-to-operational times.
- `tools/rates-s7-b-warlord.ts` — one-off, kept for reproduction: warlord waves at base size per only-X bot.
- `tools/rates-s7-drones.ts` — one-off, kept for reproduction: why part of the inside-the-wall raider fire finds no drone.
- `tools/rates-s7-fix-deaths.ts` — one-off, kept for reproduction: guard deaths on a wave, replacement model against the sim.
- `tools/rates-s7-fix-info.ts` — one-off, kept for reproduction: the compiled commander and guard rules of a level.
- `tools/rates-s7-fix-probe.ts` — one-off, kept for reproduction: the calculator's inputs for the fire-share model.
- `tools/rates-s7-fix-reach.ts` — one-off, kept for reproduction: the decoy model's outcome on one cell at a few sizes.
- `tools/rates-s7-fix-score.ts` — one-off, kept for reproduction: the calculator's value for each of the 21 pre-registered claims.
- `tools/rates-s7-fix-shots.ts` — one-off, kept for reproduction: rates-s4-shots plus the commander bot's downs and engaged time.
- `tools/rates-s7-fix-towers-calc.ts` — one-off, kept for reproduction: the calculator's side of the tower capacity measurement.
- `tools/rates-s7-fix-towers.ts` — one-off, kept for reproduction: tower kill capacity on a raider wave in the sim.
- `tools/rates-s7-gatephase.ts` — one-off, kept for reproduction: the gate phase of a defend cell, against the decoy model.
- `tools/rates-s7-info.ts` — one-off, kept for reproduction: the waves of Levels 10, 15, 21 as the tuner loads them.
- `tools/rates-s7-lib.ts` — one-off, kept for reproduction: shared set-up for the margin measurement.
- `tools/rates-s7-margin.ts` — one-off, kept for reproduction: the counter margin on one hard-counter wave and axis.
- `tools/rates-s7-report.ts` — one-off, kept for reproduction: merges the S7 Part A part files into the margin report.
- `tools/rates-s7-swarmhigh.ts` — one-off, kept for reproduction: window scan rows of the swarm tower duration highs.
- `tools/rates-s7-time.ts` — one-off, kept for reproduction: times one run of the margin set-up.
- `tools/rates-s7-trip-analyze.ts` — one-off, kept for reproduction: analysis of the commander pickup trip rows.
- `tools/rates-s7-trip-geo.ts` — one-off, kept for reproduction: level geometry the pickup trip is derived from.
- `tools/rates-s7-trip.ts` — one-off, kept for reproduction: the commander's pickup trip, measured per tick.
- `tools/rates-s7fit2-duty.ts` — one-off, kept for reproduction: the tower duty rule against the sim's kill rates.
- `tools/rates-s7fit3-base.ts` — one-off, kept for reproduction: why P4 cells go to 0 with the base carry on.
- `tools/rates-s7fit4-ttl.ts` — one-off, kept for reproduction: time-to-loss probe of one sized wave.
- `tools/rates-s7fit5-fit.ts` — one-off, kept for reproduction: refits the calculator's game-wide numbers against the eval traces.
- `tools/rates-s7fit5-gate.ts` — one-off, kept for reproduction: why the sim's gate takes damage where the calculator's takes none.
- `tools/rates-s7fit5-replay.ts` — one-off, kept for reproduction: what the bot actually stands in each wave of the eval traces.
- `tools/rates-s7fit5b-guards.ts` — one-off, kept for reproduction: fire on the guards in one wave of an eval run.
- `tools/rates-s7fit5b-range.ts` — one-off, kept for reproduction: does each built tower reach attackers at the gate.
- `tools/rates-s8-demo.ts` — one-off, kept for reproduction: rate-wave conversion demo on Levels 10 and 15.
- `tools/rates-s8b-calc-hashes.ts` — one-off, kept for reproduction: calculator outputs on every non-story level; diff before and after must be empty.
- `tools/rates-s9-rate-sweep.ts` — one-off, kept for reproduction: does clear rate respond to the wave's arrival rate.
- `tools/rates-s9-soft-pins.ts` — one-off, kept for reproduction: soft-counter regression pins against `tools/rates-s9-soft-pins.expected.json` (slow, run under the heavy-check lock).
- `tools/rates-s9b-diag.ts` — one-off, kept for reproduction: arithmetic-only diagnosis of a tuned demo level's rates and windows.
- `tools/diag3.ts` — one-off, kept for reproduction: prints per-10-second state of one full-bot run (no header; read the file).
