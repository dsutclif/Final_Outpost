import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { isMode, type Mode } from "./modes.js";
import { PROGRESS_EPOCH, WIPE_EPOCH } from "./epoch.js";
import { normalizeTimeTargetPct } from "./timetarget.js";

// Saves in IndexedDB: progress, settings and the telemetry queue. Every read merges with
// defaults, so a fresh install, an older save or a missing store all load cleanly. When
// IndexedDB is unavailable (private mode, tests) an in-memory store stands in.

export interface Progress {
  cleared: Record<string, true>;
  /** Levels skipped from the Help sheet (R5 #12): they open the next level but are not cleared, have no stars and never count for tuning. */
  skipped: Record<string, true>;
  /** Best winning time per level, in ticks. */
  best: Record<string, number>;
  /** Quit count per level. */
  quits: Record<string, number>;
  /** Finished attempts per level up to and including its first clear (level supply tuning). */
  tries: Record<string, number>;
  current: string | null;
  /** Coach-mark completions per rule id; a rule retires after a few. */
  coach: Record<string, number>;
  /** Best star rating per level (1 to 3, from the win margin). */
  stars: Record<string, number>;
  /** Objective ids achieved per level, best-ever union across attempts (the stars the level grid shows). */
  starSet: Record<string, string[]>;
  /** Canonical ids of object types the player has interacted with (discovery labels, field guide). */
  discovered: Record<string, true>;
  /** The version of each film last shown (cinematics.ts): plays when unseen, on a new version, or after a level reset. */
  cinematics: Record<string, number>;
  /** Failed attempts in a row per level (Mission Control); a win clears it. */
  fails: Record<string, number>;
  /** Levels Mission Control stepped one mode easier, with the mode they now play. */
  stepped: Record<string, Mode>;
  /** Which pack generation the level progress belongs to (PROGRESS_EPOCH). */
  epoch?: number;
}

export { PROGRESS_EPOCH, WIPE_EPOCH };

/** What happens to level progress from an older epoch; the player picks on the first boot after the update. */
export type ProgressMode = "keep" | "reset";

export interface Settings {
  haptics: boolean;
  sound: boolean;
  quality: "auto" | "low" | "medium" | "high";
  skin: string;
  debug: boolean;
  /** Show guide arrows on every level (they always show on the first five). */
  guide: boolean;
  /** Show the guide arrow on any level after a stretch with no progress toward its goals. */
  stuckArrow: boolean;
  /** Scale on the level time target, in percent (100-200 in steps of 20). */
  timeTargetPct: number;
  /** Frames per second the "auto" quality probe measured in play, or null before it ran. */
  probeFps: number | null;
  /** Anonymous random id for play data (telemetry); null until first launch, replaced by "Reset play-data id". */
  installId: string | null;
  /** App starts and page reloads of this install (countBoot), for play data: a phone that drops the page reloads it. */
  boots: number;
  reloads: number;
  /** The first-launch "New to the game?" answer; null until asked. */
  newPlayer: NewPlayer | null;
  /** Difficulty mode picked at Level 11 (Levels 1-10 are always Cadet); null until picked. */
  mode: Mode | null;
}

export type NewPlayer = "new" | "returning" | "skip";

export const TELEMETRY_KINDS = ["new_player", "session", "level_start", "level_end", "rating", "play_shape", "perf", "film", "lifecycle", "error", "rec", "gl"] as const;
export type TelemetryKind = (typeof TELEMETRY_KINDS)[number];

/** One play-data event (docs/review/CONTRACT.md §1). Rows from before v2 have no `v` and are never sent. */
export interface TelemetryEvent {
  v: 2;
  kind: TelemetryKind;
  ts: number;
  install: string;
  session: string;
  build: string;
  engine: string;
  content: string;
  np: "new" | "returning" | null;
  [field: string]: unknown;
}

/** `seq` is the store's own key: an event that carries a `seq` of its own cannot be stored a second time. */
export interface TelemetryRow extends TelemetryEvent { seq?: number; sent: boolean }

export const DEFAULT_PROGRESS: Progress = { cleared: {}, skipped: {}, best: {}, quits: {}, tries: {}, current: null, coach: {}, stars: {}, starSet: {}, discovered: {}, cinematics: {}, fails: {}, stepped: {}, epoch: PROGRESS_EPOCH };
export const DEFAULT_SETTINGS: Settings = { haptics: true, sound: true, quality: "auto", skin: "mars_greenhouse", debug: false, guide: false, stuckArrow: true, timeTargetPct: 100, probeFps: null, installId: null, boots: 0, reloads: 0, newPlayer: null, mode: null };

