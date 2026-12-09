// S6 (outpost-ops#521): sim event timeline for a fixed strategy (good bot locked to it) on a pack level, to set against the model's purchase trace.
// Usage: pnpm exec vite-node tools/rates-s6-sim-timeline.ts -- [levelId] [strategy] [seed]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { playBot, strategyProfile, STRATEGIES } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
const id = process.argv.filter((a) => /^s\d+-L\d+$/.test(a))[0] ?? "s1-L021";
const strat = STRATEGIES.find((s) => process.argv.includes(s)) ?? "drones_first";
const seed = Number(process.argv.filter((a) => /^\d+$/.test(a))[0] ?? 1);
const m = JSON.parse(readFileSync(`levels/packs/s1/${id}.json`, "utf8"));
const tl: string[] = [];
const r: any = playBot(m, strategyProfile(strat), seed, { content, onTick: (st: any, _b: any, evs: any[]) => {
  const s = (st.tick / TPS).toFixed(0);
  for (const e of evs) {
    if (e.t === "guard_died") tl.push(`${s}:died`); else if (e.t === "hired") tl.push(`${s}:hire`);
    else if (e.t === "built") tl.push(`${s}:built(${String(e.build).replace("struct.", "")})`); else if (e.t === "wave_started") tl.push(`${s}:W${e.idx}`);
    else if (e.t === "level_end") tl.push(`${s}:END ${e.won} ${e.reason}`);
  }
} } as any);
console.log(`${id} ${strat} seed ${seed}: won ${r.won} margin ${r.margin} t ${(r.ticks / TPS).toFixed(0)}`);
console.log(tl.join(" ").slice(0, 1500));
