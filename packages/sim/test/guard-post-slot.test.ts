import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FP, createSim, forceBuildPad, guardPost, outsideLines, type CaptureState, type ResidentState, type SimEvent } from "../src/index.js";
import { newResident } from "../src/systems/common.js";
import { hitGuard } from "../src/systems/guards.js";
import { LEVEL_4 } from "./helpers.js";

// outpost-ops#521 (S6, sim part). Three confirmed bugs in what a guard death leaves behind, each found by the trunk review or the S2 chain script:
//  1. a hired guard took post index (count of guards) - 1, so after a death it stood on a live guard's post and the dead guard's post stayed empty;
//  2. a new resident took slot index (residents.length), so after a death it shared a live resident's slot (two idle settlers on one ring spot);
//  3. a guard hired while its settler was still outside the wall (a walk-up) moved with boxedMove and slid along the wall to a corner for good.
// With no gap in the indexes every result equals the old formula, so nothing changes until a resident leaves.

type Loose = Record<string, any>;
const base = LEVEL_4 as Loose;
const DEF = "role.defender";

/** Level 4's layout with `guards` defenders (posts 0..n-1), housing equal to the people on it, no gate (settlers walk up), and the guard-death rule on. */
function make(guards: number, extraIdle = 0) {
  // the level's own idle people are dropped, so the only idle residents are the `guards` that become guards, `extraIdle` spares, and later the death settlers
  const people = [...(base.people as Loose[]).filter((p) => p.role !== "idle"), ...Array.from({ length: guards + extraIdle }, () => ({ role: "idle" }))];
  const sim = createSim({
    ...base, id: "test-guard-post-slot",
    params: { ...base.params, "housing.base": people.length },
    waves: [{ t: 9999, counts: { "hostile.swarmling": 1 } }],
    people,
    entities: base.entities.filter((e: Loose) => e.type !== "struct.gate"),
  } as never);
  const st = sim.state as Loose, cp = sim.compiled as Loose;
  expect(cp.defense.traits & 16).toBe(16);
  cp.roles[DEF].sortie = false;
  cp.roles[DEF].rally = false;
  const gs: ResidentState[] = [];
  for (const r of st.residents as ResidentState[]) {
    if (gs.length < guards && r.role === "idle") { r.role = DEF; r.assign = { from: null, to: null, node: null, post: gs.length }; gs.push(r); }
  }
  st.player.pos = { x: gs[0]!.pos.x + 900 * FP, y: gs[0]!.pos.y }; // far from every guard
  return { sim, st, cp, gs };
}

const kill = (sim: ReturnType<typeof createSim>, g: ResidentState): SimEvent[] => {
  const out: SimEvent[] = [];
  hitGuard(sim.state, sim.compiled, g, 99, out);
  return out;
};
const tick = (sim: ReturnType<typeof createSim>): SimEvent[] => sim.step({ dx: 0, dy: 0 });
/** Pays the guard hire pad with the commander on it; the pad takes the nearest idle resident. */
function hire(sim: ReturnType<typeof createSim>): Extract<SimEvent, { t: "hired" }> {
  const st = sim.state as Loose;
  st.pads.find((p: Loose) => p.id === "barracks").done = true;
  const pad = st.pads.find((p: Loose) => p.id === "train");
  st.player.pos = { x: pad.pos.x + 400 * FP, y: pad.pos.y }; // a purchase makes the commander leave the pad: step off before the next one
  for (let i = 0; i < 3; i++) tick(sim);
  st.player.pos = { ...pad.pos };
  st.currency = 50;
  const seen = new Set<string>();
  for (let i = 0; i < 400; i++) {
    const ev = tick(sim);
    const h = ev.find((e) => e.t === "hired");
    if (h) return h as Extract<SimEvent, { t: "hired" }>;
    for (const e of ev) if (e.t === "hint") seen.add(JSON.stringify(e));
  }
  throw new Error(`no hire; hints ${[...seen].join(" ")}; pad ${JSON.stringify({ done: st.pads.find((p: Loose) => p.id === "train").done, paid: st.pads.find((p: Loose) => p.id === "train").paid })}; idle ${st.residents.filter((r: ResidentState) => r.status === "ok" && r.role === "idle").length}`);
}
const guardsOf = (st: Loose): ResidentState[] => st.residents.filter((r: ResidentState) => r.role === DEF);
const postsOf = (st: Loose): number[] => guardsOf(st).map((r) => r.assign.post as number).sort((a, b) => a - b);