interface FoDB extends DBSchema {
  kv: { key: string; value: unknown };
  telemetry: { key: number; value: TelemetryRow };
}

const DB_NAME = "farthest-outpost";
const DB_VERSION = 1;

export interface SaveStore {
  /** Progress merged with defaults; `mode` applies only to a save from an older epoch. */
  getProgress(mode?: ProgressMode): Promise<Progress>;
  /** The save holds level progress from an older epoch, so the player should choose a ProgressMode. */
  progressChoicePending(): Promise<boolean>;
  /** A save from before the wipe epoch is waiting for the one-time Beta reset. */
  progressWipePending(): Promise<boolean>;
  setProgress(p: Progress): Promise<void>;
  getSettings(): Promise<Settings>;
  setSettings(s: Settings): Promise<void>;
  appendTelemetry(a: TelemetryEvent): Promise<void>;
  allTelemetry(): Promise<TelemetryRow[]>;
  markSent(seqs: number[]): Promise<void>;
  readonly persistent: boolean;
}

/** True when `raw` is a save from before the wipe epoch (the Beta reset): it starts over as a first-time player. */
export function needsWipe(raw: unknown, wipe: number = WIPE_EPOCH): boolean {
  if (!raw || typeof raw !== "object") return false;
  const e = (raw as Partial<Progress>).epoch;
  return !(typeof e === "number" && e >= wipe);
}

/** True when `raw` is an older-epoch save with level progress worth asking about. */
export function needsProgressChoice(raw: unknown, current: number = PROGRESS_EPOCH, wipe: number = WIPE_EPOCH): boolean {
  if (!raw || typeof raw !== "object" || needsWipe(raw, wipe)) return false;
  const r = raw as Partial<Progress>;
  return r.epoch !== current && (Object.keys(r.cleared ?? {}).length > 0 || typeof r.current === "string");
}

export function mergeProgress(raw: unknown, mode: ProgressMode = "reset", current: number = PROGRESS_EPOCH, wipe: number = WIPE_EPOCH): Progress {
  // before the wipe epoch nothing carries over, not even learned hints or films
  const r0 = (raw && typeof raw === "object" && !needsWipe(raw, wipe) ? raw : {}) as Partial<Progress>;
  // an older pack generation: what the player has learned stays; "keep" also carries which levels are
  // cleared and where Play continues, but not times, stars or tries earned on the old layouts
  const learned: Partial<Progress> = { ...(r0.coach ? { coach: r0.coach } : {}), ...(r0.discovered ? { discovered: r0.discovered } : {}) };
  const r: Partial<Progress> = !raw || r0.epoch === current || Object.keys(r0).length === 0 ? r0
    : mode === "keep" ? { ...learned, ...(r0.cinematics ? { cinematics: r0.cinematics } : {}), cleared: r0.cleared ?? {}, skipped: r0.skipped ?? {}, current: r0.current ?? null }
    : learned;
  return {
    epoch: current,
    cleared: { ...(r.cleared ?? {}) },
    skipped: { ...(r.skipped ?? {}) },
    best: { ...(r.best ?? {}) },
    quits: { ...(r.quits ?? {}) },
    tries: { ...(r.tries ?? {}) },
    current: typeof r.current === "string" ? r.current : null,
    coach: { ...(r.coach ?? {}) },
    stars: { ...(r.stars ?? {}) },
    starSet: { ...(r.starSet ?? {}) },
    discovered: { ...(r.discovered ?? {}) },
    cinematics: filmVersions(r.cinematics),
    fails: { ...(r.fails ?? {}) },
    stepped: Object.fromEntries(Object.entries(r.stepped ?? {}).filter(([, v]) => isMode(v))) as Record<string, Mode>,
  };
}

/** Saves from before film versions hold `true`: that was version 1. */
function filmVersions(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw ?? {})) if (v === true) out[k] = 1; else if (typeof v === "number") out[k] = v;
  return out;
}

/** The Beta reset on settings: the first-launch question and the difficulty pick are asked again; sound,
 * vibration, graphics and the play-data id stay. */
