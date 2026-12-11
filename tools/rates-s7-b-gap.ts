// S7 Part B, P2 (outpost-ops#522): the S4 known-answer cell, measured in the sim. Changes nothing in the game or the tuner.
//   pnpm exec vite-node tools/rates-s7-b-gap.ts -- <wave 1|3> <traits 15|31> [--bots commander,guards_first,drones_first] [--seeds 6] [--level 010] [--out C:/Users/dougl/fo-tune-data/defend-rates/S7/partB]
// The cell (tools/rates-s4-known-answer.ts 010 --guards=3): Level 10, wave 1 (raiders) at gap 3 ticks or wave 3 (warlords pinned) at gap 7 ticks, size axis (counts x s at that gap),
// the exp-guards harness' buildCell (cut to the wave, counts x s with the warlords pinned, only that wave's gap overridden). Traits 15 = the S4 cell (bit 16 off); 31 = the trunk default.
// Per bot and seed: the cliff (largest s won), then H = the second-lowest seed cliff (>= 5 of 6 seeds win) and the median seed cliff (about the 50% crossing the exp-guards "3.36" is).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { MEASURE as RULE1 } from "../packages/generator/src/counterCheck.js";
import { TPS } from "../packages/sim/src/index.js";
import { SIZE_TOP, attackersOf, commit, loadLevel } from "./rates-s7-lib.js";
import { cellLevel, cliffSearch, holdOf, medianOf, playRec, setTraits, type Cliff, type Rec } from "./rates-s7-b-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1]!.startsWith("--")));
const k = Number(pos[0] ?? "1"), traits = Number(pos[1] ?? "15");
const lv = flag("level", "010"), nSeeds = Number(flag("seeds", "6")), OUT = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S7/partB");
const bots = flag("bots", "commander,guards_first,drones_first").split(",");
const need = Math.ceil(RULE1.holdShare * nSeeds - 1e-9);
const GAP_TICKS = k === 1 ? 3 : 7, gapS = GAP_TICKS / TPS;

setTraits(traits);
const m0 = loadLevel(lv);
const sha = commit();
mkdirSync(OUT, { recursive: true });
const base = `${OUT}/gap-L${lv}-w${k}-t${traits}`;
const rowsPath = `${base}.jsonl`;

// size cap: the tuner's spawn bound (120 s of spawning) and the top of its ladder
const spawnS = (s: number): number => attackersOf(cellLevel(m0, k, s, gapS), k) * gapS;
let cap = SIZE_TOP, capBy = `ladder top ${SIZE_TOP}`;
if (spawnS(SIZE_TOP) > RULE1.spawnSecondsMax) {
  let lo = 1, hi = SIZE_TOP;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (spawnS(mid) <= RULE1.spawnSecondsMax) lo = mid; else hi = mid; }
  cap = Math.floor(lo * 1000) / 1000; capBy = `${RULE1.spawnSecondsMax} s spawn bound`;
}

interface Row extends Rec { level: string; wave: number; gapTicks: number; traits: number; bot: string; mult: number; seed: number; attackers: number; counts: Record<string, number>; ms: number; commit: string }
const keyOf = (bot: string, mult: number, seed: number): string => `${bot}|${JSON.stringify((cellLevel(m0, k, mult, gapS)["waves"] as any[])[k].counts)}|${seed}`;
const memo = new Map<string, Row>();
if (existsSync(rowsPath)) for (const l of readFileSync(rowsPath, "utf8").split("\n").filter(Boolean)) { const r = JSON.parse(l) as Row; memo.set(keyOf(r.bot, r.mult, r.seed), r); }
let played = 0;
const t00 = Date.now();
const run = (bot: string, mult: number, seed: number): Row => {
  const key = keyOf(bot, mult, seed), hit = memo.get(key);
  if (hit) return hit;
  const x = cellLevel(m0, k, mult, gapS), t = Date.now();
  const r = playRec(x, bot, seed, k);
  const row: Row = { ...r, level: lv, wave: k, gapTicks: GAP_TICKS, traits, bot, mult, seed, attackers: attackersOf(x, k), counts: (x["waves"] as any[])[k].counts, ms: Date.now() - t, commit: sha };
  appendFileSync(rowsPath, JSON.stringify(row) + "\n");
  memo.set(key, row);
  if (++played % 25 === 0) process.stderr.write(`[gap L${lv} w${k} t${traits}] ${played} runs, ${((Date.now() - t00) / 1000).toFixed(0)} s\n`);
  return row;
};

const cliffs: Record<string, Cliff[]> = {};
for (const b of bots) {
  cliffs[b] = [];
  for (let sd = 1; sd <= nSeeds; sd++) cliffs[b]!.push(cliffSearch((mult) => run(b, mult, sd).won, cap));
  process.stderr.write(`[gap L${lv} w${k} t${traits}] ${b}: cliffs ${cliffs[b]!.map((c) => (c.censored === "lo" ? "<" : c.censored === "hi" ? ">=" : "") + c.cliff.toFixed(3)).join(" ")}\n`);
}
const H: Record<string, number> = {}, med: Record<string, number> = {};
for (const b of bots) { H[b] = holdOf(cliffs[b]!, need); med[b] = medianOf(cliffs[b]!.map((c) => c.cliff)); }
/** Kill mix on the measured wave at a multiplier (mean over the seeds' rows at that multiplier, where memoised). */
const mixAt = (b: string, mult: number): Record<string, number> | null => {
  const rs = Array.from(memo.values()).filter((r) => r.bot === b && Math.abs(r.mult - mult) < 1e-9);
  if (!rs.length) return null;
  const mean = (f: (r: Row) => number): number => rs.reduce((a, r) => a + f(r), 0) / rs.length;
  return { n: rs.length, wins: rs.filter((r) => r.won).length, attackers: mean((r) => r.attackers), commander: mean((r) => r.killsOnMeasure.player), guards: mean((r) => r.killsOnMeasure.resident), towers: mean((r) => r.killsOnMeasure.structure), drones: mean((r) => r.killsOnMeasure.troop),
    other: mean((r) => r.killsOnMeasure.other), guardsAtWave: mean((r) => r.guardsAtMeasure), guardDeaths: mean((r) => r.guardDeaths.length), tLoss: mean((r) => r.tLoss ?? NaN), peakLive: mean((r) => r.peakLive) };
};
const summary = { level: lv, wave: k, gapTicks: GAP_TICKS, traits, cap, capBy, commit: sha, base: (m0["waves"] as any[])[k].counts, bots, cliffs, H, median: med, runs: { played, distinct: memo.size, seconds: (Date.now() - t00) / 1000 },
  mixAtH: Object.fromEntries(bots.map((b) => [b, mixAt(b, 1)])) };
writeFileSync(`${base}.summary.json`, JSON.stringify(summary, null, 1));
console.log(`L${lv} w${k} gap ${GAP_TICKS} ticks traits ${traits}: ` + bots.map((b) => `${b} H ${H[b]!.toFixed(2)} median ${med[b]!.toFixed(2)}`).join("; ") + `; cap ${cap.toFixed(2)} (${capBy}); ${played} runs in ${((Date.now() - t00) / 1000).toFixed(0)} s`);
