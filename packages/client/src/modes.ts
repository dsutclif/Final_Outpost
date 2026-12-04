// Difficulty modes (defend phase 5): Cadet / Pilot / Captain. Levels 1-10 are always Cadet; the player picks from Level 11 on.
// Mission Control: after two fails in a row on a level, that level steps one mode easier (never below Cadet).
// The level version for a mode comes from Phase 4's applyModeOverlay; until that exists the level is returned unchanged.
import type { Manifest } from "@fo/content";
import * as contentNs from "@fo/content";
import * as simNs from "@fo/sim";

export const MODES = ["cadet", "pilot", "captain"] as const;
export type Mode = (typeof MODES)[number];
/** Levels 0-9 (shown as 1-10) play Cadet; the picker appears when Level 11 (index 10) opens. */
export const PICKER_FROM_INDEX = 10;
export const MISSION_CONTROL_FAILS = 2;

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

/** A failed attempt: counts it, and once the level has two fails in a row steps it one mode easier. Returns the new step or null. */
export function recordFail(id: string, index: number, picked: Mode | null, p: ModeProgress): Mode | null {
  const n = (p.fails[id] ?? 0) + 1;
  p.fails[id] = n;
  if (n < MISSION_CONTROL_FAILS) return null;
  const cur = effectiveMode(id, index, picked, p), next = easier(cur);
  if (next === cur) return null;
  p.stepped[id] = next;
  p.fails[id] = 0;
  return next;
}

/** A win clears the level's fail run and any step. */
export function recordWin(id: string, p: ModeProgress): void { delete p.fails[id]; delete p.stepped[id]; }

type Overlay = (level: Manifest, mode: Mode) => Manifest;

/** The one place the mode version is loaded. Phase 4's `applyModeOverlay(level, mode)` plugs in here; without it the level is unchanged. */
export function levelForMode(level: Manifest, mode: Mode): { manifest: Manifest; version: string } {
  const fn = ((simNs as Record<string, unknown>)["applyModeOverlay"] ?? (contentNs as Record<string, unknown>)["applyModeOverlay"]) as Overlay | undefined;
  if (typeof fn !== "function") return { manifest: level, version: "base" };
  return { manifest: fn(level, mode), version: mode };
}

export const MODE_LABEL: Record<Mode, string> = { cadet: "Cadet", pilot: "Pilot", captain: "Captain" };
export const MODE_BLURB: Record<Mode, string> = {
  cadet: "Gentler raids and the most time to prepare.",
  pilot: "The standard challenge.",
  captain: "Bigger raids and less warning. For veterans.",
};
