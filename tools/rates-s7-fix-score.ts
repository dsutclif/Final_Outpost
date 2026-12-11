// S7 fix (outpost-ops#522): the calculator's value for each of the 21 pre-registered claims (S7/predictions.md), from the current calculator.
// Run once per fix step; the report compares the outputs with the S7 sim rows (S7-REPORT.md Part B, S7/margin-detail.md).
//   pnpm exec vite-node tools/rates-s7-fix-score.ts [--out=<file.json>] [--only=P1,P2,P3,P4,E]
// Traits: the trunk (31) unless a row says 15 (the S4 known-answer cell). Content default set in this process only, as rates-s4-known-answer.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { baseChain, defaultFit, emptyPlan, gateChain, holds, levelModel, nMax, runWave, towerOrder, waveOf, windowOf, type DefenceClass, type Fit, type LevelModel, type Plan } from "../packages/generator/src/windows.js";
import { OPTIONS, runLevel, type RunCfg } from "../packages/generator/src/replacement.js";
import { fit as chainFit, parse as chainParse } from "./rates-s5-walk.js";

const BASE = "C:/Users/dougl/fo-tune-data/defend-rates";
const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=") as [string, string]));
const only = new Set((flags["only"] ?? "P1,P2,P3,P4,E").split(","));
const SK = { cadet: 0.914, pilot: 0.982, captainLo: 0.982, captainHi: 1 };
const r2 = (x: number | null): number | string | null => (x === null ? null : Number.isFinite(x) ? Math.round(x * 100) / 100 : x > 0 ? "inf" : "-inf");

