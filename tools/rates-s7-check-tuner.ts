// S7: a second consistency check against the real tuner. tuneDefend (rule 1, as tools/build-levels.ts calls it) runs on the shipped level file until its wave-1 ladder has
// logged `--n` runs (its own play1 writes each run to the `log` callback: bot, attackers on the wave, seed, won); the run then stops. Each record is matched to this slice's
// run of the same bot, attacker count and seed. Equal results mean this slice's play1 copy and the tuner's play1 agree on a level the tuner has carried through wave 0.
//   pnpm exec vite-node tools/rates-s7-check-tuner.ts -- [level 010] [wave 1] [--n 60] [--out C:/Users/dougl/fo-tune-data/defend-rates/S7]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { tuneDefend, RULE1 } from "../packages/generator/src/defendTune.js";
import { attackersOf, play1, sizedLevel, waveSetup, loadLevel } from "./rates-s7-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1]!.startsWith("--")));
const [lv = "010", kS = "1"] = pos, k = Number(kS), N = Number(flag("n", "60")), OUT = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S7");
const STOP = new Error("enough");
const recs: any[] = [];
const t0 = Date.now();
const file = JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"));
try {
  tuneDefend(file, content, { rule1: true, modes: true, log: (x: any) => { if (x.phase === `r1-ladder-w${k}`) { recs.push(x); if (recs.length >= N) throw STOP; } } });
} catch (e) { if (e !== STOP) throw e; }
const ws = waveSetup(loadLevel(lv), k);
const sizes = [...RULE1.ladder, ...RULE1.ladderExtend];
const byAttackers = new Map<number, number>(sizes.map((s) => [attackersOf(sizedLevel(ws, "size", s), k), s] as [number, number]).reverse());
let equal = 0, bad = 0, nomatch = 0;
const lines: string[] = [];
for (const r of recs) {
  const s = byAttackers.get(r.mult);
  if (s === undefined) { nomatch++; lines.push(`no ladder size has ${r.mult} attackers (${r.bot} seed ${r.seed})`); continue; }
  const mine = play1(sizedLevel(ws, "size", s), r.bot, r.seed);
  if (mine.won === r.won && mine.peakLive === r.peakLive) equal++; else { bad++; lines.push(`DIFFERENT ${r.bot} size ${s} seed ${r.seed}: tuner won ${r.won} peakLive ${r.peakLive}; this slice ${mine.won} / ${mine.peakLive}`); }
}
const md = [`# S7 check against the real tuner: Level ${Number(lv)} wave ${k}`, "", `tuneDefend (rule 1) ran on the shipped level until ${recs.length} wave-${k} ladder runs were logged (${((Date.now() - t0) / 1000).toFixed(0)} s). Each was replayed with this slice's play (same bot, size, seed).`,
  `- equal (won and peak live): **${equal}**, different: **${bad}**, no size matched: **${nomatch}**; bots ${[...new Set(recs.map((r) => r.bot))].join(", ")}; sizes (attackers) ${[...new Set(recs.map((r) => r.mult))].join(", ")}`, ...lines].join("\n");
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/consistency-tuner-L${lv}-w${k}.md`, md + "\n");
console.log(md);
