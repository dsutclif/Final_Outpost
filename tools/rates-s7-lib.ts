// S7 (outpost-ops#522): shared pieces for the margin measurement. Nothing here changes the game or the tuner; it copies the few unexported lines the
// tuner's rule-1 ladder needs (named below) and runs the same bots through the same play wrapper.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, strategyProfile, onlyProfile, commanderOnlyProfile, withoutProfile, FULL_BOT, PROFILES, type BotProfile } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { MEASURE as RULE1, ladderBots, scaleShaped, shapeOfCounts, firstCounterWave, type R1Run } from "../packages/generator/src/counterCheck.js";
import { cutToWave, scaleGap } from "../packages/generator/src/defendProbe.js";

export type Json = Record<string, any>;
export type Axis = "size" | "rate";
export const WARLORD = "hostile.boss_armoured";
/** The tuner's tailSeconds default (defendTune.ts `tail = o.tailSeconds ?? 900`). */
export const TAIL = 900;
/** Largest size the tuner ever tries: the top of RULE1.ladderExtend (rule 1 never goes above it). */
export const SIZE_TOP = RULE1.ladderExtend[RULE1.ladderExtend.length - 1]!;
export const FLOOR = 1 / 16;

export const commit = (): string => { try { return execSync("git rev-parse --short=8 HEAD", { encoding: "utf8" }).trim(); } catch { return "unknown"; } };

/** The level as tuneDefend loads it before rule 1 (defendTune.ts:371-375): repin, then maxLive 1 and the level's own defenceGrowth. No pile-stock gate (the shipped file already carries its stock; rates-s7-info prints what the gate would set). */
export function loadLevel(lv: string): Json {
  const m = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))))) as Json;
  const growth = Number(m["params"]?.["pads.defenceGrowth"] ?? (content as any).defaults?.["pads.defenceGrowth"] ?? 1);
  m["params"] = { ...(m["params"] ?? {}), "defense.maxLive": 1, "pads.defenceGrowth": growth };
  return m;
}

// ---- copied from defendTune.ts (unexported there): counterPadOf (1320), unlockWave (1322), openFirstWavePads (1060-1070), pinOf (381) ----
const counterPadOf = (counter: string) => (e: Json): boolean =>
  counter !== "guards_first" && e["type"] === "pad.build" && (counter === "turrets_first" ? e["build"] === "struct.ranged_defense" : e["build"] === "struct.barracks.t2");
const unlockWave = (e: Json): number => Number(e["requires"]?.["wave"] ?? 0);
function openFirstWavePads(m: Json, k: number, counter: string): string[] {
  const opened: string[] = [];
  for (const e of m["entities"] as Json[]) {
    if (!counterPadOf(counter)(e) || !e["requires"]?.["wave"] || unlockWave(e) > k) continue;
    delete e["requires"]["wave"];
    if (Object.keys(e["requires"]).length === 0) delete e["requires"];
    opened.push(String(e["id"]));
  }
  return opened;
}
const pinOf = (cs: Record<string, number>): number | undefined => ((cs[WARLORD] ?? 0) > 0 ? cs[WARLORD] : undefined);

export interface WaveFact { k: number; shape: string; t: number; gapS: number | null; gapTicks: number; counts: Record<string, number>; n: number; hard: boolean; first: boolean }
export function waveFacts(m: Json): WaveFact[] {
  const ws = m["waves"] as Json[], fc = firstCounterWave(m);
  return ws.map((w, k) => {
    const counts = w["counts"] as Record<string, number>, shape = String(w["shape"] ?? shapeOfCounts(counts));
    const gapS = w["gap"] === undefined ? null : Number(w["gap"]);
    return { k, shape, t: Number(w["t"] ?? 0), gapS, gapTicks: Math.max(1, Math.round((gapS ?? Number((content as any).defaults?.["defense.spawnGap"] ?? 1)) * TPS)), counts: { ...counts }, n: Object.values(counts).reduce((a, x) => a + x, 0), hard: !!ladderBots(shape), first: fc === k };
  });
}

/** What floorFirst does to the level before its ladder (defendTune.ts:951-957, 1070-1075): clone, then the first hard-counter wave's counter pads open at level start. */
export interface WaveSetup { m: Json; k: number; shape: string; base: Record<string, number>; gap: number; gapTicks: number; pin: number | undefined; lb: NonNullable<ReturnType<typeof ladderBots>>; openedEarly: string[] }
export function waveSetup(m0: Json, k: number): WaveSetup {
  const m = JSON.parse(JSON.stringify(m0)) as Json;
  const w = (m["waves"] as Json[])[k]!;
  const shape = String(w["shape"] ?? shapeOfCounts(w["counts"]));
  const lb = ladderBots(shape);
  if (!lb) throw new Error(`wave ${k} (${shape}) is not a hard-counter wave`);
  const first = firstCounterWave(m) === k;
  const openedEarly = first ? openFirstWavePads(m, k, lb.counter) : [];
  const base = { ...(w["counts"] as Record<string, number>) };
  const gap = Number(w["gap"] ?? 0);
  return { m, k, shape, base, gap, gapTicks: waveFacts(m)[k]!.gapTicks, pin: pinOf(base), lb, openedEarly };
}

