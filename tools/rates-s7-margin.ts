// S7 Part A (outpost-ops#522): the counter margin, measured on one hard-counter wave and one axis. Changes nothing in the game or the tuner.
//   pnpm exec vite-node tools/rates-s7-margin.ts -- <level 010|015|021> <wave k> <size|rate> [--seeds 6] [--out C:/Users/dougl/fo-tune-data/defend-rates/S7]
// Per bot (the counter's only-X bot, without_<counter>, the two other only-X bots, commander) and per seed 1..6: the cliff = the largest multiplier won, found by
// doubling or halving from 1 to the first flip, then geometric bisection to a bracket <= 1.03. H = rule 1's hold = the second-lowest seed cliff. Then, for
// M in 1.15 / 1.20 / 1.25, direct runs at S_M = M x H_wrong (every wrong bot and the counter, seeds 1..6). Every run is a row in <out>/parts/margin-L<nnn>-w<k>-<axis>.jsonl
// (resumable: a run already in the file is not played again) and the numbers go to <out>/parts/margin-L<nnn>-w<k>-<axis>.summary.json.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { MEASURE as RULE1 } from "../packages/generator/src/counterCheck.js";
import { FLOOR, SIZE_TOP, attackersOf, commit, gapTicksOf, loadLevel, play1, sizedLevel, spawnSecondsOf, waveFacts, waveSetup, type Axis, type RunInfo } from "./rates-s7-lib.js";
import { TPS } from "../packages/sim/src/index.js";

export const MARGINS = [1.15, 1.2, 1.25] as const;
const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1]!.startsWith("--")));
const [lv = "010", kS = "1", axisS = "size"] = pos;
const k = Number(kS), axis = axisS as Axis, nSeeds = Number(flag("seeds", String(RULE1.ladderSeeds)));
const OUT = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S7");
const need = Math.ceil(RULE1.holdShare * nSeeds - 1e-9); // 5 of 6

const m0 = loadLevel(lv);
const ws = waveSetup(m0, k);
const fact = waveFacts(m0)[k]!;
const sha = commit();
mkdirSync(`${OUT}/parts`, { recursive: true });
const base = `${OUT}/parts/margin-L${lv}-w${k}-${axis}`;
const rowsPath = `${base}.jsonl`, summaryPath = `${base}.summary.json`;

// ---- the axis cap: size = the spawn bound (120 s) and the top of the tuner's ladder; rate = the gap floor (one tick) ----
const spawnOk = (s: number): boolean => spawnSecondsOf(sizedLevel(ws, "size", s), k) <= RULE1.spawnSecondsMax;
let cap: number, capBy: string;
if (axis === "size") {
  if (spawnOk(SIZE_TOP)) { cap = SIZE_TOP; capBy = `ladder top ${SIZE_TOP}`; } else {
    let lo = 1, hi = SIZE_TOP; // the largest s with spawn seconds <= 120 (counts are monotone in s)
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (spawnOk(mid)) lo = mid; else hi = mid; }
    cap = Math.floor(lo * 1000) / 1000; capBy = `${RULE1.spawnSecondsMax} s spawn bound`;
  }
} else { cap = ws.gapTicks; capBy = `gap floor (${ws.gapTicks} ticks -> 1 tick)`; }

// ---- runs, memoised by what the sim sees (the realised counts and gap ticks), logged as rows ----
interface Row { level: string; wave: number; axis: Axis; bot: string; mult: number; seed: number; won: boolean; death: number; killedShare: number | null; tLoss: number | null; peakLive: number; ms: number; commit: string;
  capS: number; gapTicks: number; attackers: number; spawnsPerS: number; spawnSeconds: number; goalUnmet: boolean; attackersOnDeathWave: number | null; ticks: number; phase: string }
