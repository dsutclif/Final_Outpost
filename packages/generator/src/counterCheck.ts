import { MAX_SPAWN_RATE, type Content } from "@fo/content";
import { playBot, strategyProfile, onlyProfile, commanderOnlyProfile, withoutProfile, FULL_BOT, PROFILES, type BotProfile, type DefendRecord, type ModelStrategy } from "@fo/bots";
import { TPS } from "@fo/sim";
import { GEN, type WaveShape } from "./build.js";
import { cutToWave, densityOf, scaleWave } from "./defendProbe.js";

// S9 (outpost-ops#525): the class-bot set-up the soft-counter check uses (moved here from the deleted rule-1 ladder in defendTune.ts), and the check itself.
// The S7 measurement tools (tools/rates-s7-*.ts) import the same set-up from here, so the check and the S7 numbers it is pinned to share one copy.
type Json = Record<string, any>;

export const WARLORD = "hostile.boss_armoured";
/** The intended counter per wave shape (the bots' strategy names; windows.ts COUNTER has the calculator's class names). */
export const COUNTER_OF: Record<string, ModelStrategy> = { swarm: "drones_first", raider: "turrets_first", warlord: "guards_first" };
/** The unit-class bots (one defence class each). */
export const COUNTER_CLASSES: readonly ModelStrategy[] = ["turrets_first", "guards_first", "drones_first"];

/** S7 measurement constants (formerly part of RULE1; the S7 axes were measured with these). Not tuner rules. */
export const MEASURE = {
  /** S7 size ladder (multiples of the base wave). */
  ladder: [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16] as readonly number[],
  /** Paired seeds per measured size (seeds 1..6). */
  ladderSeeds: 6,
  /** A hold is the largest size won on at least this share of the seeds. */
  holdShare: 0.75,
  /** Separated: the everything-but-counter bot loses the size on at least this many of the seeds. */
  sepLosses: 5,
  separation: 1.25,
  /** A wave's spawn time is at most this (S7 axis bound). */
  spawnSecondsMax: 120,
  /** Sizes above the ladder top for a saturated ladder. */
  ladderExtend: [20, 24, 32, 40, 48, 64] as readonly number[],
} as const;

/** The incoming-wave hint's shape, read from the wave's own counts: any warlord = warlord; mostly mites = swarm; else raider. */
export function shapeOfCounts(counts: Record<string, number>): WaveShape {
  if ((counts[WARLORD] ?? 0) > 0) return "warlord";
  const n = (t: string): number => counts[t] ?? 0;
  return n("hostile.swarmling") >= n("hostile.raider_humanoid") + n("hostile.creature") ? "swarm" : "raider";
}
const shapeOf = (w: Json): string => String(w["shape"] ?? shapeOfCounts(w["counts"]));

/** The class bots for a hard-counter wave (raider, swarm): the counter, the everything-but-counter bot and the other only-X bots. Warlord: undefined (see softBots). */
export function ladderBots(shape: string, counter: ModelStrategy | undefined = COUNTER_OF[shape]): { counter: ModelStrategy; without: string; others: string[] } | undefined {
  if (!counter || !COUNTER_OF[shape] || shape === "warlord") return undefined;
  const short = counter.split("_")[0]!;
  const without = `without_${short}`;
  const others = [without, ...(counter === "guards_first" ? ["turrets_first", "drones_first"] : ["guards_first", counter === "turrets_first" ? "drones_first" : "turrets_first"])];
  return { counter, without, others };
}
/** The soft-counter check's bots for any scored shape: warlord waves test guards against every wrong class bot (plan section 4). */
export function softBots(shape: string): { counter: ModelStrategy; others: string[] } | undefined {
  if (shape === "warlord") return { counter: "guards_first", others: ["without_guards", "turrets_first", "drones_first"] };
  return ladderBots(shape);
}

/** Counter units of `counter` a run owned when wave k arrived (towers standing; guards or drone bays bought before wave k). */
export function countersAt(d: DefendRecord | undefined, counter: ModelStrategy, k: number): number {
  if (!d) return 0;
  return counter === "turrets_first" ? Number(d.towers[k] ?? 0) : d.buys.filter((b) => b.endsWith(counter === "guards_first" ? ":guard" : ":drone") && Number(b.split(":")[0]) < k).length;
}

/** The first hard-counter wave (raider or mite, k >= 1; wave 0 is the opening), or -1. */
export function firstCounterWave(m: Json): number {
  const ws = m["waves"] as Json[];
  for (let k = 1; k < ws.length; k++) if (ladderBots(shapeOf(ws[k]!))) return k;
  return -1;
}

/** One measured run (S7 tools). */
export interface R1Run { won: boolean; peakLive: number; capS: number; counters?: number; death?: number; goalUnmet?: boolean; countersBy?: Partial<Record<ModelStrategy, number>> }

