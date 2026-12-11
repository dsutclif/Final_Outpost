// S7 Part B (outpost-ops#522): shared pieces for the sim confirmation (P1 commander, P2 gap cell, P3 replacement, warlord waves). Changes nothing in the game or the tuner.
// Reuses rates-s7-lib.ts (the tuner's set-up, copied in Part A); adds a play wrapper that records who killed what and the guard chain events.
import { content } from "../packages/content/src/index.js";
import { playBot } from "../packages/bots/src/index.js";
import { attackedSide, guardPost, TPS, FP } from "../packages/sim/src/index.js";
import { scaleShaped } from "../packages/generator/src/counterCheck.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { FLOOR, TAIL, WARLORD, attackersOf, profileFor, type Json } from "./rates-s7-lib.js";

/** Sets the content default for combat.traits in this process only (as tools/rates-s4-known-answer.ts does): the trunk refuses it as a level param. */
export const setTraits = (n: number): void => { (content as any).defaults["combat.traits"] = n; };

export const pinOf = (cs: Record<string, number>): number | undefined => ((cs[WARLORD] ?? 0) > 0 ? cs[WARLORD] : undefined);

/** The cell as the exp-guards harness built it (buildCell): cut to wave k, `modes` deleted, wave k's counts x s (warlords pinned), wave k's gap optionally overridden. */
export function cellLevel(m: Json, k: number, s: number, gapS?: number): Json {
  const x = cutToWave(m, k);
  delete x["modes"];
  const w = (x["waves"] as Json[])[k]!;
  const base = { ...((m["waves"] as Json[])[k]!["counts"] as Record<string, number>) };
  w["counts"] = scaleShaped(base, s, content as any, pinOf(base));
  if (gapS !== undefined) w["gap"] = gapS;
  return x;
}

export interface KillMix { player: number; resident: number; structure: number; troop: number; other: number }
export interface Rec {
  won: boolean; ticks: number; peakLive: number; capS: number; goalUnmet: boolean;
  /** the wave the run was lost in (0-based, -1 won), the share of that wave's attackers killed before the base fell, seconds from that wave's start to the loss */
  death: number; killedShare: number | null; tLoss: number | null;
  /** hostile kills by who made them (the `died` event's `by`: player = the commander, resident = a guard, structure = a tower, troop = a drone) during the wave `measure`, and its attacker count */
  killsOnMeasure: KillMix; attackersOnMeasure: number;
  /** guard deaths (tick, wave in progress), settlers sent, guard hires with the first tick the hired guard was within 12 u and 40 u of its post */
  guardDeaths: { tick: number; wave: number }[]; settlerSent: { tick: number; wave: number; walkUp: boolean }[]; hires: { tick: number; wave: number; id: number; op12?: number; op40?: number }[];
  waveStart: number[]; buys: string[];
  /** hostile kills whose drop was picked up: ticks from the drop to the pick (the commander's trips); only when `drops` was asked */
  dropLags?: number[];
  /** guards standing at the start of the measured wave (count of ok guard residents) */
  guardsAtMeasure: number;
}

/** The tuner's play1 (rates-s7-lib.ts) plus a read-only onTick record. `bot` is a name profileFor knows (only-X, without_X, commander, average, human ...). The drones bot is the only-drones
 *  profile on every wave shape here (the raider and warlord cells; rates-s7-lib.play1 swaps in the full drones strategy only when the LAST wave is a swarm, which is never the case in this tool). */
