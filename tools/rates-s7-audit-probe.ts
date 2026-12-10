// S7 fixed-input audit (outpost-ops#522): read the compiled values the calculator's fixed inputs stand in for, on Levels 10, 15, 21 (traits 31).
//   pnpm exec vite-node tools/rates-s7-audit-probe.ts
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { levelModel } from "../packages/generator/src/windows.js";

for (const lv of ["010", "015", "021"]) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const cp = compile(m0) as any, inp = defendInput(m0, content) as any, pt = pairingTable(cp, { level: `s1-L${lv}` }), m = levelModel(cp, inp, pt, lv) as any;
  const k = 1000, guard = Object.values(cp.roles).find((r: any) => r.behavior === "guard") as any, idle = cp.residents ?? {};
  const hire = (cp.manifest.entities as any[]).filter((e) => e.type === "pad.hire").map((e) => e.id);
  const waves = cp.manifest.waves as any[];
  console.log(JSON.stringify({
    lv, TPS, padsRange: cp.pads.range / k, bigRange: cp.pads.bigRange / k, dwellTicks: cp.pads.dwellTicks, payItemTicks: cp.pads.payItemTicks, playerSpeedUps: (cp.player.speed * TPS) / k,
    guardSpeedUps: guard ? (guard.speed * TPS) / k : null, guardRadius: cp.guards?.radius !== undefined ? cp.guards.radius / k : null, idleSpeedUps: idle.idleSpeed !== undefined ? (idle.idleSpeed * TPS) / k : null,
    spawnGapDefault: cp.defense?.spawnGapTicks ?? cp.defense?.spawnGap ?? null, waveGaps: waves.map((w) => w.gap ?? null), waveSides: waves.map((w) => w.side ?? null),
    laneLenKeys: Object.keys(inp.laneLen), colonists: inp.colonists, gateHitters: inp.gateHitters, droneEvery: inp.drone?.every ?? null, droneMax: inp.drone?.max ?? null,
    ptGuardReach: pt.units.find((u) => u.kind === "guard")?.hits[0]?.range ?? null, ptGuardHp: pt.units.find((u) => u.kind === "guard")?.hp ?? null, capsGuard: m.caps.guard, capsTower: m.caps.tower, towers: m.towers.length,
    hirePads: hire, pickupRange: cp.drops.pickupRange / k, traits: pt.traits,
  }));
}
