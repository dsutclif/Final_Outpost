// S4 helper: list each wave (index, shape, lane, gap, counts) and the tower pad count per lane for the s1 levels (default 010 015 021).
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { levelModel, waveOf } from "../packages/generator/src/windows.js";
(content as any).defaults["combat.traits"] = 15;
for (const lv of (process.argv.slice(2).length ? process.argv.slice(2) : ["010", "015", "021"])) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const cp = compile(m0);
  const m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
  const ws = m.cp.manifest.waves as any[];
  console.log("L" + lv, "caps", JSON.stringify(m.caps), "guardHealS", m.guardHealS, "towers", m.towers.map((t) => `${t.lane}:w${t.waveReq}`).join(" "));
  ws.forEach((w, i) => { const wv = waveOf(m, i); console.log("  wave", i, "shape", w.shape ?? "-", "lane", wv.lane, "gapTicks", wv.gapTicks, JSON.stringify(wv.counts)); });
}
