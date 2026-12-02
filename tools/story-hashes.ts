import { readFileSync } from "node:fs";
import { PROFILES, playBot, FULL_BOT } from "../packages/bots/src/index.js";
// Story Levels 1-5 bot replay hashes (defend 0b gate): print one line per (level, profile, seed). Diff the output before and after a bot change.
const out: string[] = [];
for (let L = 1; L <= 5; L++) {
  const m = JSON.parse(readFileSync(`levels/story/story-L00${L}.json`, "utf8"));
  const profs: [string, any][] = [["floor", PROFILES["floor"]], ["average", PROFILES["average"]], ["human", PROFILES["human"]], ["full", FULL_BOT]];
  for (const [n, p] of profs) for (const seed of [1, 2]) {
    const r = playBot(m, p, seed, { maxTicks: 60 * 60 * 20 });
    out.push(`L${L} ${n} s${seed} won=${r.won} ticks=${r.ticks} hash=${r.hash}`);
  }
}
console.log(out.join("\n"));
