// S7 fix: print the compiled commander and guard rules of a level (traits 31), for the fixed-input audit.  pnpm exec vite-node tools/rates-s7-fix-info.ts [010]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
const lv = process.argv[2] ?? "010";
const cp = compile(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any) as any;
const { mode, hp, downTicks, downPct, knockTicks, rangedRange, rangedTicks, attackTicks, attackRange, attackDamage } = cp.player;
console.log(JSON.stringify({ lv, traits: cp.defense.traits, player: { mode, hp, downTicks, downPct, knockTicks, rangedRange, rangedTicks, attackTicks, attackRange, attackDamage }, guards: cp.guards, gate: { barrierDamage: cp.defense.barrierDamage, barrierHitTicks: cp.defense.barrierHitTicks } }));