export function playRec(x: Json, bot: string, seed: number, measure: number, o: { drops?: boolean } = {}): Rec {
  const ws = x["waves"] as Json[];
  const lastT = Math.max(0, ...ws.map((w) => Number(w["t"] ?? 0)));
  const startTick: number[] = [], killed: number[] = [];
  const mix: KillMix = { player: 0, resident: 0, structure: 0, troop: 0, other: 0 };
  const gd: Rec["guardDeaths"] = [], ss: Rec["settlerSent"] = [], hires: Rec["hires"] = [];
  const pend = new Map<string, number>(), lags: number[] = [];
  let endTick = 0, cpRef: any = null, guardsAtMeasure = -1;
  const y = playBot(x, profileFor(bot), seed, {
    maxTicks: Math.round((lastT + TAIL) * TPS),
    onTick: (st: any, brain: any, ev: any[]) => {
      const cp = cpRef ??= brain.cp; endTick = st.tick;
      const wv = st.waves.idx - 1;
      const died = ev.filter((e) => e.t === "died");
      for (const e of ev) {
        if (e.t === "wave_started") {
          startTick[e.idx - 1] = st.tick;
          if (e.idx - 1 === measure) guardsAtMeasure = st.residents.filter((r: any) => r.status === "ok" && cp.roles[r.role]?.behavior === "guard").length;
        } else if (e.t === "died" && typeof e.kind === "string" && e.kind.startsWith("hostile.")) {
          killed[wv] = (killed[wv] ?? 0) + 1;
          if (wv === measure) { const b = e.by as string | undefined; if (b === "player" || b === "resident" || b === "structure" || b === "troop") mix[b]++; else mix.other++; }
        } else if (e.t === "guard_died") gd.push({ tick: st.tick, wave: wv });
        else if (e.t === "settler_sent") ss.push({ tick: st.tick, wave: wv, walkUp: !!e.walkUp });
        else if (e.t === "hired" && cp.roles[e.role]?.behavior === "guard") hires.push({ tick: st.tick, wave: wv, id: e.resident });
        else if (o.drops && e.t === "drop") { const near = died.find((d) => Math.hypot(d.at.x - e.at.x, d.at.y - e.at.y) <= 90 * FP); if (near) pend.set(`${e.res}|${e.at.x}|${e.at.y}`, st.tick); }
        else if (o.drops && e.t === "picked") { const k = `${e.res}|${e.at.x}|${e.at.y}`, t0 = pend.get(k); if (t0 !== undefined) { lags.push(st.tick - t0); pend.delete(k); } }
      }
      for (const h of hires) {
        if (h.op12 !== undefined && h.op40 !== undefined) continue;
        const g = st.residents.find((r: any) => r.id === h.id);
        if (!g || g.status !== "ok") continue;
        const role = cp.roles[g.role], post = guardPost(st, cp, g.assign.post ?? 0, role?.rally ? attackedSide(st) : null);
        const d2 = ((g.pos.x - post.x) / FP) ** 2 + ((g.pos.y - post.y) / FP) ** 2;
        if (h.op12 === undefined && d2 <= 12 * 12) h.op12 = st.tick;
        if (h.op40 === undefined && d2 <= 40 * 40) h.op40 = st.tick;
      }
    },
  } as any);
  const d = y.defend, death = d?.waveOfDeath ?? -1, onDeath = death >= 0 && !y.won ? attackersOf(x, death) : null;
  const rec: Rec = {
    won: y.won, ticks: y.ticks, peakLive: d?.peakLive ?? 0, capS: d?.capSeconds ?? 0, goalUnmet: d?.goalUnmet ?? false,
    death: y.won ? -1 : death, killedShare: onDeath ? (killed[death] ?? 0) / onDeath : null, tLoss: onDeath && startTick[death] !== undefined ? (endTick - startTick[death]!) / TPS : null,
    killsOnMeasure: mix, attackersOnMeasure: measure < ws.length ? attackersOf(x, measure) : 0, guardDeaths: gd, settlerSent: ss, hires, waveStart: startTick.map((t) => t ?? -1), buys: d?.buys ?? [], guardsAtMeasure,
  };
  if (o.drops) rec.dropLags = lags;
  return rec;
}

export interface Cliff { cliff: number; lo: number; hi: number | null; censored: "lo" | "hi" | null; runs: number }
/** The cliff of one bot on one seed: the largest multiplier won (rates-s7-margin.ts cliffOf, lifted out): from 1 double or halve to the first flip, then geometric bisection to a bracket <= 1.03. */
export function cliffSearch(won: (mult: number) => boolean, cap: number): Cliff {
  let lo: number | null = null, hi: number | null = null, runs = 0;
  const g = (mult: number): boolean => { runs++; return won(mult); };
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
/** Rule 1's hold = the largest multiplier won on >= `need` of the seeds = the (n - need + 1)-th lowest seed cliff (the second lowest for 5 of 6). */
export const holdOf = (cliffs: Cliff[], need: number): number => cliffs.map((c) => c.cliff).sort((a, b) => a - b)[cliffs.length - need]!;
export const medianOf = (xs: number[]): number => { const a = [...xs].sort((p, q) => p - q); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2]! : (a[a.length / 2 - 1]! + a[a.length / 2]!) / 2) : NaN; };
