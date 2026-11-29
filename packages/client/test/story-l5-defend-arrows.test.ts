import { describe, expect, it, vi } from "vitest";
import { FP, type SimEvent, type State } from "@fo/sim";
import { marsGreenhouse, type SkinStory, type StoryLevel } from "@fo/skins";
import { StoryDirector, type StoryHost, type StoryView } from "../src/story/director.js";

// outpost-ops#483: while a defend goal is active on story Level 5 the arrows lead to the road beside the turret, never to the gate.
// The REAL guideRules run here; the cues are cut down to the ones that set the arrows (the full cues need lines tapped through).

const real = marsGreenhouse.story!.levels["story-L005"]!;
const ROAD = { x: 760, y: 727 }, GATE = { x: 490, y: 728 }, PAD = { x: 555, y: 840 }, RHEE = { x: 300, y: 300 };
const fp = (v: number): number => Math.round(v * FP);

// the cues that move the arrows, as in the level: the gate arrows once the settlers are at the gate; the train goal opening with wave 2
const cues: StoryLevel["cues"] = [
  { on: { start: true }, do: [{ guide: true, to: { at: [760, 727] } }] },
  { on: { goal: "turret", is: "done" }, do: [{ guide: true }] },
  { on: { event: "gate_arrival" }, do: [{ guide: true, to: { entity: "gate" } }] },
  { id: "arrived", on: { goal: "arrive", is: "done" }, do: [] },
  { id: "wave2", on: { event: "wave_started", match: { idx: 2 } }, do: [] },
  { id: "trainOpen", on: { event: "wave_started", match: { idx: 2 }, after: "arrived" }, do: [] },
  { id: "trainOpenLate", on: { goal: "arrive", is: "done", after: "wave2" }, unless: "trainOpen", do: [] },
];
const level: StoryLevel = { goals: real.goals, ...(real.guideRules ? { guideRules: real.guideRules } : {}), cues };

interface Sit { raiders?: number; hp?: number; carry?: number; done?: string[]; trainPad?: boolean }
const state = (s: Sit = {}): State => ({
  tick: 0, over: false, stats: {}, currency: 0, captures: [], drops: [], converters: [],
  player: { pos: { x: fp(500), y: fp(700) }, stack: Array<string>(s.carry ?? 0).fill("res.salvage"), hp: s.hp ?? 10 },
  objectives: (s.done ?? []).map((id) => ({ id, done: true })),
  hostiles: Array.from({ length: s.raiders ?? 0 }, () => ({ pos: { x: fp(900), y: fp(700) } })),
  pads: [{ id: "train", visible: !!s.trainPad, locked: false, pos: { x: fp(PAD.x), y: fp(PAD.y) } }],
  residents: [{ id: 1, role: "role.medic", status: "ok", origin: "start", pos: { x: fp(RHEE.x), y: fp(RHEE.y) } }],
}) as unknown as State;

function run() {
  vi.useFakeTimers();
  const view: StoryView = { line: () => {}, clearLine: () => {}, card: () => {}, clearCard: () => {}, onTap: () => {}, prompt: () => {}, clearPrompt: () => {}, hud: () => {}, goals: () => {}, dispose: () => {} };
  const host: StoryHost = { cam: { x: 0, y: 0, zoom: 1, follow: true }, entityAt: (id) => (id === "gate" ? GATE : id === "train" ? PAD : null), film: () => Promise.resolve(), retry: vi.fn(), goalSettled: vi.fn() };
  const story: SkinStory = { ui: { missed: "", tryAgain: "", keepPlaying: "", seeResults: "", tapToContinue: "" }, speakers: { commander: { name: "C" } }, levels: { x: level } };
  const d = new StoryDirector(story, level, view, host, false);
  let cur = state();
  const at = (s: Sit): { x: number; y: number } | null => { cur = state(s); d.update(16, cur); return d.world.guideTo; };
  const ev = (e: unknown, s: Sit = {}): void => { cur = state(s); d.onEvent(e as SimEvent, cur); d.update(16, cur); };
  return { d, at, ev };
}

describe("story Level 5 arrows during a defend phase (outpost-ops#483)", () => {
  it("wave 2 comes while the settlers wait at the gate: the arrows go to the road, then back to the gate once it is clear", () => {
    const h = run();
    h.at({});
    h.ev({ t: "gate_arrival" }, { done: ["turret"] });
    expect(h.at({ done: ["turret"] })).toEqual(GATE);
    // wave 2 starts with the settlers still outside
    h.ev({ t: "wave_started", idx: 2 }, { done: ["turret"], raiders: 6 });
    expect(h.at({ done: ["turret"], raiders: 6 })).toEqual(ROAD);
    expect(h.at({ done: ["turret"] })).toEqual(GATE);
    vi.useRealTimers();
  });
  it("every wave, before and after the settlers: raiders alive never sends the arrows to the gate", () => {
    const h = run();
    h.at({});
    h.ev({ t: "gate_arrival" }, { done: ["turret"] });
    for (const idx of [2, 3]) {
      h.ev({ t: "wave_started", idx }, { done: ["turret"], raiders: 8 });
      expect(h.at({ done: ["turret"], raiders: 8 })).not.toEqual(GATE);
    }
    // settlers in, the guard goal open: waves 2 and 3 again (the arrows may lead to scrap or the guard pad, not the gate)
    h.ev({ t: "gate_admitted" }, { done: ["turret", "arrive"] });
    for (const s of [{ raiders: 5 }, { raiders: 5, carry: 5, trainPad: true }]) {
      expect(h.at({ done: ["turret", "arrive"], ...s })).not.toEqual(GATE);
    }
    vi.useRealTimers();
  });
  it("low health goes to Rhee ahead of the road, and the road holds while raiders are about", () => {
    const h = run();
    h.at({});
    h.ev({ t: "gate_arrival" }, { done: ["turret"] });
    expect(h.at({ done: ["turret"], raiders: 6, hp: 4 })).toEqual(RHEE);
    expect(h.at({ done: ["turret"], raiders: 6 })).toEqual(ROAD);
    vi.useRealTimers();
  });
  it("guard goal open: carrying the price goes to the guard pad, hurt goes to Rhee, otherwise the road when no scrap is left", () => {
    const h = run();
    const done = ["turret", "arrive"];
    h.ev({ t: "objective", id: "arrive", done: true }, { done });
    h.ev({ t: "wave_started", idx: 2 }, { done, raiders: 6 });
    h.at({ done, raiders: 6 });
    expect(h.at({ done, raiders: 6, carry: 5, trainPad: true })).toEqual(PAD);
    expect(h.at({ done, raiders: 6, carry: 5, trainPad: true, hp: 3 })).toEqual(RHEE);
    expect(h.at({ done, raiders: 6 })).toEqual(ROAD);
    vi.useRealTimers();
  });
});
