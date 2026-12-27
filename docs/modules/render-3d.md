# Reflection: render-3d
Source: 39a192fb
Covers: packages/render-3d/src
Rule: the code wins. If this file and the code disagree, fix this file.

## Purpose
- The 3D renderer draws a sim `State` with three.js. It implements the `Renderer` contract in `contract.ts`.
- It only reads state. It never changes the sim.
- It also draws short live story scenes on their own canvas.
- It holds the camera, labels, effects, quality tiers and the debug probe.

## Key files and symbols
- `index.ts`: three-free entry. `loadRenderer3D` code-splits three.js; `loadLiveScene` loads `scene/livescene.ts`; `preloadRenderer3D` warms the chunk.
- `renderer.ts`: class `Renderer3D` and `createRenderer3D`. Entry points are `init`, `sync`, `onEvent`, `pick`, `dispose`.
- `renderer.ts`: `sync` runs once per frame and calls the `sync*` methods (`syncPads`, `syncStructures`, `syncConverters`, `syncCharacters`, `syncBarriers`).
- `renderer.ts`: `place` and `removePlaced` manage `Placed` models. `fadeOccluders` fades buildings that hide the hero.
- `renderer.ts`: `padRing`, `padPin`, `syncGhost` draw pad rings, pins and build ghosts.
- `renderer.ts`: `fallTick`, `kneelTick` run the story fall and kneel stages.
- `contract.ts`: `Camera`, `Renderer`, `LiveLook`, `StoryPresentation`, `CoachMark`, `GuideMark`.
- `interp.ts`: `Interp` smooths positions between sim ticks. `camframe.ts`: `followStep`, `cameraPose`, `projectPoint`.
- `units.ts`: `ART_M`, `TIERS`, `QUALITY_TIERS`, `textSprite`. `sizes.ts` holds model sizes.
- `scene/livescene.ts`: `playLiveScene`, `LIVE_SCENES`, and the `SCENES` table of staged scenes.
- `scene/` also holds `environment.ts`, `fx.ts`, `rigged.ts`, `labels.ts`, `storypresent.ts`, `corespirit.ts`.
- `gpuBytes.ts`: estimated GPU bytes (targets, textures, geometry) and `trackContext`/`dropContext`. Every new `WebGLRenderer` must use them, or the open-context count is wrong. `gpuFacts.ts` puts the estimate on the play data.
- `ghost.ts`, `padring.ts`, `probe.ts` (`DebugScene`), `lookTest.ts`, `lab.ts` support pads, tests and dev tools.

## Invariants
- No sim state changes here. Read `State` and `SimEvent` only.
- `index.ts` must not import three.js at top level. The app shell must boot without it.
- Visual numbers come from `units.ts`, `sizes.ts`, content `LOOK` and `PLOT`, not from level checks.
- User-facing text comes from the skin (`nameOf`, `uiText`, `floaterText`). No names in code.
- `dispose` must release the GL context. `glLog` counts opened and closed contexts.
- Quality tiers (`low`, `medium`, `high`) change cost only, not what is shown as game state.

## Parametric rules (do not hardcode)
- Size and scale read `ART_M`, `BUILD_K`, `CHAR_K`, `ITEM_K`, `DRONE_K`, `LABEL_VIEW_W` in `units.ts`.
- Camera angles read `YAW_DEG`, `PITCH_DEG`, `FOV_DEG` in `units.ts`.
- Per-model scale reads `modelScaleFor` from `@fo/content`. Plot layout reads `PLOT`.
- Quality settings read `TIERS`.
- Pad ring fill uses `PAD_FILL_STEPS` (24) in `padring.ts`. The pin art cache key depends on it.
- Live scene text and images come from `LiveSceneOptions.text` and `images`.

## Known traps
- Pin over a hidden pad fills as a separate arc in the 24 ground-ring steps. Keep the pin art cache key unchanged.
- A scrap heap that hides a pad uses the flat scrap model. The renderer and the generator both depend on this.
- The reactor lamp shows only while the core is dark (`beaconVisible`). It must not float above the reactor.
- Warlord fall models load at level start, not when the scene first plays.
- The generator reads `data/occluders.json`, dumped from this renderer. Change model sizes and that data together.
- Live scenes use their own canvas. `disposeAll` must free their scene.

## Where to read in big files
- `renderer.ts` (about 4800 lines): grep `sync(state`, then the `private sync` method you need. Read with offset and limit.
- `renderer.ts`: grep `onEvent(ev` for event reactions, `syncCharacters` for units, `padRing` for pad art.
- `scene/livescene.ts` (about 1040 lines): grep `const SCENES`, then the stage function by name (`selaArrival`, `chipHandoff`, `warlordFall`, `crashLog`, `emptyBays`).
- Never read `renderer.ts` whole.
