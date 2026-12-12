import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSim, type Sim, type SimEvent } from "../src/index.js";
import { rewardRoute } from "../src/systems/defense.js";
import { walkTo } from "./helpers.js";

// Defend rates S9b: a wave may carry `reward` (scrap). The moment it is beaten the whole amount falls at once, spread along the
// wave's route from where its lane enters the commander's walk box to the gate's outer face. Income only: no salvage goal or star counts it.
type Loose = Record<string, any>;
const L10 = JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L010.json", import.meta.url), "utf8")) as Loose;
const withReward = (n?: number): Loose => ({ ...L10, waves: L10.waves.map((w: Loose, i: number) => (i === 0 && n !== undefined ? { ...w, reward: n } : w)) });

/** Run to the first wave's clear: idle until its spawns are all out, then remove its attackers (the test is about the payout, not the fight). */
function clearFirstWave(sim: Sim): { ev: SimEvent[]; beforeClear: string } {
  const st = sim.state as Loose;
  for (let i = 0; i < 30 * 600 && !(st.waves.active && st.waves.pending.length === 0 && st.hostiles.length > 0); i++) sim.step({ dx: 0, dy: 0 });
  expect(st.waves.active).toBe(true);
  st.hostiles.length = 0;
  const { rewardSides: _drop, ...w } = st.waves;
  const beforeClear = JSON.stringify({ ...st, waves: w });
  const ev = sim.step({ dx: 0, dy: 0 });
  expect(ev.some((e) => e.t === "wave_cleared" && (e as Loose).idx === 1)).toBe(true);
  return { ev, beforeClear };
}

describe("wave reward (S9b)", () => {
  it("drops exactly `reward` scrap pieces on clear, spread along the route from the lane entry to the gate", () => {
    const sim = createSim(withReward(14)), st = sim.state as Loose, cp = sim.compiled as Loose;
    const sides: string[] = [...new Set<string>(cp.waves[0].sides)];
    const { ev } = clearFirstWave(sim);
    const rw = (st.drops as Loose[]).filter((d) => d.reward);
    expect(rw.length).toBe(14);
    expect(rw.every((d) => d.res === "res.salvage")).toBe(true);
    expect(ev.filter((e) => e.t === "drop").length).toBe(14);
    expect(st.waves.rewardSides).toBeUndefined(); // used and removed at the clear
    const wb = cp.player.walkBox;
    for (const d of rw) { expect(d.pos.x).toBeGreaterThanOrEqual(wb.x0); expect(d.pos.x).toBeLessThanOrEqual(wb.x1); expect(d.pos.y).toBeGreaterThanOrEqual(wb.y0); expect(d.pos.y).toBeLessThanOrEqual(wb.y1); }
    // along the route: each piece's position as a share of the route (0 = lane entry, 1 = gate face), in drop order
    expect(sides.length).toBe(1);
    const { from, to } = rewardRoute(st as any, cp as any, sides[0] as any);
    const vx = to.x - from.x, vy = to.y - from.y, L2 = vx * vx + vy * vy;
    expect(L2).toBeGreaterThan(0);
    const u = rw.map((d) => ((d.pos.x - from.x) * vx + (d.pos.y - from.y) * vy) / L2);
    for (const x of u) { expect(x).toBeGreaterThan(-0.15); expect(x).toBeLessThan(1.15); }
    expect(Math.max(...u) - Math.min(...u)).toBeGreaterThan(0.7); // the whole trail, not a heap
    const half = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
    expect(half(u.slice(0, 7))).toBeLessThan(half(u.slice(7)));
  });

  it("walking over the pieces puts them in the commander's stack (spendable) and never counts toward salvage", () => {
    const sim = createSim(withReward(6)), st = sim.state as Loose, cp = sim.compiled as Loose;
    clearFirstWave(sim);
    const salvage0 = st.stats.salvage, held0 = st.player.stack.filter((r: string) => r === "res.salvage").length;
    const targets = (st.drops as Loose[]).filter((d) => d.reward).map((d) => ({ ...d.pos }));
    let picked = 0;
    for (const p of targets) {
      const ev = walkTo(sim, p, cp.drops.pickupRange / 2 / 1000, 30 * 30);
      picked += ev.filter((e) => e.t === "picked" && (e as Loose).reward).length;
    }
    const held = st.player.stack.filter((r: string) => r === "res.salvage").length;
    expect(picked).toBeGreaterThan(0);
    expect(held - held0).toBe(picked);
    expect((st.drops as Loose[]).filter((d) => d.reward).length).toBe(6 - picked);
    expect(st.stats.salvage).toBe(salvage0);
  });

  it("is opt-in: a level without `reward` keeps no reward state, and the rewarded run is the same game up to the clear", () => {
    const a = createSim(withReward()), b = createSim(withReward(14));
    for (let i = 0; i < 30 * 120; i++) { a.step({ dx: 0, dy: 0 }); expect((a.state as Loose).waves.rewardSides).toBeUndefined(); }
    const ca = clearFirstWave(createSim(withReward())), cb = clearFirstWave(b);
    expect(cb.beforeClear).toBe(ca.beforeClear);
    expect(ca.ev.filter((e) => e.t === "drop").length).toBe(0);
  });
});
