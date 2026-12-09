// S4 step 1: is the raider 1.35 set by something both guards and drones share (commander, tail types, `holds`)? Commander-only plan, per-type kill rates, wave counts.
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, emptyPlan, levelModel, nMax, rate, runWave, waveOf, type DefenceClass } from "../packages/generator/src/windows.js";
const lv = "010";
const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
(content as any).defaults["combat.traits"] = 15;
const cp = compile(m0);
const m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
const fit = defaultFit();
const w = waveOf(m, 1, 1, 3);
console.log("wave 1 counts", JSON.stringify(w.counts), "gap", w.gapTicks, "baseHp", m.baseHp, "gateHp", m.gateHp);
for (const [t] of w.counts) console.log(t, "att", JSON.stringify(m.attackers[t]), "rate/s: commander-only", rate(m, fit, 1, emptyPlan(m), t, 0).toFixed(3), "guard3", rate(m, fit, 1, { ...emptyPlan(m), guards: 3 }, t, 0, "guard").toFixed(3), "drone40", rate(m, fit, 1, { ...emptyPlan(m), drones0: 40 }, t, 100, "drone").toFixed(3), "tower", rate(m, fit, 1, { ...emptyPlan(m), towers: m.towers.map(() => 3) }, t, 0, "tower").toFixed(3));
const show = (label: string, p: any, only?: DefenceClass) => {
  const nm = nMax(m, fit, 1, p, 1, 3, only, 256, []);
  console.log(label, "N_max", nm === Infinity ? ">256" : nm.toFixed(2));
  for (const s of [1, 1.2, 1.35, 1.4, 1.5, 2]) { const o = runWave(m, fit, 1, p, waveOf(m, 1, s, 3), only); console.log("   scale", s, "dmg", o.damage === Infinity ? "inf" : o.damage.toFixed(1), "unserved", o.unserved, "breached", o.breached, "peakLive", o.peakLive, "lastKill", o.lastKillS.toFixed(1), "spawn", o.spawnS.toFixed(1)); }
};
show("commander only (no class, only=undefined)", emptyPlan(m));
show("guard 3 only", { ...emptyPlan(m), guards: 3 }, "guard");
show("drone only (0 docked)", emptyPlan(m), "drone");
show("drone only (40 docked)", { ...emptyPlan(m), drones0: 40 }, "drone");
// raider count sweep (creature 3 and swarmling 2 scaled with the same rule as waveOf): where does each plan first fail `holds`, and how big is the damage step?
console.log("--- raider count sweep (all else at scale 1.35 rounding: creature 4, swarmling 3)");
for (const [label, p, only] of [["commander only", emptyPlan(m), undefined], ["guard 3", { ...emptyPlan(m), guards: 3 }, "guard"], ["guard 5", { ...emptyPlan(m), guards: 5 }, "guard"], ["drone 40", { ...emptyPlan(m), drones0: 40 }, "drone"]] as const) {
  const cells: string[] = [];
  for (const n of [10, 12, 13, 14, 15, 17, 20, 25, 34]) { const wv = { ...waveOf(m, 1, 1, 3), counts: [["raider_humanoid", n], ["creature", 4], ["swarmling", 3]] as [string, number][] }; const o = runWave(m, fit, 1, p as any, wv, only as any); cells.push(`${n}:${o.damage === Infinity ? "inf" : o.damage.toFixed(1)}${o.damage < m.baseHp && o.unserved === 0 ? "H" : "x"}`); }
  console.log(label.padEnd(16), cells.join("  "));
}
console.log("guard attrition off (exposure 0): guard 3:");
{ const f2 = { ...fit, exposure: 0 }; const cells: string[] = []; for (const n of [10, 12, 14, 17, 20, 25, 34]) { const wv = { ...waveOf(m, 1, 1, 3), counts: [["raider_humanoid", n], ["creature", 4], ["swarmling", 3]] as [string, number][] }; const o = runWave(m, f2, 1, { ...emptyPlan(m), guards: 3 }, wv, "guard"); cells.push(`${n}:${o.damage.toFixed(1)}${o.damage < m.baseHp ? "H" : "x"}`); } console.log(cells.join("  ")); }
console.log("dwell raider: commander/drone", JSON.stringify(["guard", "drone"].map((c) => (m.attackers["raider_humanoid"]!.speed))), "gateHp/hitters", m.gateHp, m.gateHitters, "lane", JSON.stringify(m.inp.laneLen), "guardReach", m.guardReach, "guardHealS", m.guardHealS, "guardFallHp", m.guardFallHp, "guardDps raider", m.guardDps["raider_humanoid"]);
