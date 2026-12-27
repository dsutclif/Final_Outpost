import type { Object3D } from "three";
import type { CameraBeat, FallScene, KneelScene, RidgeSide, SceneHold, ShownModel, StoryPresentation, StoryVehicleSpec, TallySlots } from "../contract.js";
import { StoryProps } from "./storyprop.js";
import type { RideExit } from "./selaride.js";
import type { Interp } from "../interp.js";
import type { CoreSpirit } from "./corespirit.js";
import { screenAxes, type StoryLights } from "./storylights.js";

// The story director's face of the renderer: world-unit calls in, StoryLights and CoreSpirit calls
// out, with the pulse cap applied. Plan C ranks: 1 goal light, 2 pods, 3 lamps and windows, 4 ground
// dots, 5 cloud; at most two of them pulse at once, the lowest ranks win. The ridge always shows.
// Holds state and does no drawing of its own, so it runs in tests without a GL context.

const MAX_PULSES = 2;
const FLASH_S = 0.42;

export class StoryPresent implements StoryPresentation {
  private dotPts: readonly { x: number; z: number }[] | null = null;
  private dotOpts: { period?: number; lit?: boolean; together?: boolean } = {};
  private readonly podDim = new Map<string, number>();
  private readonly lamps = new Map<string, { goal: boolean; k: number }>();
  private ridgeSide: RidgeSide | null = null;
  private ridgeK = 0;
  ridgeGlow: { side: RidgeSide; k: number } | null = null;
  private slow: { period: number; k: number } | null = null;
  private flash: { at: number | null; n: number } | null = null;
  /** Build ghosts for the renderer to place. */
  ghostList: readonly { id: string; x: number; z: number; build?: string | undefined; price: number }[] = [];
  private target: number | null = null;
  private cur = 0;
  private snapNow = false;
  private beatReq: (CameraBeat & { until: number }) | null = null;
  private spiritState = "off";
  private now = 0;
  /** Ranks (1-5) allowed to pulse this frame; set by frame(). */
  allowed = new Set<number>([1, 2, 3, 4, 5]);
  /** Entities the renderer keeps solid (see StoryPresentation.solid). */
  solidIds: ReadonlySet<string> = new Set();
  private follow: { right: number; up: number; lag: number; height: number; size: number; glow?: number } | null = null;
  private cloudAt: { x: number; z: number; h: number; k: number } | null = null;

  /** `home`: where the cloud floats over the reactor, and its height there. */
  constructor(private readonly lights: StoryLights, private readonly cloud: CoreSpirit, private readonly home: { x: number; z: number; h: number } = { x: 0, z: 0, h: 0 }, private readonly movers?: Interp) {}

  /** The story's scene mode (see StoryPresentation.scene). */
  scene: SceneHold | null = null;
  kioskLit = true;
  kioskRestore: number | null = null;
  actor(key: string, to: { x: number; z: number } | null, opts?: { from?: { x: number; z: number }; face?: boolean }): void {
    this.movers?.stage(key, to ? { x: to.x, y: to.z } : null, { ...(opts?.from ? { from: { x: opts.from.x, y: opts.from.z } } : {}), ...(opts?.face ? { face: true } : {}) });
  }
  /** Where the talker's spotlight stands (StoryPresentation.spot); the renderer reads it each frame. */
  spotAt: { x: number; z: number } | null = null;
  spot(at: { x: number; z: number } | null): void { this.spotAt = at; }
  /** The two characters talking now (StoryPresentation.converse). */
  private pair: { a: { key: string; x: number; z: number }; b: { key: string; x: number; z: number } } | null = null;
  converse(pair: { a: { key: string; x: number; z: number }; b: { key: string; x: number; z: number } } | null): void { this.pair = pair; }
  /** Where `key` must look now: the other one of the pair they are talking with, or null. */
  faceFor(key: string): { x: number; z: number } | null {
    const p = this.pair;
    if (!p) return null;
    const other = p.a.key === key ? p.b : p.b.key === key ? p.a : null;
    if (!other) return null;
    // a trader still in her buggy (or stepping out) stands where her figure is drawn, not at the buggy's park point
    const root = other.key.startsWith("ride:") ? this.props.riderRoot(Number(other.key.slice(5))) : null;
    return root ? { x: root.position.x, z: root.position.z } : { x: other.x, z: other.z };
  }
  actorAt(key: string): { x: number; z: number } | null {
    const p = this.movers?.pos(key, { x: Number.NaN, y: Number.NaN }, 1);
    return p && Number.isFinite(p.x) ? { x: p.x, z: p.y } : null;
  }

