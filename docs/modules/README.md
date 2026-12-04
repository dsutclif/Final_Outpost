# Module reflections

A reflection file is a short map of one module.
It states the purpose, the key symbols, the invariants, the parametric rules, and the traps.
The code wins. If a file and the code disagree, fix the file.
Open a file only when you work on that module.

## Files

- `generator.md`: level generation (`packages/generator`).
- `render-3d.md`: the 3D renderer (`packages/render-3d`).
- `client-story.md`: the story director and scenes (`packages/client/src/story`).
- `client.md`: the client, except the story folder.
- `bots.md`: the bots that play levels (`packages/bots`).
- `sim.md`: the simulation core (`packages/sim`).
- `skins.md`: skins (`packages/skins`).
- `tools.md`: the scripts in `tools/`.

## Header

Each file starts with these lines:

    Source: <short sha the file was last true at>
    Covers: <git pathspecs, space separated; :(exclude)path allowed>

## Freshness

Run `pnpm reflections:check`. It lists files whose covered paths changed since `Source:`. It never fails the build.
Run `pnpm reflections:check -- --json` for a machine-readable list.
Run `pnpm reflections:check -- --stamp docs/modules/sim.md` to set `Source:` to the current HEAD.

## Builder rule

- A slice that changes a module's purpose, exported types, or invariants updates its file in the same commit, then stamps it.
- A slice that changes code only stamps the file when the file is still true.

## Symbol tool

Use `tools/symbols.ts` for exact references and renames across all packages.
Use `rg` for one-symbol text lookups, config keys, and JSON.

- Find references: `npx vite-node tools/symbols.ts -- refs waitTap --in packages/client/src/story/director.ts`
- Pick a spot: `npx vite-node tools/symbols.ts -- refs --at packages/sim/src/state.ts:57:3`
- Preview a rename: `npx vite-node tools/symbols.ts -- rename waitTap waitForTap --in packages/client/src/story/director.ts`
- Apply a rename: add `--write` to the same command.

A run takes a few seconds.
