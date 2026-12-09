// S4 helper (outpost-ops#519): print the pairing rows the calculator reads (guard, commander, drone vs each attacker) for one s1 level.
//   pnpm exec vite-node tools/rates-s4-pairing-dump.ts 010
import { readFileSync } from "node:fs";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
const lv = process.argv[2] ?? "010";
const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
const pt = pairingTable(compile(m0), { level: `s1-L${lv}` });
console.log("traits", pt.traits);
for (const r of pt.rows) if (/guard|commander|drone\.l2/.test(r.unit)) console.log(r.unit.padEnd(12), r.attacker.padEnd(26), "landed", r.landed, "engage", r.engage, "kps", r.killsPerSec, "ttk", r.timeToKillOneSec, "abs", JSON.stringify({ rng: r.absorbed.attackerRange, own: r.absorbed.unitRange, out: r.absorbed.outranged, shots: r.absorbed.shotsPerSec, landed: r.absorbed.shotLanded, dps: r.absorbed.dps, fall: r.absorbed.fall, ttf: r.absorbed.timeToFallSec, ttfShots: r.absorbed.timeToFallShotsOnlySec }));
console.log("guard unit", JSON.stringify(pt.units.find((u) => u.kind === "guard")));
