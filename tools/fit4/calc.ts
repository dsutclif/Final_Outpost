// fit4 phase 1 (outpost-ops#523 follow-up): the calculator's own time-to-loss on the cells of tools/rates-s7fit4-ttl.ts (the towers bot's build at the wave start,
// fit2's CELLS). Runs runWave from tools/fit4/_wcopy.ts (node tools/fit4/mkcopy.mjs), an UNCOMMITTED copy of packages/generator/src/windows.ts with one read-only log line (per whole second:
// gate pool, commander up/downs, attackers firing at the gate zone / at the stand / in the base zone, base damage). Regenerate the copy before use (FIT-REPORT fit4).
//   pnpm exec vite-node tools/fit4/calc.ts [-- --gate0=<hp>]
import { readFileSync } from "node:fs";
import { content } from "../../packages/content/src/index.js";
import { compile } from "../../packages/sim/src/index.js";
import { repin } from "../../packages/rater/src/index.js";
import { defendInput } from "../../packages/bots/src/index.js";
import { pairingTable } from "../../packages/generator/src/pairing.js";
import { defaultFit, emptyPlan, levelModel, runWave, waveOf } from "./_wcopy.js";

const CELLS = [
  { lv: "010", wi: 2, build: "n1:1,n2:1,n3:1,n4:1,w1:2,w2:1", gap: 3, simGate0: 25, sim: "first hit player 9.3 s, gate 11.9 s; gate broken 36.2 s; lost 38.9 s" },
  { lv: "021", wi: 2, build: "e1:1,e2:1,e3:1,e4:1,n1:1,n2:1,n3:1,n4:1,n5:1", gap: 2, simGate0: 26, sim: "first hit gate 9.5 s, player 9.7 s; gate broken 40.9 s; lost 43.2 s" },
];
const skill = 0.982;
const g0Arg = process.argv.find((a) => a.startsWith("--gate0="))?.slice(8);
for (const c of CELLS) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${c.lv}.json`, "utf8"))) as any;
  const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${c.lv}` }), `s1-L${c.lv}`);
  const p = { ...emptyPlan(m), commander: true };
  for (const it of c.build.split(",")) { const [id, tier] = it.split(":"); const i = m.towers.findIndex((t) => t.ids.some((x) => x === id || x.endsWith(`_${id}`))); p.towers[i] = Number(tier); }
  const w0 = waveOf(m, c.wi), scale = w0.gapTicks / c.gap;
  for (const gate0 of [m.gateHp, g0Arg === "sim" ? c.simGate0 : g0Arg !== undefined ? Number(g0Arg) : c.simGate0]) {
    const wave = { ...waveOf(m, c.wi, scale, c.gap), trace: true, gate0 };
    const G: any[] = []; (globalThis as any).__fit4log = G;
    const o = runWave(m, defaultFit(), skill, p, wave, "tower");
    (globalThis as any).__fit4log = undefined;
    const ty = wave.counts[0]![0], A = m.attackers[ty]!, N = wave.counts.reduce((s, [, k]) => s + k, 0);
    const firstGate = G.find((r) => r.nGate > 0)?.t, firstDrop = G.find((r) => r.pool < gate0 - 1e-9)?.t, brk = G.find((r) => r.gateBroken)?.t, fall = G.find((r) => r.damage >= o.base0)?.t;
    console.log(`\nL${c.lv} w${c.wi} ${N} ${ty} at ${(30 / c.gap).toFixed(1)}/s, gate0 ${gate0}, base0 ${o.base0} | calc: first at gate zone ${firstGate ?? "-"} s, first gate hp lost ${firstDrop ?? "-"} s, gate broken ${brk ?? "-"} s, base gone ${fall ?? "-"} s (damage ${Number.isFinite(o.damage) ? o.damage.toFixed(1) : "inf"}) | sim ${c.sim}`);
    console.log(`  model: gateHitters ${m.gateHitters} attacker dps ${A.dps} speed ${A.speed} cmdHp ${m.cmdHp} cmdDownS ${m.cmdDownS} peopleDps ${m.peopleDps[ty]} cmdShot ${JSON.stringify(m.pt.rows.find((r: any) => r.unit === "commander" && r.attacker === A.id)?.absorbed ?? null)}`);
    for (const r of G) if (r.t <= (fall ?? brk ?? 200) + 2 && (r.t % 2 === 0 || r.t < 20)) console.log(`  ${String(r.t).padStart(3)} pool ${r.pool.toFixed(1).padStart(5)} cmdUp ${r.cmdUp ? 1 : 0} downs ${String(r.cDowns).padStart(2)} cmdBase ${r.cmdBase ? 1 : 0} onCmd ${r.onCmd.toFixed(1).padStart(5)} gateFire ${r.gateFire ? 1 : 0} | gateZone ${String(r.nGate).padStart(3)} stand ${String(r.stand).padStart(3)} baseZone ${String(r.nBase).padStart(3)} live ${String(r.live).padStart(3)} killed ${r.head} dmg ${r.damage.toFixed(1)}`);
  }
}
// --clocks: per attacker type, the shot clock (shotTicks) vs the period the volley test uses (1 / the commander row's absorbed shotsPerSec), and cmdDownS
if (process.argv.includes("--clocks")) for (const lv of ["010", "015", "021"]) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const cp = compile(m0) as any, m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
  for (const [ty, a] of Object.entries(m.attackers)) {
    const ab = m.pt.rows.find((r: any) => r.unit === "commander" && r.attacker === a.id)?.absorbed as any, h = cp.hostiles[a.id];
    if (!h?.shotRange) continue;
    console.log(`L${lv} ${ty}: shot clock ${(h.shotTicks / 30).toFixed(2)} s, lunge ${h.lungeRange ? (h.lungeCoolTicks / 30).toFixed(2) + " s cool, range " + h.lungeRange / 1000 : "none"} | row shotsPerSec ${ab?.shotsPerSec} -> period ${ab?.shotsPerSec ? (1 / ab.shotsPerSec).toFixed(2) : "-"} s | cmdDownS ${m.cmdDownS} | volley today ${ab?.shotsPerSec && 1 / ab.shotsPerSec <= m.cmdDownS + 1e-9 ? "yes" : "NO"}, by the clock ${h.shotTicks / 30 <= m.cmdDownS + 1e-9 ? "yes" : "no"}`);
  }
}
