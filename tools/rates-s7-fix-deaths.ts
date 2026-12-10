// S7 fix D (outpost-ops#522): guard deaths on a wave, the replacement model (replacement.ts runLevel) against the sim, like with like.
// Changes nothing in the game, the tuner or the calculator.
//   pnpm exec vite-node tools/rates-s7-fix-deaths.ts -- model [--level 010] [--wave 1] [--g0 3]
//     the model's inputs (guard and commander pairing rows, guardDps, eta, presence, pool hp) and its wave trace: per attacker arrival, kill, seconds
//     alive (= seconds firing at the guards under exposure 1), guard damage, deaths. Same cfg as tools/rates-s7-fix-score.ts P3 (guards only).
//   pnpm exec vite-node tools/rates-s7-fix-deaths.ts -- sim [--level 010] [--wave 1] [--bot guards_first] [--seeds 1,2,3,4,5,6] [--traits 31]
//     the natural level (tools/rates-s7-lib.ts loadLevel: repinned, maxLive 1, as the S7 Part B tools), whole level, one bot: per seed, for the measured
//     wave: guards up at the start, guard death times, shots and lunges that hit guards by attacker type, kills by who, and per attacker: seconds alive,
//     seconds with an up guard in its reach (pickPerson's rule, defense.ts:484-497), seconds from first in a guard's reach to its death.
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput, playBot } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, levelModel, waveOf, type LevelModel } from "../packages/generator/src/windows.js";
import { OPTIONS, poolHp, runLevel, type RunCfg } from "../packages/generator/src/replacement.js";
import { fit as chainFit, parse as chainParse } from "./rates-s5-walk.js";
import { loadLevel, profileFor, TAIL } from "./rates-s7-lib.js";

const BASE = "C:/Users/dougl/fo-tune-data/defend-rates";
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const mode = args[0] ?? "model", lv = sv("level", "010"), K = Number(sv("wave", "1")), traits = Number(sv("traits", "31"));
const r2 = (x: number): number => Math.round(x * 100) / 100;
const sum = (a: number[]): number => a.reduce((s, x) => s + x, 0);
const med = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN; };
(content as any).defaults["combat.traits"] = traits; // this process only

if (mode === "model") {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const cp = compile(m0), m: LevelModel = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
  const fit = defaultFit(), g0 = Number(sv("g0", "3"));
  const rows = m.pt.rows.filter((r) => r.unit === "guard" || r.unit === "commander").map((r) => ({ unit: r.unit, attacker: r.attacker.replace("hostile.", ""), kps: r.killsPerSec, ttk1: r.timeToKillOneSec,
    abs: { targeted: r.absorbed.targeted, aRange: r.absorbed.attackerRange, uRange: r.absorbed.unitRange, shotsPerSec: r.absorbed.shotsPerSec, shotLanded: r.absorbed.shotLanded, lungesPerSec: r.absorbed.lungesPerSec, lungeLanded: r.absorbed.lungeLanded, dps: r.absorbed.dps } }));
  const hpFull = m.pt.units.find((u) => u.kind === "guard")?.hp ?? 15;
  console.log(JSON.stringify({ level: lv, traits, fit: { eta: fit.eta, presence: fit.presence, exposure: fit.exposure }, guardHp: hpFull, guardFallHp: m.guardFallHp, guardDps: m.guardDps,
    attackers: Object.fromEntries(Object.entries(m.attackers).map(([k, a]) => [k, { speed: a.speed, dps: a.dps }])), laneLen: m.inp.laneLen }));
  for (const r of rows) console.log(JSON.stringify(r));
  // the P3 guards-only cfg (rates-s7-fix-score.ts:97-106)
  const chainRuns = chainParse(`${BASE}/S5/chain-merged.txt`), L = Number(lv);
  const rs = chainRuns.filter((r) => r.L === L && r.arm === "walkup" && r.keep === 0), D = Math.min(...rs.map((r) => r.D));
  const inside = chainFit(rs.filter((r) => r.D === D).find((r) => r.mode === "inside")!, 0, 1);
  const cfg: RunCfg = { m, fit, skill: 0.982, option: OPTIONS[0]!.o, g0, bank0: Number(m0.params["start.currency"]), path: "walkupInside", chain: inside.chain, padDistU: D,
    settlerInsideTicks: inside.pred.inside, admitTicks: 1, lagS: 34.3, pickShare: 1, build: false };
  const hp0 = poolHp(hpFull, Math.max(1, ...m.pt.rows.filter((r) => r.unit === "guard" && r.absorbed.targeted).map((r) => r.absorbed.shotLanded)));
  const run = runLevel(cfg), ws = m.cp.manifest.waves as { t: number }[], w = waveOf(m, K), t0 = ws[K]!.t;
  // arrivals of wave K in runLevel's order (block order, gapTicks apart), paired FIFO with its kills
  const arr: { t: number; type: string }[] = []; let j = 0; for (const [ty, n] of w.counts) for (let i = 0; i < n; i++, j++) arr.push({ t: t0 + (j * w.gapTicks) / TPS, type: ty });
  const ks = run.kills.filter((k) => k.wave === K), alive: Record<string, number[]> = {};
  arr.forEach((a, i) => { const k = ks[i]; (alive[a.type] ??= []).push(k ? k.t - a.t : Infinity); });
  const dmg = Object.entries(alive).reduce((s, [ty, xs]) => s + sum(xs.filter(Number.isFinite)) * (m.guardDps[ty] ?? 0) * fit.exposure, 0);
  const wr = run.waves[K]!;
  console.log(JSON.stringify({ wave: K, gapS: r2(w.gapTicks / TPS), counts: w.counts, guardsAtStart: wr.gStart, poolHpPerGuard: hp0, poolHpAll: hp0 * wr.gStart,
    deathsS: wr.deaths.map((d) => r2(d - t0)), killsS: ks.map((k) => `${k.type.slice(0, 4)}@${r2(k.t - t0)}`).join(" "),
    aliveS: Object.fromEntries(Object.entries(alive).map(([k, xs]) => [k, { sum: r2(sum(xs)), each: xs.map(r2) }])), guardDamageUpperBound: r2(dmg),
    note: "guardDamageUpperBound = sum over attackers of seconds alive x guardDps x exposure (the drain stops when no guard stands; refills not counted)" }));
  process.exit(0);
}

