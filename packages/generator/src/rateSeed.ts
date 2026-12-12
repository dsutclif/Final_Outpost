import { MAX_SPAWN_RATE, type Content } from "@fo/content";
import { defendInput } from "@fo/bots";
import { compile } from "@fo/sim";
import { pairingTable, type PairingTable } from "./pairing.js";
import { COUNTER, defaultFit, levelModel, needOf, priceAt, skillBand, waveOf, windowOf, type DefenceClass, type Fit, type LevelModel } from "./windows.js";
import { WARLORD } from "./counterCheck.js";
import { buildWants, refillCost, runLevel, scrapAt } from "./replacement.js";

// S9a (outpost-ops#525): the calculator seeds for the tuner's rate dial, the pad lever's need, and the mix dial's preference.
// Pure seed rules first (unit-tested with fixed windows), then thin wrappers over windows.ts / pairing.ts (read only here).
type Json = Record<string, any>;
export type ModeName = "cadet" | "pilot" | "captain";

/** Seeded rates are clamped to this range (spawns/s); 30 is the one-per-tick cap. */
export const RATE_MIN = 0.5;
export const RATE_MAX = MAX_SPAWN_RATE;

/** What the seed reads from a calculator window cell (windows.ts WindowCell). */
export interface SeedCell { lambdaLow: number | null; lambdaHigh: number | null; flags: string[] }
/** window: geometric middle of [lambdaLow, lambdaHigh]; free: lambdaHigh / margin; hold: the counter bot's measured hold / margin bound it; gap: the file's own rate (unscored, or no window and no hold). */
export type SeedBy = "window" | "free" | "hold" | "gap";
export interface RateSeed { r0: number; by: SeedBy; flags: string[]; /** the calculator's seed before the hold bound */ calc: number | null; /** H(counter) / margin when measured */ holdBound: number | null }

const clampRate = (r: number): number => Math.min(RATE_MAX, Math.max(RATE_MIN, r));

/**
 * The rate seed for one wave (plan 3.1 + pre-mortem 1): calc = geometric middle of the window ([lambdaLow, lambdaHigh] spans a ratio), or lambdaHigh / margin for a
 * `free` wave (the right counter never has to buy: the wave tests nothing, the search decides). A scored wave with a measured counter hold takes min(calc, hCtr / margin).
 * No window (sim-only classes, `no-window`) and a hold: hCtr / margin. Neither: the file's own rate (gapRate). Clamped to [0.5, 30].
 */
export function seedRate(cell: SeedCell | null, o: { hCtr?: number; gapRate: number; margin?: number }): RateSeed {
  const margin = o.margin ?? 1.25, flags: string[] = [];
  let calc: number | null = null, by: SeedBy = "gap";
  if (cell && cell.lambdaLow !== null && cell.lambdaHigh !== null) { calc = Math.sqrt(cell.lambdaLow * cell.lambdaHigh); by = "window"; }
  else if (cell && cell.flags.includes("free") && cell.lambdaHigh !== null) { calc = cell.lambdaHigh / margin; by = "free"; flags.push("free"); }
  else if (cell) flags.push(...cell.flags.filter((f) => f === "no-window" || f.startsWith("sim-only")));
  const holdBound = o.hCtr !== undefined && o.hCtr > 0 ? o.hCtr / margin : null;
  let r0: number;
  if (calc !== null && holdBound !== null) { r0 = Math.min(calc, holdBound); if (holdBound < calc) by = "hold"; }
  else if (calc !== null) r0 = calc;
  else if (holdBound !== null) { r0 = holdBound; by = "hold"; }
  else r0 = o.gapRate;
  if (r0 !== clampRate(r0)) flags.push(`clamped from ${r0.toFixed(2)}`);
  return { r0: clampRate(r0), by, flags, calc, holdBound };
}

/** Per-mode rateScale seed (plan 3.4): the median over scored waves of r0(mode) / r0(pilot); 1 when no wave has both. */
export function modeScaleSeed(pairs: { mode: number | null; pilot: number | null }[]): number {
  const xs = pairs.filter((p) => p.mode !== null && p.pilot !== null && p.pilot > 0).map((p) => p.mode! / p.pilot!).sort((a, b) => a - b);
  if (!xs.length) return 1;
  const h = xs.length >> 1;
  return xs.length % 2 ? xs[h]! : Math.sqrt(xs[h - 1]! * xs[h]!);
}

// ---- mix dial (plan 3.3) ----

export interface MixStep { step: number; prefer: string; counts: Record<string, number>; drop: number; ratio: number | null }

