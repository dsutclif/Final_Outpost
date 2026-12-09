# Reflection: bots
Source: 8e08a2da
Covers: packages/bots/src
Rule: the code wins. If this file and the code disagree, fix this file.

## Purpose
The bots play a level through the sim without a human. The rater, the nightly checks and the client guide use them.
`planBot` turns a manifest into a plan. `Brain` scores tasks and steers. `playBot` runs a whole level and returns a `BotResult`.
Bots are not part of the sim. They may use floats and `Math.sqrt`. They do not use `Math.random`.

## Key files and symbols
- `plan.ts`: `planBot` builds a `Plan` (ordered `PlanStep` list, `barriers`, `Policies`). `DEFAULT_POLICIES` holds the neutral policy.
- `brain.ts`: `Brain.score` offers `Task` values by `TaskKind`. `Brain.choose` picks one. `Brain.tick` returns the move.
- `brain.ts`: `Brain.resolve` turns a task into a `Target` from live state. `Brain.steer` moves toward it.
- `brain.ts`: `Brain.suggest` returns a `Suggestion` for the client guide arrows. The guide never calls `Brain.tick`.
- `play.ts`: `playBot` runs one seed. `goalProgress` measures progress. `defendMargin` scores defend levels.
- `play.ts`: `BotTrace`, `RunStats` and `StallState` hold the measures the rater reads. `STALL_SECONDS` sets the stall limit.
- `profiles.ts`: `LADDER`, `HUMAN`, `PROFILES` and `withLearning` define skill levels as noise terms.
- `nav.ts`: `Nav` does straight steering and coarse grid A* around blocked zones and walls. A* reuses its scratch arrays (stamped per call); `test/nav-reference.ts` is the frozen old Nav the route test compares against.
- `brain.ts`: `Brain.noteEvent` takes each sim event (`play.ts` calls it for every tick's events). It counts hires per pad (`hiresByPad`) and, under bit 16, guard deaths per pad (`lostByPad`). `Brain.liveHires` is the hires still standing. `ADMIT_REPLACEMENT` is the score of the gate trip for a dead guard's replacement.
- `defendModel.ts`: the fight model learns traits bit 16 (guards die, full hp pool, no medic return, refill after `GUARD_DEATH_LAGS`, prices by the sim's `padCost` on the shared count). `DEFEND_FIT` and the v0 fitted model do not.
- `view.ts`: `Perception` and `viewFor` limit a bot to the visible screen when a profile sets `view`.
- `shape.ts`: `createShape`, `shapeTick`, `createBeats` and `loopRepeats` record the play shape and story beats.

## Invariants
- Every bot shares one planner and one controller. Profiles differ only in human-like noise.
- Targets resolve from live state every tick. A task can follow a moving target.
- A bot reads sim state through the `@fo/sim` exports. It never writes `State`.
- A run is deterministic for a given seed and profile.
- The `Policies` flags change behaviour per goal kind. `TIME_FIXED_GOALS` lists goals whose end time the clock sets.
- Bit 16 (`combat.traits & 16`, guards die and each death sends one settler): a guard hire step counts the guards still standing (`liveHires` = hires less deaths from that pad), never lifetime hires, so a death reopens the step. Every caller that reads `hiresByPad` for a hire count must use `liveHires`. `Brain.noteEvent` is how `play.ts` feeds events; a run loop that skips it never sees a death.
- Bit 16 also lifts the admit score to `ADMIT_REPLACEMENT` (76: above fight 66, pay 70 and post 70, below fight 85) when a guard hire is open and a free slot exists, and keeps the old 62 (70 for a population goal) when the bit is off, so story Levels 1-5 (traits 0) play unchanged (story hashes: 40 lines, diff-empty).

## Parametric rules (do not hardcode)
- Numbers come from content or the manifest through `Compiled`. Examples: `digLocked`, `padCost`, `playerCap`.
- Level-specific behaviour is a per-level opt-in in the manifest. Never branch on a level id in a bot.
- `DEFAULT_TIME_BUDGET_SECONDS` reads `level.budgetSeconds` from content defaults.
- `MEDIC_FAR_BAY` reads from content data.

## Known traps
- A bot that stops short of a hand-pickup range stalls. Stop inside the sim range (Level 5 helmet fix, ops#276).
- A new sim mechanic needs a bot task, or the rater sees a stall. Add the `TaskKind` and a `resolve` case.
- `Brain.suggest` keeps the last idle step (`held`) until it is done. Do not make it swap tasks midway.
- Story-level guide arrows depend on state conditions such as a full shelf or a built gate. Run the story tests after a change.
- Hire pads that nobody can staff become skipped through `refreshSkips`. A new hire rule must keep that path working.
- Under bit 16 a replacement hire (ladder rank 2 for a stand-in that is not guards-first) outranks the drone bay while the bay is not yet due (rank 4). On Levels 10 and 21 the `drones_mix` bot lost its base in 3 of 5 seeds with it, where it won 5 of 5 before: the bay came after three replacement hires, and those hires made it dearer through the shared count. It is a ranking choice, not a bug; see S6-REPORT.md.

## Where to read in big files
- `brain.ts` is over 1200 lines. Grep `score(st: State)` for task scoring, about 290 lines.
- Grep `private resolve(` for target resolution per task kind. Read with offset and limit.
- Grep `nextStep(` and `ladderKey(` for plan step order. Grep `startLasso` and `lassoTarget` for lasso loops.
- `play.ts` is under 800 lines. Grep `export function playBot` and read the main loop in two or three slices.