/** One more app start; a reload the browser made or the player asked for counts apart (not the one that applies an update). */
export function countBoot(s: Settings, navType: string | undefined, updated: boolean): Settings {
  return { ...s, boots: s.boots + 1, reloads: s.reloads + (navType === "reload" && !updated ? 1 : 0) };
}

export function wipeSettings(s: Settings): Settings { return { ...s, newPlayer: null, mode: null }; }

export function mergeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Settings> & Record<string, unknown>;
  // fields from the 2D/3D era (renderer, rendererChosen, benchFps) are dropped
  const { renderer: _r, rendererChosen: _c, benchFps: _b, ...rest } = r;
  const out = { ...DEFAULT_SETTINGS, ...rest } as Settings;
  if (!isMode(out.mode)) out.mode = null;
  out.timeTargetPct = normalizeTimeTargetPct(out.timeTargetPct);
  return out;
}

class IdbStore implements SaveStore {
  constructor(private readonly db: IDBPDatabase<FoDB>, readonly persistent: boolean) {}
  async getProgress(mode?: ProgressMode): Promise<Progress> { return mergeProgress(await this.db.get("kv", "progress"), mode); }
  async progressChoicePending(): Promise<boolean> { return needsProgressChoice(await this.db.get("kv", "progress")); }
  async progressWipePending(): Promise<boolean> { return needsWipe(await this.db.get("kv", "progress")); }
  async setProgress(p: Progress): Promise<void> { await this.db.put("kv", p, "progress"); }
  async getSettings(): Promise<Settings> { return mergeSettings(await this.db.get("kv", "settings")); }
  async setSettings(s: Settings): Promise<void> { await this.db.put("kv", s, "settings"); }
  async appendTelemetry(a: TelemetryEvent): Promise<void> { await this.db.add("telemetry", { ...a, sent: false }); }
  async allTelemetry(): Promise<TelemetryRow[]> { return this.db.getAll("telemetry"); }
  async markSent(seqs: number[]): Promise<void> {
    const tx = this.db.transaction("telemetry", "readwrite");
    for (const s of seqs) {
      const row = await tx.store.get(s);
      // play records are bulky and only the upload wants them: gone once sent
      if (row?.kind === "rec") await tx.store.delete(s);
      else if (row) await tx.store.put({ ...row, sent: true });
    }
    await tx.done;
  }
}

export class MemoryStore implements SaveStore {
  private progress: unknown = null;
  private settings: unknown = null;
  private rows: TelemetryRow[] = [];
  readonly persistent = false;
  async getProgress(mode?: ProgressMode): Promise<Progress> { return mergeProgress(this.progress, mode); }
  async progressChoicePending(): Promise<boolean> { return needsProgressChoice(this.progress); }
  async progressWipePending(): Promise<boolean> { return needsWipe(this.progress); }
  async setProgress(p: Progress): Promise<void> { this.progress = structuredClone(p); }
  async getSettings(): Promise<Settings> { return mergeSettings(this.settings); }
  async setSettings(s: Settings): Promise<void> { this.settings = { ...s }; }
  async appendTelemetry(a: TelemetryEvent): Promise<void> { this.rows.push({ ...a, sent: false, seq: this.rows.length + 1 }); }
  async allTelemetry(): Promise<TelemetryRow[]> { return this.rows.map((r) => ({ ...r })); }
  async markSent(seqs: number[]): Promise<void> { for (const r of this.rows) if (r.seq !== undefined && seqs.includes(r.seq)) r.sent = true; }
}

/** Open the save database, asking the browser to keep it (navigator.storage.persist). */
export async function openSaves(): Promise<SaveStore> {
  let persistent = false;
  try { persistent = (await navigator.storage?.persist?.()) ?? false; } catch { persistent = false; }
  if (typeof indexedDB === "undefined") return new MemoryStore();
  try {
    // a stuck open (blocked by another tab's pending upgrade or delete) must not hang the boot
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 4000));
    const db = await Promise.race([timeout, openDB<FoDB>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion) {
        // Version 1: first schema. Later versions add steps below, never rewrite these.
        if (oldVersion < 1) {
          if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
          if (!db.objectStoreNames.contains("telemetry")) db.createObjectStore("telemetry", { keyPath: "seq", autoIncrement: true });
        }
      },
    })]);
    if (!db) return new MemoryStore();
    return new IdbStore(db, persistent);
  } catch {
    return new MemoryStore();
  }
}
