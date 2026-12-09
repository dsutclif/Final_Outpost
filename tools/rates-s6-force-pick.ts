// S6 (outpost-ops#521): sim outcome of the branch's judgment bot when its pick is forced from judgment K on (a probe of when the choice matters).
// Usage: pnpm exec vite-node tools/rates-s6-force-pick.ts -- [levelId] [seed]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { PROFILES, playBot, STRATEGIES } from "../packages/bots/src/index.js";
import { Judge } from "../packages/bots/src/judgment.js";
const id = process.argv.filter((a) => /^s\d+-L\d+$/.test(a))[0] ?? "s1-L021";
const seed = Number(process.argv.filter((a) => /^\d+$/.test(a))[0] ?? 1);
const m = JSON.parse(readFileSync(`levels/packs/s1/${id}.json`, "utf8"));
const refresh = Judge.prototype.refresh;
let K = 0, S: string | null = null;
Judge.prototype.refresh = function (this: any, st: any) { refresh.call(this, st); if (S && this.n >= K) this.chosen = S; };
for (const k of [0, 3, 5, 6]) for (const s of STRATEGIES) {
  K = k; S = k === 0 ? null : s;
  if (k === 0 && s !== STRATEGIES[0]) continue;
  const r: any = playBot(m, PROFILES["good"]!, seed, { content } as any);
  console.log(`force from j${k || "-"} ${k ? s.padEnd(14) : "(none: own picks)"} -> ${r.won ? "WIN " : "lose"} margin ${r.margin.toFixed(2)} t ${Math.round(r.ticks / 30)}`);
}
