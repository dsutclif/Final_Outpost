// S7 audit row 21 (outpost-ops#522): the commander's pickup trip, measured. Wraps the same run as tools/rates-s5-lag.ts (playBot, the level as the tuner loads it, default traits)
// but logs the commander's position at every tick, the bot's current task kind at every tick (brain.current.kind: "drop" = walking to a drop to collect it), and each drop's
// distance from him at the tick it spawned. One JSON row per run goes to --out. Testing only, nothing written to the repo.
//   pnpm exec vite-node tools/rates-s7-trip.ts -- --arms L10,L15,L21 --bots drones_mix,full --seeds 1,2,3 --out C:/Users/dougl/fo-tune-data/defend-rates/S7-fix/trip/raw/trip-rows.jsonl
// Row: { arm, bot, seed, won, ticks, x, y (commander position in units, one per tick), kinds [[tick, kind]] (run-length, changes only), drops [[tick, x, y, res, distFromCmdr]],
//        picks [[tick, x, y, res]], waveT (wave start seconds), waveStart [[idx, tick]], kills [[tick, kind]] }
import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { FULL_BOT, PROFILES, onlyProfile, strategyProfile, playBot, type BotProfile } from "../packages/bots/src/index.js";
import { TPS, FP } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const arg = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const out = arg("out", "");
const arms = arg("arms", "L10,L15,L21").split(",");
const botNames = arg("bots", "drones_mix,full").split(",");
const seeds = arg("seeds", "1,2,3").split(",").map(Number);
const TAIL_S = 900;
const load = (arm: string): Json => {
  const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${Number(arm.slice(1))}.json`, "utf8"))) as Json;
  defendLevelRules(m);
  return m;
};
const profile = (b: string): BotProfile => b === "guards_first" ? onlyProfile("guards") : b === "full" ? FULL_BOT : b === "drones_mix" ? strategyProfile("drones_first") : PROFILES[b]!;
const r1 = (v: number): number => Math.round(v * 10) / 10;

if (out) writeFileSync(out, "");
for (const arm of arms) for (const b of botNames) for (const seed of seeds) {
  const m = load(arm), lastT = Math.max(0, ...(m["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
  const waveT = (m["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)), waveStart: [number, number][] = [];
  const x: number[] = [], y: number[] = [], kinds: [number, string][] = [], drops: [number, number, number, string, number][] = [], picks: [number, number, number, string][] = [], kills: [number, string][] = [];
  let lastKind = "";
  const t0 = Date.now();
  const r = playBot(m, profile(b), seed, {
    content, maxTicks: Math.round((lastT + TAIL_S) * TPS),
    onTick: (st: any, brain: any, evs: any[]) => {
      const px = st.player.pos.x / FP, py = st.player.pos.y / FP;
      x.push(r1(px)); y.push(r1(py));
      const kind = String(brain.current?.kind ?? "-");
      if (kind !== lastKind) { kinds.push([st.tick, kind]); lastKind = kind; }
      for (const e of evs) {
        if (e.t === "wave_started") waveStart.push([e.idx, st.tick]);
        else if (e.t === "died") kills.push([st.tick, e.kind]);
        else if (e.t === "drop") drops.push([st.tick, r1(e.at.x / FP), r1(e.at.y / FP), e.res, r1(Math.hypot(e.at.x / FP - px, e.at.y / FP - py))]);
        else if (e.t === "picked") picks.push([st.tick, r1(e.at.x / FP), r1(e.at.y / FP), e.res]);
      }
    },
  } as any);
  const row = { arm, bot: b, seed, won: r.won, ticks: r.ticks, waveT, waveStart, kills, drops, picks, kinds, x, y, ms: Date.now() - t0 };
  if (out) writeFileSync(out, JSON.stringify(row) + "\n", { flag: "a" });
  console.log(`${arm} | ${b} | seed ${seed} | won ${r.won} | ${(r.ticks / TPS).toFixed(0)} s | kills ${kills.length} | drops ${drops.length}, picks ${picks.length} | ${(row.ms / 1000).toFixed(0)} s wall`);
}
