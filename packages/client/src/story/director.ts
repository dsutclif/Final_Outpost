import { content, viewWidth } from "@fo/content";
import { FP, TPS, type SimEvent, type State } from "@fo/sim";
import type { SkinStory, StoryAction, StoryCameraBeat, StoryCastRef, StoryCond, StoryCue, StoryGhost, StoryGoal, StoryHudPart, StoryLevel, StoryPlace, StoryTrigger } from "@fo/skins";
import { CameraBeatPlayer, type BeatCamera } from "./camera.js";

// Plays a level's story cues on top of the sim. It reads state and events and never writes to either:
// a freeze is only the frame loop not stepping, so bots, replays and stars are unaffected.

/** A goal as the HUD knows it (goalhud GoalToken); only these fields matter here. */
export interface StoryToken { id: string; state: "open" | "done" | "failed"; label: string }

export type StarSlot = "empty" | "earned" | "cracked";

export interface DialogueLine {
  name: string; text: string; portrait?: string | undefined; tag?: string | undefined; tap: boolean; style?: string | undefined;
  /** A bust image beside the text. */
  bust?: string | undefined;
  /** The speaker's cast key, so a bubble can stand over them. */
  who?: string | undefined;
  /** A status row above a terminal line (StoryAction line `head`). */
  head?: string | undefined;
}

/** The DOM side; view.ts implements it, tests fake it. */
export interface StoryView {
  line(l: DialogueLine): void;
  clearLine(): void;
  /** A tap on a line that is still typing out: show it whole and return true; false when nothing was typing. */
  finishLine?(): boolean;
  card(c: { text: string; sub?: string | undefined; day: boolean; image?: string | undefined }): void;
  clearCard(): void;
  /** A goal card mid-screen; `clearGoalCard` sends it up to its slot. */
  goalCard?(text: string): void;
  clearGoalCard?(): void;
  /** Where the speaker stands on screen this frame (px), or null when they cannot be placed. */
  anchor?(p: { x: number; y: number; feetY?: number } | null, viewW: number, viewH: number): void;
  /** Where a tap anywhere goes, or null when nothing waits on one. */
  onTap(fn: (() => void) | null): void;
  prompt(p: { text: string; retry: string; other: string }, retry: () => void, other: () => void): void;
  clearPrompt(): void;
  hud(hidden: ReadonlySet<StoryHudPart>): void;
  goals(slots: readonly StarSlot[], current: string | null): void;
  /** Per frame, seconds on any clock: keeps a live portrait moving. */
  frame?(t: number): void;
  dispose(): void;
}

/** What the director needs from the client; app.ts supplies it. */
/** A kiosk shelf holds this many of a good (the content value), for the shelfFull guide condition. */
const SHELF_CAP = (content.sinks["sink.sales_point"] as { shelfCap?: number } | undefined)?.shelfCap ?? 8;

export interface StoryHost {
  /** The session camera. */
  cam: BeatCamera;
  /** Where an entity is, world units; null if the manifest has no such entity. */
  entityAt(id: string): { x: number; y: number } | null;
  /** True for a capture (pod) no longer lying out to be taken: towed, opened, lost or gone. The arrows then fall back to the guide's own pick. */
  entityGone?(id: string): boolean;
  /** What the pad with this id costs now (it climbs with each defence bought); null when unknown. */
  padCost?(id: string, st: State): Record<string, number> | null;
  /** Play a film or live scene; resolves when it ends. Unknown ids resolve at once. */
  film(id: string): Promise<void>;
  /** Play a live scene in a small frame over play, without waiting for it. */
  inset?(id: string): void;
  /** Film a hostile's fall in the level itself (StoryAction fall); resolves when it ends. */
  fall?(o: { kind: string; zoom?: number; pitch?: number; film?: string }): Promise<void>;
  /** The commander kneels and lifts what was picked up at `at` (StoryAction kneel); resolves when the lift ends. */
  kneel?(at: { x: number; y: number }): Promise<void>;
  /** Whether a world point is on screen now (with a margin): the stage step waits for a speaker to be in frame. */
  inFrame?(p: { x: number; y: number }, margin?: number): boolean;
  /** Where a cast member's drawn figure is (renderer key), or null. */
  drawnAt?(key: string): { x: number; y: number } | null;
  /** A point just outside the frame on the line from `to` toward `from`: where a speaker walks in from. Null: no such point. */
  entryFrom?(to: { x: number; y: number }, from: { x: number; y: number }): { x: number; y: number } | null;
  /** Restart the level. */
  retry(): void;
  /** Wall clock, ms (the tap guard); the headless trace runs its own. Default Date.now. */
  now?(): number;
  /** Screen width over height; default the window's. */
  aspect?(): number;
  /** The headless story trace listens here: a cue fired, or a queued action started. The app leaves it out. */
  note?(n: { fired: StoryCue } | { start: StoryAction | { goalCard: string; id: string } }): void;
  /** A goal's turn came and it is settled: chime and toast. */
  goalSettled(label: string, done: boolean): void;
}

/** What the renderer's wiring reads each frame; the director only ever replaces these values. */
export interface StoryWorld {
  /** `atTick`: the sim tick it was asked for, so the change runs on sim time and a freeze holds it. */
  light: { preset: string; seconds: number; atTick?: number; real?: boolean } | null;
  ghosts: readonly (StoryGhost & { pos: { x: number; y: number } })[];
  dots: { pts: readonly { x: number; y: number }[]; period?: number | undefined } | null;
  kioskLit: boolean;
  kioskRestore: number | null;
  ridge: { side: "left" | "right" | "top" | "bottom"; period: number; k: number } | null;
  /** `seq` counts requests, so the same request twice still reads as new. */
  flash: { n: number; seq: number } | null;
  spirit: { state: "bloom" | "pulse" | "idle" | "fading" | "off"; seq: number } | null;
  glow: { x: number; y: number; size?: number; strength?: number; arrow?: boolean } | null;
  /** The cloud floats beside the hero (see StoryAction spiritFollow); null: over the reactor. */
  follow: { right: number; up: number; lag?: number; delay?: number; height?: number; size?: number; glow?: number } | null;
  guideOff: boolean;
  /** Where a `{ guide, to }` action sends the arrows; null: the guide picks. */
  guideTo: { x: number; y: number } | null;
  /** A line by a spirit speaker is on screen. */
  speaking: boolean;
  /** Cast key of the speaker whose line is on screen. */
  talker: string | null;
  /** Cast key of who the talker is talking to while the line is on screen (the two turn to face each other); null: no one with a figure. */
  listener: string | null;
  /** Cast members held at a drawn place (see the walk action); a null `to` walks them back. */
  actors: readonly { who: string; to: { x: number; y: number } | null; from?: { x: number; y: number }; face?: boolean }[];
  /** Vehicles in the world (see the vehicle action); `seq` counts requests so a redrive reads as new. */
  vehicles: readonly { id: string; path: readonly { x: number; y: number }[]; seconds: number; lights: boolean; seq: number; parked?: boolean; rider?: number; solo?: { faceX: number; faceZ: number } }[];
}