/** The size axis is floorFirst's `sized(s)` with no mode: the level cut to wave k, `modes` deleted, the wave's counts x s at its own gap (defendTune.ts:957-963).
 *  The rate axis is the legacy `setWave` (defendTune.ts:431-436): counts x r and the gap / r (scaleGap: ms-rounded, one tick at least; the sim then rounds it to whole ticks). */
export function sizedLevel(ws: WaveSetup, axis: Axis, mult: number): Json {
  const x = cutToWave(ws.m, ws.k);
  delete x["modes"];
  const w = (x["waves"] as Json[])[ws.k]!;
  w["counts"] = scaleShaped(ws.base, mult, content, ws.pin);
  if (axis === "rate" && w["gap"] !== undefined) w["gap"] = scaleGap(ws.gap, mult);
  return x;
}
export const attackersOf = (x: Json, k: number): number => Object.values((x["waves"] as Json[])[k]!["counts"] as Record<string, number>).reduce((a, n) => a + n, 0);
/** Whole ticks between spawns the sim will use (compile.ts:574 `ticks(w.gap)`: round to ticks, one at least). */
export const gapTicksOf = (x: Json, k: number, dflt: number): number => Math.max(1, Math.round(Number((x["waves"] as Json[])[k]!["gap"] ?? dflt) * TPS));
/** Spawn seconds of the wave (rule 1's fits: attackers x gap, defendTune.ts:855). */
export const spawnSecondsOf = (x: Json, k: number): number => attackersOf(x, k) * Number((x["waves"] as Json[])[k]!["gap"] ?? 0);

// ---- copied from tuneDefend: profileFor (defendTune.ts:392-398) and play1 (defendTune.ts:409-421); commanderPolicy is unset in the generator build ----
export const profileFor = (s: string): BotProfile => {
  if (s === "weak" || s === "average" || s === "human") return PROFILES[s]!;
  return s === "full" ? FULL_BOT : s === "full_worker" ? { ...FULL_BOT, commander: "worker" as const } : s === "full_surge" ? { ...FULL_BOT, commander: "surge" as const }
    : s === "commander" ? commanderOnlyProfile() : s.startsWith("without_") ? withoutProfile(s.slice(8) as "turrets" | "guards" | "drones") : onlyProfile(s.replace("_first", "") as "turrets" | "guards" | "drones");
};
const lastOf = (x: Json): number => Math.max(0, ...(x["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));

export interface RunInfo extends R1Run {
  /** The wave the run was lost in (0-based; -1 won / goal unmet), the share of that wave's attackers killed before the base fell, seconds from that wave's start to the loss. */
  deathWave: number; killedShare: number | null; tLoss: number | null; attackersOnDeathWave: number | null; goalUnmet: boolean; ticks: number;
}
/** The tuner's play1 (same bot, same profile, same maxTicks), plus a read-only onTick hook for the loss record. `counterTarget` is the stand-ins' tower count (unused here). */
export function play1(x: Json, bot: string, seed: number, counterTarget?: number): RunInfo {
  const ws1 = x["waves"] as Json[];
  const last = ws1[ws1.length - 1]!;
  const lbPlay = ladderBots(String(last["shape"] ?? shapeOfCounts(last["counts"])));
  const base1 = bot === "drones_first" && lbPlay?.counter === "drones_first" ? strategyProfile("drones_first") : profileFor(bot);
  const startTick: number[] = [], killed: number[] = [];
  let endTick = 0;
  const y = playBot(x, counterTarget !== undefined ? { ...base1, counterTarget } : base1, seed, {
    maxTicks: Math.round((lastOf(x) + TAIL) * TPS),
    onTick: (st: any, _b: any, ev: any[]) => {
      endTick = st.tick;
      for (const e of ev) {
        if (e.t === "wave_started") startTick[e.idx - 1] = st.tick;
        else if (e.t === "died" && typeof e.kind === "string" && e.kind.startsWith("hostile.")) { const j = st.waves.idx - 1; killed[j] = (killed[j] ?? 0) + 1; }
      }
    },
  } as any);
  const d = y.defend, death = d?.waveOfDeath ?? -1, onDeath = death >= 0 && !y.won ? attackersOf(x, death) : null;
  return { won: y.won, peakLive: d?.peakLive ?? 0, capS: d?.capSeconds ?? 0, death, goalUnmet: d?.goalUnmet ?? false, deathWave: y.won ? -1 : death,
    killedShare: onDeath ? (killed[death] ?? 0) / onDeath : null, tLoss: onDeath && startTick[death] !== undefined ? (endTick - startTick[death]!) / TPS : null, attackersOnDeathWave: onDeath, ticks: y.ticks };
}
