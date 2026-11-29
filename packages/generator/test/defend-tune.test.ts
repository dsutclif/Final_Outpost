import { describe, expect, it } from "vitest";
import { content } from "@fo/content";
import { budgetBefore, firstBuys, rulesFor, tuneDefend } from "../src/defendTune.js";
import { shapeSequence, shapeWaves, wavePoints } from "../src/build.js";

type Loose = Record<string, any>;
const t = "turrets_first", g = "guards_first", d = "drones_first";

// a 4-wave level: towers at 8 (one opening with wave 2), guards at 4, drones at 30
const level = (): Loose => ({
  id: "test", params: {}, goal: { type: "waves_survived", n: 3 },
  entities: [
    { type: "pad.build", id: "tower_e1", build: "struct.ranged_defense", cost: { "res.salvage": 8 } },
    { type: "pad.build", id: "tower_e2", build: "struct.ranged_defense", cost: { "res.salvage": 6 }, requires: { wave: 2 } },
    { type: "pad.hire", id: "train", role: { role: "role.defender" }, cost: { "res.salvage": 4 } },
    { type: "pad.build", id: "barracks_up", build: "struct.barracks.t2", cost: { "res.salvage": 30 } },
  ],
  waves: [
    { t: 10, counts: { "hostile.swarmling": 6 }, gap: 0.7 },
    { t: 40, counts: { "hostile.swarmling": 20 }, gap: 0.7 },
    { t: 80, counts: { "hostile.raider_humanoid": 10 }, gap: 0.45 },
    { t: 120, counts: { "hostile.swarmling": 100 }, gap: 0.45 },
  ],
});

describe("defend tuning (B4, outpost-ops#474/#470)", () => {
  it("prices each strategy's first own purchase, with sockets opening by wave", () => {
    expect(firstBuys(level(), 0)).toEqual({ [t]: 8, [g]: 4, [d]: 30 });
    expect(firstBuys(level(), 2)[t]).toBe(6);
  });

  it("counts the salvage dropped before a wave", () => {
    expect(budgetBefore(level(), 0, content)).toBe(0);
    expect(budgetBefore(level(), 2, content)).toBe(26);
    expect(budgetBefore(level(), 3, content)).toBe(66);
  });

  it("scores only waves every strategy can afford, and eases best-on-2 below 4 scored waves", () => {
    // guards hold 2x on raider waves, towers 2x on swarm waves
    const play = (m: Loose, s: string): boolean => {
      const k = m.waves.length - 1, w = m.waves[k].counts as Record<string, number>;
      const raid = (w["hostile.raider_humanoid"] ?? 0) > 0;
      const base = raid ? 10 : [6, 20, 0, 100][k]!;
      const n = Object.values(w).reduce((a, x) => a + x, 0);
      const hold = (s === g) === raid ? 2 : 1;
      return n <= base * hold;
    };
    const r = tuneDefend(level(), content, { seeds: 1, points: 6, fine: 2, lo: 0.4, hi: 4, playFn: play });
    expect(r.waves.map((w) => w.scored)).toEqual([false, false, false, true]);
    expect(rulesFor(2).minBestWaves).toBe(1);
    expect(rulesFor(4).minBestWaves).toBe(2);
    expect(r.waves[3]!.holds[t]!.hold).toBeGreaterThan(r.waves[3]!.holds[g]!.hold);
    // B5 growth rule: final = (0.5 + 0.5 k/last) x 0.8 x best hold
    for (const w of r.waves) expect(w.final).toBeCloseTo((0.5 + 0.5 * (w.k / 3)) * 0.8 * Math.max(...Object.values(w.holds).map((h) => h.hold)), 6);
  });
});

describe("waves by shape (outpost-ops#474)", () => {
  it("opens swarm then long, cycles raider/swarm/long after, never repeating", () => {
    for (const seed of [1, 2]) {
      const s = shapeSequence(8, seed);
      expect(s.slice(0, 2)).toEqual(["swarm", "long"]);
      expect(new Set(s.slice(2, 5))).toEqual(new Set(["raider", "swarm", "long"]));
      for (let k = 1; k < s.length; k++) expect(s[k]).not.toBe(s[k - 1]);
    }
    expect(shapeSequence(4, 1)[2]).not.toBe(shapeSequence(4, 2)[2]);
  });

  it("keeps each wave's points and warlords, recomposed by shape", () => {
    const ws: Loose[] = [0, 1, 2, 3].map((k) => ({ t: k * 30, gap: 0.45, counts: { "hostile.swarmling": 60, "hostile.raider_humanoid": 10, "hostile.creature": 5, ...(k === 3 ? { "hostile.boss": 1 } : {}) } }));
    const before = ws.map((w) => wavePoints(w.counts, content));
    shapeWaves(ws as any, new Set(ws) as any, content, { on: true, swarm: { raider: 0.12 }, raider: { creature: 0.2 }, long: { gapK: 1.8 } }, { seed: 2, spawnMax: 75 });
    expect(ws.map((w) => wavePoints(w.counts, content))).toEqual(before);
    expect(ws.map((w) => w.shape)).toEqual(["swarm", "long", "raider", "swarm"]);
    expect(ws[2]!.counts["hostile.raider_humanoid"]).toBeGreaterThan(20);
    expect(ws[0]!.counts["hostile.creature"]).toBeUndefined();
    expect(ws[1]!.gap).toBeGreaterThan(0.45);
    expect(ws[3]!.counts["hostile.boss"]).toBe(1);
  });
});
