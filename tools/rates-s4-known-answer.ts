// S4 known-answer check (section 6): predicted largest holdable size per class on Level 10, against the exp-guards rows (REPORT.md section 5).
//   pnpm exec vite-node tools/rates-s4-known-answer.ts [level=010] [eta.tower eta.guard eta.drone]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, emptyPlan, levelModel, nMax, towerOrder, waveOf, type DefenceClass, type LevelModel, type Plan } from "../packages/generator/src/windows.js";

const lv = process.argv[2] ?? "010";
const [et, eg, ed] = process.argv.slice(3).map(Number);
const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
const cp = compile(m0);
const m: LevelModel = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
const fit = defaultFit();
if (et) fit.eta.tower = et; if (eg) fit.eta.guard = eg; if (ed) fit.eta.drone = ed;

/** The plan that is the class at its cap (every tower pad on the wave's lane at tier 3, all guards, the barracks) plus the commander. */
function full(cls: DefenceClass, wave: ReturnType<typeof waveOf>): Plan {
  const p = emptyPlan(m);
  if (cls === "tower") for (const pu of towerOrder(m, fit, wave, 0)) p.towers[pu.pad] = pu.tier;
  if (cls === "guard") p.guards = m.caps.guard;
  if (cls === "drone") p.drones0 = 0;
  return p;
}
const rows: [string, number, number, DefenceClass][] = [["raider wave (index 1) gap 3 ticks", 1, 3, "tower"], ["raider wave (index 1) gap 3 ticks", 1, 3, "guard"], ["raider wave (index 1) gap 3 ticks", 1, 3, "drone"], ["warlord wave (index 3) gap 7 ticks", 3, 7, "guard"], ["warlord wave (index 3) gap 7 ticks", 3, 7, "tower"], ["warlord wave (index 3) gap 7 ticks", 3, 7, "drone"]];
console.log("level", lv, "eta", JSON.stringify(fit.eta), "caps", JSON.stringify(m.caps), "towers", m.towers.map((t) => `${t.lane}:${t.s0}/${t.d}`).join(" "));
for (const [name, idx, gap, cls] of rows) {
  const w = waveOf(m, idx, 1, gap);
  const lines = [1, 0.982].map((sk) => nMax(m, fit, sk, full(cls, w), idx, gap, cls, 256));
  console.log(`${name} | ${cls} only | N_max x counts (skill 1, 0.982): ${lines.map((x) => (x === Infinity ? ">256" : x.toFixed(2))).join(", ")}`);
}
