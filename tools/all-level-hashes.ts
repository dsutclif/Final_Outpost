import { readFileSync, readdirSync } from "node:fs";
import { content, applyModeOverlay, type ModeKey } from "../packages/content/src/index.js";
import { playBot, FULL_BOT } from "../packages/bots/src/index.js";
// Replay hashes of every non-story level file (packs, eval, golden, candidates) in each mode, seeds 1-2, one fixed bot (full).
// The opt-in gate for engine slices: run before and after, diff must be empty. Usage: npx vite-node tools/all-level-hashes.ts
const dirs = ["levels/golden", "levels/packs/s1", "levels/eval/s1", "levels/candidates/digest"];
const modes: ModeKey[] = ["cadet", "pilot", "captain"];
const isWarlord = (h: string) => !!(content.hostiles[h]?.boss || (content.hostiles[h]?.armour ?? 0) > 0);
const out: string[] = [];
for (const d of dirs) for (const f of readdirSync(d).filter((x) => x.endsWith(".json")).sort()) {
  const raw = JSON.parse(readFileSync(`${d}/${f}`, "utf8"));
  if (!Array.isArray(raw.waves) && !raw.objectives) continue; // index/pack/build-log files are not levels
  const memo = new Map<string, string>(); // a level without `modes` plays the same in every mode: replay it once
  for (const mode of modes) {
    const m = applyModeOverlay(raw, mode, isWarlord);
    const key = JSON.stringify(m);
    let line = memo.get(key);
    if (!line) {
      for (const seed of [1, 2]) {
        let r;
        try { r = playBot(m, FULL_BOT, seed, { maxTicks: 60 * 60 * 20 }); line = (line ? line + " | " : "") + `s${seed} won=${r.won} ticks=${r.ticks} hash=${r.hash}`; }
        catch (e) { line = (line ? line + " | " : "") + `s${seed} error=${(e as Error).message.slice(0, 80)}`; }
      }
      memo.set(key, line!);
    }
    out.push(`${d}/${f} ${mode} ${line}`);
  }
}
console.log(out.join("\n"));
