// Defend rates S8 part B gate: the calculators' outputs on every non-story level, so a change that should only touch rate waves can be shown
// to leave every existing level alone. Run before and after, diff must be empty.
//   npx vite-node tools/rates-s8b-calc-hashes.ts > before.txt
// Per level file and mode: predictRho (plain and fight model, volume 1 and 2). Per level file (no overlay): windowOf for every wave and class.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { content, applyModeOverlay, type ModeKey } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { DEFEND_FIT, defendInput, predictRho } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { CLASSES, defaultFit, levelModel, windowOf } from "../packages/generator/src/windows.js";

const dirs = ["levels/golden", "levels/packs/s1"];
const modes: ModeKey[] = ["cadet", "pilot", "captain"];
const isWarlord = (h: string) => !!(content.hostiles[h]?.boss || (content.hostiles[h]?.armour ?? 0) > 0);
const H = (x: unknown) => createHash("sha1").update(JSON.stringify(x)).digest("hex").slice(0, 12);
const out: string[] = [];
for (const d of dirs) for (const f of readdirSync(d).filter((x) => x.endsWith(".json")).sort()) {
  const raw = JSON.parse(readFileSync(`${d}/${f}`, "utf8"));
  if (!Array.isArray(raw.waves) || raw.waves.length === 0) continue;
  for (const mode of modes) {
    const m = applyModeOverlay(raw, mode, isWarlord);
    const inp = defendInput(m, content, 1.5);
    const r = [false, true].flatMap((fight) => [1, 2].map((volume) => { try { const x = predictRho(inp, DEFEND_FIT, 0.9, { fight, volume }); return `${fight ? "F" : "P"}${volume}:${x.rho.toFixed(6)}/${H(x)}`; } catch (e) { return `err:${(e as Error).message.slice(0, 40)}`; } }));
    out.push(`${d}/${f} ${mode} ${r.join(" ")}`);
  }
  try {
    const m0 = repin(raw) as any, cp = compile(m0), lv = f.replace(/\.json$/, "");
    const lm = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: lv }), lv);
    const cells: string[] = [];
    for (let wi = 0; wi < raw.waves.length; wi++) for (const cls of CLASSES) { try { cells.push(H(windowOf(lm, defaultFit(), 0.9, wi, cls))); } catch (e) { cells.push(`err:${(e as Error).message.slice(0, 30)}`); } }
    out.push(`${d}/${f} windows ${H(cells)} (${cells.length} cells, ${cells.filter((c) => c.startsWith("err")).length} err)`);
  } catch (e) { out.push(`${d}/${f} windows err:${(e as Error).message.slice(0, 60)}`); }
}
console.log(out.join("\n"));