/** Salvage dropped by a wave's counts (content drops). */
export function dropOf(counts: Record<string, number>, c: Content): number {
  return Object.entries(counts).reduce((a, [h, n]) => a + n * Number(c.hostiles[h]?.drops?.["res.salvage"] ?? 0), 0);
}

/**
 * One mix step: move `frac` of the wave's drop value from the other non-warlord types (in proportion to their value) to `prefer`, then true up `prefer`'s count so the
 * drop total stays within one drop of the original (half of prefer's drop at most). Warlords are never touched. Returns new counts (the input is not mutated).
 */
export function mixStep(counts: Record<string, number>, prefer: string, drop: (t: string) => number, frac = 0.1): Record<string, number> {
  const out = { ...counts };
  const dp = drop(prefer);
  if (!(dp > 0) || prefer === WARLORD) return out;
  const value = (cs: Record<string, number>): number => Object.entries(cs).reduce((a, [t, n]) => a + n * drop(t), 0);
  const V = value(counts);
  const others = Object.keys(counts).filter((t) => t !== prefer && t !== WARLORD && (counts[t] ?? 0) > 0 && drop(t) > 0);
  const vo = others.reduce((a, t) => a + counts[t]! * drop(t), 0);
  if (vo <= 0) return out;
  const dv = Math.min(vo, frac * V);
  for (const t of others) out[t] = Math.max(0, Math.round(counts[t]! - (dv * (counts[t]! * drop(t)) / vo) / drop(t)));
  out[prefer] = (out[prefer] ?? 0) + Math.max(0, Math.round((V - value(out)) / dp));
  return out;
}

/** The type the mix dial moves share toward: the largest (best wrong class cost / right class cost) per unit of kill rate (pairing rows, scrapPerKps at step 0). */
export function mixPreference(pt: PairingTable, types: string[], right: DefenceClass): { prefer: string | undefined; score: Record<string, number> } {
  const kindOf = new Map(pt.units.map((u) => [u.id, u.kind] as const));
  const cost = (t: string, cls: (k: string) => boolean): number => Math.min(Infinity, ...pt.rows
    .filter((r) => r.attacker === t && cls(String(kindOf.get(r.unit))))
    .map((r) => r.scrapPerKps[0]?.step ?? null).filter((x): x is number => x !== null && x > 0));
  const score: Record<string, number> = {};
  for (const t of types) {
    if (t === WARLORD) continue;
    const cr = cost(t, (k) => k === right), cw = cost(t, (k) => k !== right && k !== "commander");
    score[t] = Number.isFinite(cr) ? (Number.isFinite(cw) ? cw / cr : Infinity) : 0;
  }
  const prefer = Object.keys(score).reduce<string | undefined>((a, t) => (a === undefined || score[t]! > score[a]! ? t : a), undefined);
  return { prefer, score };
}

// ---- calculator wrappers (windows.ts / pairing.ts, read only) ----

export interface Calc { m: LevelModel; pt: PairingTable; fit: Fit }
/** The calculator's model of a level file (the tools' recipe: compile, defendInput, pairingTable, levelModel). */
export function calcOf(manifest: Json, c: Content, fit: Fit = defaultFit()): Calc {
  const level = String(manifest["id"] ?? "");
  const cp = compile(manifest as any);
  const pt = pairingTable(cp, { level });
  return { m: levelModel(cp, defendInput(manifest as any, c), pt, level), pt, fit };
}
/** The skill a mode's window is read at: the middle of its band (Captain's band is average..good; engineering call, reported). */
export const modeSkill = (mode: ModeName): number => { const [a, b] = skillBand(mode); return (a + b) / 2; };
const rightClass = (calc: Calc, k: number): DefenceClass | null => { const s = waveOf(calc.m, k).shape; return s ? COUNTER[s] ?? null : null; };