  private readonly props = new StoryProps((o) => this.lights.attach(o), (o) => this.lights.detach(o));
  vehicle(id: string, spec: StoryVehicleSpec | null): void { this.props.vehicle(id, spec); }
  vehicleShown(id: string): ShownModel | null { return this.props.shown(id); }
  riderFigure(id: number): Object3D | null { return this.props.riderFigure(id); }
  /** Where a caption for customer `id` sits while she rides (see StoryProps.riderRoot). */
  riderRoot(id: number): Object3D | null { return this.props.riderRoot(id); }
  /** Captures hidden by a manifest `hiddenUntil` are drawn dark where they lie; the renderer reads it. */
  darkShown = false;
  showDark(on: boolean): void { this.darkShown = on; }

  /** True while customer `id` is still in a vehicle or climbing out of it (her figure is drawn by StoryProps, not the renderer). */
  riding(id: number, model: string | undefined, height: number, out: RideExit, leaving = false): boolean { return this.props.riding(id, model, height, out, leaving); }

  /** Unbuilt wall lines are drawn unless a story level turns them off. */
  marksOn = true;
  wallMarks(on: boolean): void { this.marksOn = on; }
  solid(ids: readonly string[]): void { this.solidIds = new Set(ids); }
  /** Customers drawn with their own model (customer id to model id); the renderer reads it. */
  customerModels = new Map<number, string>();
  customerModel(id: number, model: string): void { this.customerModels.set(id, model); this.props.models = this.customerModels; }
  /** Hostile kinds drawn with another model once they break off (kind to model id); the renderer reads it. */
  fleeingModels = new Map<string, string>();
  fleeingModel(kind: string, model: string): void { this.fleeingModels.set(kind, model); }
  /** Dropped captures show before they are revealed; the renderer reads it. */
  droppedShown = false;
  /** A fall to film (story `fall`), waiting for the renderer to take it; it answers through `done`. */
  fallReq: { o: FallScene; done: (ok: boolean) => void } | null = null;
  fall(o: FallScene): Promise<boolean> {
    this.fallReq?.done(false);
    return new Promise((done) => { this.fallReq = { o, done }; });
  }
  /** A kneel-and-lift to stage (story `kneel`), waiting for the renderer to take it; it answers through `done`. */
  kneelReq: { o: KneelScene; done: (ok: boolean) => void } | null = null;
  kneel(o: KneelScene): Promise<boolean> {
    this.kneelReq?.done(false);
    return new Promise((done) => { this.kneelReq = { o, done }; });
  }
  showDropped(on: boolean): void { this.droppedShown = on; }

  readonly spirit: StoryPresentation["spirit"] = {
    setState: (s) => { this.spiritState = s; this.cloud.setState(s); },
    setStrength: (k) => this.cloud.setStrength(k),
    bloom: () => { this.spiritState = "idle"; this.cloud.bloom(); },
    follow: (f) => { this.follow = f; },
  };

  dots(pts: readonly { x: number; z: number }[] | null, opts: { period?: number; lit?: boolean; together?: boolean } = {}): void {
    this.dotPts = pts && pts.length ? pts : null;
    this.dotOpts = opts;
    if (!this.dotPts) this.lights.groundDots([], 0);
  }
  pod(id: string, x: number, z: number, kind: "old" | "crew", dim: number, beam = true): void {
    if (dim < 0) this.podDim.delete(id); else this.podDim.set(id, dim);
    this.lights.pod(id, x, z, kind, dim, beam);
  }
  light(id: string, x: number, y: number, z: number, kind: "lamp" | "goal", intensity: number, goalColor?: string): void {
    this.lights.light(id, x, y, z, kind, intensity, goalColor);
    this.lamps.set(id, { goal: kind === "goal", k: this.lamps.get(id)?.k ?? 1 });
  }
  lightLevel(id: string, k: number): void {
    const l = this.lamps.get(id);
    if (l) l.k = Math.max(0, Math.min(1, k));
  }
  flashLight(id: string, len = 1.2): void { this.lights.flashLight(id, this.now, len); }
  removeLight(id: string): void { this.lights.removeLight(id); this.lamps.delete(id); }
  tally(x: number, y: number, z: number, slots: TallySlots | null, scale = 1): void { this.lights.tally(x, y, z, slots, undefined, scale); }
  ridge(side: RidgeSide | null, k = 1): void { this.ridgeSide = side; this.ridgeK = side ? k : 0; this.slow = null; }
  ridgeSlow(side: RidgeSide | null, period: number, k: number): void { this.ridgeSide = side; this.ridgeK = 0; this.slow = side ? { period, k } : null; }
  ridgeFlash(n: number): void { this.flash = { at: null, n }; }
  ghosts(list: readonly { id: string; x: number; z: number; build?: string | undefined; price: number }[]): void { this.ghostList = list; }
  lighting(progress: number | null, snap = false): void { this.target = progress === null ? null : Math.max(-2, Math.min(1, progress)); this.snapNow = snap; }
  beat(b: Omit<CameraBeat, "seconds"> & { seconds?: number } | null): void {
    this.beatReq = b ? { ...b, seconds: b.seconds ?? 2, until: this.now + (b.seconds ?? 2) } : null;
  }

