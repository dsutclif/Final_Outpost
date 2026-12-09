// S2 audit part 2 item 4 (outpost-ops#517): Q1 replacement pricing, option (c) "a refill costs what the dead guard cost", next to (a) and (b), via the sim's own padCost. Read-only.
//   npx vite-node tools/rates-s2-optc.ts
// Assumptions (stated, not measured): which guards die. "early" = the k dead guards were the first k guards bought (defenceBought 0..k-1, the real chain hires at 0..4);
// "late" = they were the last k defence buys before the build reached B (counts B-k..B-1). Anything in between lies between the two.
// (c) is shown two ways because the plan text does not say whether a refill advances the count: (c-keep) the refill charges the dead guard's old price and the count still goes up
// (next tower as in (a)); (c-flat) it charges the old price and the count does not go up (next tower as in (b)).
import { readFileSync } from "node:fs";
import { compile } from "../packages/sim/src/compile.js";
import { padCost, isDefence } from "../packages/sim/src/systems/economy.js";
import { repin } from "../packages/rater/src/index.js";

for (const L of [10, 15, 21]) {
  const cp: any = compile(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"))));
  const g = (Object.values(cp.entityById) as any[]).find((e) => e.type === "pad.hire" && isDefence(cp, e));
  const tower = (Object.values(cp.entityById) as any[]).find((e) => e.build === "struct.ranged_defense");
  const cost = (n: number): number => padCost({ defenceBought: n } as any, cp, g)["res.salvage"]!;
  const tcost = (n: number): number => (tower ? padCost({ defenceBought: n } as any, cp, tower)["res.salvage"]! : 0);
  console.log(`\nLevel ${L}: guard price by defenceBought n = 0..5: ${[0, 1, 2, 3, 4, 5].map(cost).join(",")}; n = 9..24: ${[9, 10, 11, 12, 13, 14, 15, 19, 20, 21, 22, 23, 24].map((n) => `${n}:${cost(n)}`).join(" ")}`);
  console.log("B | k | (a) refills advance the count | (b) refills do not advance, price stays at B | (c) early: dead guards bought at counts 0..k-1 | (c) late: bought at B-k..B-1 | next tower (a)=(c-keep) | next tower (b)=(c-flat)");
  for (const B of [10, 20]) for (const k of [3, 5]) {
    let a = 0, cEarly = 0, cLate = 0;
    for (let i = 0; i < k; i++) { a += cost(B + i); cEarly += cost(i); cLate += cost(B - k + i); }
    console.log(`${B} | ${k} | ${a} | ${k * cost(B)} | ${cEarly} | ${cLate} | ${tcost(B + k)} | ${tcost(B)}`);
  }
}