/** Counts x mult with the warlord group capped at generator.json warlord.max (hp beyond the cap becomes creatures). Measurement axis only (S7 tools); the tuner never changes counts. */
export function scaleShaped(counts: Record<string, number>, mult: number, c: Content, pin?: number): Record<string, number> {
  const CR = "hostile.creature";
  const out = scaleWave(counts, mult);
  if (pin !== undefined && (counts[WARLORD] ?? 0) > 0) { out[WARLORD] = pin; return out; }
  const max = GEN.defendCounters.shapes.warlord?.max ?? 3;
  const n = out[WARLORD] ?? 0;
  if (n > max) {
    const extra = (n - max) * (c.hostiles[WARLORD]?.hp ?? 1);
    out[WARLORD] = max;
    out[CR] = (out[CR] ?? 0) + Math.round(extra / (c.hostiles[CR]?.hp ?? 1));
  }
  return out;
}

/** Bracket ratio the tuner's searches stop at (the cliff is x1.12-1.22 wide). */
export const BRACKET_STOP = 1.10;
/** hold: the bracket middle; lastWin: the largest value actually measured as a win (0 if none). */
export interface SearchResult { hold: number; lastWin: number; censored: "lo" | "hi" | null; points: [number, boolean][] }
/** Converging search for the largest value the measurement still wins: double (or halve) from g0 to the first flip, then bisect geometrically to a bracket <= `stop`. */
export function convergeHold(win: (g: number) => boolean, g0: number, gMin: number, gMax: number, stop = BRACKET_STOP): SearchResult {
  const seen = new Map<number, boolean>();
  const w = (g: number): boolean => { if (!seen.has(g)) seen.set(g, win(g)); return seen.get(g)!; };
  g0 = Math.min(gMax, Math.max(gMin, g0));
  let lastWin = 0, loss = 0, censored: SearchResult["censored"] = null;
  if (w(g0)) {
    lastWin = g0;
    for (;;) {
      if (lastWin >= gMax) { censored = "hi"; break; }
      const g = Math.min(gMax, lastWin * 2);
      if (w(g)) lastWin = g; else { loss = g; break; }
    }
  } else {
    loss = g0;
    for (;;) {
      if (loss <= gMin) { censored = "lo"; break; }
      const g = Math.max(gMin, loss / 2);
      if (w(g)) { lastWin = g; break; } else loss = g;
    }
  }
  if (censored === "hi") return { hold: lastWin, lastWin, censored, points: [...seen] };
  if (censored === "lo") return { hold: gMin, lastWin: 0, censored, points: [...seen] };
  while (loss / lastWin > stop) {
    const g = Math.sqrt(lastWin * loss);
    if (w(g)) lastWin = g; else loss = g;
  }
  return { hold: Math.sqrt(lastWin * loss), lastWin, censored: null, points: [...seen] };
}

// ---- the soft-counter check (plan section 4, margin 1.25 settled) ----

/** Check constants: H = the largest axis value a bot wins on `wins` of `seeds` seeds, bisected to `stop`; pass at ratio >= margin. */
export const SOFT = { margin: 1.25, seeds: 6, wins: 5, stop: 1.03, sMin: 1 / 16 } as const;
/** "s7" (default; rates-s9 2026-12-11): the S7 axis Doug's 1.25 and the Level 10 w2 0.63 were measured on: counts x s and rate x s (gap / s, same duration). "rate": counts fixed, rate x s; a diagnostic only. Measurement axes: the shipped dial never changes counts. */
export type SoftAxis = "rate" | "s7";

/** The wave's arrival rate (spawns/s): its `rate`, else 1 / gap, else the content spawn gap. */
export function baseRateOf(w: Json, c: Content): number {
  const d = densityOf(w);
  if (d.rate !== undefined) return d.rate;
  const gap = d.gap ?? Number(c.defaults?.["defense.spawnGap"] ?? 1);
  return Math.min(MAX_SPAWN_RATE, 1 / Math.max(1 / TPS, gap));
}

/** The level as the check plays it for wave k: cut to wave k, `modes` deleted, the first hard-counter wave's counter pads open at level start (as S7 measured). */
export function checkLevel(m: Json, k: number, counter: ModelStrategy): Json {
  const x = cutToWave(m, k);
  delete x["modes"];
  if (firstCounterWave(x) === k && counter !== "guards_first") {
    for (const e of x["entities"] as Json[]) {
      const pad = e["type"] === "pad.build" && (counter === "turrets_first" ? e["build"] === "struct.ranged_defense" : e["build"] === "struct.barracks.t2");
      if (!pad || !e["requires"]?.["wave"] || Number(e["requires"]["wave"]) > k) continue;
      delete e["requires"]["wave"];
      if (Object.keys(e["requires"]).length === 0) delete e["requires"];
    }
  }
  return x;
}