// ---------- p3: the score tool's P3 cells (rates-s7-fix-score.ts:97-106), before (fire continuous) and after (shots), rehire at death and just in time ----------
if (mode === "p3") {
  const chainRuns = chainParse(`${BASE}/S5/chain-merged.txt`), fit = defaultFit();
  for (const [lv2, g0] of [["010", 3], ["015", 4], ["021", 3]] as [string, number][]) {
    const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv2}.json`, "utf8"))) as any, cp = compile(m0);
    const m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv2}` }), `s1-L${lv2}`), L = Number(lv2);
    const rs = chainRuns.filter((r) => r.L === L && r.arm === "walkup" && r.keep === 0), D = Math.min(...rs.map((r) => r.D));
    const inside = chainFit(rs.filter((r) => r.D === D).find((r) => r.mode === "inside")!, 0, 1);
    const cfg: RunCfg = { m, fit, skill: 0.982, option: OPTIONS[0]!.o, g0, bank0: Number(m0.params["start.currency"]), path: "walkupInside", chain: inside.chain, padDistU: D,
      settlerInsideTicks: inside.pred.inside, admitTicks: 1, lagS: 34.3, pickShare: 1, build: true };
    for (const build of [true, false]) for (const fire of ["continuous", "shots"] as const) for (const rehire of ["atDeath", "jit"] as const) {
      if (fire === "continuous" && rehire === "jit") continue;
      const run = runLevel({ ...cfg, build, fire, rehire }), ops = run.settlers.filter((s) => Number.isFinite(s.operational)).map((s) => s.operational - s.created);
      console.log(`L${lv2} ${build ? "S4 build " : "guards only"} ${fire.padEnd(10)} ${rehire.padEnd(7)} deaths/wave ${JSON.stringify(run.waves.map((w) => w.deaths.length))} first death s ${JSON.stringify(run.waves.map((w) => (w.deaths.length ? r2(w.deaths[0]! - w.start) : null)))} death->operational median ${ops.length ? r2(med(ops)) : "-"} s (n ${ops.length})`);
    }
  }
  process.exit(0);
}

