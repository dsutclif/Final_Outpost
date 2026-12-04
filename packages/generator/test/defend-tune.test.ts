import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { content } from "@fo/content";
import { BRACKET_STOP, budgetBefore, convergeHold, counterNeed, firstBuys, rateVs, reshapeWaves, rulesFor, scaleShaped, setPileStock, shapeOfCounts, tuneDefend, tuneShapes, wilson } from "../src/defendTune.js";
import { GEN, shapeSequence, shapeWaves, wavePoints } from "../src/build.js";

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
    const r = tuneDefend(level(), content, { seeds: 1, lo: 0.4, playFn: play });
    expect(r.waves.map((w) => w.scored).slice(0, 2)).toEqual([false, false]);
    expect(r.waves[3]!.scored).toBe(true);
    expect(rulesFor(2).minBestWaves).toBe(1);
    expect(rulesFor(4).minBestWaves).toBe(2);
    expect(r.waves[3]!.holds[t]!.hold).toBeGreaterThan(r.waves[3]!.holds[g]!.hold);
    for (const w of r.waves) expect(w.notes.some((n) => n.startsWith("size "))).toBe(true);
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

describe("pure mite waves (defend framework Phase 2 recipe)", () => {
  it("the recipe makes every swarm wave mites only, keeping its points; raider and warlord waves are unchanged", () => {
    expect(GEN.defendCounters.shapes.swarm.raider).toBe(0);
    const m: Loose = { waves: [0, 1, 2, 3, 4, 5].map((k) => ({ t: k * 40, gap: 0.45, counts: { "hostile.swarmling": 400, "hostile.raider_humanoid": 60, "hostile.creature": 20, ...(k >= 3 ? { "hostile.boss_armoured": 2 } : {}) } })) };
    const before = (m.waves as Loose[]).map((w) => wavePoints(w.counts, content));
    reshapeWaves(m as any, content);
    const ws = m.waves as Loose[];
    expect(ws.map((w) => w.shape)).toEqual(tuneShapes(6));
    expect(ws.map((w) => wavePoints(w.counts, content))).toEqual(before);
    for (const w of ws.filter((x) => x.shape === "swarm")) expect(Object.keys(w.counts)).toEqual(["hostile.swarmling"]);
    expect(ws[1]!.counts["hostile.raider_humanoid"]).toBeGreaterThan(0);
    expect(ws[3]!.counts["hostile.boss_armoured"]).toBeGreaterThan(0);
  });
});

describe("converging ladder (outpost-ops#273)", () => {
  it("doubles to the first loss then bisects to a bracket of x1.10, with no ceiling or shrink loop", () => {
    const calls: number[] = [];
    const r = convergeHold((x) => { calls.push(x); return x <= 37; }, 1, 1 / 16, 1e6);
    expect(r.censored).toBeNull();
    expect(r.hold).toBeGreaterThan(37 / BRACKET_STOP);
    expect(r.hold).toBeLessThan(37 * BRACKET_STOP);
    expect(calls.length).toBeLessThan(14);
    expect(convergeHold((x) => x <= 0.3, 1, 1 / 16, 64).hold).toBeLessThan(0.33);
    expect(convergeHold(() => true, 1, 1 / 16, 64).censored).toBe("hi");
    expect(convergeHold(() => false, 1, 1 / 16, 64).censored).toBe("lo");
  });

  it("takes its run count from seed noise", () => {
    expect(rateVs(() => true, 0.8).n).toBeLessThan(24);
    expect(rateVs((sd) => sd % 2 === 0, 0.9).pass).toBe(false);
    expect(wilson(5, 5)[0]).toBeLessThan(1);
  });

  it("sets the smallest pile stock that makes each scored wave counter affordable at its grown price", () => {
    const m = level();
    m.params = { "start.currency": 2, "pads.defenceGrowth": 1.1 };
    m.entities.push({ type: "node.salvage_pile", at: [1, 1] }, { type: "node.salvage_pile", at: [2, 2] });
    m.waves.forEach((w: Loose, k: number) => { w.shape = k === 1 ? "swarm" : "raider"; });
    expect(counterNeed(m, 1, d)).toBeGreaterThan(30);
    const gate = setPileStock(m, content);
    expect(gate.ok).toBe(true);
    expect(gate.stock).toBeGreaterThanOrEqual(content.nodes["node.salvage_pile"]!.stock as number);
    for (const r of gate.rows) expect(r.budget).toBeGreaterThanOrEqual(r.need);
    expect(m.entities.filter((e: Loose) => e.type === "node.salvage_pile").every((e: Loose) => e.stock === gate.stock)).toBe(true);
  });
});

describe("Level 15 own entry (panel 2026-12-03)", () => {
  const m = JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L015.json", import.meta.url), "utf8")) as Loose;
  const ws = m.waves as Loose[];
  it("waves in order: mites opening, small raiders, big pure mites, big pure raiders, warlord last", () => {
    expect(ws.map((w) => w.shape)).toEqual(["swarm", "raider", "swarm", "raider", "warlord"]);
    for (const k of [0, 2]) expect(Object.keys(ws[k]!.counts)).toEqual(["hostile.swarmling"]);
    for (const k of [1, 3]) expect(Object.keys(ws[k]!.counts)).toEqual(["hostile.raider_humanoid"]);
    expect(ws[3]!.counts["hostile.raider_humanoid"]).toBeGreaterThan(10 * ws[1]!.counts["hostile.raider_humanoid"]);
  });
  it("the hint's shape is read from each wave's counts, and names a warlord only on the wave that has one", () => {
    expect(ws.map((w) => shapeOfCounts(w.counts))).toEqual(ws.map((w) => w.shape));
    const wl = ws.map((w, k) => (w.shape === "warlord" ? k : -1)).filter((k) => k >= 0);
    expect(wl).toEqual([ws.length - 1]);
    ws.forEach((w) => expect(w.counts["hostile.boss_armoured"] !== undefined).toBe(w.shape === "warlord"));
  });
  it("the warlord count stays 3 under the dial, the tuner's scale and the pin; the other guards stay as scaled", () => {
    const last = ws[ws.length - 1]!.counts;
    expect(last["hostile.boss_armoured"]).toBe(3);
    for (const f of [1, 0.5, 0.297, 0.1, 3, 24]) expect(scaleShaped(last, f, content, 3)["hostile.boss_armoured"]).toBe(3);
  });
  it("wave 0 starts at least 30 s into the level, past every bot's first buy (about 19 s) plus the 15 s margin on the earliest seed shift", () => {
    expect(Number(ws[0]!.t)).toBeGreaterThanOrEqual(45);
  });
});
