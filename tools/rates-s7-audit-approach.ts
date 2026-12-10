// S7 fixed-input audit (outpost-ops#522): the approach time to the first tower coverage, gate-side chord end (lo, the current rule) vs the spawn-side end (len - hi).
//   pnpm exec vite-node tools/rates-s7-audit-approach.ts
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { levelModel, towerOn, waveOf } from "../packages/generator/src/windows.js";

for (const lv of ["010", "015", "021"]) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any, cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), lv);
  const r = (m.inp.towerRange ?? [])[2] ?? 0;
  (cp.manifest.waves as unknown[]).forEach((_, wi) => {
    const w = waveOf(m, wi), len = m.inp.laneLen[w.lane] ?? 600, P = (m as any).paths?.[w.lane];
    const g = m.towers.map((tp) => ({ tag: tp.lane, ...towerOn(m, tp, w.lane, r) }));
    const ch = g.filter((x) => x.hi > x.lo), lo = Math.min(len, ...ch.map((x) => Math.max(0, x.lo))), hi = Math.max(0, ...ch.map((x) => Math.min(len, x.hi)));
    console.log(`L${lv} w${wi} lane ${w.lane} laneLen ${len.toFixed(0)} pathLen ${P?.len?.toFixed(0) ?? "-"} | t3 towers reaching ${g.filter((x) => x.reach).length}/${g.length} (tag on lane ${g.filter((x) => x.tag === w.lane).length}) | chords lo ${lo.toFixed(0)} hi ${hi.toFixed(0)} | gate-end rule ${lo.toFixed(0)} u, spawn-end rule ${(len - hi).toFixed(0)} u`);
  });
}
