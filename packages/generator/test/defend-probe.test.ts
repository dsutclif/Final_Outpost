import { describe, expect, it } from "vitest";
import { content } from "@fo/content";
import { choiceMatters, holdFromShares, probeGrid, wholeLevelProbe } from "../src/defendProbe.js";

type Loose = Record<string, any>;
const t = "turrets_first", g = "guards_first", d = "drones_first";

describe("choiceMatters (defend counters step 0, outpost-ops#469)", () => {
  it("passes when the best strategy changes and every wave has a real spread", () => {
    const v = choiceMatters([
      { [t]: 2.0, [g]: 1.0, [d]: 1.2 },
      { [t]: 1.9, [g]: 1.3, [d]: 1.0 },
      { [t]: 1.0, [g]: 1.6, [d]: 1.1 },
      { [t]: 1.0, [g]: 1.5, [d]: 1.3 },
    ]);
    expect(v.pass).toBe(true);
    expect(v.bestCounts).toEqual({ [t]: 2, [g]: 2 });
    expect(v.verdict).toMatch(/^choice-matters PASS/);
  });

  it("fails when one strategy is best everywhere (the no-curve baseline)", () => {
    const v = choiceMatters([0, 1, 2, 3].map(() => ({ [t]: 2, [g]: 1, [d]: 1 })));
    expect(v.pass).toBe(false);
    expect(v.fails.join(" ")).toMatch(/best on 100%/);
    expect(v.fails.join(" ")).toMatch(/1 strategy is best/);
  });

  it("fails a single wave under 1.25 even when 70% of waves are strong", () => {
    const v = choiceMatters([
      { [t]: 2, [g]: 1, [d]: 1 }, { [t]: 2, [g]: 1, [d]: 1 }, { [t]: 1, [g]: 2, [d]: 1 }, { [t]: 1, [g]: 2, [d]: 1 },
      { [t]: 1, [g]: 1.5, [d]: 1 }, { [t]: 1, [g]: 1.5, [d]: 1 }, { [t]: 1.5, [g]: 1, [d]: 1 }, { [t]: 1.2, [g]: 1, [d]: 1 },
      { [t]: 1, [g]: 1, [d]: 1.6 }, { [t]: 1, [g]: 1, [d]: 1.6 },
    ]);
    expect(v.strongShare).toBeCloseTo(0.9);
    expect(v.minRatio).toBeCloseTo(1.2);
    expect(v.pass).toBe(false);
    expect(v.fails).toHaveLength(1);
  });

  it("needs 70% of waves at 1.4+ (69% fails, 70% passes)", () => {
    const strong = (s: string): Loose => ({ [t]: 1, [g]: 1, [d]: 1, [s]: 1.5 });
    const weak = (s: string): Loose => ({ [t]: 1, [g]: 1, [d]: 1, [s]: 1.3 });
    const ten = [strong(t), strong(t), strong(t), strong(g), strong(g), strong(g), strong(d), weak(d), weak(d), weak(t)];
    expect(choiceMatters(ten).strongShare).toBeCloseTo(0.7);
    expect(choiceMatters(ten).pass).toBe(true);
    const fails = choiceMatters([...ten.slice(0, 6), weak(d), weak(d), weak(d), weak(t)]);
    expect(fails.pass).toBe(false);
  });

  it("a tie at the top credits no strategy and the ratio of all-equal holds is 1", () => {
    const v = choiceMatters([{ [t]: 2.5, [g]: 2.5, [d]: 2.5 }, { [t]: 2, [g]: 2, [d]: 1 }]);
    expect(v.rows[0]!.best).toBeNull();
    expect(v.rows[0]!.ratio).toBe(1);
    expect(v.rows[1]!.best).toBeNull();
    expect(v.bestCounts).toEqual({});
    expect(v.pass).toBe(false);
  });

  it("no strategy best on more than 60%", () => {
    const v = choiceMatters([
      { [t]: 2, [g]: 1, [d]: 1 }, { [t]: 2, [g]: 1, [d]: 1 }, { [t]: 2, [g]: 1, [d]: 1 }, { [t]: 2, [g]: 1, [d]: 1 },
      { [t]: 1, [g]: 2, [d]: 1 }, { [t]: 1, [g]: 2, [d]: 1 },
    ]);
    expect(v.fails.join(" ")).toMatch(/67%/);
    expect(v.pass).toBe(false);
  });
});