type QueueItem = StoryAction | { goalCard: string; id: string };

/** What holds play while the scene runs (SceneMode.why). */
export type SceneWhy = "line" | "stage" | "camera" | "film" | "card" | "wait" | "goal" | "tap" | "freeze" | "prompt";

/**
 * Scene mode (r4, Doug 2026-11-24): the one flag that says a story scene is playing. While `on`, play is held
 * (the sim does not step, input is ignored) and the renderer poses every actor idle with no change of place,
 * except the explicit `movers`. Everything that used to ask "is a line up / is play frozen / hold still"
 * reads this.
 */
export interface SceneMode {
  on: boolean;
  why: SceneWhy | null;
  /** Cast keys the scene itself walks (a stage step's walker, a cue `walk`), allowed to move while no line is up. */
  movers: readonly string[];
  /** Story vehicles keep driving (false while a line is up). */
  vehicles: boolean;
}

const isBeat = (a: QueueItem): boolean => "camera" in a || "film" in a || "fall" in a || "kneel" in a || "wait" in a || "card" in a || "day" in a || "stage" in a || "freeze" in a || ("tap" in a && !("line" in a));
const isWorld = (a: StoryAction): boolean => "inset" in a || "walk" in a || "light" in a || "dots" in a || "dotsOff" in a || "pickupHold" in a || "kioskLit" in a || "kioskRestore" in a || "ridge" in a || "ridgeFlash" in a || "spirit" in a || "spiritFollow" in a || "edgeGlow" in a || "guide" in a || "goal" in a || "ghost" in a || "ghostOff" in a || "vehicle" in a || "vehicleOff" in a;
const NO_SCENE: SceneMode = { on: false, why: null, movers: [], vehicles: true };
const CARD_SECONDS = 3;
/** A stage step gives up after this long (a blocked walk must not hang the level). */
const STAGE_TIMEOUT_S = 8;
/** The walker's clock: the renderer moves a figure at most this far per frame, so one long frame (a stalled tab, a slow phone, a headless browser between shots) must not burn the stage time out in a single step. */
const STAGE_FRAME_CAP_S = 0.1;
/** How far inside the frame (share of its size) a walking-in trader must stand before her line starts. */
const STAGE_INSET = -0.1;
/** A hostile trigger with `seen`: just inside the edge counts, the line is about it showing up. */
const HOSTILE_SEEN_INSET = -0.04;
const STAGE_SPOT: readonly [number, number] = [-16, 24];
const GOAL_GAP_S = 0.7;
/** The commander's line is said to the figure who spoke in the last this-many seconds. */
const TALK_MEMORY_S = 40;
const TAP_GUARD_MS = 250;

/** Long enough to read: about 0.35 s a word, 2 s at least. */
export const lineSeconds = (text: string): number => Math.max(2, text.trim().split(/\s+/).length * 0.35);

type Active =
  | { k: "timed"; left: number; end: () => void; freezes: boolean; why: SceneWhy; until?: StoryPlace | { hostile: string } }
  | { k: "wait"; freezes: boolean; why: SceneWhy }
  /** The stage step: waits for a cast member to be beside the commander (`key`) or, for one the story cannot walk, in frame. */
  | { k: "stage"; who: string; key: string | null; spot: StoryPlace | null; /** Walking back to where the sim has them. */ home?: boolean; left: number; freezes: boolean; seen?: { x: number; y: number } }
  | { k: "camera"; beat: CameraBeatPlayer; freezes: boolean };

export class StoryDirector {
  /** Lighting and ghosts, for the renderer's wiring to read. */
  world: StoryWorld;
  private tick = 0;
  private seq = 0;
  private nudge: CameraBeatPlayer | null = null;
  /** The running nudge stands still while a line is up (its beat's `stay`). */
  private nudgeStays = false;
  private started = false;
  private disposed = false;
  private readonly fired = new Set<StoryCue>();
  private readonly firedAt = new Map<string, number>();
  private readonly queue: QueueItem[] = [];
  /** Capture id to the resident that came out of it. */
  private readonly fromCapture = new Map<number, number>();
  /** Where the last event of each type happened (world units). */
  private readonly lastAt = new Map<string, { x: number; y: number }>();
  /** Cast members walking to the commander (a walk to `last: "player"`): their spot follows them as they move. */
  private readonly following = new Map<string, StoryPlace>();
  private readonly carded = new Set<string>();
  /** Story steps (StoryGoal.until) whose trigger has fired. */
  private readonly stepDone = new Set<string>();
  /** Matching events seen so far, per trigger with a `count`. */
  private readonly counts = new Map<object, number>();
  private readonly cardDone = new Set<string>();
  private active: Active | null = null;
  private st: State | null = null;
  /** The last `guide` action's target: what the arrows do when no guide rule matches. */
  private cueGuide: { off: boolean; to: StoryPlace | null };
  /** Lines already sent through an automatic stage step (each is staged once). */
  private readonly autoStaged = new WeakSet<object>();
  private explicitFreeze = false;
  private readonly hidden: Set<StoryHudPart>;
  private held: (() => void) | null = null;
  private promptOpen = false;
  private over = false;
  // goals
  private turn = 0;
  private gap = 0;
  private readonly released = new Set<string>();
  private readonly settled: StarSlot[];
  private readonly asked = new Set<string>();
  private tokens: readonly StoryToken[] = [];
  private objectives: State["objectives"] = [];
  private paintKey = "";
  // the opening framing that matches a film's last frame, eased to the play zoom
  private zoomOpen: { from: number; hero: number; seconds: number; hold: number; t: number; at: { x: number; y: number } | null; easing: number | null } | null = null;

  constructor(
    private readonly story: SkinStory,
    readonly level: StoryLevel,
    readonly view: StoryView,
    private readonly host: StoryHost,
    /** Played this level before: drop beats, keep lines. */
    private readonly replay: boolean,
    /** This run started at the level's `retryFrom`, so the cues of the walk there do not fire. */
    private readonly fromRetrySpot = false,
  ) {
    this.world = { light: null, ghosts: [], dots: null, kioskLit: true, kioskRestore: null, ridge: null, flash: null, spirit: null, glow: null, follow: null, guideOff: !!level.noGuide, guideTo: null, speaking: false, talker: null, listener: null, actors: [], vehicles: [] };
    this.cueGuide = { off: !!level.noGuide, to: null };
    this.hidden = new Set(level.hide ?? []);
    this.settled = level.goals.map(() => "empty");
    if (level.openZoom && !replay && !fromRetrySpot) {
      const f = level.openZoom.film, aspect = host.aspect?.() ?? globalThis.innerWidth / Math.max(1, globalThis.innerHeight);
      const from = f ? viewWidth() / Math.min(f[0], f[1] * aspect) : (level.openZoom.from ?? 1);
      const hero = level.openZoom.hero ?? 1;
      this.zoomOpen = { from, hero, seconds: level.openZoom.seconds, hold: level.openZoom.hold ?? 8, t: 0, at: null, easing: null };
      host.cam.zoom = from;
      host.cam.heroK = hero;
    }
    view.hud(this.hidden);
  }