const realKey = (bot: string, mult: number, seed: number): string => { const x = sizedLevel(ws, axis, mult); return `${bot}|${JSON.stringify((x["waves"] as any[])[k].counts)}|${gapTicksOf(x, k, ws.gap)}|${seed}`; };
const memo = new Map<string, Row>();
const points = new Map<string, Row[]>(); // per bot|seed, every distinct run
const note = (r: Row): void => { memo.set(realKey(r.bot, r.mult, r.seed), r); const key = `${r.bot}|${r.seed}`; if (!points.has(key)) points.set(key, []); points.get(key)!.push(r); };
if (existsSync(rowsPath)) for (const l of readFileSync(rowsPath, "utf8").split("\n").filter(Boolean)) note(JSON.parse(l) as Row);
let played = 0, replayed = memo.size;
const t00 = Date.now();
const run = (bot: string, mult: number, seed: number, phase: string): Row => {
  const key = realKey(bot, mult, seed);
  const hit = memo.get(key);
  if (hit) return hit;
  const x = sizedLevel(ws, axis, mult), t = Date.now();
  const r: RunInfo = play1(x, bot, seed);
  const gt = gapTicksOf(x, k, ws.gap), n = attackersOf(x, k);
  const row: Row = { level: lv, wave: k, axis, bot, mult, seed, won: r.won, death: r.death ?? -1, killedShare: r.killedShare, tLoss: r.tLoss, peakLive: r.peakLive, ms: Date.now() - t, commit: sha,
    capS: r.capS, gapTicks: gt, attackers: n, spawnsPerS: TPS / gt, spawnSeconds: spawnSecondsOf(x, k), goalUnmet: r.goalUnmet, attackersOnDeathWave: r.attackersOnDeathWave, ticks: r.ticks, phase };
  appendFileSync(rowsPath, JSON.stringify(row) + "\n");
  note(row);
  if (++played % 25 === 0) process.stderr.write(`[L${lv} w${k} ${axis}] ${played} runs played (${replayed} replayed), ${((Date.now() - t00) / 1000).toFixed(0)} s\n`);
  return row;
};

// ---- the cliff of one bot on one seed ----
interface Cliff { cliff: number; lo: number; hi: number | null; censored: "lo" | "hi" | null; runs: number }
function cliffOf(bot: string, seed: number): Cliff {
  const f = (mult: number): boolean => run(bot, mult, seed, "search").won;
  let lo: number | null = null, hi: number | null = null, runs = 0;
  const g = (mult: number): boolean => { runs++; return f(mult); };
  if (g(1)) {
    lo = 1;
    let mu = 1;
    while (mu < cap) { mu = Math.min(mu * 2, cap); if (g(mu)) lo = mu; else { hi = mu; break; } }
    if (hi === null) return { cliff: cap, lo: cap, hi: null, censored: "hi", runs };
  } else {
    hi = 1;
    let mu = 1;
    while (mu > FLOOR) { mu = Math.max(mu / 2, FLOOR); if (g(mu)) { lo = mu; break; } else hi = mu; }
    if (lo === null) return { cliff: 0, lo: 0, hi, censored: "lo", runs };
  }
  while (hi! / lo! > 1.03) { const mid = Math.sqrt(lo! * hi!); if (g(mid)) lo = mid; else hi = mid; }
  return { cliff: lo!, lo: lo!, hi: hi!, censored: null, runs };
}

const bots = [ws.lb.counter, ...ws.lb.others, "commander"];
const wrong = ws.lb.others, counter = ws.lb.counter;
const cliffs: Record<string, Cliff[]> = {};
for (const b of bots) { cliffs[b] = []; for (let sd = 1; sd <= nSeeds; sd++) cliffs[b]!.push(cliffOf(b, sd)); process.stderr.write(`[L${lv} w${k} ${axis}] ${b}: cliffs ${cliffs[b]!.map((c) => (c.censored === "lo" ? "<" : c.censored === "hi" ? ">=" : "") + c.cliff.toFixed(3)).join(" ")}\n`); }

const sortedCliffs = (b: string): number[] => cliffs[b]!.map((c) => c.cliff).sort((a, c) => a - c);
/** Rule 1's hold: the largest multiplier won on >= 5 of 6 seeds = the (n - need + 1)-th lowest seed cliff (the second-lowest for 6 seeds). */
const holdOf = (b: string): number => sortedCliffs(b)[nSeeds - need]!;
/** Above this multiplier a bot loses at least RULE1.sepLosses (5) of the seeds: its second-highest seed cliff (one seed may still win). */
const lossAbove = (b: string): number => sortedCliffs(b)[nSeeds - 1 - (nSeeds - RULE1.sepLosses)]!;
const H: Record<string, number> = Object.fromEntries(bots.map((b) => [b, holdOf(b)]));
const bestWrong = wrong.reduce((a, b) => (H[b]! > H[a]! ? b : a), wrong[0]!);
const spread: Record<string, number | null> = Object.fromEntries(wrong.map((b) => [b, H[b]! > 0 ? lossAbove(b) / H[b]! : null]));
const holdsHi = (b: string): boolean => H[b]! >= cap - 1e-9;