describe("holdFromShares", () => {
  const grid = probeGrid(0.4, 2.5, 6);
  it("grid is 0.4..2.5 geometric", () => {
    expect(grid[0]).toBeCloseTo(0.4);
    expect(grid[5]).toBeCloseTo(2.5);
    expect(grid[3]! / grid[2]!).toBeCloseTo(grid[1]! / grid[0]!);
  });
  it("censors both ends and interpolates the 1/2 crossing", () => {
    expect(holdFromShares(grid, [0.25, 0, 0, 0, 0, 0]).censored).toBe("lo");
    expect(holdFromShares(grid, [1, 1, 1, 1, 1, 0.75]).censored).toBe("hi");
    const h = holdFromShares(grid, [1, 1, 1, 0, 0, 0]);
    expect(h.censored).toBeNull();
    expect(h.hold).toBeCloseTo(Math.sqrt(grid[2]! * grid[3]!));
  });
  it("a non-monotone dip is pooled", () => {
    expect(holdFromShares(grid, [1, 0.25, 1, 0, 0, 0]).hold).toBeGreaterThan(grid[1]!);
  });
});

describe("wholeLevelProbe (stub play)", () => {
  // Stub: a strategy wins when every wave's swarmling count is at most its capacity for that wave.
  const cap: Record<string, number[]> = { [t]: [20, 10, 10], [g]: [10, 20, 10], [d]: [10, 10, 30] };
  const play = (m: Loose, s: string): boolean => (m["waves"] as Loose[]).every((w, k) => (w.counts["hostile.swarmling"] ?? 0) <= cap[s]![k]!);
  const level: Loose = { id: "stub", waves: [{ t: 10, counts: { "hostile.swarmling": 10 } }, { t: 60, counts: { "hostile.swarmling": 10 } }, { t: 110, counts: { "hostile.swarmling": 10 } }] };

  it("plays the level in order, cut at wave k, with maxLive 1", () => {
    const seen: number[] = [];
    let maxLive = 0;
    wholeLevelProbe(level, content, { seeds: 1, escalate: { last: 0, step: 0 }, playFn: (m, s) => { seen.push(m["waves"].length); maxLive = m["params"]["defense.maxLive"]; expect(m["goal"]).toEqual({ type: "waves_survived", n: m["waves"].length }); return play(m, s); } });
    expect(seen.slice(0, 6)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(seen.at(-1)).toBe(3);
    expect(maxLive).toBe(1);
  });

  it("a scaled wave keeps its length: the spawn gap shrinks by 1/m (density on by default)", () => {
    const gaps: [number, number][] = [];
    const lv = { ...level, waves: level.waves.map((w: Loose) => ({ ...w, gap: 0.6 })) };
    wholeLevelProbe(lv, content, { seeds: 1, escalate: { last: 0, step: 0 }, playFn: (m, s) => { const w = m["waves"].at(-1); gaps.push([w.counts["hostile.swarmling"], w.gap]); return play(m, s); } });
    for (const [n, gp] of gaps.slice(0, 6)) expect(n * gp).toBeCloseTo(6, 0);
    const off: number[] = [];
    wholeLevelProbe(lv, content, { seeds: 1, density: false, escalate: { last: 0, step: 0 }, playFn: (m, s) => { off.push(m["waves"].at(-1).gap); return play(m, s); } });
    expect(new Set(off)).toEqual(new Set([0.6]));
  });

  it("finds each strategy's hold and the best changes from wave to wave", () => {
    const r = wholeLevelProbe(level, content, { seeds: 2, escalate: { last: 0, step: 0 }, playFn: play });
    expect(r.waves[0]!.holds[t]!.hold).toBeGreaterThan(r.waves[0]!.holds[g]!.hold);
    expect(r.waves[1]!.holds[g]!.hold).toBeGreaterThan(r.waves[1]!.holds[t]!.hold);
    expect(r.waves[2]!.holds[d]!.censored).toBe("hi");
  });

  it("escalation never pushes a wave past the best strategy's hold", () => {
    // wave 1: best hold 2x; escalation would want 2.5 x 1.5 = 3.75x on the last wave; capped at 0.9 x best hold
    const r = wholeLevelProbe(level, content, { seeds: 1, escalate: { last: 1, step: 0.5 }, sizeFn: (k) => (k === 1 ? 1.8 : 1), playFn: play });
    const w2 = r.waves[2]!;
    const best = Math.max(...Object.values(w2.holds).map((h) => h.hold));
    expect(w2.final).toBeLessThanOrEqual(best * 0.9 + 1e-9);
    expect(w2.notes.join(" ")).toMatch(/escalate/);
    // wave k is fixed before k+1 is probed: wave 1's final size is in the manifest wave 2 was probed on
    expect(r.manifest["waves"][1].counts["hostile.swarmling"]).toBe(18);
  });
});
