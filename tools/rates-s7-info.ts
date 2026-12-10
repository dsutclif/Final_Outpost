// S7 (outpost-ops#522): the waves of Levels 10, 15, 21 as the tuner's rule-1 ladder loads them, with shape, counts, gap, scored flag, pile stock vs the tuner's gate.
//   pnpm exec vite-node tools/rates-s7-info.ts
import { content } from "../packages/content/src/index.js";
import { setPileStock, unscoredCounterWave } from "../packages/generator/src/defendTune.js";
import { loadLevel, waveFacts } from "./rates-s7-lib.js";

for (const lv of ["010", "015", "021"]) {
  const m = loadLevel(lv);
  const piles = (m["entities"] as any[]).filter((e) => e.type === "node.salvage_pile");
  const stockNow = piles.map((p) => p.stock);
  const gate = setPileStock(JSON.parse(JSON.stringify(m)), content);
  console.log(`\nLevel ${Number(lv)}: id ${m["id"]}, piles ${piles.length} with stock ${JSON.stringify(stockNow)}; the tuner's pile-stock gate would set ${gate.stock} (ok ${gate.ok}); params ${JSON.stringify(m["params"])}`);
  for (const w of waveFacts(m)) console.log(`  wave ${w.k}: ${w.shape}, t ${w.t}, gap ${w.gapS} s = ${w.gapTicks} ticks, ${w.n} attackers ${JSON.stringify(w.counts)}, counter wave ${w.hard ? "yes" : "no"}, first counter wave ${w.first ? "yes" : "no"}, unscored: ${unscoredCounterWave(m, w.k, content) ?? "no"}`);
}
