import { readFileSync } from "node:fs";
import { playBot, strategyProfile } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
// Drone troop diagnostic: per wave, troops alive, distance to nearest hostile / base, spawns, docks, deaths, kills by troop.
const file = process.argv[2]!, strat = process.argv[3] ?? "drones_first";
const m = JSON.parse(readFileSync(file, "utf8"));
const lastT = Math.max(0, ...(m.waves as any[]).map((w) => Number(w.t ?? 0)));
let spawned = 0, died = 0, docked = 0, firstSpawn = -1, hits = 0;
const prev=new Map<number,{x:number,y:number}>(); let tot=0,fight=0,stuck=0,moving=0,stuckDist=0; let samples = 0, sumAlive = 0, sumNear = 0, nearN = 0, sumHome = 0, idle = 0, inRange = 0, sumHostile = 0, hostN = 0, sumNearGuard = 0, ngN = 0;
const seen = new Map<number, number>(); // troop id -> spawn tick
const life: number[] = [];
const x = playBot(m, strategyProfile(strat as any), 1, { maxTicks: Math.round((lastT + 900) * TPS), onTick: (st, _b, ev) => {
  for (const e of ev as any[]) {
    if (e.t === "troop_spawned") { spawned++; seen.set(e.id, st.tick); if (firstSpawn < 0) firstSpawn = st.tick / TPS; }
    if (e.t === "troop_docked") docked++;
    if (e.t === "died" && e.kind === "unit.troop") { died++; life.push((st.tick - (seen.get(e.id) ?? st.tick)) / TPS); }
  }
  if (!st.waves.active || st.hostiles.length === 0) return;
  if (st.tick % 15) return;
  const tr = st.troops ?? []; for (const t of tr) { const p = prev.get(t.id); let bd=1e9; for (const h of st.hostiles){const d=Math.hypot(h.pos.x-t.pos.x,h.pos.y-t.pos.y); if(d<bd)bd=d;} tot++; if (bd<=20000) fight++; else if (p && Math.hypot(p.x-t.pos.x,p.y-t.pos.y)<200) stuck++; else moving++; prev.set(t.id,{x:t.pos.x,y:t.pos.y}); stuckDist+= (bd>20000&&p&&Math.hypot(p.x-t.pos.x,p.y-t.pos.y)<200)?bd:0; }
  samples++; sumAlive += tr.length; sumHostile += st.hostiles.length; hostN++;
  const core = st.structures.find((s: any) => s.type.startsWith("struct.core")) ?? st.structures[0];
  for (const t of tr) {
    let bd = 1e9; for (const h of st.hostiles) { const d = Math.hypot(h.pos.x - t.pos.x, h.pos.y - t.pos.y); if (d < bd) bd = d; }
    sumNear += bd; nearN++; if (bd <= 20) inRange++;
    const home = st.structures.find((s: any) => s.id === t.home); if (home) sumHome += Math.hypot(home.pos.x - t.pos.x, home.pos.y - t.pos.y);
  }
  const gs: any[] = (st as any).residents?.filter((r: any) => r.role === "guard" || r.guard) ?? [];
  void gs; void core; void idle; void ngN; void sumNearGuard; void hits;
} });
console.log(JSON.stringify({ file, strat, won: x.won, firstSpawnS: firstSpawn, spawned, died, docked, troopSamples: tot, fracFighting: fight/Math.max(1,tot), fracStuck: stuck/Math.max(1,tot), fracMoving: moving/Math.max(1,tot), meanStuckDistUnits: stuckDist/Math.max(1,stuck)/1000, meanLifeS: life.length ? life.reduce((a, b) => a + b, 0) / life.length : 0,
  samples, meanTroopsAliveInWave: sumAlive / Math.max(1, samples), meanHostiles: sumHostile / Math.max(1, hostN),
  meanDistToNearestHostile: sumNear / Math.max(1, nearN), meanDistFromBarracks: sumHome / Math.max(1, nearN), fracWithin20: inRange / Math.max(1, nearN), killsBy: x.trace.killsBy }));
