# Reflection: generator
Source: 91597749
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
- Other files: `budget.ts`, `flow.ts`, `loops.ts`, `route.ts`, `terrain.ts`, `plots.ts`, `rand.ts`, `text.ts`.

## Invariants
- Randomness comes from `Rand` in `rand.ts`, seeded by the request seed. Never use `Math.random`.
- The same request, options and content give the same manifest.
- The generator may use floats. The manifest it emits still follows content schemas.
- The search accepts a candidate only if bots can win it and the rating D is inside the family's difficulty band (`band.ts`, `search.band` in data).
- `assignPool` places a level only when it passed every gate and matches the slot's family, secondary, goal and features.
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
- Never branch on a level number. A level differs only by request and params.

## Known traps
- The header comment of `wavefront.ts` says "Not wired into build.ts". That is stale: `wavefrontPins` calls `placeWavefront`.
- `withWaveFallback` changes `GEN.defendWaves.waveCap` and restores it in `finally`. Keep that pairing.
- `applyLookScale` mutates the shared `GEN` tables from `GEN_BASE`. The layout sandbox calls it again.
- Wavefront gates stand on the south and east sides only (`gateSidesOf`).
- A scrap heap that hides a pad switches to the flat scrap model (recent change in `wavefront.ts`).
- A fixed-size goal such as `sell_each` needs a probe that is not read as zero.
- Rules changes need an engine or content version bump and a re-pin of levels.

## Where to read in big files
- `build.ts` (about 2300 lines): grep `function buildOnce`, `function wavefrontPins`, `function dressingKnobs`. Read with offset and limit.
- `index.ts` (about 840 lines): grep `function generateDetailed`, then read in 150-line slices.
- `wavefront.ts` (about 935 lines): grep `function placeWavefront`, `class WfState`, `function fitWalls`.
- `record.ts` and `defendModel.ts` are short. Read them whole if needed.
