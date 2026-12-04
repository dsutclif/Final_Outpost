# Reflection: client
Source: 058d35c4
Covers: packages/client/src :(exclude)packages/client/src/story
Rule: the code wins. If this file and the code disagree, fix this file.

## Purpose
- The client is the player app: title, level grid, play screen, results, settings, saves, updates.
- It runs the sim at a fixed step and draws it with a renderer from `render.ts`.
- It also holds dev-only tools (`dev/`) for review, sandboxes and scripted play.
- Story playback lives in `src/story` and has its own reflection file.

## Key files and symbols
- `main.ts`: boot. `app.ts`: class `App`, the screen state machine (title, levels, play, result, settings).
- `app.ts`: `start`, `openLevel`, `finish`, `renderResult`, `quitToLevels`, `refreshLevels`, `storyDirector`, `debugPlay`.
- `app.ts`: private `Session` holds meta, manifest, sim, renderer, camera, stepper, coach and director.
- `loop.ts`: `FixedStepper` and `TICK_MS` step the sim at 30 ticks a second.
- `render.ts`: `createRenderer` and `GameRenderer` pick the 3D renderer and check `webglAvailable`.
- `input.ts`: joystick constants (`JOY_DEAD`, `JOY_SAT`) and `InputController`.
- `hud.ts` (`hudModel`), `goalhud.ts` (`GoalToken`, `GoalHud`), `objectives.ts`, `text.ts`, `levellog.ts` build on-screen text.
- `coach.ts` (`COACH_RULES`; three `once` health cues show when hp is 3 or less: self, med bay, medic), `guide.ts` (`StuckTimer`), `discovery.ts`, `kilnintro.ts` teach new players.
- `levels.ts`: `LevelMeta`, `LevelSource`, `StaticLevelSource`. `loader.ts`, `pwa.ts`, `precache-globs.ts` handle offline and updates.
- `save.ts`: `Progress`, `Settings`, `mergeProgress`, `openSaves`, `MemoryStore`. `progress.ts`: `starsFor`, `isUnlocked`, `nextLevel`. `epoch.ts`: `PROGRESS_EPOCH`.
- `report.ts`, `telemetry.ts` (`TelemetryQueue`), `supply.ts` handle play data and level supply.
- `feedback.ts`: `Haptics`, `Synth`. `platform.ts`: `Platform` for web and native storage.
- `cinematics.ts`: `CINEMATICS`, `FILM_VERSIONS`. `testbuild.ts`: `GAME_SPEEDS`, `testBuildOn`.
- `dev/`: `review.ts` (window.R probes), `playtest.ts` (window.B), `arena.ts`, `layout.ts`, `sandbox.ts`, `buildings.ts`, `crashsite.ts`.

## Invariants
- The client reads the sim through its public API. It does not change rules or state outside `Input`.
- Dev tools load only in dev builds. `testBuildOn` gates test-only controls such as game speed.
- `dev/review.ts` is read-only apart from `R.drive`, which plays a bot in real time.
- User-facing text comes from the skin and `text.ts`. No names in code.
- Saved data is merged with defaults (`mergeProgress`, `mergeSettings`) so old saves load.

## Parametric rules (do not hardcode)
- Level order, stars and family come from `LevelMeta` and manifests, not from level numbers.
- Time target steps read `TIME_TARGET_STEPS` and `DEFAULT_TIME_TARGET_PCT` in `timetarget.ts`.
- Supply batch sizes read `SUPPLY_AHEAD`, `SUPPLY_MIN_BATCH`, `REPORT_WINDOW`.
- Stuck hint time reads `STUCK_SECONDS`. Level refresh reads `LEVEL_CHECK_MS`.
- Film versions read `FILM_VERSIONS`. Sim speed constants come from `@fo/sim` (`TPS`).
- Star counts over 3 show as x/y through `starText`, from `starTotalOf`.

## Known traps
- `UNLOCK_ALL_LEVELS` in `progress.ts` is true. Check it before you debug a locked level.
- Changing save shape needs a `PROGRESS_EPOCH` decision and a merge rule.
- `inFrame` in `app.ts` has a twin in `story/trace.ts`. Change both together.
- Level 5 loads warlord fall models at level start (`storypreload.ts`, `fallFilms`).
- Probe fast-forward must draw frames while a speaker walks in.
- Goal lines in `goalhud.ts` must always show a next step. Several playtest fixes touched them.
- `render.ts` can return no WebGL. `renderUnsupported` in `app.ts` handles that.

## Where to read in big files
- `app.ts` (about 1700 lines): grep `private async openLevel`, `private finish(`, `private storyDirector`, `private renderResult`. Read with offset and limit.
- `app.ts`: grep `private bindChrome` for button wiring and `async start` for boot.
- Never read `app.ts` whole.