/** The right counter's window cell on wave k at the mode's skill (null: the wave has no counter). */
export function calcSeedCell(calc: Calc, k: number, mode: ModeName): SeedCell | null {
  const cls = rightClass(calc, k);
  if (!cls) return null;
  const w = windowOf(calc.m, calc.fit, modeSkill(mode), k, cls);
  return { lambdaLow: w.lambdaLow, lambdaHigh: w.lambdaHigh, flags: [...w.flags] };
}
/** Units of the right counter wave k needs (needOf), the most over the three modes' skills (the pads are shared by every mode). undefined: no counter or not feasible. */
export function calcNeed(calc: Calc, k: number): number | undefined {
  const cls = rightClass(calc, k);
  if (!cls) return undefined;
  const ns = (["cadet", "pilot", "captain"] as ModeName[]).map((md) => needOf(calc.m, calc.fit, modeSkill(md), waveOf(calc.m, k), cls)).filter((n) => n.feasible).map((n) => n.units);
  return ns.length ? Math.max(...ns) : undefined;
}
/** S9c reward lever: what one calculator run says a reward has to cover. */
export interface RewardRun {
  /** Per wave k: when its right counter is first needed (s), the scrap the level must have paid out by then (guards, the right-counter build through k and the
   * guard refills for the deaths before `needBy`), and the refill part of it. null: no such wave. */
  need: ({ needBy: number; cost: number; refills: number } | null)[];
  /** Scrap paid out and in the pack by time t: bank (start + piles), kill drops and wave rewards, each `lag` after its kill. */
  income: (t: number) => number;
  /** The times `income` steps up. */
  arrivals: number[];
  /** When wave j's clear reward would reach the pack (clear + lag); Infinity when the run never clears it. */
  rewardAt: (j: number) => number;
}
/** Calculator inputs for the reward runs: the measured kill-to-pickup lag (S5/income-rule.md) and Level 10's walk-up-inside chain legs (S5/chain-fit.txt). One value for all levels. */
export const REWARD_CHAIN = { lagS: 34.3, padDistU: 90, settlerInsideTicks: 462, admitTicks: 1, insideLegTicks: 79 } as const;
/** One run per mode skill of replacement.ts runLevel (guards die and are refilled; scrap arrives late), on `manifest` with `add[j]` more reward on wave j.
 * `bank0` = start scrap plus pile stock; `g0` = the goal's guards: charged at the first guard wave, never at the start (S9d), and the unscored opening wave asks for
 * no counter build (no drone bay or towers before the wave that needs them). Refills are priced with refillCost (the sim's rule today: each advances the shared count),
 * after the build through wave k (an upper bound on their price). A replacement the run could not pay for dies only once, so refills are a lower bound on their number. */
export function calcRewardRuns(manifest: Json, c: Content, add: number[], bank0: number, g0: number): RewardRun[] {
  const calc = calcOf({ ...manifest, waves: (manifest["waves"] as Json[]).map((w, j) => (add[j] ? { ...w, reward: Number(w["reward"] ?? 0) + add[j]! } : w)) }, c);
  const { m, fit } = calc, ws = m.cp.manifest.waves as { t: number }[], R = REWARD_CHAIN;
  const size = ws.map((_, j) => waveOf(m, j).counts.reduce((a, [, n]) => a + n, 0));
  const guards0 = m.guardPadId ? g0 : 0;
  const leg = { hired: 0, operational: R.insideLegTicks }, chain = { spare: leg, walkupAsap: leg, walkupInside: leg, gatedAsap: leg, gatedInside: leg };
  return (["cadet", "pilot", "captain"] as ModeName[]).map((md) => {
    const skill = modeSkill(md), money = { bank0, lagS: R.lagS, pickShare: 1 };
    const run = runLevel({ ...money, m, fit, skill, option: { opt: "a" }, g0: 0, buildFrom: 1, minGuards: guards0, path: "walkupInside", chain, padDistU: R.padDistU, settlerInsideTicks: R.settlerInsideTicks, admitTicks: R.admitTicks });
    const { wants } = buildWants(m, fit, skill, 0, { buildFrom: 1, minGuards: guards0 });
    const need = ws.map((w, k) => {
      const mine = wants.filter((x) => x.wave <= k), own = mine.filter((x) => x.wave === k);
      const needBy = own.length ? Math.min(...own.map((x) => x.needBy)) : w.t;
      // no refills before a guard wave: the run may buy guards early, but nothing needs them yet (S9d)
      const dead = mine.some((x) => x.kind === "guard") ? run.settlers.filter((s) => s.created <= needBy + 1e-9).length : 0;
      const refills = dead ? refillCost(m, mine.length, dead, { opt: "a" }).scrap : 0;
      return { needBy, refills, cost: mine.reduce((a, x, q) => a + priceAt(m, x.padId, q), 0) + refills };
    });
    return {
      need,
      income: (t: number) => scrapAt(run, money, t, () => true),
      arrivals: [...run.kills.map((k) => k.t + R.lagS), ...run.rewards.map((r) => r.t + R.lagS)].sort((a, b) => a - b),
      rewardAt: (j: number) => { const k = run.kills.filter((x) => x.wave === j); return k.length === size[j] ? Math.max(0, ...k.map((x) => x.t)) + R.lagS : Infinity; },
    };
  });
}
