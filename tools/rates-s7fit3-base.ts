// S7 fit3 step 2a (outpost-ops#523 follow-up): why P4 cells go to 0 with Fit.baseCarry on, and what chain plan the earlier waves need.
//   pnpm exec vite-node tools/rates-s7fit3-base.ts            per zeroed cell: each wave j <= wi under the arm's fixed plan (as rateH/nMax chain it today)
//   pnpm exec vite-node tools/rates-s7fit3-base.ts --variants every P4 cell (rates-s7-fix-score.ts grid) under four chains:
//     trunk  gate chained with the arm's fixed plan, base whole (Fit.baseCarry off)       = the score tool today
//     A      gate and base chained with the fixed plan (baseCarry on)                     = fit2's flag on
//     B      gate and base chained with the bot's standing plan: a class arm buys, wave by wave, the cheapest plan of its class that holds that wave
//            (needOf, its cap plan when none does) on top of what it already stands (per-pad max tier, guards max); the commander arm buys nothing
//            (the sim's class bots play waves 0..k at manifest size, defendProbe.ts cutToWave; turrets_first = onlyProfile("turrets"), commanderOnlyProfile)
//     C      B's gate chain, base whole (baseCarry off)
// Read-only: no calculator code changes (Phase 1). Score tool semantics copied (full/onlyOf/sizeH/rateH, traits 31).
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { baseChain, defaultFit, emptyPlan, gateChain, holds, levelModel, needOf, nMax, rate, runWave, towerOrder, waveOf, type DefenceClass, type Fit, type LevelModel, type Plan, type Wave } from "../packages/generator/src/windows.js";