  /** The beat in force at time t (renderer clock), or null once it has run its seconds. */
  activeBeat(t: number): CameraBeat | null {
    if (this.beatReq && t >= this.beatReq.until) this.beatReq = null;
    return this.beatReq;
  }
  get beating(): boolean { return this.beatReq !== null; }
  /** Lighting progress wanted (null: story lighting off), eased toward by frame(). */
  get lightingNow(): number | null { return this.target === null ? null : this.cur; }
  /** The spirit's cloud is hidden this frame by the pulse cap. */
  get cloudSuppressed(): boolean { return !this.allowed.has(5) && (this.spiritState === "speaking" || this.spiritState === "pulse"); }

  /** Drift the cloud toward the hero's side (soft lag) or back over the reactor. */
  private moveCloud(dt: number, hero?: { x: number; z: number }): void {
    const cur = (this.cloudAt ??= { ...this.home, k: 1 });
    let tx = this.home.x, tz = this.home.z, th = this.home.h, tk = 1, lag = 0.8, glow = 0;
    if (this.follow && hero) {
      const a = screenAxes();
      tx = hero.x + a.right.x * this.follow.right + a.up.x * this.follow.up;
      tz = hero.z + a.right.z * this.follow.right + a.up.z * this.follow.up;
      th = this.follow.height;
      tk = this.follow.size;
      lag = Math.max(0.05, this.follow.lag);
      glow = this.follow.glow ?? 0;
    }
    const k = 1 - Math.exp(-dt / lag);
    cur.x += (tx - cur.x) * k; cur.z += (tz - cur.z) * k; cur.h += (th - cur.h) * k; cur.k += (tk - cur.k) * k;
    this.cloud.moveTo(cur.x, cur.z, cur.h, cur.k, glow);
  }

  /** The slow pulse follows the ground dots' own beat (cos cubed on the same clock); flashes ride over it. */
  private ridgeNow(t: number): number {
    let k = this.ridgeK;
    if (this.slow) k = Math.max(k, this.slow.k * Math.max(0, Math.cos((t / this.slow.period) * Math.PI * 2)) ** 3);
    if (this.flash) {
      this.flash.at ??= t;
      const u = (t - this.flash.at) / FLASH_S;
      if (u >= this.flash.n) this.flash = null;
      else k = Math.max(k, Math.sin((u % 1) * Math.PI));
    }
    return k;
  }

  /** Per frame: t seconds on the renderer clock, dt seconds since the last frame, and the camera view on the ground. */
  frame(t: number, dt: number, cx: number, cz: number, halfW: number, halfH: number, hero?: { x: number; z: number }): void {
    this.now = t;
    this.movers?.stepStaged(dt, !!this.scene, this.scene?.movers);
    this.moveCloud(dt, hero);
    // the tally is set from the sim position each tick; between ticks it rides the drawn hero, so it does not step against her
    if (hero) this.lights.tallyAt(hero.x, hero.z);
    if (this.target !== null) this.cur = this.snapNow ? this.target : this.cur + (this.target - this.cur) * Math.min(1, dt * 1.5);
    this.snapNow = false;
    this.lights.setProgress(this.cur);
    // who wants to pulse: the lowest two ranks win, the rest are held still
    const want = new Set<number>();
    for (const l of this.lamps.values()) if (l.k > 0) want.add(l.goal ? 1 : 3);
    for (const d of this.podDim.values()) if (d > 0) want.add(2);
    if (this.dotPts && this.dotOpts.lit !== false) want.add(4);
    if (this.spiritState === "speaking" || this.spiritState === "pulse") want.add(5);
    const order = [...want].sort((a, b) => a - b).slice(0, MAX_PULSES);
    this.allowed = new Set(order);
    for (const r of [1, 2, 3, 4, 5]) if (!want.has(r)) this.allowed.add(r);
    for (const [id, l] of this.lamps) this.lights.lightLevel(id, this.allowed.has(l.goal ? 1 : 3) ? l.k : 0);
    if (this.dotPts) this.lights.groundDots(this.dotPts, t, { ...this.dotOpts, lit: this.dotOpts.lit !== false && this.allowed.has(4) });
    this.lights.update(t);
    this.props.update(t, dt, !!this.scene && !this.scene.vehicles, (id) => this.faceFor(`ride:${id}`));
    this.ridgeGlow = this.ridgeSide ? { side: this.ridgeSide, k: this.ridgeNow(t) } : null;
    this.lights.ridgePulse("right", 0, cx, cz, halfW, halfH);
  }
}

