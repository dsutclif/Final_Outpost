import { CONTENT_VERSION } from "@fo/content";
import { ENGINE_VERSION, FP, TPS, createSim } from "@fo/sim";
import { marsGreenhouse } from "@fo/skins";
import { AnimationClip, Bone, Group, NumberKeyframeTrack, type Object3D } from "three";
import { describe, expect, it, vi } from "vitest";
import level1 from "../../../levels/golden/proto-L001.json";

// The commander's rig with his real clip names and lengths, so the real renderer drives the real Rigged class headless.
const clip = (name: string, s: number): AnimationClip => new AnimationClip(name, s, [new NumberKeyframeTrack("hips.position[x]", [0, s], [0, 1])]);
vi.mock("../src/assets/meshy.js", async (real) => {
  const mod = await real<typeof import("../src/assets/meshy.js")>();
  const e = mod.meshyCharacters().find((m) => m.id === "unit.player")!;
  const scene = new Group(), hips = new Bone();
  hips.name = "hips";
  scene.add(hips);
  const lengths: Record<string, number> = { fall: 1.27, getup: 2.58 };
  const clips = [...new Set(Object.values(e.clips ?? {}))].map((n) => clip(n, lengths[Object.keys(e.clips!).find((k) => e.clips![k] === n)!] ?? 1));
  return { ...mod, meshyRig: (f: string) => (f === e.file ? { scene, clips } : mod.meshyRig(f)) };
});
const { Renderer3D } = await import("../src/renderer.js");
const { createCamera } = await import("../src/index.js");

function mount(): HTMLElement {
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get: (t, k) => (k in t ? t[k] : () => (k === "measureText" ? { width: 40 } : undefined)),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const el = (): Record<string, unknown> => ({
    style: {}, className: "", textContent: "", width: 0, height: 0, clientWidth: 390, clientHeight: 780,
    appendChild: () => undefined, remove: () => undefined, getContext: () => ctx,
    getBoundingClientRect: () => ({ width: 390, height: 780 }), ownerDocument: { createElement: () => el() },
  });
  return el() as unknown as HTMLElement;
}
const gl = () => ({
  domElement: { remove: () => undefined }, info: { render: { calls: 0, triangles: 0 } }, shadowMap: { enabled: false, type: 0 },
  outputColorSpace: "srgb", toneMapping: 0, toneMappingExposure: 1,
  setPixelRatio: () => undefined, setSize: () => undefined, render: () => undefined, forceContextLoss: () => undefined, dispose: () => undefined,
}) as never;

/** Knock him down, walk him as soon as the sim allows, and return how far off the sim he is drawn, per frame, from then on. */
function walkOff(fps: number, mode: "stun" | "medic"): { gaps: number[]; walked: number; pinned: boolean } {
  let now = 0, owed = 0;
  const r = new Renderer3D({ now: () => now, dpr: () => 2, createGL: gl, quality: "medium" });
  const sim = createSim({ ...level1, engineVersion: ENGINE_VERSION, contentVersion: CONTENT_VERSION });
  r.init(sim.compiled.manifest, marsGreenhouse, mount());
  const cam = createCamera(), p = sim.state.player;
  const inner = r as unknown as { rigged: { rootOf(k: string): Object3D | undefined; downed(k: string): boolean }; interp: { pos(k: string, v: unknown, a: number): { x: number; y: number } } };
  const frame = (walk: boolean): number => {
    now += 1000 / fps;
    // the app's loop: whole ticks owed for the frame's time, five at most
    owed = Math.min(5, owed + TPS / fps);
    for (; owed >= 1 - 1e-6; owed--) sim.step({ dx: walk ? FP : 0, dy: 0 });
    const a = Math.max(0, owed);
    r.sync(sim.state, a, cam);
    const at = inner.rigged.rootOf("player")!.position, want = inner.interp.pos("player", p.pos, a);
    return Math.hypot(at.x - want.x, at.z - want.y);
  };
  for (let i = 0; i < fps / 2; i++) frame(false);
  if (mode === "stun") { p.stun = 2 * TPS; p.stunSlow = 0; } else p.down = 0;
  for (let i = 0; i < Math.ceil(2.2 * fps) && (mode === "medic" || p.stun > 0); i++) frame(false);
  if (mode === "medic") delete p.down;
  const pinned = inner.rigged.downed("player"), from = p.pos.x;
  const gaps = Array.from({ length: fps }, () => frame(true));
  const walked = Math.abs(p.pos.x - from) / FP;
  r.dispose();
  return { gaps, walked, pinned };
}

describe("the commander is drawn where the sim has him as soon as he walks off his fall spot", () => {
  it.each([[6, "stun"], [30, "stun"], [6, "medic"], [30, "medic"]] as const)("%i fps, %s", (fps, mode) => {
    const { gaps, walked, pinned } = walkOff(fps, mode);
    if (fps === 6 || mode === "medic") expect(pinned).toBe(true); // the get-up is still to finish: the case under test
    expect(walked).toBeGreaterThan(40);
    expect(Math.max(...gaps.slice(1))).toBeLessThan(0.01);
  });
});
