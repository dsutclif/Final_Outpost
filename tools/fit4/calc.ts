// fit4 (outpost-ops#523 follow-up): the calculator's own time-to-loss on the cells of tools/rates-s7fit4-ttl.ts (the towers bot's build at the wave start,
// fit2's CELLS), from windows.ts's runWave trace (gateBreakS, baseGoneS). Phase 2: the gate0 / base0 the variant B chain gives the towers arm (buys), vs the sim's.
//   pnpm exec vite-node tools/fit4/calc.ts [-- --gate0=<hp>] [--clocks]
import { readFileSync } from "node:fs";
import { content } from "../../packages/content/src/index.js";
import { compile } from "../../packages/sim/src/index.js";
import { repin } from "../../packages/rater/src/index.js";
import { defendInput } from "../../packages/bots/src/index.js";
import { pairingTable } from "../../packages/generator/src/pairing.js";
import { baseChain, defaultFit, emptyPlan, gateChain, levelModel, needOf, runWave, waveOf, type LevelModel } from "../../packages/generator/src/windows.js";

const CELLS = [
  { lv: "010", wi: 2, build: "n1:1,n2:1,n3:1,n4:1,w1:2,w2:1", gap: 3, simGate0: 25, sim: "gate broken 36.2 s; lost 38.9 s" },
  { lv: "021", wi: 2, build: "e1:1,e2:1,e3:1,e4:1,n1:1,n2:1,n3:1,n4:1,n5:1", gap: 2, simGate0: 26, sim: "gate broken 40.9 s; lost 43.2 s" },
];
const skill = 0.982, fit = defaultFit(), f1 = (x: number | undefined) => (x === undefined ? "-" : x.toFixed(1));
const g0Arg = process.argv.find((a) => a.startsWith("--gate0="))?.slice(8);
const model = (lv: string): LevelModel => {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any, cp = compile(m0);
  return levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
};
for (const c of CELLS) {
  const m = model(c.lv), p = { ...emptyPlan(m), commander: true };
  for (const it of c.build.split(",")) { const [id, tier] = it.split(":"); const i = m.towers.findIndex((t) => t.ids.some((x) => x === id || x.endsWith(`_${id}`))); p.towers[i] = Number(tier); }
  const chG = gateChain(m, fit, skill, "tower", undefined, true), chB = baseChain(m, fit, skill, "tower", undefined, true), chG0 = gateChain(m, fit, skill, "tower", p);
  console.log(`\nL${c.lv} w${c.wi}: variant B chain (towers arm buys) gate0 ${f1(chG[c.wi])} base0 ${f1(chB[c.wi])} [all waves gate ${chG.map(f1).join(" ")}] | old chain (this build from wave 0) gate0 ${f1(chG0[c.wi])} | sim gate0 ${c.simGate0}`);
  // the chain's earlier waves as chainOf(buys) plays them: the plan standing (bought over what stands) and the gate it leaves
  let cur = emptyPlan(m); const pool: Record<string, number> = {};
  for (let j = 0; j < c.wi; j++) {
    const w0 = waveOf(m, j), w = { ...w0, gate0: pool[w0.lane] ?? m.gateHp, base0: m.baseHp }, nd = needOf(m, fit, skill, w, "tower", 0);
    cur = { ...cur, towers: cur.towers.map((t, i) => Math.max(t, (nd.feasible ? nd.plan : cur).towers[i] ?? 0)) };
    const o = runWave(m, fit, skill, cur, w, "tower"); pool[w.lane] = o.gateLeft;
    console.log(`  chain w${j} ${w.lane} ${w0.counts.map(([t, k]) => `${k} ${t}`).join("+")}: need ${nd.feasible ? "ok" : "INFEASIBLE"} towers [${cur.towers.map((t, i) => (t ? `${m.towers[i]!.ids[0]!.replace(/^.*_/, "")}:t${t}` : "")).filter(Boolean).join(" ")}] gate ${f1(w.gate0)} -> ${f1(o.gateLeft)} damage ${o.damage.toFixed(1)} cmd downs ${o.cmdDowns} structS ${o.structS.toFixed(1)}`);
  }
  const scale = waveOf(m, c.wi).gapTicks / c.gap;
  for (const [name, gate0] of [["gateHp", m.gateHp], ["chain B", chG[c.wi]!], ["sim", g0Arg !== undefined ? Number(g0Arg) : c.simGate0]] as [string, number][]) {
    const o = runWave(m, fit, skill, p, { ...waveOf(m, c.wi, scale, c.gap), trace: true, gate0 }, "tower");
    console.log(`  gate0 ${name} ${f1(gate0)}: gate broken ${f1(o.trace?.gateBreakS)} s, base gone ${f1(o.trace?.baseGoneS)} s, damage ${Number.isFinite(o.damage) ? o.damage.toFixed(1) : "inf"}, cmd downs ${o.cmdDowns} | sim ${c.sim}`);
  }
}
// --clocks: per attacker type, the shot clock (shotTicks) vs the row's 1 / shotsPerSec, and cmdDownS
if (process.argv.includes("--clocks")) for (const lv of ["010", "015", "021"]) {
  const m = model(lv);
  for (const [ty, a] of Object.entries(m.attackers)) {
    const ab = m.pt.rows.find((r: any) => r.unit === "commander" && r.attacker === a.id)?.absorbed as any, h = (m.cp as any).hostiles[a.id];
    if (!h?.shotRange) continue;
    console.log(`L${lv} ${ty}: shot clock ${(h.shotTicks / 30).toFixed(2)} s | row 1/shotsPerSec ${ab?.shotsPerSec ? (1 / ab.shotsPerSec).toFixed(2) : "-"} s | cmdDownS ${m.cmdDownS}`);
  }
}
