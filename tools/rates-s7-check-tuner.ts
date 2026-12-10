// S7: a second consistency check against the real tuner. tuneDefend (rule 1, as tools/build-levels.ts calls it) runs on the shipped level file until its wave-k ladder has
// logged `--n` runs (its own play1 writes each run to the `log` callback: bot, attackers on the wave, seed, won, peak live); the run then stops. Each record is matched to this
// slice's run of the same bot, attacker count and seed, on (a) the shipped file as is and (b) the file with wave 0 at the size tuneDefend gave it (tuneDefend also sizes
// wave 0, outside rule 1, before the wave-1 ladder, so on a shipped level the history is not the file's). The first is what Part A measures; the second isolates play1.
//   pnpm exec vite-node tools/rates-s7-check-tuner.ts -- [level 010] [wave 1] [--n 190] [--out C:/Users/dougl/fo-tune-data/defend-rates/S7]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { tuneDefend, RULE1 } from "../packages/generator/src/defendTune.js";
import { attackersOf, play1, sizedLevel, waveSetup, loadLevel } from "./rates-s7-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1]!.startsWith("--")));
const [lv = "010", kS = "1"] = pos, k = Number(kS), N = Number(flag("n", "190")), OUT = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S7");
const STOP = new Error("enough");
const recs: any[] = [];
const wave0: Record<string, number>[] = [];
const t0 = Date.now();
const file = JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"));
try {
  tuneDefend(file, content, { rule1: true, modes: true, onWave: (w) => { if (w.k === 0) wave0.push({ ...w.counts }); },
    log: (x: any) => { if (x.phase === `r1-ladder-w${k}`) { recs.push(x); if (recs.length >= N) throw STOP; } } });
} catch (e) { if (e !== STOP) throw e; }
const sizes = [...RULE1.ladder, ...RULE1.ladderExtend];
function compare(label: string, w0?: Record<string, number>): string[] {
  const m = loadLevel(lv);
  if (w0) (m["waves"] as any[])[0].counts = w0;
  const ws = waveSetup(m, k);
  const byAttackers = new Map<number, number>(sizes.map((s) => [attackersOf(sizedLevel(ws, "size", s), k), s] as [number, number]).reverse());
  let equal = 0, bad = 0, nomatch = 0;
  const lines: string[] = [], badBots = new Set<string>();
  for (const r of recs) {
    const s = byAttackers.get(r.mult);
    if (s === undefined) { nomatch++; continue; }
    const mine = play1(sizedLevel(ws, "size", s), r.bot, r.seed);
    if (mine.won === r.won && mine.peakLive === r.peakLive) equal++; else { bad++; badBots.add(r.bot); if (lines.length < 6) lines.push(`  DIFFERENT ${r.bot} size ${s} seed ${r.seed}: tuner won ${r.won} peakLive ${r.peakLive}; this slice ${mine.won} / ${mine.peakLive}`); }
  }
  return [`- ${label}: equal (won and peak live) **${equal}**, different **${bad}**${bad ? ` (${[...badBots].join(", ")})` : ""}, no ladder size has that many attackers **${nomatch}**`, ...lines];
}
const md = [`# S7 check against the real tuner: Level ${Number(lv)} wave ${k}`, "",
  `tuneDefend (rule 1) ran on the shipped level until ${recs.length} wave-${k} ladder runs were logged (${((Date.now() - t0) / 1000).toFixed(0)} s). Bots in the log: ${[...new Set(recs.map((r) => r.bot))].join(", ")}; attackers on the wave: ${[...new Set(recs.map((r) => r.mult))].join(", ")}.`,
  `Wave 0 in the shipped file: ${JSON.stringify(file.waves[0].counts)}; wave 0 as tuneDefend sized it before the wave-${k} ladder: ${JSON.stringify(wave0[0])}.`, "",
  ...compare("history = the shipped file (what Part A measures)"), ...(wave0[0] ? compare("history = wave 0 at the size tuneDefend gave it", wave0[0]) : [])].join("\n");
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/consistency-tuner-L${lv}-w${k}.md`, md + "\n");
console.log(md);
