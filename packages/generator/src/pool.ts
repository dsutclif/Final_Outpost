// Pool and place (outpost-ops#254). The targeted search aims each slot at one difficulty target and throws away every
// candidate that misses it. A candidate that passed every quality gate but missed its own target can still fit another
// slot of the same kind: keep it in a pool, then place pool levels on slots by family, goal and measured D. Only slots
// left empty get a targeted build. Placing never loosens a gate: the band is the slot family's band (search.band) and the
// fun bar is the slot's own threshold.

import { bandHalf, inDifficultyBand, type BandData } from "./band.js";
import { GEN } from "./build.js";

/** One gate-passing candidate. Only candidates that passed every gate (feasible, fun bar, human-view check, filters, variety, no stalls) enter the pool. */
export interface PoolEntry {
  /** Unique, stable id (for tie-breaks and lookup), e.g. `<source slot>-<attempt>-<iteration>`. */
  ref: string;
  /** Where the candidate manifest is stored (a file path, or any key the caller resolves). */
  manifest: string;
  family: string;
  secondary: string | null;
  goal: string;
  /** Sorted family mechanics the level was built with. A slot that teaches a mechanic must get a level that has it. */
  features: readonly string[];
  /** Measured difficulty (full rating). */
  D: number;
  /** Measured fun (full rating). */
  F: number;
  /** True only when the candidate passed every gate. Entries without it are never placed. */
  passedGates: boolean;
  /** Variety signature (outpost-ops#150). Two placed levels never share one; an entry without it matches nothing. */
  signature?: string;
}

/** A pack slot to fill. */
export interface PoolSlot {
  index: number;
  family: string;
  secondary: string | null;
  goal: string;
  features: readonly string[];
  target: number;
  /** The slot's fun bar (the sequencer's arc threshold); a pool level below it is not placed. */
  funThreshold: number;
}

export interface PoolAssignment { index: number; ref: string; D: number; gap: number }

export interface PoolResult {
  assignments: PoolAssignment[];
  /** Slot indices no pool level fits, ascending: these get targeted builds. */
  empty: number[];
  /** Placements taken back because the slot's D fell below an earlier filled slot's by more than the band half (see `assignPool`). */
  unordered: number[];
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

/** True when the entry may fill the slot: gates passed, same family, secondary, goal and mechanics, fun bar met, D inside the slot family's band. */
export function fits(slot: PoolSlot, e: PoolEntry, band: BandData = GEN.search.band): boolean {
  return e.passedGates && e.family === slot.family && e.secondary === slot.secondary && e.goal === slot.goal
    && sameSet(e.features, slot.features) && e.F >= slot.funThreshold
    && inDifficultyBand(e.D, slot.target, bandHalf(band, slot.family));
}

/** Signatures a placed level may not share: levels already in the pack, from the pack's build log. */
export interface PoolOptions { avoidSignatures?: readonly string[] }

/**
 * Fill slots from the pool. Every fitting (slot, entry) pair is ranked by |D - target|, then slot index, then entry ref,
 * and taken in that order while both are free: each slot gets at most one level and each level fills at most one slot.
 * Deterministic for the same inputs, whatever their order.
 */
export function assignPool(slots: readonly PoolSlot[], pool: readonly PoolEntry[], band: BandData = GEN.search.band, opts: PoolOptions = {}): PoolResult {
  const pairs: { slot: PoolSlot; e: PoolEntry; gap: number }[] = [];
  for (const slot of slots) for (const e of pool) if (fits(slot, e, band)) pairs.push({ slot, e, gap: Math.abs(e.D - slot.target) });
  pairs.sort((a, b) => a.gap - b.gap || a.slot.index - b.slot.index || (a.e.ref < b.e.ref ? -1 : a.e.ref > b.e.ref ? 1 : 0));
  const usedSlot = new Set<number>(), usedRef = new Set<string>(), usedSig = new Set<string>(opts.avoidSignatures ?? []);
  let assignments: PoolAssignment[] = [];
  for (const { slot, e, gap } of pairs) {
    if (usedSlot.has(slot.index) || usedRef.has(e.ref)) continue;
    if (e.signature !== undefined && usedSig.has(e.signature)) continue; // a duplicate level is never placed
    usedSlot.add(slot.index); usedRef.add(e.ref);
    if (e.signature !== undefined) usedSig.add(e.signature);
    assignments.push({ index: slot.index, ref: e.ref, D: e.D, gap });
  }
  assignments.sort((a, b) => a.index - b.index);
  // The pack keeps rising: a placed level whose slot target is not below an earlier filled slot's target may not measure
  // lower than that slot's level by more than the slot family's band half. The slot goes back to a targeted build.
  const bySlot = new Map(slots.map((s) => [s.index, s] as const));
  const unordered: number[] = [];
  const kept: PoolAssignment[] = [];
  for (const a of assignments) {
    const slot = bySlot.get(a.index)!, prev = kept.length ? kept[kept.length - 1]! : null, prevSlot = prev ? bySlot.get(prev.index)! : null;
    if (prev && prevSlot && slot.target >= prevSlot.target && a.D < prev.D - bandHalf(band, slot.family)) { unordered.push(a.index); usedSlot.delete(a.index); continue; }
    kept.push(a);
  }
  assignments = kept;
  const empty = slots.map((s) => s.index).filter((i) => !usedSlot.has(i)).sort((a, b) => a - b);
  return { assignments, empty, unordered };
}