const cache = new Map<string, LevelModel>();
function model(lv: string, traits = 31): LevelModel {
  const k = `${lv}/${traits}`; if (cache.has(k)) return cache.get(k)!;
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const d = (content as any).defaults as Record<string, unknown>, prev = d["combat.traits"]; d["combat.traits"] = traits;
  try { const cp = compile(m0); const m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`); cache.set(k, m); return m; }
  finally { if (prev === undefined) delete d["combat.traits"]; else d["combat.traits"] = prev; }
}
/** The class at its cap plus the commander (the S4 known-answer plan): every tower pad on the wave's lane at tier 3, `guards` guards, the barracks (drones train from 0). */
function full(m: LevelModel, fit: Fit, cls: DefenceClass | "commander", wi: number, gap: number, guards = 3): Plan {
  const p = emptyPlan(m);
  if (cls === "tower") for (const pu of towerOrder(m, fit, waveOf(m, wi, 1, gap), 0)) p.towers[pu.pad] = pu.tier;
  if (cls === "guard") p.guards = guards;
  return p;
}
// commander-only: the empty plan restricted to towers (none built), so only the commander serves; `drone` would let the barracks train from 0
const onlyOf = (cls: DefenceClass | "commander"): DefenceClass => (cls === "commander" ? "tower" : cls);
const PIN = (m: LevelModel) => Object.keys(m.attackers).filter((t) => t.startsWith("boss"));
/** fit4 variant B: the earlier waves run the plan the bot would stand (a class arm buys each wave's cheapest holding plan over what stands; the commander arm buys
 * nothing and keeps its empty plan). S7FIX_CHAIN=fixed = the old chain (the arm's full plan stands from wave 0). One chain feeds gate0 and base0. */
const buysOf = (cls: DefenceClass | "commander"): boolean => cls !== "commander" && process.env.S7FIX_CHAIN !== "fixed";
const chain0 = (m: LevelModel, fit: Fit, sk: number, cls: DefenceClass | "commander", p: Plan, wi: number): { gate0: number; base0: number } =>
  ({ gate0: gateChain(m, fit, sk, onlyOf(cls), p, buysOf(cls))[wi]!, base0: baseChain(m, fit, sk, onlyOf(cls), p, buysOf(cls))[wi]! });
/** Size-axis hold (x counts at the wave's gap). */
const sizeH = (m: LevelModel, fit: Fit, sk: number, cls: DefenceClass | "commander", wi: number, gap?: number, pin: string[] = [], guards = 3): number => {
  const g = gap ?? waveOf(m, wi).gapTicks, p = full(m, fit, cls, wi, g, guards), { gate0, base0 } = chain0(m, fit, sk, cls, p, wi);
  return nMax(m, fit, sk, p, wi, g, onlyOf(cls), 256, pin, gate0, base0);
};
/** Rate-axis hold (x counts and gap / x: same spawn duration, arrival rate x r; as S7 Part A); log bisection to 1%, top 64. */
function rateH(m: LevelModel, fit: Fit, sk: number, cls: DefenceClass | "commander", wi: number, guards = 3): number {
  const g0 = waveOf(m, wi).gapTicks, p = full(m, fit, cls, wi, g0, guards);
  // counts x r, gap = round(g0 / r) (the sim's floor is 1 tick)
  const { gate0, base0 } = chain0(m, fit, sk, cls, p, wi); // #523: the gate as the earlier waves (manifest size) leave it; fit4: with the plan the bot would stand
  const okc = (r: number) => { const gap = Math.max(1, Math.round(g0 / r)); return holds(m, runWave(m, fit, sk, p, { ...waveOf(m, wi, r, gap), gate0, base0 }, onlyOf(cls))); };
  if (!okc(0.05)) return 0;
  if (okc(64)) return Infinity;
  let lo = 0.05, hi = 64; for (let i = 0; i < 24; i++) { const mid = Math.sqrt(lo * hi); if (okc(mid)) lo = mid; else hi = mid; }
  return lo;
}

const out: Record<string, unknown> = {};
const fit: Fit = { ...defaultFit(), decoys: process.env.S7FIX_DECOYS !== "0", ...(process.env.S7FIX_DUTY ? { towerDuty: process.env.S7FIX_DUTY !== "0" } : {}), ...(process.env.S7FIX_BASE ? { baseCarry: process.env.S7FIX_BASE !== "0" } : {}) }; // S7FIX_DUTY=0/1 overrides the tower duty default (fit2) // on by default since S7 drones step 4; S7FIX_DECOYS=0 = the old model
out["fit"] = fit;

if (only.has("P1")) {
  const P1: Record<string, unknown> = {};
  const cell = (lv: string, wi: number, basis: "counts" | "duration") => {
    const m = model(lv), res: Record<string, unknown> = {};
    for (const [name, sk] of [["cadet", SK.cadet], ["pilot", SK.pilot], ["captainHi", SK.captainHi]] as [string, number][]) {
      const c = windowOf(m, fit, sk, wi, "tower", basis);
      res[name] = { low: r2(c.lambdaLow), high: r2(c.lambdaHigh), by: c.highBy, flags: c.flags.join(",") };
    }
    return res;
  };
  P1["a L10w1 counts"] = cell("010", 1, "counts");
  P1["b L21w1 counts"] = cell("021", 1, "counts");
  P1["c L15w3 counts"] = cell("015", 3, "counts");
  for (const [lv, wi] of [["010", 1], ["015", 1], ["015", 3], ["021", 1], ["010", 2], ["015", 2], ["021", 2], ["010", 3], ["015", 4], ["021", 3]] as [string, number][]) {
    const m = model(lv); if (wi >= (m.cp.manifest.waves as unknown[]).length) continue;
    const w = waveOf(m, wi), d = windowOf(m, fit, SK.pilot, wi, "tower", "duration");
    P1[`high L${lv}w${wi} ${w.shape} duration pilot`] = { high: r2(d.lambdaHigh), by: d.highBy, flags: d.flags.join(",") };
  }
  out["P1"] = P1;
  console.log("P1", JSON.stringify(P1));
}

if (only.has("P2")) {
  const P2: Record<string, unknown> = {};
  for (const traits of [15, 31]) {
    const m = model("010", traits);
    for (const sk of [1, 0.982]) {
      P2[`t${traits} sk${sk} raider gap3`] = Object.fromEntries((["commander", "guard", "drone", "tower"] as const).map((c) => [c, r2(sizeH(m, fit, sk, c, 1, 3))]));
      P2[`t${traits} sk${sk} warlord gap7 pinned`] = Object.fromEntries((["commander", "guard", "drone", "tower"] as const).map((c) => [c, r2(sizeH(m, fit, sk, c, 3, 7, PIN(m)))]));
    }
  }
  out["P2"] = P2;
  console.log("P2", JSON.stringify(P2));
}

if (only.has("P3")) {
  const chainRuns = chainParse(`${BASE}/S5/chain-merged.txt`);
  const P3: Record<string, unknown> = {};
  for (const [lv, g0] of [["010", 3], ["015", 4], ["021", 3]] as [string, number][]) {
    const m = model(lv), L = Number(lv), m0 = JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"));
    const rs = chainRuns.filter((r) => r.L === L && r.arm === "walkup" && r.keep === 0), D = Math.min(...rs.map((r) => r.D));
    const inside = chainFit(rs.filter((r) => r.D === D).find((r) => r.mode === "inside")!, 0, 1);
    const cfg: RunCfg = { m, fit, skill: SK.pilot, option: OPTIONS[0]!.o, g0, bank0: Number(m0.params["start.currency"]), path: "walkupInside", chain: inside.chain, padDistU: D,
      settlerInsideTicks: inside.pred.inside, admitTicks: 1, lagS: 34.3, pickShare: 1, build: true };
    const op = inside.chain.walkupInside.operational / TPS;
    for (const build of [true, false]) {
      const run = runLevel({ ...cfg, build });
      P3[`L${lv} ${build ? "S4 build" : "guards only"}`] = { deathsPerWave: run.waves.map((w) => w.deaths.length), firstDeathS: run.waves.map((w) => (w.deaths.length ? r2(w.deaths[0]! - w.start) : null)), deathToOperationalS: r2(op) };
    }
  }
  out["P3"] = P3;
  console.log("P3", JSON.stringify(P3));
}

if (only.has("P4")) {
  const P4: Record<string, unknown> = {};
  for (const [lv, wi] of [["010", 1], ["015", 1], ["015", 3], ["021", 1], ["010", 2], ["015", 2], ["021", 2], ["010", 3]] as [string, number][]) {
    const m = model(lv), w = waveOf(m, wi), g = (m.cp.manifest.waves as unknown[]).length; if (wi >= g) continue;
    const row: Record<string, unknown> = {};
    for (const c of ["commander", "guard", "drone", "tower"] as const) row[c] = { size: r2(sizeH(m, fit, SK.pilot, c, wi)), rate: r2(rateH(m, fit, SK.pilot, c, wi)) };
    P4[`L${lv}w${wi} ${w.shape}`] = row;
  }
  out["P4"] = P4;
  console.log("P4", JSON.stringify(P4));
}

if (flags["out"]) writeFileSync(flags["out"], JSON.stringify(out, null, 1));
