// S7 consistency check (outpost-ops#522): floorFirst's own ladder runs against this slice's runs, same bot, size and seed.
//   pnpm exec vite-node tools/rates-s7-check.ts -- [level 010] [wave 1] [--out C:/Users/dougl/fo-tune-data/defend-rates/S7]
// floorFirst (packages/generator/src/defendTune.ts) is called as the tuner calls it (the level as tuneDefend loads it, `pin` for warlords) with a play function
// that is this slice's copy of the tuner's play1. Every call it makes in its ladder phase (`r1-ladder-w<k>`) is recorded: the manifest it built (`sized(s)`),
// the bot, the seed and the result. Each is then rebuilt from the size by this slice's own builder (sizedLevel), played again, and compared:
// the manifest must be identical (JSON), and won / peakLive / ticks must be equal. The first call of the floor phase stops the run (the ladder is the part under test).
import { writeFileSync, mkdirSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { RULE1, floorFirst } from "../packages/generator/src/defendTune.js";
import { loadLevel, play1, sizedLevel, waveSetup, type RunInfo } from "./rates-s7-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1]!.startsWith("--")));
const [lv = "010", kS = "1"] = pos, k = Number(kS), OUT = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S7");
const m0 = loadLevel(lv), ws = waveSetup(m0, k);
const STOP = new Error("stop after the ladder");
interface Call { x: string; bot: string; seed: number; res: RunInfo }
const calls: Call[] = [];
const logs: string[] = [];
const t0 = Date.now();
try {
  floorFirst(m0, k, content, (x, bot, seed, phase, counterTarget) => {
    if (!phase.startsWith("r1-ladder")) throw STOP;
    const res = play1(x, bot, seed, counterTarget);
    calls.push({ x: JSON.stringify(x), bot, seed, res });
    return res;
  }, { ...(ws.pin !== undefined ? { pin: ws.pin } : {}), log: (s) => logs.push(s) });
} catch (e) { if (e !== STOP) throw e; }
const ladderLine = logs.find((l) => l.includes("ladder:")) ?? "(floorFirst stopped before its ladder line)";
const sizes = [...RULE1.ladder, ...RULE1.ladderExtend];
const bySize = new Map(sizes.map((s) => [JSON.stringify(sizedLevel(ws, "size", s)), s]));
let equal = 0, bad = 0, unknown = 0;
const seen = new Set<string>(), bots = new Set<string>(), usedSizes = new Set<number>();
const lines: string[] = [];
for (const c of calls) {
  const s = bySize.get(c.x);
  if (s === undefined) { unknown++; lines.push(`NO SIZE MATCH: ${c.bot} seed ${c.seed}`); continue; }
  const again = play1(sizedLevel(ws, "size", s), c.bot, c.seed);
  const ok = again.won === c.res.won && again.peakLive === c.res.peakLive && again.ticks === c.res.ticks;
  if (ok) equal++; else { bad++; lines.push(`DIFFERENT: ${c.bot} size ${s} seed ${c.seed}: floorFirst ${c.res.won}/${c.res.peakLive}/${c.res.ticks} vs this slice ${again.won}/${again.peakLive}/${again.ticks}`); }
  seen.add(`${c.bot}@${s}#${c.seed}`); bots.add(c.bot); usedSizes.add(s);
}
const verdict = bad === 0 && unknown === 0 && equal >= 10 && bots.size >= 2 && usedSizes.size >= 3;
const md = [`# S7 consistency check: Level ${Number(lv)} wave ${k} against floorFirst`, "",
  `Run ${new Date().toISOString()}, ${((Date.now() - t0) / 1000).toFixed(0)} s. floorFirst was called as the tuner calls it; its ladder phase made ${calls.length} runs (${seen.size} distinct bot / size / seed).`,
  `Compared: the manifest floorFirst built for each run (its \`sized(s)\`) is identical to this slice's builder at the same size; the run played again here gives the same won / peak live / ticks.`, "",
  `- runs compared equal: **${equal}**, different: **${bad}**, manifests with no matching size: **${unknown}**`,
  `- bots: ${[...bots].join(", ")}; ladder sizes seen: ${[...usedSizes].sort((a, b) => a - b).join(", ")}`,
  `- floorFirst's own ladder line: \`${ladderLine}\``, `- result: **${verdict ? "PASS" : "FAIL"}** (needs >= 10 runs, 2 bots, 3 sizes, none different)`, "", ...lines].join("\n");
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/consistency-L${lv}-w${k}.md`, md + "\n");
console.log(md);
process.exit(verdict ? 0 : 1);
