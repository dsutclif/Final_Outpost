# Reflection: generator
Source: 967be139
Covers: packages/generator/src
Rule: the code wins. If this file and the code disagree, fix this file.

## Purpose
- The generator builds one level manifest from a request (family, modules, goal, seed).
- It searches build knobs, rates each candidate with bots, and keeps the best one.
- It also places buildings and pads on the map so every pad is visible from the camera.
- It runs offline (levels build) and in tests. It is not part of the sim.

## Key files and symbols
- `index.ts`: `generate`, `generateDetailed` (the search loop), `GenRequest`, `GenOptions`, `SearchMemory`.
- `index.ts`: `stripIdle` and `idleElements` remove pads and modules the good bot never used.
- `index.ts`: `settleObjectives`, `challengeCandidates`, `verifyStars` choose and check star objectives.
- `index.ts`: `attachRating` writes the rating block; `calibrationSample` takes one unsearched sample.
- `build.ts`: `buildLevel` and `buildOnce` lay out a manifest from a `Template` and `knobsFor`.
- `build.ts`: `TEMPLATES` and `GEN` load `data/templates.json` and `data/generator.json`.
- `build.ts`: `splitWaves`, `mixWaves`, `capWavePoints`, `withWaveFallback` size defend waves.
- `build.ts`: `applyLookScale` and `applyPlotLayout` resize footprints from look and plot data.
- `build.ts`: `checkPadView` and `wavefrontPins` connect layout to visibility checks.
- `wavefront.ts`: `placeWavefront`, `WfState`, `wavefronts`, `fitWalls`, `placeGateRock`, `placeMedic`, `scatterScrap`.
- `index.ts`: `settleObjectives` puts a survive star (`defendFree.surviveStars`) first on wall-free defend levels and drops wall stars. Their second star prefers a build-defenses star (`defendFree.buildStars`: `build_count` of ranged defenses, or `turret_level`).
- `band.ts`: `bandHalf`, `inDifficultyBand` (the accept rule).
- `pool.ts`: `assignPool`, `fits` (exported as `poolFits`), `PoolEntry`, `PoolSlot` place gate-passing candidates on slots (pool and place, outpost-ops#254).
- `index.ts`: `GenOptions.onGated` reports every candidate that passed every gate, in band or not. It changes no decision.
- `padRepair.ts`: `repairPads`, `padTimeline`, `hiddenStacks` move hidden pads. `viewVisibility.ts`: `hides`, `viewOf`.
- `record.ts`: `CandidateRecord` and `candidateSettings` log each search iteration.
- `defendModel.ts`: `predictRho` estimates defend pressure; `DEFEND_FIT` holds the fitted numbers.
- `pairing.ts`: `pairingTable(cp, {traits?, steps?, level?})` is calculator A: every defence (tower t1-t3, drone, guard, commander row) against every hostile type. Per pair it gives landed damage, the engage flag, kills/s, fire absorbed, and scrap per kill/s at purchase step k. `landedHit` and `costAt` are exported too. It is pure (no sim run) and not wired into `build.ts`. `tools/rates-s3-tables.ts` prints tables; `tools/rates-s3-spot.ts` checks two rows against the real sim.
- `windows.ts`: calculator B (S4: model, window scan, tables; guards and drones are `sim-only (S7)`). `levelModel(cp, defendInput, pairingTable)` reads the compiled level; `runWave` runs one wave through a defence plan as a FIFO fluid queue (arrivals in manifest block order, one per `gapTicks`; the head attacker is served at the plan's kill rate on its own type; guards fall as the live attackers' fire reaches their fall hp, `fit.exposure` is the share of that fire that lands on them); `nMax` is the largest scale of a wave a class holds; `kReq`, `spawnWindow`, `unionLength`, `skillBand` are the closed forms. Down-and-heal cycle: with bit 16 off and a medic or med bay on the level (`LevelModel.guardHealS` = fall + heal ticks / 30, 5.5 s on Levels 10, 15, 21) a guard that reaches its fall hp goes down, draws its share of the fire and cannot be killed (guards.ts hitGuard), and is back after `guardHealS`; with bit 16 on (`guardHealS` 0) it dies. `dwell` counts the commander (reach + barrier break time) as a candidate. Window scan: `scanRow` / `windowOf` scan gap ticks 1..60 with the counts fixed (or the duration fixed), read lambda_low / lambda_high and the flags (`sim-only (S7)`, `tower-saturated`, `no-window`, `free`, `live-cap`, `afford-unchecked`, `deaths`); guard and drone cells are `sim-only (S7)` and `marginOf` is not fed (M needs a priced wrong counter). Known-answer check (`tools/rates-s4-known-answer.ts`): towers pass, guard and drone raider rows and the guard warlord row miss their bars; see `fo-tune-data/defend-rates/S4-REPORT.md`. Tables: `tools/rates-s4-tables.ts` writes `fo-tune-data/defend-rates/S4/S4-windows-L<nnn>.md`.
- `replacement.ts`: calculator C (S5, outpost-ops#520): the guard replacement chain (`chainTimes`, S2 §8 formula), the front-to-back guard hp pool (`drain`, hp kept across waves), settler states, the Q1 options a/b/c (`refillCost`, `OPTIONS`; b and c are inferred, the sim has only a), `affordRow` / `spiralFlag` / `busyFlag`, and `runLevel` (one continuous run of the level: queue, pool, purchases, scrap at kill + lag). `RunCfg.pickShare` + `lagS` are the income haircut (one value for all levels), `scrapAt` / `timeToCover` / `affordSteps` give the afford flags of the S4 tower windows. Pure; `tools/rates-s5-walk.ts` (real walks), `rates-s5-chain.ts` (gate 1), `rates-s5-lag.ts` (bot runs), `rates-s5-tables.ts` (tables, Q1, soft check, S4 afford flags) supply geometry, the lag and the checks.
- Other files: `budget.ts`, `flow.ts`, `loops.ts`, `route.ts`, `terrain.ts`, `plots.ts`, `rand.ts`, `text.ts`.

## Invariants
- Randomness comes from `Rand` in `rand.ts`, seeded by the request seed. Never use `Math.random`.
- The same request, options and content give the same manifest.
- The generator may use floats. The manifest it emits still follows content schemas.
- The search accepts a candidate only if bots can win it and the rating D is inside the family's difficulty band (`band.ts`, `search.band` in data).
- `assignPool` places a level only when it passed every gate and matches the slot's family, secondary, goal and features.
- `assignPool` never places two levels with one variety signature, or one a pack level already has (`opts.avoidSignatures`). It takes back a placement whose D is below an earlier filled slot's by more than the band half (`unordered`), so the pack keeps rising.
- `assignPool` places a level only inside the slot family's band and at or above the slot's fun bar. Each level fills one slot.
- `levels:build --pool` (default off) runs one short search per slot, places pool levels, then builds only the empty slots.
- Pad visibility uses the renderer-matched test in `viewVisibility.ts`. Do not add a second test.
- A level needs a hire pad when a run exceeds the loop cap (`loopOverCap` in `loops.ts`).

## Parametric rules (do not hardcode)
- Search settings read `GEN.search` (band, funThreshold, maxIterations) from `data/generator.json`.
- Footprints, crew stations, belt gap and defend waves read `GEN` in `build.ts`.
- Star limits read `STAR_CAPS` and `HUMAN_STARS` in `index.ts`.
- Start pressure reads `data/start.json` through `startPressure`.
- Rating reference reads `data/reference.json` through `GENERATOR_REFERENCE`.
- Defend fit numbers live in `DEFEND_FIT`. Gate width reads `data/occluders.json`.
- `pairing.ts` reads the compiled level (`compile` of a manifest), so per-level pad costs, price growth and `combat.traits` flow through. Prices come from the sim's own `padCost`; do not copy its formula.
- Never branch on a level number. A level differs only by request and params.

## Known traps
- The header comment of `wavefront.ts` says "Not wired into build.ts". That is stale: `wavefrontPins` calls `placeWavefront`.
- `withWaveFallback` changes `GEN.defendWaves.waveCap` and restores it in `finally`. Keep that pairing.
- `applyLookScale` mutates the shared `GEN` tables from `GEN_BASE`. The layout sandbox calls it again.
- Wavefront gates stand on the south and east sides only (`gateSidesOf`).
- A scrap heap that hides a pad switches to the flat scrap model (recent change in `wavefront.ts`).
- A fixed-size goal such as `sell_each` needs a probe that is not read as zero.
- Rules changes need an engine or content version bump and a re-pin of levels.
- `pairing.ts` `landedHit` mirrors the sim's `landed` (`combat.ts`, not exported from the sim index). `test/pairing.test.ts` pins the two together. If the sim's armour rules change, change both.
- A `pairing.ts` kill rate is the focus-fire rate: damage per second divided by hostile hp. A multi-hit unit re-picks the nearest hostile on every shot, so against a deep queue its kill count trails the table until the wounded stock levels off (Level 10 guard: 0.37 kills/s over 60 s, 0.48 over a settled 120 s, table 0.5).
- `pairing.ts` assumes the target is already inside the unit's reach: it has no positions or travel time. `outranged` only flags that the hostile's shot reach exceeds the unit's (raider 100 vs guard 75).

## Where to read in big files
- `build.ts` (about 2300 lines): grep `function buildOnce`, `function wavefrontPins`, `function dressingKnobs`. Read with offset and limit.
- `index.ts` (about 840 lines): grep `function generateDetailed`, then read in 150-line slices.
- `wavefront.ts` (about 935 lines): grep `function placeWavefront`, `class WfState`, `function fitWalls`.
- `record.ts` and `defendModel.ts` are short. Read them whole if needed.
