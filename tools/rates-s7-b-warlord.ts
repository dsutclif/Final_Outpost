// S7 Part B, P4 warlord line (outpost-ops#522): warlord waves at BASE size only (Level 10 wave 3, Level 15 wave 4, Level 21 wave 3), only-guards / only-towers / only-drones bots,
// seeds 1..6, wins out of 6. No hold search. Changes nothing in the game or the tuner.
//   pnpm exec vite-node tools/rates-s7-b-warlord.ts -- [--levels 010:3,015:4,021:3] [--bots guards_first,turrets_first,drones_first] [--seeds 6] [--out C:/Users/dougl/fo-tune-data/defend-rates/S7/partB]
// Set-up = the tuner's: the level as tuneDefend loads it (loadLevel) plus defendLevelRules (rule 1: colonists for the warlord's guards), cut to the warlord wave (survive it), counts as the file has them (s = 1).
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";
import { attackersOf, commit, loadLevel, type Json } from "./rates-s7-lib.js";
import { cellLevel, playRec, type Rec } from "./rates-s7-b-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const OUT = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S7/partB");
const levels = flag("levels", "010:3,015:4,021:3").split(",").map((s) => s.split(":") as [string, string]);
const bots = flag("bots", "guards_first,turrets_first,drones_first").split(",");
const nSeeds = Number(flag("seeds", "6"));
const sha = commit();
mkdirSync(OUT, { recursive: true });
const rowsPath = `${OUT}/warlord-base.jsonl`;
writeFileSync(rowsPath, "");
const out: string[] = [];
for (const [lv, kS] of levels) {
  const k = Number(kS);
  const m: Json = loadLevel(lv);
  const did = defendLevelRules(m);
  const w = (m["waves"] as Json[])[k]!;
  const counts = w["counts"] as Record<string, number>;
  if (!((counts["hostile.boss_armoured"] ?? 0) > 0)) throw new Error(`Level ${lv} wave ${k} is not a warlord wave`);
  const x = cellLevel(m, k, 1);
  out.push(`Level ${Number(lv)} wave ${k}: ${attackersOf(x, k)} attackers ${JSON.stringify(counts)}, gap ${w["gap"]} s; level rules: ${did.length ? did.join("; ") : "none changed"}; traits ${(content as any).defaults["combat.traits"]}`);
  for (const b of bots) {
    const recs: Rec[] = [];
    for (let sd = 1; sd <= nSeeds; sd++) {
      const t = Date.now(), r = playRec(x, b, sd, k);
      recs.push(r);
      appendFileSync(rowsPath, JSON.stringify({ level: lv, wave: k, bot: b, seed: sd, ...r, attackers: attackersOf(x, k), ms: Date.now() - t, commit: sha }) + "\n");
    }
    const wins = recs.filter((r) => r.won).length, deaths = recs.filter((r) => !r.won).map((r) => r.death);
    out.push(`  ${b}: wins ${wins}/${nSeeds}; lost on wave ${deaths.length ? [...new Set(deaths)].sort().join("/") : "-"}; guards standing at the warlord wave ${recs.map((r) => r.guardsAtMeasure).join(",")}; killed share on the death wave ${recs.filter((r) => r.killedShare !== null).map((r) => Math.round(r.killedShare! * 100)).join(",")}%; seconds to loss ${recs.filter((r) => r.tLoss !== null).map((r) => Math.round(r.tLoss!)).join(",")}`);
    console.log(out[out.length - 1]);
  }
}
writeFileSync(`${OUT}/warlord-base.txt`, out.join("\n") + "\n");
console.log(out.join("\n"));