// ---- direct runs at S_M ----
interface Direct { M: number; S: number | null; testedAtFloor: boolean; overCap: boolean; fits: boolean; need: number; counterWins: number; wrongLosses: Record<string, number>; wrongRuns: Record<string, Row[]>; counterRuns: Row[]; pass: boolean; why: string[] }
const directs: Direct[] = [];
const Hw = H[bestWrong]!, Hc = H[counter]!;
for (const M of MARGINS) {
  const atFloor = Hw < FLOOR, S = M * Math.max(Hw, FLOOR);
  const overCap = S > cap + 1e-9;
  const d: Direct = { M, S, testedAtFloor: atFloor, overCap, fits: Hc >= M * M * Hw - 1e-9, need: M * M * Hw, counterWins: 0, wrongLosses: {}, wrongRuns: {}, counterRuns: [], pass: false, why: [] };
  if (!overCap) {
    for (let sd = 1; sd <= nSeeds; sd++) d.counterRuns.push(run(counter, S, sd, `direct ${M}`));
    d.counterWins = d.counterRuns.filter((r) => r.won).length;
    for (const b of wrong) { d.wrongRuns[b] = []; for (let sd = 1; sd <= nSeeds; sd++) d.wrongRuns[b]!.push(run(b, S, sd, `direct ${M}`)); d.wrongLosses[b] = d.wrongRuns[b]!.filter((r) => !r.won).length; }
    const worst = Math.min(...wrong.map((b) => d.wrongLosses[b]!));
    if (worst < need) d.why.push("a wrong bot wins too often");
    if (d.counterWins < need) d.why.push("the counter fails");
  } else d.why.push(`S_M ${S.toFixed(3)} is over the axis cap ${cap.toFixed(3)} (${capBy}): not testable`);
  if (!d.fits) d.why.push(holdsHi(counter) ? "does not fit (the counter is censored at the cap: a lower bound)" : "does not fit");
  d.pass = !overCap && d.why.length === 0;
  directs.push(d);
}

// ---- non-monotone points: a seed that wins above a multiplier it lost ----
let nonMono = 0, nonMonoSeeds = 0, totalPoints = 0;
for (const rs of points.values()) {
  totalPoints += rs.length;
  const lostMin = Math.min(...rs.filter((r) => !r.won).map((r) => r.mult), Infinity);
  const bad = rs.filter((r) => r.won && r.mult > lostMin * (1 + 1e-9)).length;
  if (bad) { nonMono += bad; nonMonoSeeds++; }
}

const summary = {
  level: lv, wave: k, axis, shape: fact.shape, gapTicks: ws.gapTicks, counts: fact.counts, attackers: fact.n, commit: sha, cap, capBy, openedEarly: ws.openedEarly, counter, wrong, bots,
  cliffs, H, bestWrong, H_ctr: Hc, H_wrong: Hw, ratio: Hw > 0 ? Hc / Hw : null, ctrCensoredHi: holdsHi(counter), spread, directs,
  rankByHold: [...bots].sort((a, b) => H[b]! - H[a]!),
  nonMonotone: { points: nonMono, seedsAffected: nonMonoSeeds, totalPoints }, runs: { played, replayed, distinct: memo.size, seconds: (Date.now() - t00) / 1000 },
};
writeFileSync(summaryPath, JSON.stringify(summary, null, 1));
console.log(`L${lv} w${k} ${fact.shape} ${axis}: counter ${counter} H ${Hc.toFixed(3)}${holdsHi(counter) ? "+" : ""}; best wrong ${bestWrong} H ${Hw.toFixed(3)}; ratio ${Hw > 0 ? (Hc / Hw).toFixed(2) : "inf"}; ` +
  `pass ${directs.map((d) => `${d.M}:${d.pass ? "Y" : "n"}`).join(" ")}; ${played} runs (+${replayed} replayed) in ${((Date.now() - t00) / 1000).toFixed(0)} s; non-monotone ${nonMono}/${totalPoints}`);