  /** The scene mode: the single source of truth for "a scene holds play" (see SceneMode). */
  get scene(): SceneMode {
    const a = this.active;
    const why: SceneWhy | null = this.lineUp ? "line" : this.promptOpen ? "prompt" : a?.freezes ? (a.k === "stage" ? "stage" : a.k === "camera" ? "camera" : a.why) : this.explicitFreeze ? "freeze" : null;
    if (!why) return NO_SCENE;
    const line = why === "line" || why === "prompt";
    return { on: true, why, movers: line ? [] : this.world.actors.map((x) => x.who), vehicles: !line };
  }

  /** True while the sim must not step: the scene mode is on. */
  get frozen(): boolean { return this.scene.on; }

  /** A line is on screen (characters stand still while it is). */
  lineUp = false;
  /** The last non-commander figure who spoke, and when (host clock ms): who the commander's next line is said to. */
  private lastFigure: { who: string; at: number } | null = null;

  /** A camera beat (pausing or a nudge) is moving the camera now; for the review probe. */
  get cameraOn(): boolean { return this.active?.k === "camera" || !!this.nudge; }
  /** A cast member is walking in for a line (a stage step or an `arrive` walk): the figure moves only on drawn frames; for the review probe. */
  get staging(): boolean { return this.active?.k === "stage"; }
  /** A cue waits only for its place to come on screen (the player is near, the frame test fails): the review probe's fast-forward then draws frames so the camera can show it. */
  get seenPending(): boolean {
    const st = this.st;
    if (!st) return false;
    if (this.active?.k === "timed" && this.active.until) return true;
    const x = st.player.pos.x / FP, y = st.player.pos.y / FP;
    return this.level.cues.some((c) => "near" in c.on && !!c.on.seen && this.armed(c) && this.playerNear({ ...c.on, seen: false }, x, y));
  }
  /** What holds the director, for a probe that finds nothing moving. */
  stallInfo(): Record<string, unknown> {
    return { active: this.active?.k ?? null, queue: this.queue.length, lineUp: this.lineUp, promptOpen: this.promptOpen, explicitFreeze: this.explicitFreeze, held: !!this.held, nudge: !!this.nudge };
  }

  /** A line, card, film or camera beat is on: coach hints and marks stay quiet so they never talk over the story. */
  get busy(): boolean {
    return this.frozen || !!this.active || this.queue.length > 0 || !!this.nudge;
  }

  /** The director runs the goals display, so app.ts leaves star toasts to it. */
  get ownsGoals(): boolean { return this.level.goals.length > 0; }

  /** A goal's own wording, where the level gives one, without the time left. */
  goalLabel(id: string): string | undefined {
    return this.level.goals.find((g) => g.id === id)?.label?.replace(/[:\s]*\{(left|waves)\}/, "").replace("remaining {pods}", "pods");
  }

  /** Entities the renderer keeps solid. */
  get solid(): readonly string[] { return this.level.solid ?? []; }

  /** Whether the goal cards and overview still play. */
  get keepsIntro(): boolean { return !!this.level.intro; }

  /** Cold core, not yet lit, on a level that asked for quiet. */
  calm(st: State): boolean {
    return !!this.level.calmUntilLit && st.stats.litTick === undefined;
  }

  /** The tokens alerts may look at: goals not yet shown must not raise alarms. */
  visibleTokens<T extends StoryToken>(tokens: readonly T[]): readonly T[] {
    if (!this.ownsGoals) return tokens;
    const cur = this.currentGoal();
    return tokens.filter((t) => t.id === cur?.id);
  }

  /** Ask for a camera beat from outside the cue data (renderer wiring, live scenes). Skipped on replays. */
  requestCamera(beat: StoryCameraBeat): void {
    if (this.replay) return;
    this.queue.push({ camera: beat });
    this.pump();
  }

  /** Call for every sim event, before the client acts on level_end. */
  onEvent(e: SimEvent, st: State): void {
    this.st = st;
    if (e.t === "released") this.fromCapture.set(e.capture, e.resident);
    const at = (e as { at?: { x: number; y: number } }).at;
    if (at) this.lastAt.set(e.t, { x: at.x / FP, y: at.y / FP });
    if (e.t === "objective") this.onObjective(e.id, e.done, e.failed, st);
    for (const g of this.level.goals) {
      const u = g.until;
      if (!u || this.stepDone.has(g.id)) continue;
      if (("event" in u && u.event === e.t && (u.after === undefined || this.firedAt.has(u.after)) && matches(u.match, e) && this.counted(u)) || ("goal" in u && e.t === "objective" && u.goal === e.id && (u.is === "done" ? e.done : e.failed))) this.stepDone.add(g.id);
    }
    for (const c of this.level.cues) {
      if (!this.armed(c)) continue;
      const on = c.on;
      if ("event" in on) { if (on.event === e.t && (on.after === undefined || this.firedAt.has(on.after)) && matches(on.match, e) && this.counted(on)) this.fire(c, st); }
      else if ("goal" in on && e.t === "objective" && on.goal === e.id && (on.after === undefined || this.firedAt.has(on.after)) && (on.is === "done" ? e.done : e.failed)) this.fire(c, st);
    }
    if (e.t === "level_end") {
      this.over = true;
      const missed = this.level.goals.some((g) => g.tryAgain && st.objectives.find((o) => o.id === g.id)?.failed);
      if (!e.won && missed && !this.queue.some((a) => "tryAgain" in a) && !this.promptOpen) this.queue.push({ tryAgain: true });
    }
    this.pump();
  }

  /** Call after each sim step. */
  afterTick(st: State): void {
    const p = st.player.pos;
    this.st = st;
    this.tick = st.tick;
    for (const c of this.level.cues) {
      if (this.armed(c) && (this.timeReached(c.on, st) || this.playerNear(c.on, p.x / FP, p.y / FP) || this.hostileNear(c.on, st) || this.stalledNow(c.on, st))) this.fire(c, st);
    }
    for (const g of this.level.goals) if (g.until && this.playerNear(g.until, p.x / FP, p.y / FP)) this.stepDone.add(g.id);
    this.pump();
  }

