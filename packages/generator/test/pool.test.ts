import { describe, expect, it } from "vitest";
import genData from "../data/generator.json";
import { GEN } from "../src/build.js";
import { assignPool, bandHalf, poolFits, type PoolEntry, type PoolSlot } from "../src/index.js";

const slot = (index: number, o: Partial<PoolSlot> = {}): PoolSlot =>
  ({ index, family: "shelter", secondary: null, goal: "house_all", features: ["housing"], target: 0.3, funThreshold: GEN.search.funThreshold, ...o });
const entry = (ref: string, D: number, o: Partial<PoolEntry> = {}): PoolEntry =>
  ({ ref, manifest: `${ref}.json`, family: "shelter", secondary: null, goal: "house_all", features: ["housing"], D, F: GEN.search.funThreshold + 0.1, passedGates: true, ...o });

describe("pool and place (outpost-ops#254)", () => {
  const half = bandHalf(GEN.search.band, "shelter");

  it("fills the slot that matches the level's family, goal and D", () => {
    const slots = [slot(6, { target: 0.2 }), slot(7, { family: "rescue", goal: "crates", features: ["crates"], target: 0.3 }), slot(8, { target: 0.4 })];
    const pool = [entry("a", 0.41), entry("b", 0.2), entry("c", 0.3, { family: "rescue", goal: "crates", features: ["crates"] })];
    const out = assignPool(slots, pool);
    expect(out.assignments.map((a) => [a.index, a.ref])).toEqual([[6, "b"], [7, "c"], [8, "a"]]);
    expect(out.empty).toEqual([]);
  });

  it("never places a level outside the slot's band, of another family, goal, mechanics or below the fun bar, or that failed a gate", () => {
    const s = slot(9, { target: 0.3 });
    const bad = [
      entry("far", 0.3 + half + 0.01),
      entry("low", 0.3 - half - 0.01),
      entry("fam", 0.3, { family: "harvest" }),
      entry("sec", 0.3, { secondary: "harvest" }),
      entry("goal", 0.3, { goal: "core_level" }),
      entry("feat", 0.3, { features: ["housing", "gate_arrivals"] }),
      entry("fun", 0.3, { F: GEN.search.funThreshold - 0.01 }),
      entry("gate", 0.3, { passedGates: false }),
    ];
    for (const e of bad) expect(poolFits(s, e)).toBe(false);
    const out = assignPool([s], bad);
    expect(out.assignments).toEqual([]);
    expect(out.empty).toEqual([9]);
    // the band edge still counts as inside
    expect(assignPool([s], [entry("edge", 0.3 + half)]).assignments.map((a) => a.ref)).toEqual(["edge"]);
  });

  it("uses each level once, nearest D first, and leaves the rest of the slots empty", () => {
    const slots = [slot(10, { target: 0.3 }), slot(11, { target: 0.31 }), slot(12, { target: 0.32 })];
    const out = assignPool(slots, [entry("x", 0.31), entry("y", 0.3)]);
    expect(out.assignments.map((a) => [a.index, a.ref])).toEqual([[10, "y"], [11, "x"]]);
    expect(new Set(out.assignments.map((a) => a.ref)).size).toBe(out.assignments.length);
    expect(out.empty).toEqual([12]);
  });

  it("is deterministic whatever the input order; equal gaps break by slot index, then ref", () => {
    const slots = [slot(14, { target: 0.3 }), slot(13, { target: 0.3 })];
    const pool = [entry("q", 0.32), entry("p", 0.28)];
    const a = assignPool(slots, pool), b = assignPool([...slots].reverse(), [...pool].reverse());
    expect(a).toEqual(b);
    expect(a.assignments.map((x) => [x.index, x.ref])).toEqual([[13, "p"], [14, "q"]]);
  });

  it("reads the gates from data/generator.json and leaves them as they are", () => {
    expect(GEN.search.band).toEqual(genData.search.band);
    expect(GEN.search.funThreshold).toBe(genData.search.funThreshold);
    // the default band is the family's search.band entry: a defend slot takes a gap a shelter slot refuses
    const gap = (bandHalf(GEN.search.band, "shelter") + bandHalf(GEN.search.band, "defend")) / 2;
    expect(bandHalf(GEN.search.band, "defend")).toBeGreaterThan(bandHalf(GEN.search.band, "shelter"));
    const d = slot(15, { family: "defend", goal: "turret_level", features: [] }), sh = slot(16, { features: [] });
    expect(poolFits(d, entry("d", 0.3 + gap, { family: "defend", goal: "turret_level", features: [] }))).toBe(true);
    expect(poolFits(sh, entry("s", 0.3 + gap, { features: [] }))).toBe(false);
    // the slot's own fun bar applies, never a lower one
    expect(poolFits(slot(17, { funThreshold: 0.6 }), entry("f", 0.3, { F: 0.55 }))).toBe(false);
  });
});