// ---------- sim ----------
const bot = sv("bot", "guards_first"), seeds = sv("seeds", "1,2,3,4,5,6").split(",").map(Number);
const x = loadLevel(lv), lastT = Math.max(0, ...(x["waves"] as any[]).map((w) => Number(w["t"] ?? 0)));
const cp0 = compile(x as any);
const guardRole = (r: string): boolean => cp0.roles[r]?.behavior === "guard" && cp0.roles[r]!.hp > 0;
interface H { type: string; spawn: number; firstReach: number; reachTicks: number; death: number; by: string; firstGuardShot: number }
const perSeed: any[] = [];
for (const seed of seeds) {
  const hs = new Map<number, H>(), gDeaths: number[] = [], shotsAt: Record<string, number> = {}, lungesAt: Record<string, number> = {}, shotsAll: Record<string, number> = {}, kills: Record<string, number> = {};
  let start = -1, end = -1, guards0 = -1, pend: { kind: string } | null = null, lunge = false, reachOverlap: number[] = [];
  playBot(x, profileFor(bot), seed, {
    content, maxTicks: Math.round((lastT + TAIL) * TPS),
    onTick: (st: any, _b: unknown, evs: any[]) => {
      for (const e of evs) {
        if (e.t === "wave_started" && e.idx === K + 1) { start = st.tick; guards0 = st.residents.filter((q: any) => q.status === "ok" && guardRole(q.role)).length; }
        if (e.t === "wave_started" && e.idx === K + 2) end = st.tick;
        if (start < 0 || end >= 0) continue;
        if (e.t === "guard_died") gDeaths.push(st.tick - start);
        if (e.t === "died" && typeof e.kind === "string" && e.kind.startsWith("hostile.")) { const h = hs.get(e.id); if (h) { h.death = st.tick - start; h.by = e.by ?? "other"; } kills[e.by ?? "other"] = (kills[e.by ?? "other"] ?? 0) + 1; }
        if (e.t === "shot" && e.by === "resident") { const h = hs.get(e.id); if (h && h.firstGuardShot < 0) h.firstGuardShot = st.tick - start; }
        if (e.t === "shot" && e.by === "hostile") { pend = { kind: String(e.kind) }; lunge = false; continue; }
        if (e.t === "lunge" && !e.windup) { pend = null; lunge = true; continue; }
        if (e.t === "hit" && e.by === "hostile") {
          if (pend) { shotsAll[pend.kind] = (shotsAll[pend.kind] ?? 0) + 1; if (e.target === "resident") shotsAt[pend.kind] = (shotsAt[pend.kind] ?? 0) + 1; }
          else if (lunge && e.target === "resident") lungesAt["any"] = (lungesAt["any"] ?? 0) + 1;
          pend = null; lunge = false; continue;
        }
        pend = null;
      }
      if (start < 0 || end >= 0) return;
      let inReach = 0;
      for (const h of st.hostiles) {
        let r = hs.get(h.id); if (!r) { r = { type: h.type.replace("hostile.", ""), spawn: st.tick - start, firstReach: -1, reachTicks: 0, death: -1, by: "", firstGuardShot: -1 }; hs.set(h.id, r); }
        const def = cp0.hostiles[h.type]!, R = Math.max(def.shotRange, h.standoff ?? 0), R2 = R * R;
        const g = st.residents.some((q: any) => (q.status === "ok" || q.status === "injured") && guardRole(q.role) && (q.pos.x - h.pos.x) ** 2 + (q.pos.y - h.pos.y) ** 2 < R2);
        if (g) { r.reachTicks++; if (r.firstReach < 0) r.firstReach = st.tick - start; if (def.shotRange > 0) inReach++; }
      }
      if (st.residents.some((q: any) => q.status === "ok" && guardRole(q.role))) reachOverlap.push(inReach);
    },
  });
  const list = [...hs.values()], by = (t: string) => list.filter((h) => h.type === t);
  const types = [...new Set(list.map((h) => h.type))];
  const ty: Record<string, unknown> = {};
  for (const t of types) {
    const xs = by(t), dead = xs.filter((h) => h.death >= 0);
    ty[t] = { n: xs.length, killed: dead.length, killedBy: Object.fromEntries([...new Set(dead.map((h) => h.by))].map((b) => [b, dead.filter((h) => h.by === b).length])),
      aliveS: r2(sum(dead.map((h) => (h.death - h.spawn) / TPS))), inGuardReachS: r2(sum(xs.map((h) => h.reachTicks / TPS))),
      firstReachToDeathS: r2(sum(dead.filter((h) => h.firstReach >= 0).map((h) => (h.death - h.firstReach) / TPS))),
      medianSpawnToFirstReachS: r2(med(xs.filter((h) => h.firstReach >= 0).map((h) => (h.firstReach - h.spawn) / TPS))), neverInReach: xs.filter((h) => h.firstReach < 0).length,
      reachToFirstGuardShotS: xs.filter((h) => h.firstReach >= 0 && h.firstGuardShot >= h.firstReach).map((h) => r2((h.firstGuardShot - h.firstReach) / TPS)),
      each: xs.map((h) => `${r2(h.spawn / TPS)}>${h.firstReach >= 0 ? r2(h.firstReach / TPS) : "-"}>${h.death >= 0 ? r2(h.death / TPS) : "-"}${h.by ? h.by[0] : ""} r${r2(h.reachTicks / TPS)}`).join(" "),
      shotsHitGuards: shotsAt[`hostile.${t}`] ?? 0, shotsHitAnything: shotsAll[`hostile.${t}`] ?? 0 };
  }
  const row = { seed, guardsAtStart: guards0, guardDeaths: gDeaths.length, guardDeathS: gDeaths.map((d) => r2(d / TPS)), killsBy: kills, lungesHitGuards: lungesAt["any"] ?? 0,
    meanShootersInGuardReachWhileGuardsUp: r2(reachOverlap.length ? sum(reachOverlap) / reachOverlap.length : 0), guardsUpS: r2(reachOverlap.length / TPS), types: ty };
  perSeed.push(row);
  console.log(JSON.stringify(row));
}
