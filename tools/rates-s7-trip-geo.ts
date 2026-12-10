// S7 audit row 21: level geometry the pickup trip could be derived from (core, gates, guard pad, tower pads), per level. Testing only.
//   pnpm exec vite-node tools/rates-s7-trip-geo.ts
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { levelModel } from "../packages/generator/src/windows.js";
for (const lv of ["010", "015", "021"]) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
  const site = (id: string | null): unknown => (id ? (cp.entityById[id] as any)?.site : null);
  console.log(`L${lv}: core ${JSON.stringify(m.core)} | guardPad ${m.guardPadId} @ ${JSON.stringify(site(m.guardPadId))} | dronePad ${m.dronePadId} @ ${JSON.stringify(site(m.dronePadId))} | geo.gateCore ${JSON.stringify(m.geo.gateCore)} barracksCore ${m.geo.barracksCore}`);
  for (const [k, p] of Object.entries(m.paths)) console.log(`   lane ${k}: gate ${JSON.stringify(p.gate)} u ${JSON.stringify(p.u)} len ${p.len}`);
  console.log(`   towers: ${m.towers.map((t) => `${t.ids[0]}@${JSON.stringify(t.at)} lane ${t.lane} s0 ${t.s0} d ${t.d}`).join(" | ")}`);
  console.log(`   waves: ${JSON.stringify((m0.waves as any[]).map((w) => ({ t: w.t, lane: w.lane ?? w.side, n: Object.values(w.counts).reduce((a: number, b: any) => a + b, 0) })))}`);
}
