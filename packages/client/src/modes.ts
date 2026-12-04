// Difficulty modes (defend phase 5): Cadet / Pilot / Captain. Levels 1-10 are always Cadet; the player picks from Level 11 on.
// Mission Control: after five fails on a level, the player is OFFERED one mode easier for that level (never below Cadet; Cadet gets no offer).
// The level version for a mode comes from applyModeOverlay (@fo/content).
import type { Manifest } from "@fo/content";
import { applyModeOverlay } from "@fo/content";

export const MODES = ["cadet", "pilot", "captain"] as const;
export type Mode = (typeof MODES)[number];
/** Levels 0-9 (shown as 1-10) play Cadet; the picker appears when Level 11 (index 10) opens. */
export const PICKER_FROM_INDEX = 10;
export const MISSION_CONTROL_FAILS = 5;

export const isMode = (v: unknown): v is Mode => typeof v === "string" && (MODES as readonly string[]).includes(v);

/** Progress fields Mission Control reads and writes. */
export interface ModeProgress { fails: Record<string, number>; stepped: Record<string, Mode> }

export function needsPicker(index: number, picked: Mode | null): boolean { return index >= PICKER_FROM_INDEX && picked === null; }

/** The mode a level plays in: a Mission Control step wins, Levels 1-10 are Cadet, else the player's pick. */
export function effectiveMode(id: string, index: number, picked: Mode | null, p: Pick<ModeProgress, "stepped">): Mode {
  if (index < PICKER_FROM_INDEX) return "cadet";
  return p.stepped[id] ?? picked ?? "cadet";
}

export function easier(m: Mode): Mode { return MODES[Math.max(0, MODES.indexOf(m) - 1)]!; }

/** A failed attempt: counts it. From the fifth fail on, returns the mode to OFFER (one easier, never below Cadet) or null. Nothing changes until the player answers: acceptStep / refuseStep. */
export function recordFail(id: string, index: number, picked: Mode | null, p: ModeProgress): Mode | null {
  const n = (p.fails[id] ?? 0) + 1;
  p.fails[id] = n;
  if (n < MISSION_CONTROL_FAILS) return null;
  const cur = effectiveMode(id, index, picked, p), next = easier(cur);
  return next === cur ? null : next;
}

/** The player took the offer: the level plays one mode easier from now on, and the fail count starts over. */
export function acceptStep(id: string, mode: Mode, p: ModeProgress): void { p.stepped[id] = mode; p.fails[id] = 0; }

/** The player kept their mode: the fail count resets, so the offer comes again after five more fails. */
export function refuseStep(id: string, p: ModeProgress): void { p.fails[id] = 0; }

/** Veteran trial: a Captain level whose data marks it (modes.captain.veteranTrial) as below the stand-in floor. Read from the level BEFORE the overlay is applied (the overlay strips `modes`). */
export function isVeteranTrial(level: Manifest, mode: Mode): boolean {
  return mode === "captain" && (level as { modes?: { captain?: { veteranTrial?: boolean } } }).modes?.captain?.veteranTrial === true;
}

/** A win clears the level's fail run and any step. */
export function recordWin(id: string, p: ModeProgress): void { delete p.fails[id]; delete p.stepped[id]; }

/** The one place the mode version is loaded: the level's `modes` overlay via the shared applyModeOverlay. A level with no `modes` (story, Levels 1-10) comes back as the same object with version "base". */
export function levelForMode(level: Manifest, mode: Mode): { manifest: Manifest; version: string } {
  const manifest = applyModeOverlay(level, mode);
  return { manifest, version: manifest === level ? "base" : mode };
}

export const MODE_LABEL: Record<Mode, string> = { cadet: "Cadet", pilot: "Pilot", captain: "Captain" };
export const MODE_BLURB: Record<Mode, string> = {
  cadet: "Gentler raids and the most time to prepare.",
  pilot: "The standard challenge.",
  captain: "Bigger raids and less warning. For veterans.",
};
