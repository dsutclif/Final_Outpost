// S5 (outpost-ops#520): the kill -> pickup lag, and the raw material for the soft check (deaths per wave, death -> operational), as the bots play Levels 10, 15 and 21 gateless.
// Wraps the same run as tools/rates-s6-measure.ts (playBot, the level as the tuner loads it, content default traits 31 = bit 16 on); one JSON row per run goes to --out. Testing only, nothing written to the repo.
//   pnpm exec vite-node tools/rates-s5-lag.ts -- --arms L15 --bots guards_first,drones_mix,full --seeds 1,2,3,4,5 --out <file.jsonl>
// What is logged per run (all from sim events, each checked against the code named):
//   died      hostile `died` event (kind, tick); drop `drop` events in the same tick within 90 u of it are that kill's drops (spawnDrops, common.ts:224); a drop of the commander's own spill (defense.ts:529) has no `died` beside it and is not counted.
//   picked    `picked` event (player.ts:208): its `at` is the drop's own position, so a drop and its pickup pair by (res, x, y); lag = pick tick - drop tick. Pickup is walk-over within drops.pickupRange only (player.ts:202-209).
//   guard_died / hired(guard) / operational: as rates-s6-measure.ts, with operational both at 12 u (the chain definition) and at 40 u (S6's) of the post (guardPost, as residents.ts steers it).
//   guard count: live guards (status ok, guard behaviour) at every change; scrap in hand (res.salvage in the commander's stack) at each wave start.
import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { FULL_BOT, PROFILES, onlyProfile, strategyProfile, playBot, type BotProfile } from "../packages/bots/src/index.js";
import { attackedSide, guardPost, TPS, FP } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const arg = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const out = arg("out", "");
const arms = arg("arms", "L10,L15,L21").split(",");
const botNames = arg("bots", "guards_first,drones_mix,full").split(",");
const seeds = arg("seeds", "1,2,3,4,5").split(",").map(Number);
const TAIL_S = 900;
const load = (arm: string): Json => {
  const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${Number(arm.slice(1))}.json`, "utf8"))) as Json;
  defendLevelRules(m);
  return m;
};
const profile = (b: string): BotProfile => b === "guards_first" ? onlyProfile("guards") : b === "full" ? FULL_BOT : b === "drones_mix" ? strategyProfile("drones_first") : PROFILES[b]!;

if (out) writeFileSync(out, "");
for (const arm of arms) for (const b of botNames) for (const seed of seeds) {
  const m = load(arm), lastT = Math.max(0, ...(m["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
  const waveStart: [number, number][] = [], waveT = (m["waves"] as Json[]).map((w) => Number(w["t"] ?? 0));
  const deaths: number[] = [], kills: [number, string][] = [], hires: { tick: number; id: number; op12?: number; op40?: number }[] = [];
  const pend = new Map<string, { tick: number; res: string; kind: string }>(), dp: [number, number, string, string][] = [];   // [dropTick, pickTick or -1, res, kind]
  const gCount: [number, number][] = [], scrapAt: [number, number][] = [];
  let lastG = -1, endTick = 0, cpRef: any = null;
  const t0 = Date.now();
  const r = playBot(m, profile(b), seed, {
    content, maxTicks: Math.round((lastT + TAIL_S) * TPS),
    onTick: (st: any, brain: any, evs: any[]) => {
      const cp = cpRef ??= brain.cp; endTick = st.tick;
      const died = evs.filter((e) => e.t === "died");
      for (const e of evs) {
        if (e.t === "guard_died") deaths.push(st.tick);
        else if (e.t === "died") kills.push([st.tick, e.kind]);
        else if (e.t === "wave_started") { waveStart.push([e.idx, st.tick]); scrapAt.push([st.tick, st.player.stack.filter((x: string) => x === "res.salvage").length]); }
        else if (e.t === "hired" && cp.roles[e.role]?.behavior === "guard") hires.push({ tick: st.tick, id: e.resident });
        else if (e.t === "drop") {
          const near = died.find((d) => Math.hypot(d.at.x - e.at.x, d.at.y - e.at.y) <= 90 * FP);
          if (near) pend.set(`${e.res}|${e.at.x}|${e.at.y}`, { tick: st.tick, res: e.res, kind: near.kind });
        } else if (e.t === "picked") {
          const k = `${e.res}|${e.at.x}|${e.at.y}`, d = pend.get(k);
          if (d) { dp.push([d.tick, st.tick, d.res, d.kind]); pend.delete(k); }
        }
      }
      for (const h of hires) {
        if (h.op12 !== undefined && h.op40 !== undefined) continue;
        const g = st.residents.find((x: any) => x.id === h.id);
        if (!g || g.status !== "ok") continue;
        const role = cp.roles[g.role], post = guardPost(st, cp, g.assign.post ?? 0, role?.rally ? attackedSide(st) : null);
        const d2 = ((g.pos.x - post.x) / FP) ** 2 + ((g.pos.y - post.y) / FP) ** 2;
        if (h.op12 === undefined && d2 <= 12 * 12) h.op12 = st.tick;
        if (h.op40 === undefined && d2 <= 40 * 40) h.op40 = st.tick;
      }
      const g = st.residents.filter((x: any) => x.status === "ok" && cp.roles[x.role]?.behavior === "guard").length;
      if (g !== lastG) { gCount.push([st.tick, g]); lastG = g; }
    },
  } as any);
  for (const d of pend.values()) dp.push([d.tick, -1, d.res, d.kind]);   // never picked up by the end of the run
  const row = { arm, bot: b, seed, won: r.won, ticks: r.ticks, waveStart, waveT, deaths, kills, hires, dp, gCount, scrapAt, ms: Date.now() - t0 };
  if (out) writeFileSync(out, JSON.stringify(row) + "\n", { flag: "a" });
  const lags = dp.filter((x) => x[1] >= 0).map((x) => x[1] - x[0]).sort((a, c) => a - c);
  console.log(`${arm} | ${b} | seed ${seed} | won ${r.won} | ${(r.ticks / TPS).toFixed(0)} s | deaths ${deaths.length} | kills ${kills.length} | drops ${dp.length}, picked ${lags.length}, median lag ${lags.length ? (lags[lags.length >> 1]! / TPS).toFixed(1) : "-"} s | ${(row.ms / 1000).toFixed(0)} s wall`);
}
