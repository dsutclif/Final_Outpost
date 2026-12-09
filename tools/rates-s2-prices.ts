// S2 audit (outpost-ops#517): defence prices on the shared count, via the sim's own padCost. Read-only.
import { readFileSync } from "node:fs";
import { compile } from "../packages/sim/src/compile.js";
import { padCost, isDefence, isAutomation } from "../packages/sim/src/systems/economy.js";
import { repin } from "../packages/rater/src/index.js";

const NS = [0, 1, 3, 5, 10, 20];
for (const L of [10, 15, 21]) {
  const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8")));
  const cp: any = compile(m);
  console.log(`\nLevel ${L}: defenceGrowthPm ${cp.pads.defenceGrowthPm}, automationGrowthPm ${cp.pads.automationGrowthPm}`);
  const seen = new Set<string>();
  for (const e of Object.values(cp.entityById) as any[]) {
    if (e.type !== "pad.hire" && e.type !== "pad.build") continue;
    const key = e.type === "pad.hire" ? e.role.role : e.build;
    if (seen.has(key)) continue; seen.add(key);
    const def = isDefence(cp, e), auto = isAutomation(cp, e);
    const row = NS.map((n) => padCost({ defenceBought: n, automation: n } as any, cp, e)["res.salvage"] ?? "-");
    console.log(`  ${key.padEnd(28)} def=${def ? 1 : 0} auto=${auto ? 1 : 0} n=${NS.join("/")}: ${row.join(" / ")}`);
  }
  // Q1: scrap for k replacement guards after a build of B defence purchases (guard base cost from the hire pad).
  const g = (Object.values(cp.entityById) as any[]).find((e) => e.type === "pad.hire" && isDefence(cp, e));
  if (!g) continue;
  for (const B of [10, 20]) {
    const cost = (n: number) => padCost({ defenceBought: n } as any, cp, g)["res.salvage"]!;
    const towerBase = (Object.values(cp.entityById) as any[]).find((e) => e.build === "struct.ranged_defense");
    const tcost = (n: number) => towerBase ? padCost({ defenceBought: n } as any, cp, towerBase)["res.salvage"]! : 0;
    for (const k of [1, 3, 5]) {
      let a = 0; for (let i = 0; i < k; i++) a += cost(B + i);           // (a) every refill advances the count
      const b = k * cost(B);                                              // (b) refills do not advance: price stays at count B
      console.log(`  Q1 after ${B} buys, ${k} refills: (a) ${a}  (b) ${b}  next tower after: (a) ${tcost(B + k)} (b) ${tcost(B)}`);
    }
  }
}
