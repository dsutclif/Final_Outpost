import { CONTENT_VERSION } from "@fo/content";
import { ENGINE_VERSION, type Input, type Sim, type SimEvent, type State } from "@fo/sim";
import { Recorder, type StartInfo } from "@fo/sim/records";
import { createShape, shapeResult, shapeTick, type ShapeAcc } from "@fo/bots/shape";
import type { NewPlayer, TelemetryEvent, TelemetryKind } from "./save.js";
import { TEST_BUILD } from "./testbuild.js";

// Builds play-data events (docs/review/CONTRACT.md §1) from what the app sees: one attempt at a time,
// with its play shape (still time, walking, repeats, reward gaps; the same measure the review bots
// use) and its frame times. Nothing here reads anything personal.

export interface ReportSink { record(e: TelemetryEvent, settleMs?: number): Promise<void> }

/** The play-record heartbeat, and how long a chunk may wait for company before it is posted. */
export const BEAT_MS = 5000;
const REC_SETTLE_MS = 15_000;

/** Frames longer than this count as long (a visible hitch). */
export const LONG_FRAME_MS = 50;
/** Error events per app launch, so a loop of failures cannot flood the queue. */
const MAX_ERRORS = 20;
/** Frame samples kept per attempt (about 20 minutes at 60 fps). */
const MAX_FRAMES = 72_000;

export interface AttemptEnd { outcome: "win" | "lose" | "quit" | "skip"; reason: string; ticks: number; quits: number; stars: number }

/** Graphics facts of a level at its end (render-3d GpuFacts): numbers only. */
export type GpuRow = Readonly<Record<string, number | null>>

export class Reporter {
  readonly session = randomId();
  private cur: { levelId: string; attempt: number; mode?: string; version?: string; shape: ShapeAcc; frames: number[]; worstMs: number; worstAfter: string; lastEvent: string } | null = null;
  /** The attempt the result card is showing, for its rating. */
  private ended: { levelId: string; attempt: number; outcome: string } | null = null;
  private errors = 0;
  /** Play records of the running attempt (outpost-ops#537). */
  private rec: { r: Recorder; levelId: string; attempt: number; chunk: number; timer: ReturnType<typeof setInterval> } | null = null;
  private hidden = false;

  constructor(private readonly sink: ReportSink, private readonly ids: () => { install: string; np: NewPlayer | null }, private readonly build: string) {}

  emit(kind: TelemetryKind, fields: Record<string, unknown> = {}, settleMs?: number): void {
    const { install, np } = this.ids();
    void this.sink.record({
      ...fields, v: 2, kind, ts: Date.now(), install, session: this.session, build: this.build,
      engine: ENGINE_VERSION, content: CONTENT_VERSION, np: np === "skip" ? null : np,
      // dev server and preview deploys: analysis of real phone play filters these rows out
      ...(TEST_BUILD ? { dev: true } : {}),
    }, settleMs);
  }

  /** Start the play records of an attempt on its fresh sim; they run until `levelEnd`. */
  startRecords(levelId: string, sim: Sim, info: StartInfo): void {
    this.stopRecords();
    const run = randomId();
    const r = new Recorder(sim, { session: this.session, run, level: levelId, build: this.build, engine: ENGINE_VERSION, content: CONTENT_VERSION, src: "player" }, info);
    const rec = { r, levelId, attempt: info.attempt ?? 0, chunk: 0, timer: setInterval(() => { if (this.hidden) return; r.beat(); this.sendRecords(); }, BEAT_MS) };
    this.rec = rec;
    this.sendRecords();
  }

  drag(on: boolean): void { this.rec?.r.drag(on); }

  /** The page was hidden (send what there is at once: it may not come back) or shown. */
  visibility(hidden: boolean): void {
    this.hidden = hidden;
    this.rec?.r.visibility(hidden);
    this.sendRecords(hidden ? 0 : undefined);
  }

  private sendRecords(settleMs: number = REC_SETTLE_MS): void {
    const c = this.rec, data = c?.r.drain();
    if (c && data) this.emit("rec", { levelId: c.levelId, attempt: c.attempt, run: c.r.meta.run, chunk: c.chunk++, data }, settleMs);
  }

  private stopRecords(end?: { outcome: string; reason: string }): void {
    const c = this.rec;
    if (!c) return;
    if (end) c.r.end(end.outcome, end.reason);
    this.sendRecords(end ? 0 : undefined);
    clearInterval(c.timer);
    this.rec = null;
  }

