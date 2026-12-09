// S4 helper (outpost-ops#519): print what the wave-window calculator reads for one s1 level. Pure read, no sim run.
//   pnpm exec vite-node tools/rates-s4-inspect.ts 010
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";

const n = process.argv[2] ?? "010";
const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${n}.json`, "utf8"))) as any;
const cp = compile(m);
const inp = defendInput(m, content);
const short = (s: string) => s.replace(/^hostile\./, "");
console.log("params", JSON.stringify(m.params));
console.log("waves", JSON.stringify(m.waves.map((w: any) => ({ t: w.t, c: Object.fromEntries(Object.entries(w.counts).map(([k, v]) => [short(k), v])), side: w.side, gap: w.gap, shape: w.shape }))));
console.log("inp", JSON.stringify({ start: inp.start, gateHp: inp.gateHp, baseHp: inp.baseHp, gateHit: inp.gateHit, baseHit: inp.baseHit, gateHitters: inp.gateHitters, colonists: inp.colonists, laneLen: inp.laneLen, towerRange: inp.towerRange, towerGeo: inp.towerGeo, drone: inp.drone, guard: inp.guard, traits: inp.traits, maxLive: inp.maxLive, overlapMin: inp.overlapMin, quiet: inp.quiet }));
console.log("buys", JSON.stringify(inp.buys.map((b) => [b.id, b.cost, b.tier, b.wave])));
console.log("hostiles", JSON.stringify(Object.entries(cp.hostiles).map(([k, h]: [string, any]) => [short(k), h.hp, h.speed, h.shotRange, h.shotDamage, h.shotTicks, h.damage])));
console.log("guards", JSON.stringify(cp.guards), "player", JSON.stringify({ hp: cp.player.hp, ad: cp.player.attackDamage, at: cp.player.attackTicks, rr: cp.player.rangedRange, rt: cp.player.rangedTicks }));
console.log("defense", JSON.stringify({ barrierDamage: cp.defense.barrierDamage, barrierHitTicks: cp.defense.barrierHitTicks, gateHitters: cp.defense.gateHitters, traits: cp.defense.traits, baseHitTicks: (cp.defense as any).baseHitTicks }));
console.log("people", JSON.stringify((m.people ?? []).map((p: any) => p.role)));
