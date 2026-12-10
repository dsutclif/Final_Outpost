// S7 fix B, fourth session (outpost-ops#522): the decoy model's outcome on one P2 cell at a few sizes, to compare with the sim's shot split
// (tools/rates-s7-fix-shots.ts --reach). Level 10, traits 31 by default.
//   pnpm exec vite-node tools/rates-s7-fix-reach.ts -- --lv=010 --traits=31 --cls=drone --wave=1 --gap=3 --sizes=1.9,2.5,3.2
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, emptyPlan, levelModel, runWave, waveOf, holds, type DefenceClass } from "../packages/generator/src/windows.js";

const f = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=") as [string, string]));
const lv = f["lv"] ?? "010", traits = Number(f["traits"] ?? 31), cls = (f["cls"] ?? "drone") as DefenceClass | "commander", wi = Number(f["wave"] ?? 1), gap = Number(f["gap"] ?? 3);
const d = (content as any).defaults as Record<string, unknown>; d["combat.traits"] = traits;
const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
const fit = { ...defaultFit(), decoys: f["decoys"] !== "0" };
const p = emptyPlan(m); if (cls === "guard") p.guards = Number(f["guards"] ?? 3);
const only: DefenceClass = cls === "commander" ? "tower" : cls;
const pin = f["pin"] ? Object.keys(m.attackers).filter((t) => t.startsWith("boss")) : [];
console.log(JSON.stringify({ geo: m.geo, droneHp: m.droneHp, droneEveryS: m.droneEveryS, droneMax: m.droneMax, baseHp: m.baseHp, gateHp: m.gateHp, peopleDps: m.peopleDps }));
for (const s of (f["sizes"] ?? "1.9,2.5,3.2").split(",").map(Number)) {
  const w = waveOf(m, wi, s, gap, pin), o = runWave(m, fit, 1, p, w, only);
  const r = (x: number | undefined) => (x === undefined ? x : Number.isFinite(x) ? Math.round(x * 100) / 100 : x);
  console.log(JSON.stringify({ s, counts: w.counts, holds: holds(m, o), breached: o.breached, damage: r(o.damage), structS: r(o.structS), cmdDowns: o.cmdDowns, dronesLost: o.dronesLost, guardsLost: o.guardsLost, guardDowns: o.guardDowns, lastKillS: r(o.lastKillS), spawnS: r(o.spawnS) }));
}
