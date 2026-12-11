# Reflection: sim
Source: 39a192fb
Covers: packages/sim/src
Rule: the code wins. If this file and the code disagree, fix this file.

## Purpose
The sim is the game rules. `createSim` takes a manifest and returns a `Sim` with `step`, `snapshot`, `hash` and `safeRadius`.
It is deterministic. The same manifest, seed and inputs give the same state hash on any machine.
Renderers, bots and tools read state and events. Only `step` writes state.

## Key files and symbols
- `sim.ts`: `createSim` builds the start `State` from the manifest. `step` runs one tick.
- `sim.ts`: `ENGINE_VERSION` pins shipped manifests. `IMPLEMENTED_MODULES` lists the modules whose rules run.
- `compile.ts`: `compile` turns content and a manifest into the integer `Compiled` constants.
- `state.ts`: the `State` type and its parts, for example `WavesState` with `quietUntil`.
- `fixed.ts`: `FP`, `TPS`, `METER_MAX`, `fp`, `ticks`, `perTick`, `ratio`, `mulDiv`, `isqrt`, `dist`, `within`, `clampDir`.
- `rng.ts`: `seedRng`, `nextU32`, `below`, `between`, `chance`. The state holds the generator as `state.rng`.
- `schedule.ts`: `waveSpawnTicks`, `interleaveTypes`, `spawnOffset`. The one schedule of a wave's spawns (S8). Compile, `stepDefense`, `stepApproach`, bots and generator read it here.
- `hash.ts`: `canonical` and `hashOf` give the state hash.
- `events.ts`: `SimEvent`, `ACTION_EVENTS`, `REWARD_EVENTS`, `HintKey`. Events are the only channel to renderers.
- `systems/`: one file per rule group, for example `combat.ts`, `defense.ts`, `barriers.ts`, `economy.ts`, `objectives.ts`.
- `index.ts`: the public exports. Other packages import only from here.

## Invariants
- The sim is integer-only. Positions use `FP` (1000 per unit). Durations are ticks at `TPS` (30 per second).
- Use `mulDiv`, `isqrt` and `within` for scaling and distance. Never use `Math.hypot`, `Math.sin`, floats or `Math.random`.
- Randomness comes only from `state.rng`.
- `compile.ts` converts content decimals once, through `fp`, `ticks`, `perTick` and `ratio`. Systems read only the integers.
- The sim imports nothing that renders: no DOM, canvas, Node fs or timers. It depends on `@fo/content` only.
- `State` is plain data. It holds ids and indexes, never classes, closures or object references.
- The fixed order in `step` starts: `movePlayer`, `stepCommander`, `stepHazard`, `stepCore`, `stepFreeze`, `stepNodes`, `stepBarrierBuild`, `playerAct`, `stepDig`, `playerCombat`, `pickDrops`, `collectPile`.
- It continues: `stepLasso`, `stepHousing`, `stepGate`, `stepResidents`, `stepSales`, `armDigLocks`, `stepConverters`, `stepConveyors`, `stepHunting`, `stepDefense`, `stepManual`.
- It ends: `refreshPads`, `stepStats`, `stepObjectives`, `revealCaptures`, `revealNodes`, `checkEnd`. Read `step` before you change the order.
- A rules change bumps `ENGINE_VERSION` and re-baselines the golden levels. Add a module to `IMPLEMENTED_MODULES` only when all its rules run.

## Parametric rules (do not hardcode)
- Every number a mechanic uses comes from `packages/content/data/*.json` or the manifest `params`.
- Never branch on a level id. Use a per-level opt-in field in the manifest.
- Use canonical ids (`category.function`). Names, colours and asset paths belong to skins.
- Hint text lives in skins. The sim emits hint events with keys.

## Known traps
- `Math.sqrt` appears in `isqrt` only, and the loops after it make the result exact. Do not add other float math.
- A per-level opt-in can change a rule without an engine bump. Check the level notes before you decide on a bump.
- Dig locks (`digLocked`, `armDigLocks`) wait for story cues. A cue change can make a rockslide undiggable.
- Attackers choose a wall gap from a per-side list in `systems/wallgrid.ts`. Keep results identical when you optimise it.
- `WavesState.quietUntil` blocks the next wave start after a clear. Check it when a wave seems late.
- A wave with `rate` (S8) spawns at most one per tick and interleaves its types. Without `rate` a wave keeps `k * gapTicks` and blocks by type, so old replays do not move.
- On a rate wave the live cap shifts the rest of the wave: `WavesState.shift` grows by one on each tick the cap holds a due spawn. A pending spawn is due at its tick plus the shift. Walkers keep the planned tick in `due` and add the shift. Waves without `rate` keep the catch-up burst.
- Rate waves need `defense.maxLive` 1 (validation), because the shift belongs to the one running wave.
- A guard's post index and a resident's slot are the lowest index no live one holds (`freePost`, `lowestFree` in `systems/common.ts`), never a count: after a death a count lands on a live resident. With no gap the result is the old count.
- A guard outside the wall (a walk-up hired before it was inside, a sortie guard coming home) walks to its post through a gate (`boxedGatedMove` in `systems/guards.ts`). A straight `boxedMove` slid it along the wall to a corner for good.

## Where to read in big files
- No file is over 800 lines. `compile.ts` is the largest at about 670 lines. Grep `export function compile(` and read with offset and limit.
- For a rule, grep the `step*` function in `systems/` and read that file only.
