import { content as defaultContent, type Content } from "@fo/content";
import { combatTraits } from "@fo/sim";
import { playBot, planFor } from "./play.js";
import type { Plan } from "./plan.js";
import type { BotProfile } from "./profiles.js";

// Defend framework Phase 0b (outpost-ops#273): ruler checks. They test the measuring, not the level.
//   coverage: every attacker in a level has a planned defence whose hit beats its armour (no sim run).
//   leak:     a bot must not change a buy because of a wave that is not on screen yet (play, swap the unseen waves, compare).

type Json = Record<string, any>;
export type DefenceClass = "tower" | "guard" | "drone";
export interface CoverageGap { wave: number; type: string; armour: number; troopArmour: number; defences: Partial<Record<DefenceClass, number>> }
export interface CoverageResult { ok: boolean; gaps: CoverageGap[]; defences: Partial<Record<DefenceClass, number>> }

/** The hit each defence class does (before armour) in the plan: only classes the plan actually buys appear. */
export function plannedDefences(m: Json, c: Content, plan: Plan, allow: readonly DefenceClass[] = ["tower", "guard", "drone"]): Partial<Record<DefenceClass, number>> {
  const ents = new Map<string, Json>((m["entities"] as Json[]).map((e) => [String(e["id"]), e]));
  const out: Partial<Record<DefenceClass, number>> = {};
  for (const s of plan.steps) {
    const e = ents.get(s.pad);
    if (!e) continue;
    if (e["type"] === "pad.hire" && c.roles[e["role"]?.role]?.behavior === "guard") { if (allow.includes("guard")) out.guard = Number((c.roles[e["role"].role] as Json)["damage"] ?? 1); }
    else if (e["type"] === "pad.build" && e["build"] === "struct.barracks.t2") { if (allow.includes("drone")) out.drone = Number((c.structures["struct.barracks"] as Json)["troops"]?.["damage"] ?? 1); }
    else if (e["type"] === "pad.build" && String(e["build"] ?? "").startsWith("struct.ranged_defense")) { if (allow.includes("tower")) out.tower = Number((c.structures["struct.ranged_defense"] as Json)["damage"] ?? 1); }
  }
  return out;
}

const allowOf = (p?: BotProfile): DefenceClass[] => {
  const all: DefenceClass[] = ["tower", "guard", "drone"];
  const cls = (o: string): DefenceClass => (o === "turrets" ? "tower" : o === "guards" ? "guard" : "drone");
  if (p?.only === "none") return [];
  if (p?.only) return [cls(p.only)];
  if (p?.without) return all.filter((x) => x !== cls(p.without!));
  return all;
};

/** Coverage: every attacker type of every wave is hurt by at least one defence the plan buys (hit - armour > 0; drone troops also lose troopArmour). */
export function coverage(m: Json, c: Content, plan: Plan, allow?: readonly DefenceClass[]): CoverageResult {
  const defences = plannedDefences(m, c, plan, allow);
  const gaps: CoverageGap[] = [];
  (m["waves"] as Json[]).forEach((w, k) => {
    for (const [type, n] of Object.entries(w["counts"] as Record<string, number>)) {
      if (!(n > 0)) continue;
      const h = (c.hostiles[type] ?? {}) as Json;
      const armour = Number(h["armour"] ?? 0), troop = Number(h["troopArmour"] ?? 0);
      const hurt = (defences.tower !== undefined && defences.tower - armour > 0) || (defences.guard !== undefined && defences.guard - ((combatTraits(String(m["id"] ?? ""), m["params"] as Record<string, number> | undefined, c) & 2) ? 0 : armour) > 0) || (defences.drone !== undefined && defences.drone - armour - troop > 0);
      if (!hurt) gaps.push({ wave: k, type, armour, troopArmour: troop, defences });
    }
  });
  return { ok: gaps.length === 0, gaps, defences };
}

const scaleCounts = (counts: Record<string, number>, f: number): Record<string, number> => Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, Math.max(1, Math.round(n * f))]));

/**
 * Coverage for the level as a profile plays it, and for each history the tuner plays: waves 0..k (k = 0..n-1) as they stand, and, for each wave k
 * that holds an armoured type, the probe cut at k with the earlier waves at 0.35 of their size and wave k at a small multiple (each type keeps at
 * least one body, so the warlord wave can be smaller than the first: the case the old guard rule skipped). Each gets the plan that cut gets.
 */