  levelStart(levelId: string, attempt: number, tag?: { mode: string; version: string }): void {
    this.cur = { levelId, attempt, ...(tag ?? {}), shape: createShape(), frames: [], worstMs: 0, worstAfter: "", lastEvent: "" };
    this.ended = null;
    this.emit("level_start", { levelId, attempt, ...(tag ?? {}) });
  }

  tick(state: State, events: readonly SimEvent[], input?: Input): void {
    if (input) this.rec?.r.tick(events, input);
    const c = this.cur;
    if (!c) return;
    shapeTick(c.shape, state, events);
    const last = events[events.length - 1];
    if (last) c.lastEvent = last.t;
  }

  /** One rendered frame while the level is being played. */
  frame(ms: number): void {
    this.rec?.r.frame(ms);
    const c = this.cur;
    if (!c || !(ms > 0) || c.frames.length >= MAX_FRAMES) return;
    c.frames.push(ms);
    if (ms > c.worstMs) { c.worstMs = ms; c.worstAfter = c.lastEvent; }
  }

  /** The WebGL context was lost or came back during play: sent at once, the page may not live long. */
  gl(what: "lost" | "restored", n: number, sinceMs: number, gpu: GpuRow | null): void {
    const c = this.cur;
    this.emit("gl", { what, n, sinceMs, ...(c ? { levelId: c.levelId, attempt: c.attempt } : {}), ...(gpu ?? {}) }, 0);
  }

  levelEnd(end: AttemptEnd, gpu: GpuRow | null = null): void {
    this.stopRecords(end);
    const c = this.cur;
    if (!c) return;
    this.cur = null;
    const base = { levelId: c.levelId, attempt: c.attempt, outcome: end.outcome, ...(c.mode ? { mode: c.mode, version: c.version } : {}) };
    this.emit("level_end", { ...base, reason: end.reason, ticks: end.ticks, quits: end.quits, stars: end.stars });
    this.emit("play_shape", { ...base, ...shapeResult(c.shape) });
    if (c.frames.length) this.emit("perf", { ...base, ...frameStats(c.frames), worstAfter: c.worstAfter, ...(gpu ?? {}) });
    this.ended = base;
  }

  /** The player left the attempt some other way (a new level, the title): it counts as a quit. */
  abandon(ticks: number, gpu: GpuRow | null = null): void {
    if (this.cur) this.levelEnd({ outcome: "quit", reason: "left", ticks, quits: 0, stars: 0 }, gpu);
  }

  rate(thumb: "up" | "down", chips: readonly string[]): void {
    if (this.ended) this.emit("rating", { ...this.ended, thumb, chips: [...chips] });
  }

  error(msg: string, screen: string): void {
    if (++this.errors > MAX_ERRORS) return;
    this.emit("error", { msg: msg.slice(0, 200), screen });
  }
}

export function frameStats(frames: readonly number[]): { frames: number; medMs: number; p95Ms: number; longFrames: number; worstMs: number } {
  const s = [...frames].sort((a, b) => a - b);
  const at = (q: number): number => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]! * 10) / 10;
  return { frames: s.length, medMs: at(0.5), p95Ms: at(0.95), longFrames: s.filter((m) => m > LONG_FRAME_MS).length, worstMs: Math.round(s[s.length - 1]! * 10) / 10 };
}

/** How this page load came about ("reload", "navigate", ...), when the browser says. */
export function navigationType(perf: Performance = performance): string | undefined {
  return (perf.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
}

/** Coarse device facts for the session event: no user-agent string leaves the device. */
export function deviceFacts(nav: Navigator, win: Window): { platform: string; browser: string; vw: number; vh: number; dpr: number; standalone: boolean; online: boolean; memGb: number | null } {
  const ua = nav.userAgent;
  const platform = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1) ? "ios" : /Android/.test(ua) ? "android" : /Windows|Macintosh|Linux|CrOS/.test(ua) ? "desktop" : "other";
  const browser = /CriOS|Chrome\//.test(ua) && !/Edg\//.test(ua) ? "chrome" : /FxiOS|Firefox\//.test(ua) ? "firefox" : /Safari\//.test(ua) ? "safari" : "other";
  const standalone = win.matchMedia?.("(display-mode: standalone)").matches || (nav as Navigator & { standalone?: boolean }).standalone === true;
  return { platform, browser, vw: win.innerWidth, vh: win.innerHeight, dpr: Math.round(win.devicePixelRatio * 100) / 100, standalone: !!standalone, online: nav.onLine, memGb: (nav as Navigator & { deviceMemory?: number }).deviceMemory ?? null };
}

export function randomId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
