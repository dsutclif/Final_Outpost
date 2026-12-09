// S7 fix E (outpost-ops#522): the calculator's side of tools/rates-s7-fix-towers.ts. Changes nothing.
//   pnpm exec vite-node tools/rates-s7-fix-towers-calc.ts -- <level> <wave> <spawnsPerS> <attackers>
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, dwellParts, emptyPlan, holds, levelModel, rate, runWave, towerOrder, waveOf } from "../packages/generator/src/windows.js";
const [lv = "021", kS = "1", rS = "6", nS = "65", planS = ""] = process.argv.slice(2).filter((a) => a !== "--");
const k = Number(kS), lam = Number(rS), n = Number(nS);
const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`), fit = defaultFit();
const w1 = waveOf(m, k), scale = n / w1.counts.reduce((a, [, c]) => a + c, 0);
const gap = Math.max(1, Math.round(30 / lam)), wave = waveOf(m, k, scale, gap);
const order = towerOrder(m, fit, wave, 0), att = [...wave.counts].sort((a, b) => b[1] - a[1])[0]![0];
console.log(`L${lv} w${k}: ${n} attackers at gap ${gap} ticks (${(30 / gap).toFixed(1)}/s); key type ${att}; counts ${JSON.stringify(wave.counts)}; pads on the lane ${m.towers.filter((t) => t.lane === wave.lane).length}, purchases ${order.length}`);
if (planS) { const p = emptyPlan(m); planS.split(",").forEach((t, i) => (p.towers[i] = Number(t))); const r = rate(m, fit, 0.982, p, att, 0, "tower"), r0 = rate({ ...m }, { ...fit, eta: { ...fit.eta, tower: 1 } }, 0.982, p, att, 0, "tower"), dp = dwellParts(m, p, wave, att, "tower"); const o = runWave(m, fit, 0.982, p, wave, "tower"), o1 = runWave(m, { ...fit, eta: { ...fit.eta, tower: 1 } }, 0.982, p, wave, "tower"); console.log(`  plan [${p.towers.join(",")}] lanes ${m.towers.map((t) => t.lane).join(",")}: rate ${r.toFixed(2)}/s (eta 1: ${r0.toFixed(2)}), walk ${dp.walk.toFixed(1)} + break ${dp.brk.toFixed(1)} s; holds ${holds(m, o)} dmg ${o.damage.toFixed(1)}; with eta 1 holds ${holds(m, o1)} dmg ${o1.damage.toFixed(1)}`); process.exit(0); }
for (const steps of [1, 2, 3, 4, 5, 6, order.length]) {
  if (steps > order.length) continue;
  const p = emptyPlan(m); for (let i = 0; i < steps; i++) p.towers[order[i]!.pad] = order[i]!.tier;
  const r = rate(m, fit, 0.982, p, att, 0, "tower"), dp = dwellParts(m, p, wave, att, "tower"), o = runWave(m, fit, 0.982, p, wave, "tower");
  console.log(`  ${steps} buys [${p.towers.join(",")}]: tower rate ${r.toFixed(2)}/s on ${att}, dwell walk ${dp.walk.toFixed(1)} s + break ${dp.brk.toFixed(1)} s; holds ${holds(m, o)} (damage ${o.damage.toFixed(1)} of base ${m.baseHp}, unserved ${o.unserved}, peak ${(o as any).lPeak ?? "-"})`);
}