export function coverageHistories(m: Json, c: Content, profile: BotProfile, probes: readonly number[] = [0.05, 0.25]): { whole: CoverageResult; histories: { upTo: number; probe?: number; result: CoverageResult }[]; ok: boolean } {
  const allow = allowOf(profile);
  const whole = coverage(m, c, planFor(m, c, profile), allow);
  const waves = m["waves"] as Json[];
  const histories: { upTo: number; probe?: number; result: CoverageResult }[] = [];
  const add = (cut: Json, upTo: number, probe?: number): void => { histories.push({ upTo, ...(probe !== undefined ? { probe } : {}), result: coverage(cut, c, planFor(cut, c, profile), allow) }); };
  waves.forEach((w, k) => {
    add({ ...m, waves: waves.slice(0, k + 1) }, k);
    if (!Object.keys(w["counts"]).some((t) => Number((c.hostiles[t] as Json | undefined)?.["armour"] ?? 0) > 0)) return;
    for (const g of probes) add({ ...m, waves: waves.slice(0, k + 1).map((x, j) => ({ ...x, counts: scaleCounts(x["counts"], j < k ? 0.35 : g) })) }, k, g);
  });
  return { whole, histories, ok: whole.ok && histories.every((h) => h.result.ok) };
}

export interface LeakResult { ok: boolean; checked: number; first?: { swapFrom: number; tick: number; played: string; swapped: string } }

/** The wave list with waves `from`.. reversed among themselves (contents and sides; the slot times and gaps stay). */
export function swapUnseen(m: Json, from: number): Json {
  const waves = (m["waves"] as Json[]).map((w) => ({ ...w }));
  const tail = waves.slice(from).map((w) => ({ counts: w["counts"], side: w["side"], shape: w["shape"] }));
  tail.reverse();
  tail.forEach((x, i) => {
    const w = waves[from + i]!;
    w["counts"] = x.counts;
    if (x.side === undefined) delete w["side"]; else w["side"] = x.side;
    if (x.shape === undefined) delete w["shape"]; else w["shape"] = x.shape;
  });
  return { ...m, waves };
}

const BUY = new Set(["pad_paid", "hired", "built"]);
const sig = (e: any): string => `${e.t}:${e.pad}:${e.res ?? ""}:${e.n ?? ""}`;

/**
 * Leak: play the profile on the level, then once per wave k on a copy whose waves k.. are swapped (reversed). Up to the tick wave k
 * starts (when it is on screen) the buys of both runs must be identical. Reports the first swap whose buys differ.
 * A k whose swap changes nothing (equal waves from k on) is skipped.
 */
export function leak(m: Json, profile: BotProfile, seed: number, c: Content = defaultContent, tail = 120): LeakResult {
  const waves = m["waves"] as Json[];
  const last = Math.max(0, ...waves.map((w) => Number(w["t"] ?? 0)));
  const run = (x: Json, maxTicks: number) => {
    const buys: { tick: number; sig: string }[] = [];
    const starts: number[] = [];
    playBot(x, profile, seed, { content: c, maxTicks, onTick: (st, _b, ev) => { for (const e of ev) { if (BUY.has(e.t)) buys.push({ tick: st.tick, sig: sig(e) }); if (e.t === "wave_started") starts.push(st.tick); } } });
    return { buys, starts };
  };
  const key = (x: Json[]): string => JSON.stringify(x.map((w) => [w["counts"], w["side"]]));
  const base = run(m, Math.round((last + tail) * 20));
  let checked = 0;
  for (let k = 0; k < waves.length; k++) {
    const swapped = swapUnseen(m, k);
    if (key(swapped["waves"] as Json[]) === key(waves)) continue;
    const stop = base.starts[k];
    if (stop === undefined) continue; // the wave never started in the played run
    checked++;
    const alt = run(swapped, stop);
    const a = base.buys.filter((b) => b.tick < stop), b = alt.buys.filter((x) => x.tick < stop);
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (a[i]?.sig !== b[i]?.sig || a[i]?.tick !== b[i]?.tick) return { ok: false, checked, first: { swapFrom: k, tick: Math.min(a[i]?.tick ?? Infinity, b[i]?.tick ?? Infinity), played: a[i]?.sig ?? "(none)", swapped: b[i]?.sig ?? "(none)" } };
    }
  }
  return { ok: true, checked };
}