const SK = 0.982; // pilot
const cache = new Map<string, LevelModel>();
function model(lv: string): LevelModel {
  if (cache.has(lv)) return cache.get(lv)!;
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const d = (content as any).defaults as Record<string, unknown>, prev = d["combat.traits"]; d["combat.traits"] = 31;
  try { const cp = compile(m0); const m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`); cache.set(lv, m); return m; }
  finally { if (prev === undefined) delete d["combat.traits"]; else d["combat.traits"] = prev; }
}
type Arm = DefenceClass | "commander";
function full(m: LevelModel, fit: Fit, cls: Arm, wi: number): Plan {
  const p = emptyPlan(m);
  if (cls === "tower") for (const pu of towerOrder(m, fit, waveOf(m, wi), 0)) p.towers[pu.pad] = pu.tier;
  if (cls === "guard") p.guards = 3;
  return p;
}
const onlyOf = (cls: Arm): DefenceClass => (cls === "commander" ? "tower" : cls);
function capPlan(m: LevelModel, fit: Fit, w: Wave, cls: DefenceClass): Plan {
  const p = emptyPlan(m);
  if (cls === "tower") for (const pu of towerOrder(m, fit, w, 0)) p.towers[pu.pad] = pu.tier;
  if (cls === "guard") p.guards = m.caps.guard;
  if (cls === "drone") p.drones0 = m.droneMax;
  return p;
}
const merge = (a: Plan, b: Plan): Plan => ({ ...a, towers: a.towers.map((t, i) => Math.max(t, b.towers[i] ?? 0)), guards: Math.max(a.guards, b.guards), drones0: Math.max(a.drones0, b.drones0) });
/** gate pool of wave wi's lane and the base at wave wi's start, chained through waves 0..wi-1 with the bot's standing plan (variant B/C) */
function botChain(m: LevelModel, fit: Fit, arm: Arm, fixed: Plan, wi: number, carryBase: boolean, log?: string[]): { gate0: number; base0: number } {
  const only = onlyOf(arm), pool: Record<string, number> = {};
  let base = m.baseHp, cur = arm === "commander" ? fixed : emptyPlan(m);
  for (let j = 0; j < wi; j++) {
    const w = { ...waveOf(m, j), gate0: pool[waveOf(m, j).lane] ?? m.gateHp, base0: base };
    if (arm !== "commander") { const nd = needOf(m, fit, SK, w, only, 0); cur = merge(cur, nd.feasible ? nd.plan : capPlan(m, fit, w, only)); }
    const o = runWave(m, fit, SK, cur, w, only);
    log?.push(`    w${j} ${w.lane} ${w.shape ?? "-"} plan [${m.towers.map((t, i) => (cur.towers[i] ? `${t.ids[0]!.replace(/^.*_/, "")}:t${cur.towers[i]}` : "")).filter(Boolean).join(" ")}] g${cur.guards} | gate0 ${w.gate0.toFixed(1)} base0 ${w.base0.toFixed(1)} -> damage ${o.damage.toFixed(1)} gateLeft ${o.gateLeft.toFixed(1)} baseLeft ${(o.baseLeft ?? 0).toFixed(1)}`);
    pool[w.lane] = o.gateLeft; if (carryBase) base = o.baseLeft ?? base;
  }
  return { gate0: pool[waveOf(m, wi).lane] ?? m.gateHp, base0: base };
}
function rateAt(m: LevelModel, fit: Fit, arm: Arm, wi: number, p: Plan, gate0: number, base0: number): number {
  const g0 = waveOf(m, wi).gapTicks, only = onlyOf(arm);
  const okc = (r: number) => { const gap = Math.max(1, Math.round(g0 / r)); return holds(m, runWave(m, fit, SK, p, { ...waveOf(m, wi, r, gap), gate0, base0 }, only)); };
  if (!okc(0.05)) return 0;
  if (okc(64)) return Infinity;
  let lo = 0.05, hi = 64; for (let i = 0; i < 24; i++) { const mid = Math.sqrt(lo * hi); if (okc(mid)) lo = mid; else hi = mid; }
  return lo;
}
const r2 = (x: number): string => (Number.isFinite(x) ? (Math.round(x * 100) / 100).toString() : "inf");
const fitOff: Fit = { ...defaultFit(), baseCarry: false }, fitOn: Fit = { ...defaultFit(), baseCarry: true };

if (!process.argv.includes("--variants")) {
  for (const [lv, wi, arm] of [["010", 2, "tower"], ["021", 2, "tower"], ["010", 2, "commander"], ["015", 3, "guard"], ["010", 3, "tower"], ["010", 3, "commander"]] as [string, number, Arm][]) {
    const m = model(lv), p = full(m, fitOn, arm, wi), only = onlyOf(arm), g = gateChain(m, fitOn, SK, only, p), b = baseChain(m, fitOn, SK, only, p);
    console.log(`\nL${lv} w${wi} ${arm} arm, fixed plan [${m.towers.map((t, i) => (p.towers[i] ? `${t.ids[0]!.replace(/^.*_/, "")}:t${p.towers[i]}` : "")).filter(Boolean).join(" ")}] g${p.guards} | baseHp ${m.baseHp} gateHp ${m.gateHp}`);
    console.log(`  today (fixed plan, baseCarry on): gate0 [${g.map(r2).join(", ")}] base0 [${b.map(r2).join(", ")}]`);
    for (let j = 0; j <= wi; j++) {
      const w = { ...waveOf(m, j), gate0: g[j], base0: b[j] }, o = runWave(m, fitOn, SK, p, w, only), head = w.counts[0]![0];
      console.log(`    w${j} ${w.lane} ${w.shape ?? "-"} ${w.counts.map(([t, n]) => `${t} ${n}`).join(", ")} gap ${w.gapTicks}t | K(${head}) ${rate(m, fitOn, SK, p, head, 0, only, w.lane).toFixed(2)}/s | damage ${r2(o.damage)} (base0 ${r2(w.base0!)}) breached ${o.breached} -> baseLeft ${r2(o.baseLeft ?? 0)}`);
    }
    const log: string[] = []; const bc = botChain(m, fitOn, arm, p, wi, true, log);
    console.log(`  bot chain (variant B): gate0 ${r2(bc.gate0)} base0 ${r2(bc.base0)}\n${log.join("\n")}`);
  }
} else {
  const SIM: Record<string, string> = {
    "L010w2 commander": "<1/16 both", "L010w2 tower": "rate 2.38, size >=1.63", "L010w2 guard": "rate 1.51, size >=1.63", "L010w2 drone": "rate 1.51, size >=1.63",
    "L015w2 commander": "<1/16", "L015w2 guard": "0 both", "L015w2 tower": "rate 2.0, size 15", "L015w2 drone": "rate 2.0, size 15", "L015w3 commander": "<1/16", "L015w3 guard": "0 both", "L015w3 tower": "rate 9.0, size 1.6", "L015w3 drone": "rate 0.21, size 0.15",
    "L021w2 commander": "<1/16", "L021w2 tower": "rate 3.22, size 1.65", "L021w2 guard": "rate 1.45, size 1.65", "L021w2 drone": "rate 8.0, size 1.65",
  };
  console.log("cell | trunk size/rate | A | B | C | sim (S7 margin-detail H)");
  for (const [lv, wi] of [["010", 1], ["015", 1], ["015", 3], ["021", 1], ["010", 2], ["015", 2], ["021", 2], ["010", 3]] as [string, number][]) {
    const m0 = model(lv);
    for (const arm of ["commander", "guard", "drone", "tower"] as Arm[]) {
      const m = m0, only = onlyOf(arm), p = full(m, fitOn, arm, wi), gap = waveOf(m, wi).gapTicks, pin: string[] = []; // sizeH passes no pin
      const cell = (f: Fit, g0: number, b0: number) => `${r2(nMax(m, f, SK, p, wi, gap, only, 256, pin, g0, b0))}/${r2(rateAt(m, f, arm, wi, p, g0, b0))}`;
      const tr = cell(fitOff, gateChain(m, fitOff, SK, only, p)[wi]!, m.baseHp);
      const A = cell(fitOn, gateChain(m, fitOn, SK, only, p)[wi]!, baseChain(m, fitOn, SK, only, p)[wi]!);
      const bB = botChain(m, fitOn, arm, p, wi, true), B = cell(fitOn, bB.gate0, bB.base0);
      const bC = botChain(m, fitOff, arm, p, wi, false), C = cell(fitOff, bC.gate0, m.baseHp);
      const k = `L${lv}w${wi} ${arm}`;
      console.log(`${k} ${waveOf(m, wi).shape} | ${tr} | ${A} | ${B} (g0 ${r2(bB.gate0)} b0 ${r2(bB.base0)}) | ${C} (g0 ${r2(bC.gate0)}) | ${SIM[k] ?? "-"}`);
    }
  }
}