  /** Call each frame while the level is on screen, frozen or not. */
  update(dtMs: number, st: State): void {
    if (this.disposed) return;
    const dt = dtMs / 1000;
    this.st = st;
    this.tick = st.tick;
    this.objectives = st.objectives;
    // a commander the story walked somewhere (a drawn move) is where he is DRAWN: the next speaker walks in beside him there
    const me = this.world.actors.some((x) => x.who === "commander") ? this.host.drawnAt?.("player") : null;
    this.lastAt.set("player", me ?? { x: st.player.pos.x / FP, y: st.player.pos.y / FP });
    this.followPlayer();
    if (this.nudge?.step(this.nudgeStays && this.lineUp ? 0 : dt)) this.nudge = null;
    this.stepOpenZoom(dt, st);
    if (!this.started) {
      this.started = true;
      for (const c of this.level.cues) if ("start" in c.on && this.armed(c)) this.fire(c, st);
    }
    const a = this.active;
    if (a?.k === "timed") {
      a.left -= dt;
      if (a.until && this.seenAt(a.until)) a.left = 0;
      if (a.left <= 0) { this.active = null; this.view.onTap(null); a.end(); }
    } else if (a?.k === "camera" && a.beat.step(dt)) this.active = null;
    else if (a?.k === "stage") {
      // the walker only moves while no line or prompt is up, and a slow frame or a renderer that skips frames walks it slower than the
      // clock runs: the time out counts only a stall, so a figure that keeps moving (drawn spot changed) is given the whole time again
      if (!this.lineUp && !this.promptOpen) {
        const at = a.key ? this.host.drawnAt?.(a.key) ?? null : null;
        if (at && (!a.seen || Math.abs(at.x - a.seen.x) + Math.abs(at.y - a.seen.y) > 0.5)) { a.seen = { x: at.x, y: at.y }; a.left = STAGE_TIMEOUT_S; }
        else a.left -= Math.min(dt, STAGE_FRAME_CAP_S);
      }
      if (a.left <= 0 || this.staged(a, st)) this.active = null;
    }
    this.stepGuideRules(st);
    this.pump();
    this.gap = Math.max(0, this.gap - dt);
    this.advanceGoals();
  }

  /** Hold the film's framing until the hero walks (or the hold runs out), then ease out to the play zoom. */
  private stepOpenZoom(dt: number, st: State): void {
    const z = this.zoomOpen;
    if (!z || this.active?.k === "camera" || this.nudge) return;
    const p = { x: st.player.pos.x / FP, y: st.player.pos.y / FP };
    z.at ??= p;
    if (z.easing === null) {
      if (!this.frozen) z.t += dt;
      if ((p.x - z.at.x) ** 2 + (p.y - z.at.y) ** 2 > 36 || z.t >= z.hold) z.easing = 0;
      else { this.host.cam.zoom = z.from; this.host.cam.heroK = z.hero; return; }
    }
    z.easing = Math.min(1, z.easing + dt / Math.max(0.01, z.seconds));
    const e = z.easing * z.easing * (3 - 2 * z.easing);
    this.host.cam.zoom = z.from + (1 - z.from) * e;
    this.host.cam.heroK = z.hero + (1 - z.hero) * e;
    if (z.easing >= 1) { this.zoomOpen = null; delete this.host.cam.heroK; }
  }

  /** The HUD's tokens for this frame. */
  syncGoals(tokens: readonly StoryToken[]): void {
    this.tokens = tokens;
    if (!this.ownsGoals) return;
    if (this.over) {
      this.level.goals.forEach((g, i) => {
        const t = tokens.find((x) => x.id === g.id);
        if (t && t.state !== "open") this.settled[i] = t.state === "done" ? "earned" : "cracked";
      });
    }
    const cur = this.currentGoal();
    const held = !cur && !this.over ? this.level.goals[this.turn]?.soon ?? null : null;
    const label = held ?? (this.over || !cur || (this.level.goalCards && !this.cardDone.has(cur.id)) ? null : this.goalText(cur, tokens));
    const key = `${this.settled.join()}|${label}`;
    // story steps have no star slot
    if (key !== this.paintKey) { this.paintKey = key; this.view.goals(this.settled.filter((_, i) => !this.level.goals[i]?.until), label); }
  }

  /** True while a line, card, film or the prompt is still active or queued. */
  get pendingStory(): boolean { return !!this.active || this.queue.length > 0 || this.promptOpen; }