describe("bug 1: a hired guard takes the lowest post no live guard holds", () => {
  it("no gap: the next hire takes the next index, exactly the old formula (count - 1)", () => {
    const { sim, st } = make(2, 1);
    expect(postsOf(st)).toEqual([0, 1]);
    hire(sim);
    expect(postsOf(st)).toEqual([0, 1, 2]);
  });

  it("post 0 dies, the settler is hired: the new guard takes post 0, not a second guard on post 2", () => {
    const { sim, st, gs } = make(3);
    kill(sim, gs[0]!);
    tick(sim); // the walk-up settler moves into the dead guard's slot
    expect(postsOf(st)).toEqual([1, 2]);
    const h = hire(sim);
    expect(postsOf(st)).toEqual([0, 1, 2]); // before the fix: 1, 2, 2
    expect(st.residents.find((r: ResidentState) => r.id === h.resident).assign.post).toBe(0);
  });

  it("a gap in the middle is refilled, and two deaths refill both, lowest first", () => {
    const { sim, st, gs } = make(3);
    kill(sim, gs[1]!);
    tick(sim);
    const first = hire(sim);
    expect(st.residents.find((r: ResidentState) => r.id === first.resident).assign.post).toBe(1);
    expect(postsOf(st)).toEqual([0, 1, 2]);
    kill(sim, gs[2]!);
    kill(sim, gs[0]!);
    tick(sim);
    const a = hire(sim), b = hire(sim);
    expect([a, b].map((h) => st.residents.find((r: ResidentState) => r.id === h.resident).assign.post)).toEqual([0, 2]);
    expect(postsOf(st)).toEqual([0, 1, 2]);
  });

  it("a crew pod's recruit (housing.ts) takes the free post too", () => {
    const { sim, st, gs } = make(3);
    kill(sim, gs[0]!);
    tick(sim);
    expect(postsOf(st)).toEqual([1, 2]);
    const pod: CaptureState = {
      id: 99, type: "capture.recruit_container", pos: { x: st.core.pos.x, y: st.core.pos.y }, state: "releasing", timer: 1, freezeTicks: 0,
      joins: { role: DEF, from: null, to: null, node: null },
    };
    st.captures.push(pod);
    st.currency = 0;
    tick(sim);
    expect(guardsOf(st)).toHaveLength(3);
    expect(postsOf(st)).toEqual([0, 1, 2]); // before the fix: 1, 2, 2
  });
});

describe("bug 2: a new resident takes the lowest slot no live resident holds", () => {
  const slots = (st: Loose): number[] => st.residents.map((r: ResidentState) => r.slot);

  it("no gap: the slot is the resident count, exactly the old formula", () => {
    const { st } = make(2);
    const n = st.residents.length;
    expect(slots(st).slice().sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i));
    expect(newResident(st as never, st.core.pos, "idle", "ok").slot).toBe(n);
  });

  it("after a death the walk-up settler takes the freed slot, so no two residents share one", () => {
    const { sim, st, gs } = make(3);
    const freed = gs[0]!.slot;
    kill(sim, gs[0]!);
    const settler = st.residents.find((r: ResidentState) => r.origin === "walkup") as ResidentState;
    expect(settler.slot).toBe(freed); // before the fix: the resident count, which a live resident already holds
    expect(new Set(slots(st)).size).toBe(st.residents.length);
  });

  it("through repeated deaths and settlers every slot stays distinct", () => {
    const { sim, st, gs } = make(3);
    for (let k = 0; k < 3; k++) {
      kill(sim, gs[k]!);
      tick(sim);
      expect(new Set(slots(st)).size).toBe(st.residents.length);
    }
    // a hired replacement dies again: the second-generation settler still gets a free slot
    const h = hire(sim);
    kill(sim, st.residents.find((r: ResidentState) => r.id === h.resident));
    tick(sim);
    expect(new Set(slots(st)).size).toBe(st.residents.length);
  });
});

describe("bug 3: a guard that is outside the wall reaches its post through a gate", () => {
  const L10 = "levels/packs/s1/s1-L010.json";
  function walledGuard(sortie: boolean) {
    const lv = JSON.parse(readFileSync(L10, "utf8"));
    delete lv.params["combat.traits"]; // the pack file still carries the old level param, which Manifest parsing rejects (the generator strips it)
    ((lv.waves ?? []) as Loose[]).forEach((w, i) => { w.t = 99999 + i; }); // nothing hostile on the map
    const sim = createSim(lv);
    const st = sim.state as Loose, cp = sim.compiled as Loose;
    cp.roles[DEF].sortie = sortie;
    cp.roles[DEF].rally = false;
    const barracks = st.pads.find((p: Loose) => p.id === "barracks");
    if (barracks) barracks.done = true;
    forceBuildPad(sim.state as never, sim.compiled as never, "train"); // hires the nearest idle resident, as the pad does
    const g = guardsOf(st)[0];
    if (!g) throw new Error("no guard hired");
    // the walk-up spawn: just past the south map edge at the core's x, the spot the S2 chain script found stuck at a corner
    g.pos = { x: st.core.pos.x, y: cp.map.h + cp.residents.walkUpOffsetY };
    return { sim, st, cp, g };
  }

  for (const sortie of [true, false]) {
    it(`reaches its post from outside the wall (role.sortie ${sortie}): in, within the arrive range of the post, nowhere near a corner`, () => {
      const { sim, st, cp, g } = walledGuard(sortie);
      expect(st.barriers.length).toBeGreaterThan(0);
      expect(outsideLines(st as never, g.pos)).toBe(true);
      const post = guardPost(st as never, cp as never, g.assign.post ?? 0, null);
      let at = -1;
      for (let i = 0; i < 90 * 30 && at < 0; i++) {
        tick(sim);
        if (Math.hypot(g.pos.x - post.x, g.pos.y - post.y) < cp.residents.arrive) at = i;
      }
      expect(at).toBeGreaterThanOrEqual(0); // before the fix: stuck at the south wall's corner for the whole 90 s
      expect(outsideLines(st as never, g.pos)).toBe(false);
    });
  }
});