/** Wave k of x on the axis at s (mutates x). The rate axis writes `rate` (capped at 30/s) and drops `gap`. */
export function setAxis(x: Json, k: number, base: { counts: Record<string, number>; rate: number }, s: number, axis: SoftAxis, c: Content): Json {
  const w = (x["waves"] as Json[])[k]!;
  if (axis === "s7") w["counts"] = scaleShaped(base.counts, s, c, (base.counts[WARLORD] ?? 0) > 0 ? base.counts[WARLORD] : undefined);
  w["rate"] = Math.min(MAX_SPAWN_RATE, base.rate * s);
  delete w["gap"];
  return x;
}

export const profileFor = (s: string): BotProfile => {
  if (s === "weak" || s === "average" || s === "human") return PROFILES[s]!;
  return s === "full" ? FULL_BOT : s === "commander" ? commanderOnlyProfile() : s.startsWith("without_") ? withoutProfile(s.slice(8) as "turrets" | "guards" | "drones")
    : onlyProfile(s.replace("_first", "") as "turrets" | "guards" | "drones");
};

export interface AxisHold { /** the axis multiple */ s: number; /** arrival rate at s (spawns/s) */ rate: number; censored: "lo" | "hi" | null; points: [number, boolean][] }
export interface SoftCounter {
  k: number; shape: string; axis: SoftAxis; counter: ModelStrategy; baseRate: number;
  holds: Record<string, AxisHold>; bestWrong: string;
  /** H(counter) / H(best wrong); null when both are censored at the cap (untestable). */
  ratio: number | null; pass: boolean; untestable: boolean; runs: number;
}
export interface SoftOptions {
  axis?: SoftAxis;
  /** One run (default playBot with the class bot's profile; the drones counter bot plays strategyProfile("drones_first") on a swarm wave, as S7 did). */
  play?: (x: Json, bot: string, seed: number) => { won: boolean; d?: DefendRecord };
  onRun?: (bot: string, s: number, seed: number, won: boolean, d?: DefendRecord) => void;
  tail?: number;
}

/** The soft-counter check on scored wave k: each class bot's hold on the axis, ratio = H(counter) / H(best wrong). null: the wave has no counter. */
export function softCounterCheck(m: Json, k: number, c: Content, o: SoftOptions = {}): SoftCounter | null {
  const w0 = (m["waves"] as Json[])[k];
  if (!w0) return null;
  const shape = shapeOf(w0), bots = softBots(shape);
  if (!bots) return null;
  const axis = o.axis ?? "s7", tail = o.tail ?? 900;
  const base = { counts: { ...(w0["counts"] as Record<string, number>) }, rate: baseRateOf(w0, c) };
  const x0 = checkLevel(m, k, bots.counter);
  const lastT = Math.max(0, ...(x0["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
  let runs = 0;
  const play = o.play ?? ((x: Json, bot: string, seed: number) => {
    const prof = bot === "drones_first" && bots.counter === "drones_first" ? strategyProfile("drones_first") : profileFor(bot);
    const y = playBot(x, prof, seed, { maxTicks: Math.round((lastT + tail) * TPS), content: c });
    return { won: y.won, d: y.defend };
  });
  const sMax = MAX_SPAWN_RATE / base.rate;
  const holdOf = (bot: string): AxisHold => {
    const win = (s: number): boolean => {
      const x = setAxis(JSON.parse(JSON.stringify(x0)) as Json, k, base, s, axis, c);
      let won = 0;
      for (let sd = 1; sd <= SOFT.seeds; sd++) {
        const r = play(x, bot, sd);
        runs++;
        o.onRun?.(bot, s, sd, r.won, r.d);
        if (r.won) won++;
        if (won >= SOFT.wins) return true;
        if (won + (SOFT.seeds - sd) < SOFT.wins) return false;
      }
      return false;
    };
    const r = convergeHold(win, 1, SOFT.sMin, sMax, SOFT.stop);
    const s = r.censored === "lo" ? 0 : r.lastWin;
    return { s, rate: s * base.rate, censored: r.censored, points: r.points };
  };
  const holds: Record<string, AxisHold> = { [bots.counter]: holdOf(bots.counter) };
  for (const b of bots.others) holds[b] = holdOf(b);
  const bestWrong = bots.others.reduce((a, b) => (holds[b]!.s > holds[a]!.s ? b : a));
  const hc = holds[bots.counter]!, hw = holds[bestWrong]!;
  const untestable = hc.censored === "hi" && hw.censored === "hi";
  const ratio = untestable ? null : hw.s > 0 ? hc.s / hw.s : hc.s > 0 ? Infinity : null;
  return { k, shape, axis, counter: bots.counter, baseRate: base.rate, holds, bestWrong, ratio, pass: ratio !== null && ratio >= SOFT.margin, untestable, runs };
}
