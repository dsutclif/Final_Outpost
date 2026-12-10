// S7 fix (outpost-ops#522): print the calculator's level inputs that the fire-share (decoy) model reads, one line per level, from the compiled level.
//   pnpm exec vite-node tools/rates-s7-fix-probe.ts -- 010 015 021 [--traits=31]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { levelModel, dwell, emptyPlan, waveOf } from "../packages/generator/src/windows.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const traits = Number(args.find((a) => a.startsWith("--traits="))?.slice(9) ?? 31);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
for (const lv of args.filter((a) => !a.startsWith("--"))) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const d = (content as any).defaults as Record<string, unknown>; d["combat.traits"] = traits;
  const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
  const att = Object.fromEntries(Object.entries(m.attackers).map(([k, a]) => [k, { hp: a.hp, speed: r3(a.speed), dps: r3(a.dps), shotRange: (cp.hostiles as any)[a.id].shotRange / 1000, peopleDps: r3(m.peopleDps[k] ?? 0), guardDps: r3(m.guardDps[k] ?? 0) }]));
  const w1 = waveOf(m, 1);
  console.log(JSON.stringify({ lv, traits, baseHp: m.baseHp, gateHp: m.gateHp, gateHitters: m.gateHitters, cmdHp: m.cmdHp, cmdDownS: m.cmdDownS, cmdFightsDown: m.cmdFightsDown, cmdReach: m.commanderReach, guardReach: m.guardReach, guardFallHp: m.guardFallHp, guardHealS: m.guardHealS, droneHp: m.droneHp, droneEveryS: m.droneEveryS, droneMax: m.droneMax, laneLen: m.inp.laneLen, w1: { counts: w1.counts, gap: w1.gapTicks, lane: w1.lane, shape: w1.shape }, dwellCmd: Object.fromEntries(w1.counts.map(([t]) => [t, r3(dwell(m, emptyPlan(m), w1, t, "tower"))])), att }));
}