  /**
   * The result screen waits for the queue (a last line, a card, the prompt). True: held, and `show`
   * runs when the queue is done. False: nothing to wait for.
   */
  holdResult(show: () => void): boolean {
    if (!this.pendingStory) return false;
    this.held = show;
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.active?.k === "camera") this.active.beat.stop();
    this.nudge?.stop();
    this.active = null;
    this.queue.length = 0;
    this.view.onTap(null);
    this.view.dispose();
  }

  // ------------------------------------------------------------------ cues

  private armed(c: StoryCue): boolean { return (!!c.repeat || !this.fired.has(c)) && !(c.walk && this.fromRetrySpot) && !(c.unless !== undefined && this.firedAt.has(c.unless)); }

  private fire(c: StoryCue, st: State): void {
    this.fired.add(c);
    if (c.id) this.firedAt.set(c.id, st.tick);
    this.host.note?.({ fired: c });
    // light and world changes happen on their cue; only lines, beats and cards wait their turn
    for (const a of c.do) {
      if (isWorld(a) && !c.ordered) this.start(a);
      else if (!this.replay || !isBeat(a)) this.queue.push(a);
    }
    this.pump();
  }

  /** One more matching event for a trigger; true once it reaches its `count` (at once without one). */
  private counted(on: { count?: number }): boolean {
    const n = (this.counts.get(on) ?? 0) + 1;
    this.counts.set(on, n);
    return n >= (on.count ?? 1);
  }

  private timeReached(on: StoryTrigger, st: State): boolean {
    if (!("ticks" in on)) return false;
    const base = on.after === undefined ? 0 : this.firedAt.get(on.after);
    return base !== undefined && st.tick - base >= on.ticks;
  }

  private lastProgress = new Map<string, number>();

  /** A hold goal that had progress and now has none (a job it counts stopped); the last progress is kept per goal. */
  private stalledNow(on: StoryTrigger, st: State): boolean {
    if (!("stalled" in on)) return false;
    const o = st.objectives?.find((x) => x.id === on.stalled);
    if (!o) return false;
    const prev = this.lastProgress.get(on.stalled) ?? 0;
    this.lastProgress.set(on.stalled, o.progress);
    if (o.done || (on.after !== undefined && !this.firedAt.has(on.after))) return false;
    return prev > 0 && o.progress < prev;
  }

  private hostileNear(on: StoryTrigger, st: State): boolean {
    if ("hpAtMost" in on) return st.player.down === undefined && st.player.hp <= on.hpAtMost;
    if ("credits" in on) return (on.after === undefined || this.firedAt.has(on.after)) && st.currency >= on.credits;
    if ("who" in on) {
      if (on.after !== undefined && !this.firedAt.has(on.after)) return false;
      const p = this.castAt(on.who, st), q = this.place(on.at);
      return !!p && !!q && (p.x - q.x) ** 2 + (p.y - q.y) ** 2 <= on.r * on.r;
    }
    if (!("hostile" in on)) return false;
    if (on.after !== undefined && !this.firedAt.has(on.after)) return false;
    const c = on.at ? this.place(on.at) : { x: st.player.pos.x / FP, y: st.player.pos.y / FP };
    if (!c) return false;
    const list = on.fleeing ? st.fleeing ?? [] : st.hostiles;
    return list.some((h) => h.type === on.hostile && (h.pos.x / FP - c.x) ** 2 + (h.pos.y / FP - c.y) ** 2 <= on.r * on.r
      // `seen`: only once it is inside the frame, so a line about it plays the moment the player can see it
      && (!on.seen || !this.host.inFrame || this.host.inFrame({ x: h.pos.x / FP, y: h.pos.y / FP }, HOSTILE_SEEN_INSET)));
  }

  /** The place is well inside the frame (true when it cannot be placed, or the host cannot tell). */
  private seenAt(pl: StoryPlace | { hostile: string }): boolean {
    // { hostile }: the first of that type alive now (a boss that is gone cannot be waited for)
    const h = "hostile" in pl ? this.st?.hostiles.find((x) => x.type === pl.hostile) : null;
    const p = "hostile" in pl ? (h ? { x: h.pos.x / FP, y: h.pos.y / FP } : null) : this.place(pl);
    return !p || !this.host.inFrame || this.host.inFrame(p, STAGE_INSET);
  }

  private playerNear(on: StoryTrigger, x: number, y: number): boolean {
    if (!("near" in on)) return false;
    if (on.after !== undefined && !this.firedAt.has(on.after)) return false;
    const p = this.place(on.near);
    if (!p || (p.x - x) ** 2 + (p.y - y) ** 2 > on.r * on.r) return false;
    // `seen`: the place must be well inside the frame, whatever lag the camera has behind the hero
    return !on.seen || !this.host.inFrame || this.host.inFrame(p, STAGE_INSET);
  }

  private place(p: StoryPlace): { x: number; y: number } | null {
    if ("last" in p) {
      const at = this.lastAt.get(p.last);
      return at ? { x: at.x + (p.by?.[0] ?? 0), y: at.y + (p.by?.[1] ?? 0) } : null;
    }
    return "at" in p ? { x: p.at[0], y: p.at[1] } : this.host.entityAt(p.entity);
  }

  /** Where the arrows go for a place, or null (the guide picks) when it names a pod no longer out there. */
  private guidePlace(p: StoryPlace | null): { x: number; y: number } | null {
    if (!p) return null;
    if ("entity" in p && this.host.entityGone?.(p.entity)) return null;
    return this.place(p);
  }

  // ------------------------------------------------------------------ the action queue

  private followPlayer(): void {
    if (!this.following.size) return;
    this.world = { ...this.world, actors: this.world.actors.map((x) => { const f = this.following.get(x.who); const to = f ? this.place(f) : null; return to ? { ...x, to } : x; }) };
  }

  private pump(): void {
    if (this.disposed) return;
    while (!this.active && !this.promptOpen && this.queue.length) this.start(this.queue.shift()!);
    if (this.active || this.promptOpen || this.sendCommanderHome()) return;
    this.explicitFreeze = false; // a forgotten { freeze: true } must not hang the level
    if (this.held) { const h = this.held; this.held = null; h(); }
  }

  /**
   * The story is out of things to do and play goes on: a commander a scene walked off (a drawn walk, the sim kept his place)
   * walks back first, play held, so the player never steers one who is drawn elsewhere. Once the level is over he stays put.
   */
  private sendCommanderHome(): boolean {
    const st = this.st, out = this.world.actors.find((x) => x.who === "commander" && x.to);
    if (!out || !st || st.over || this.over) return false;
    this.following.delete("commander");
    this.world = { ...this.world, actors: this.world.actors.map((x) => (x === out ? { who: x.who, to: null } : x)) };
    const w: Extract<Active, { k: "stage" }> = { k: "stage", who: "commander", key: "player", spot: null, home: true, left: STAGE_TIMEOUT_S, freezes: true };
    if (this.staged(w, st)) return false;
    this.active = w;
    return true;
  }

  private start(a: QueueItem): void {
    this.host.note?.({ start: a });
    if ("goalCard" in a) {
      this.view.goalCard?.(a.goalCard);
      this.waitTap("goal", () => { this.view.clearGoalCard?.(); this.cardDone.add(a.id); this.syncGoals(this.tokens); });
    } else if ("stage" in a) {
      this.startStage(a.stage, a.by ?? STAGE_SPOT);
    } else if ("line" in a || "crew" in a) {
      const who = a.who, sp = who !== undefined ? this.story.speakers[who] : undefined;
      if (this.level.autoStage && who !== undefined && !this.autoStaged.has(a) && this.needsStage(who)) {
        this.autoStaged.add(a);
        this.queue.unshift({ stage: who }, a);
        return;
      }
      // every line pauses play until a tap (a line still typing completes first)
      this.view.line({
        name: sp?.name ?? who ?? "", text: "line" in a ? a.line : a.crew, portrait: sp?.portrait, tag: "crew" in a ? a.tag ?? sp?.tag : undefined,
        tap: true, style: sp?.dialogue, bust: sp?.bust, who, ...("line" in a && a.head ? { head: a.head } : {}),
      });
      const listener = this.listenerOf(who, !!sp?.spirit);
      this.world = { ...this.world, speaking: !!sp?.spirit, talker: who ?? null, listener };
      this.lineUp = true;
      this.waitTap("line", () => { this.view.clearLine(); this.lineUp = false; this.world = { ...this.world, speaking: false, talker: null, listener: null }; });
    } else if ("inset" in a) {
      this.host.inset?.(a.inset);
    } else if ("wait" in a) {
      this.timed(a.wait, () => {});
      if (a.seen && this.active?.k === "timed") this.active.until = a.seen;
    } else if ("vehicle" in a) {
      const path = a.path.flatMap((p) => { const q = this.place(p); return q ? [q] : []; });
      if (path.length) this.world = { ...this.world, vehicles: [...this.world.vehicles.filter((v) => v.id !== a.vehicle), { id: a.vehicle, path, seconds: a.seconds ?? 8, lights: a.lights !== false, seq: ++this.seq, ...(a.parked ? { parked: true } : {}), ...this.riderOf(a.rider), ...this.soloOf(a.rider) }] };
    } else if ("vehicleOff" in a) {
      this.world = { ...this.world, vehicles: this.world.vehicles.filter((v) => v.id !== a.vehicleOff) };
    } else if ("walk" in a) {
      const to = a.to ? this.place(a.to) : null;
      if (a.to && "last" in a.to && a.to.last === "player") this.following.set(a.walk, a.to); else this.following.delete(a.walk);
      this.world = { ...this.world, actors: [...this.world.actors.filter((x) => x.who !== a.walk), { who: a.walk, to }] };
      // `arrive`: hold the queue, play held, until the drawn figure stands at the spot (the same wait as a stage step)
      const st = this.st, key = st ? this.castKey(a.walk, st) : null;
      if (a.arrive && st && key && a.to) {
        const w: Extract<Active, { k: "stage" }> = { k: "stage", who: a.walk, key, spot: a.to, left: STAGE_TIMEOUT_S, freezes: true };
        if (!this.staged(w, st)) this.active = w;
      }
    } else if ("camera" in a) {
      const to = this.place(a.camera.to);
      // a nudge during play runs beside the lines; a beat that pauses play holds the queue
      if (to && a.camera.freeze === false) { this.nudge?.stop(); this.nudge = new CameraBeatPlayer(this.host.cam, a.camera, to); this.nudgeStays = !!a.camera.stay; }
      else if (to) this.active = { k: "camera", beat: new CameraBeatPlayer(this.host.cam, a.camera, to), freezes: true };
    } else if ("freeze" in a) {
      this.explicitFreeze = a.freeze;
    } else if ("tap" in a) {
      this.waitTap("tap", () => {});
    } else if ("light" in a) {
      this.world = { ...this.world, light: { preset: a.light, seconds: a.seconds ?? 0, atTick: this.tick, ...(a.real ? { real: true } : {}) } };
    } else if ("film" in a) {
      const waiting: Active = { k: "wait", freezes: true, why: "film" };
      this.active = waiting;
      void this.host.film(a.film).then(() => { if (this.active === waiting) { this.active = null; this.pump(); } });
    } else if ("kneel" in a) {
      const waiting: Active = { k: "wait", freezes: true, why: "film" };
      this.active = waiting;
      const at = this.lastAt.get("captured");
      const run = at && this.host.kneel ? this.host.kneel(at) : Promise.resolve();
      void run.then(() => { if (this.active === waiting) { this.active = null; this.pump(); } });
    } else if ("fall" in a) {
      const waiting: Active = { k: "wait", freezes: true, why: "film" };
      this.active = waiting;
      const run = this.host.fall ? this.host.fall(a.fall) : a.fall.film ? this.host.film(a.fall.film) : Promise.resolve();
      void run.then(() => { if (this.active === waiting) { this.active = null; this.pump(); } });
    } else if ("goal" in a) {
      this.released.add(a.goal);
    } else if ("hide" in a) {
      for (const p of a.hide) this.hidden.add(p);
      this.view.hud(this.hidden);
    } else if ("show" in a) {
      for (const p of a.show) this.hidden.delete(p);
      this.view.hud(this.hidden);
    } else if ("card" in a) {
      this.showCard(a.card, a.sub, false, a.seconds, a.image);
    } else if ("day" in a) {
      this.showCard(a.day, a.sub, true, a.seconds);
    } else if ("ghost" in a) {
      const pos = this.place(a.ghost.at);
      if (pos) this.world = { ...this.world, ghosts: [...this.world.ghosts.filter((g) => g.id !== a.ghost.id), { ...a.ghost, pos }] };
    } else if ("ghostOff" in a) {
      this.world = { ...this.world, ghosts: this.world.ghosts.filter((g) => g.id !== a.ghostOff) };
    } else if ("tryAgain" in a) {
      this.openPrompt(a.text);
    } else if ("dots" in a) {
      const pts = a.dots.flatMap((p) => { const q = this.place(p); return q ? [q] : []; });
      this.world = { ...this.world, dots: { pts, period: a.period } };
    } else if ("kioskRestore" in a) {
      this.world = { ...this.world, kioskRestore: a.kioskRestore };
    } else if ("kioskLit" in a) {
      this.world = { ...this.world, kioskLit: a.kioskLit };
    } else if ("pickupHold" in a) {
      if (this.st) for (const c of this.st.captures) if (c.pickup) { if (a.pickupHold) c.hold = true; else delete c.hold; }
    } else if ("dotsOff" in a) {
      this.world = { ...this.world, dots: null };
    } else if ("ridge" in a) {
      this.world = { ...this.world, ridge: { side: a.ridge, period: a.period ?? 4, k: a.k ?? 0.6 } };
    } else if ("ridgeFlash" in a) {
      this.world = { ...this.world, flash: { n: a.ridgeFlash, seq: ++this.seq } };
    } else if ("spirit" in a) {
      this.world = { ...this.world, spirit: { state: a.spirit, seq: ++this.seq } };
    } else if ("spiritFollow" in a) {
      this.world = { ...this.world, follow: a.spiritFollow || null };
    } else if ("edgeGlow" in a) {
      const g = a.edgeGlow ? this.place(a.edgeGlow) : null;
      this.world = { ...this.world, glow: g && a.edgeGlow ? { ...g, ...(a.edgeGlow.size !== undefined ? { size: a.edgeGlow.size } : {}), ...(a.edgeGlow.strength !== undefined ? { strength: a.edgeGlow.strength } : {}), ...(a.edgeGlow.arrow ? { arrow: true } : {}) } : null };
    } else if ("guide" in a) {
      this.cueGuide = { off: !a.guide, to: a.guide && a.to ? a.to : null };
      this.world = { ...this.world, guideOff: this.cueGuide.off, guideTo: this.guidePlace(this.cueGuide.to) };
    }
  }

  private timed(seconds: number, end: () => void): void {
    this.active = { k: "timed", left: seconds, end, freezes: false, why: "wait" };
  }

  private showCard(text: string, sub: string | undefined, day: boolean, seconds: number | undefined, image?: string): void {
    this.view.card({ text, sub, day, image });
    const end = (): void => this.view.clearCard();
    const card: Active = { k: "timed", left: seconds ?? CARD_SECONDS, end, freezes: true, why: "card" };
    this.active = card;
    this.view.onTap(() => {
      if (this.active !== card) return;
      this.view.onTap(null);
      this.active = null;
      end();
      this.pump();
    });
  }

  private now(): number { return this.host.now?.() ?? Date.now(); }

  private waitTap(why: SceneWhy, end: () => void): void {
    const since = this.now();
    this.active = { k: "wait", freezes: true, why };
    this.view.onTap(() => {
      if (this.now() - since < TAP_GUARD_MS) return; // the finger that was already walking
      if (this.view.finishLine?.()) return; // a line still typing completes first
      this.view.onTap(null);
      this.active = null;
      end();
      this.pump();
    });
  }

  private openPrompt(text: string | undefined): void {
    const ui = this.story.ui;
    this.promptOpen = true;
    this.view.prompt(
      { text: text ?? ui.missed, retry: ui.tryAgain, other: this.over ? ui.seeResults : ui.keepPlaying },
      () => this.host.retry(),
      () => { this.promptOpen = false; this.view.clearPrompt(); this.pump(); },
    );
  }

  // ------------------------------------------------------------------ staging and guide rules

  /** A cast member the story walks (a drawn figure) or follows (a trader) who is not on screen now. */
  private needsStage(who: string): boolean {
    const st = this.st, c = this.castRef(who);
    if (!st || !c || "player" in c || "at" in c || "entity" in c || "last" in c || !this.host.inFrame) return false;
    // a figure already walked in (or standing) on screen is staged; only where they are DRAWN counts, the sim keeps them elsewhere
    const key = this.castKey(who, st), drawn = key ? this.host.drawnAt?.(key) ?? null : null;
    const at = drawn ?? this.castAt(who, st);
    return !!at && !this.host.inFrame(at, STAGE_INSET);
  }

  /** Walk `who` in beside the commander and hold the queue until they have arrived (or, for a trader, are in frame). */
  private startStage(who: string, by: readonly [number, number]): void {
    const st = this.st, key = st ? this.castKey(who, st) : null;
    const spot: StoryPlace = { last: "player", by };
    const to = this.place(spot);
    if (!st || !key || !to) {
      // a trader walks in by herself with play running; wait until she is on screen
      const c = this.castRef(who);
      if (st && c && "customer" in c && this.host.inFrame) this.active = { k: "stage", who, key: null, spot: null, left: STAGE_TIMEOUT_S, freezes: false };
      return;
    }
    const home = this.host.drawnAt?.(key) ?? this.castAt(who, st);
    const from = home && this.host.inFrame && !this.host.inFrame(home) ? this.host.entryFrom?.(to, home) ?? null : null;
    this.following.set(who, spot);
    this.world = { ...this.world, actors: [...this.world.actors.filter((x) => x.who !== who), { who, to, face: true, ...(from ? { from } : {}) }] };
    // play is held while they walk in, and they hold still once a line is up (the renderer)
    const a: Extract<Active, { k: "stage" }> = { k: "stage", who, key, spot, left: STAGE_TIMEOUT_S, freezes: true };
    if (!this.staged(a, st)) this.active = a;
  }

  /** True once the stage step's cast member is where the next line needs them. */
  private staged(a: Extract<Active, { k: "stage" }>, st: State): boolean {
    if (a.home) {
      const at = this.host.drawnAt?.("player"), p = st.player.pos;
      return !at || (at.x - p.x / FP) ** 2 + (at.y - p.y / FP) ** 2 < 0.25;
    }
    if (!a.key || !a.spot) {
      const at = this.castAt(a.who, st);
      // a trader walking in by herself counts as on stage once she is well inside the frame, not when her feet touch the edge (half a figure is cut)
      return !at || !this.host.inFrame || this.host.inFrame(at, STAGE_INSET);
    }
    if (!this.host.drawnAt) return true;
    const at = this.host.drawnAt(a.key), to = this.place(a.spot);
    // a figure the renderer has not drawn yet (just released from its pod) is not there yet: wait for it, the time out ends a stall
    return !to || (!!at && (at.x - to.x) ** 2 + (at.y - to.y) ** 2 <= 8 * 8);
  }

  private cond(c: StoryCond, st: State): boolean {
    if ("fired" in c) return this.firedAt.has(c.fired);
    if ("not" in c) return !this.firedAt.has(c.not);
    if ("carrying" in c) return st.player.stack.filter((r) => r === c.carrying).length >= (c.atLeast ?? 1);
    if ("none" in c) return !st.player.stack.includes(c.none) && !st.drops.some((d) => d.res === c.none);
    if ("raiders" in c) return st.hostiles.length > 0;
    if ("wave" in c) return st.waves.active || st.waves.pending.length > 0 || st.hostiles.length > 0;
    if ("canPay" in c) {
      const cost = this.host.padCost?.(c.canPay, st);
      return !!cost && Object.entries(cost).every(([res, n]) => st.player.stack.filter((r) => r === res).length >= n);
    }
    if ("credits" in c) return st.currency >= c.credits;
    if ("padVisible" in c) return !!st.pads.find((p) => p.id === c.padVisible)?.visible;
    if ("padUsable" in c) { const p = st.pads.find((x) => x.id === c.padUsable); return !!p?.visible && !p.locked; }
    if ("coinsWaiting" in c) return (st.sales?.pileN ?? 0) > 0;
    if ("outputWaiting" in c) return st.converters.some((cv) => cv.type === c.outputWaiting && cv.out > 0);
    if ("shelfEmpty" in c) return !!st.sales && st.sales.sells.length > 0 && st.sales.sells.every((r) => (st.sales!.shelf[r] ?? 0) <= 0);
    if ("shelfHas" in c) return !!st.sales && st.sales.sells.some((r) => (st.sales!.shelf[r] ?? 0) > 0);
    if ("backpackEmpty" in c) return st.player.stack.length === 0;
    if ("hpAtMost" in c) return st.player.down === undefined && st.player.hp <= c.hpAtMost;
    if ("shelfFull" in c) return !!st.sales && st.sales.sells.length > 0 && st.sales.sells.every((r) => (st.sales!.shelf[r] ?? 0) >= SHELF_CAP);
    const g = this.level.goals.find((x) => x.id === c.goal);
    const done = g?.until ? this.stepDone.has(c.goal) : !!st.objectives.find((o) => o.id === c.goal)?.done;
    return c.is === "done" ? done : !done;
  }

  /** The resident of this role who is on duty and nearest the commander, in world units; null when none. */
  private nearestOfRole(st: State, role: string): { x: number; y: number } | null {
    let best: { x: number; y: number } | null = null, bd = Infinity;
    for (const r of st.residents) {
      if (r.role !== role || r.status !== "ok") continue;
      const d = (r.pos.x - st.player.pos.x) ** 2 + (r.pos.y - st.player.pos.y) ** 2;
      if (d < bd) { bd = d; best = { x: r.pos.x / FP, y: r.pos.y / FP }; }
    }
    return best;
  }

  /** Each frame the first matching guide rule sets the arrows, whatever the cues did last; none matching leaves the cue's choice. */
  private stepGuideRules(st: State): void {
    const r = this.level.guideRules?.find((x) => x.when.every((c) => this.cond(c, st)));
    const off = r ? !!r.off : this.cueGuide.off;
    // re-resolved every frame: a pod the arrow named may be towed or gone by now, and then the guide's own pick takes over
    const to = r ? (r.off ? null : r.toPile ? (st.sales && st.sales.pileN > 0 ? { x: st.sales.pile.x / FP, y: st.sales.pile.y / FP } : null) : r.toRole ? this.nearestOfRole(st, r.toRole) : !r.to ? null : this.guidePlace(r.to)) : this.guidePlace(this.cueGuide.to);
    const w = this.world;
    if (w.guideOff === off && w.guideTo?.x === to?.x && w.guideTo?.y === to?.y) return;
    this.world = { ...w, guideOff: off, guideTo: to };
  }

  // ------------------------------------------------------------------ the cast

  private castRef(who: string): StoryCastRef | null {
    return this.level.cast?.[who] ?? (who === "commander" ? { player: true } : null);
  }

  /**
   * Who a line is said to (Doug 2026-11-25: all conversations have the two speakers facing each other). A figure on the map speaks to
   * the commander; the commander speaks to the figure who spoke just before him (within TALK_MEMORY_S). A spirit, a voice with no
   * figure (a building, a fixed spot) or a line to no one has no listener, so nobody turns.
   */
  private listenerOf(who: string | undefined, spirit: boolean): string | null {
    if (spirit) { this.lastFigure = null; return null; }
    if (who === undefined || !this.hasFigure(who)) return null;
    const now = this.now();
    if (who !== "commander") { this.lastFigure = { who, at: now }; return "commander"; }
    const prev = this.lastFigure;
    return prev && now - prev.at <= TALK_MEMORY_S * 1000 ? prev.who : null;
  }

  /** A cast member drawn as a figure that can turn (the commander, a person, a capture, the boss, a trader), not a building or a fixed spot. */
  private hasFigure(who: string): boolean {
    const c = this.castRef(who);
    return !!c && ("player" in c || "capture" in c || "person" in c || "boss" in c || "customer" in c);
  }

  /** A rider with no sim customer (Sela once the level has ended) is drawn by the vehicle itself and faces the commander. */
  private soloOf(who: string | undefined): { solo: { faceX: number; faceZ: number } } | Record<string, never> {
    const c = who ? this.castRef(who) : null, st = this.st;
    if (!c || !("customer" in c) || !st?.sales || [...st.sales.queue, ...st.sales.leaving].some((x) => x.id === c.customer)) return {};
    // she faces where the commander is DRAWN (a scene can have walked him out of a building)
    const me = this.host.drawnAt?.("player");
    return { solo: { faceX: me?.x ?? st.player.pos.x / FP, faceZ: me?.y ?? st.player.pos.y / FP } };
  }

  /** A vehicle's rider as a customer id, when the cast key names a customer. */
  private riderOf(who: string | undefined): { rider: number } | Record<string, never> {
    const c = who ? this.castRef(who) : null;
    return c && "customer" in c ? { rider: c.customer } : {};
  }

  /** The renderer's key for a cast member (its interp key), or null for a fixed place or someone not on the map. */
  castKey(who: string, st: State): string | null {
    const c = this.castRef(who);
    if (!c) return null;
    if ("player" in c) return "player";
    if ("capture" in c) { const r = this.fromCapture.get(c.capture); return r === undefined ? null : `r:${r}`; }
    if ("person" in c) { const r = st.residents.filter((x) => x.origin === "start").sort((a, b) => a.id - b.id)[c.person]; return r ? `r:${r.id}` : null; }
    if ("arrival" in c) { const r = st.residents.filter((x) => x.origin === "gate").sort((a, b) => a.id - b.id)[c.arrival]; return r ? `r:${r.id}` : null; }
    if ("boss" in c) { const h = st.hostiles.find((x) => x.retreatHp !== undefined) ?? st.fleeing?.find((x) => x.retreatHp !== undefined); return h ? `h:${h.id}` : null; }
    return null;
  }

  /** The customer id of a cast member who is a trader (Sela rides in as one), else null. */
  customerOf(who: string): number | null {
    const c = this.castRef(who);
    return c && "customer" in c ? c.customer : null;
  }

  /** Where a cast member stands (world units) by the sim; null when they are not on the map. */
  castAt(who: string, st: State): { x: number; y: number } | null {
    const c = this.castRef(who);
    if (!c) return null;
    if ("at" in c || "entity" in c || "last" in c) return this.place(c);
    if ("customer" in c) {
      // trader ids count up from 0 in arrival order (sales.ts nextCustomerId), on the walk in, in line or leaving
      const t = st.sales ? [...st.sales.queue, ...st.sales.leaving].find((x) => x.id === c.customer) : undefined;
      // her buggy stands parked: she is at its park point (the end of its path)
      const v = this.world.vehicles.find((x) => x.rider === c.customer && x.solo && x.path.length);
      if (!t && v) return { ...v.path[v.path.length - 1]! };
      // gone from the map: she speaks from the kiosk she traded at
      if (!t) return st.sales ? { x: st.sales.pos.x / FP, y: st.sales.pos.y / FP } : null;
      return { x: t.pos.x / FP, y: t.pos.y / FP };
    }
    if ("capture" in c && !this.fromCapture.has(c.capture)) {
      const cap = st.captures.find((x) => x.id === c.capture);
      return cap ? { x: cap.pos.x / FP, y: cap.pos.y / FP } : null;
    }
    const k = this.castKey(who, st);
    if (k === "player") return { x: st.player.pos.x / FP, y: st.player.pos.y / FP };
    const id = k ? Number(k.slice(2)) : NaN;
    const p = k?.startsWith("r:") ? st.residents.find((x) => x.id === id)?.pos
      : k?.startsWith("h:") ? (st.hostiles.find((x) => x.id === id) ?? st.fleeing?.find((x) => x.id === id))?.pos : undefined;
    return p ? { x: p.x / FP, y: p.y / FP } : null;
  }

  // ------------------------------------------------------------------ goals

  private onObjective(id: string, done: boolean, failed: boolean, st: State): void {
    // the level-end settle is handled on level_end, where the outcome is known
    if (done || !failed || st.over || this.asked.has(id)) return;
    if (!this.level.goals.find((g) => g.id === id)?.tryAgain) return;
    this.asked.add(id);
    this.queue.push({ tryAgain: true });
  }

  private goalText(g: StoryGoal, tokens: readonly StoryToken[]): string | null {
    if (!g.label) return tokens.find((t) => t.id === g.id)?.label ?? null;
    const o = this.objectives.find((x) => x.id === g.id);
    const left = Math.ceil(Math.max(0, (o?.target ?? 0) - (o?.progress ?? 0)) / TPS);
    const waves = Math.max(0, (o?.target ?? 0) - (o?.progress ?? 0));
    return g.label
      .replace("{left}", `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`)
      .replace("{waves}", `${waves} wave${waves === 1 ? "" : "s"} left`)
      // pods still to bring home: shrinks as pods arrive, so it never counts pods already towed
      .replace("{pods}", `${waves} pod${waves === 1 ? "" : "s"}`);
  }

  private currentGoal(): StoryGoal | null {
    const g = this.level.goals[this.turn];
    return g && (!g.hold || this.released.has(g.id)) ? g : null;
  }

  /**
   * The goal on show settles when the sim says so; after a short gap the next one appears. It does not wait
   * for a line: lines pause play, so the star lands at the moment (ignition) and the line follows.
   */
  private advanceGoals(): void {
    if (this.over || this.promptOpen || this.gap > 0) return;
    const g = this.currentGoal();
    // its card waits behind the lines already queued, so the words that set the goal come first
    // a run from the retry spot has already made the walk there, so its steps get no card
    if (g && this.level.goalCards && !this.carded.has(g.id) && !(g.until && this.fromRetrySpot)) {
      this.carded.add(g.id);
      this.queue.push({ goalCard: (this.goalText(g, this.tokens) ?? "").replace(/[:\s]*\d+:\d\d$/, ""), id: g.id });
      this.pump();
    }
    const t = g?.until ? { id: g.id, state: this.stepDone.has(g.id) ? "done" as const : "open" as const, label: g.label ?? "" } : g && this.tokens.find((x) => x.id === g.id);
    if (!t || t.state === "open") return;
    this.settled[this.turn] = t.state === "done" ? "earned" : "cracked";
    this.turn++;
    this.gap = GOAL_GAP_S;
    this.host.goalSettled(this.goalLabel(t.id) ?? t.label, t.state === "done");
    this.syncGoals(this.tokens);
  }
}

function matches(match: Readonly<Record<string, string | number | boolean>> | undefined, e: SimEvent): boolean {
  const r = e as unknown as Record<string, unknown>;
  return Object.entries(match ?? {}).every(([k, v]) => r[k] === v);
}
