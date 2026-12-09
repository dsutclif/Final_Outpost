// S6 (outpost-ops#521): sim ground truth for the three fixed strategies on a pack level (the good bot locked to each), seeds 1..N.
// Usage: pnpm exec vite-node tools/rates-s6-strat-truth.ts -- [levelId] [seeds]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { playBot, strategyProfile, STRATEGIES } from "../packages/bots/src/index.js";
const id = process.argv.filter((a) => /^s\d+-L\d+$/.test(a))[0] ?? "s1-L021";
const n = Number(process.argv.filter((a) => /^\d+$/.test(a))[0] ?? 3);
const m = JSON.parse(readFileSync(`levels/packs/s1/${id}.json`, "utf8"));
console.log(`${id} params.pads.defenceGrowth ${m.params?.["pads.defenceGrowth"]} traits via combat ${JSON.stringify(m.params?.["combat.traits"] ?? m.params)}`);
for (const s of STRATEGIES) {
  const row: string[] = [];
  for (let seed = 1; seed <= n; seed++) {
    const r: any = playBot(m, strategyProfile(s), seed, { content } as any);
    row.push(`s${seed}:${r.won ? "WIN" : "lose"} m${r.margin.toFixed(2)} t${Math.round(r.ticks / 30)}`);
  }
  console.log(`${s.padEnd(14)} ${row.join("  ")}`);
}
