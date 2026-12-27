# Reflection: client story
Source: 39a192fb
Covers: packages/client/src/story
Rule: the code wins. If this file and the code disagree, fix this file.

## Purpose
- The story module plays a story level's cues (lines, cards, camera beats, staged walkers, goals) on top of the sim.
- Only skins with story data for a level use it. Generated levels have none.
- It reads sim state and events. It never writes to either.

## Key files and symbols
- `index.ts`: `directorFor` builds a `StoryDirector` and its view for a level, or returns null.
- `director.ts`: `StoryDirector` is the state machine. Main methods are `update`, `afterTick`, `onEvent`, `syncGoals`, `holdResult`, `dispose`.
- `director.ts`: `SceneMode` and `SceneWhy` say that a scene is playing. `calm` says the sim is quiet enough for a cue.
- `director.ts`: `pump` takes the next queue item and `start` runs it. `fire` starts a cue.
- `director.ts`: `waitTap`, `showCard`, `startStage`, `staged` run taps, cards and stage steps.
- `director.ts`: `StoryHost`, `StoryWorld`, `StoryView` are the interfaces the app wires up. `lineSeconds` sets line length.
- `view.ts`: `createStoryView` builds the DOM layer. `DIALOGUE_STYLES` picks `stripDialogue`, `terminalDialogue` or `bubbleDialogue`.
- `stage.ts`: `StoryStage` copies `director.world` into the renderer's story presentation each frame.
- `camera.ts`: `CameraBeatPlayer` drives a camera beat. `kiln.ts`: `KilnCloud` and `kilnOnScreen` size the spirit cloud.
- `trace.ts`: `traceStory` plays a level headless with the real director and sim. The app does not import it.

## Invariants
- The director never changes sim state. A freeze means the frame loop does not step.
- Bots, replays and stars are unaffected by story code.
- While `SceneMode.on` is true, the sim does not step and input is ignored. Only `movers` may move.
- Play never resumes with the commander drawn away from his sim spot: when the story queue empties and the level is not over, `sendCommanderHome` walks him back, play held. Trace check (i) fails otherwise.
- Every wait must end: a stage step times out after `STAGE_TIMEOUT_S`, counted in frame-capped time (`STAGE_FRAME_CAP_S`).
- A tap inside `TAP_GUARD_MS` of a wait start is ignored. A line still typing completes first (`finishLine`).
- All words and images come from the skin (`SkinStory`). No user-facing text in code.

## Parametric rules (do not hardcode)
- Story data is per level in `skin.story.levels[levelId]`. Never branch on a level number in code.
- Line time is `lineSeconds`: about 0.35 s a word, 2 s at least.
- Frame margins use `STAGE_INSET`, `HOSTILE_SEEN_INSET`, `STAGE_SPOT`, `TALK_MEMORY_S`, `GOAL_GAP_S`.
- View width reads `viewWidth` from `@fo/content`. KILN cloud size scales with ground width on screen.
- Trace phone frame and timings read `PHONE`, `TAP_S`, `MAX_DEAD_FREEZE_S` in `trace.ts`.

## Known traps
- `seenAt` decides if a place is in frame. A `until` place ends a timed step once it shows.
- A long frame must not burn a stage time out. Keep the frame cap.
- Probe fast-forward draws frames while a speaker walks in. A stage time out counts 0.1 s a frame.
- Level 2 holds the fifth-pod line until the pod is in frame.
- Level 5 helmet pickup waits for KILN to say they dropped something.
- Goal lines must always show a next step. Several playtest fixes touched `goalText` and `advanceGoals`.
- Cast figures must face each other during a line. `trace.ts` checks this at `FACE_CHECK_S`.
- `trace.ts` mirrors `app.ts` frame logic (`IN_FRAME_MARGIN`). Change both together.

## Where to read in big files
- `director.ts` (about 925 lines): grep `private start(`, `private pump(`, `update(dtMs`, `private fire(`. Read with offset and limit.
- `director.ts`: grep `type Active` for the running-step shapes before reading `start`.
- Only `director.ts` is over 800 lines. The other files here are short.
