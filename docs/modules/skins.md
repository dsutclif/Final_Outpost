# Reflection: skins
Source: 058d35c4
Covers: packages/skins/src
Rule: the code wins. If this file and the code disagree, fix this file.

## Purpose
A skin holds every user-facing name, colour, text line, sprite key, audio key and story script.
The sim and the bots use canonical ids only (`category.function`). The skin maps those ids to words and looks.
The launch skin is `marsGreenhouse`. The `debugSkin` shows raw ids.

## Key files and symbols
- `types.ts`: the `Skin` interface and its parts `SkinPalette`, `SkinText`, `SkinLook3D`.
- `index.ts`: `SKINS`, `DEFAULT_SKIN`, `getSkin`, `nameOf`, `fmt`, `purposeOf`, `hintText`, `workerName`, `workerPurpose`.
- `ids.ts`: `canonicalIds` collects every id from content. `CONTRACT_IDS` lists ids the sim names outside content. `humanise` is the fallback label.
- `color.ts`: `luminance`, `contrast`, `mix`, `alpha`, `parseHex`, `MIN_INTERACTIVE_CONTRAST`.
- `story.ts`: types only. `SkinStory`, `StoryLevel`, `StoryCue`, `StoryTrigger`, `StoryAction`, `StoryCond`, `StoryGoal`, `StoryGuideRule`, `StorySpeaker`.
- `mars_greenhouse.ts`: the `marsGreenhouse` skin. Tables `names`, `workerNames`, `workerPurposes`, `purposes` and `sprites` come first.
- `mars_greenhouse.ts`: inside `marsGreenhouse`, `palette`, `text` (hints and UI), `levelTitles`, `story` and `audio`.
- `debug.ts`: `debugSkin`, with `labelAll` set.

## Invariants
- Code outside skins never holds a user-facing name, colour or asset path.
- Every canonical id has a name. `test/coverage.test.ts` checks this. A missing name falls back to `humanise`.
- Every interactive colour keeps the contrast margin. `test/contrast.test.ts` checks it against `MIN_INTERACTIVE_CONTRAST`.
- Skins are data. The story types in `story.ts` describe cues, goals and guide rules. The client `StoryDirector` runs them.
- Hint text lives here. The sim emits hint keys only.
- Docs and tests use generic names. Brand names stay in the skin.

## Parametric rules (do not hardcode)
- Story data is keyed by level id inside `story.levels`. This is data, not code branching.
- Dialogue lines, goals and guide targets use `StoryPlace` (a point, an entity or a last-built thing). Do not copy world numbers that content owns.
- Worker titles use `{res}`, `{machine}`, `{place}`, `{dest}` placeholders. A template with an unfilled variable falls back to the role name.
- Light levels come from `story.lights` presets. Cues name a preset.

## Known traps
- Story cues and guide arrows are fragile to order. Many fixes touched `StoryCue` `on`, `after`, `unless` and `walk` fields.
- A cue the player can outrun needs an `unless` fallback (Level 5 retreat lines and helmet).
- Guide rules (`StoryGuideRule`) read state conditions. A condition that never holds hides the arrows with no error.
- The Level 3 rockslide and the Level 5 helmet wait for a named cue. Change the cue and the gate may never open.
- A new canonical id breaks `coverage.test.ts` until you add its name here.
- `sprites` serve the 2D renderer only. The client ships the 3D renderer.

## Where to read in big files
- `mars_greenhouse.ts` is over 1600 lines. Most of it is the `story` block. Grep `story: {` and read from there with offset and limit.
- For one level, grep `"story-L00` (for example `"story-L003": {`) and read to the next level key. Each level is 100 to 220 lines.
- For hint and UI text, grep `text: {` and `hints:`. For colours, grep `palette: {`.
- For sounds, grep `audio: {` near the end of the file.
