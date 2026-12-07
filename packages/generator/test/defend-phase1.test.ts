import { describe, expect, it } from "vitest";
import { content } from "@fo/content";
import { BRACKET_STOP, SEPARATION, canHurt, convergeHold, staleKeys, tuneDefend } from "../src/defendTune.js";

// Defend framework Phase 1 (outpost-ops#273): the ruler fixes. Stub play functions with known answers, so each test checks the tuner's
// arithmetic, not the sim: hard-counter sizing, the grid-shift check, the probe history, the price-growth owner, fingerprints.
type Loose = Record<string, any>;
const RA = "hostile.raider_humanoid", WL = "hostile.boss_armoured", SW = "hostile.swarmling";

// opening, a raider wave (towers' counter) and a warlord wave (guards' counter); start salvage pays every first buy, so waves 1-2 are scored
const level = (growth?: number): Loose => ({
  id: "p1", params: { "start.salvage": 100, ...(growth !== undefined ? { "pads.defenceGrowth": growth } : {}) }, goal: { type: "waves_survived", n: 3 },
  entities: [
    { type: "pad.build", id: "tower_e1", build: "struct.ranged_defense", cost: { "res.salvage": 8 } },
    { type: "pad.hire", id: "train", role: { role: "role.defender" }, cost: { "res.salvage": 4 } },
    { type: "pad.build", id: "barracks_up", build: "struct.barracks.t2", cost: { "res.salvage": 30 } },
  ],
  waves: [
    { t: 10, shape: "swarm", counts: { [SW]: 10 }, gap: 0.7 },
    { t: 40, shape: "raider", counts: { [RA]: 20 }, gap: 0.5 },
    { t: 80, shape: "warlord", counts: { [WL]: 1, "hostile.creature": 10 }, gap: 0.5 },
  ],
});

// Known holds: each strategy wins wave k while its size (bodies / template bodies) is at most this; 0 = loses at any size (a hard counter).
const HOLDS: Record<number, Record<string, number>> = { 0: { turrets_first: 4, guards_first: 4, drones_first: 4 }, 1: { turrets_first: 3, guards_first: 0, drones_first: 0 }, 2: { turrets_first: 0, guards_first: 2.2, drones_first: 0 } };
const TPL: Record<number, number> = { 0: 10, 1: 20, 2: 10 };
const stub = (seen?: (m: Loose, s: string) => void) => (m: Loose, s: string): boolean => {
  seen?.(m, s);
  const k = m["waves"].length - 1;
  const bodies = Object.entries(m["waves"][k].counts as Record<string, number>).filter(([t]) => t !== WL).reduce((a, [, n]) => a + n, 0);
  return bodies / TPL[k]! <= HOLDS[k]![s]!;
};

describe("defend Phase 1: hard-counter sizing (outpost-ops#273)", () => {
  it("sizes a hard-counter wave one separation step under the counter's hold, not from the smallest size tried", () => {
    const r = tuneDefend(level(), content, { playFn: stub(), gate: false });
    for (const k of [1, 2]) {
      const w = r.waves[k]!;
      const counter = k === 1 ? "turrets_first" : "guards_first";
      expect(w.scored).toBe(true);
      expect(w.notes.some((n) => n.startsWith("hard counter"))).toBe(true);
      expect(w.final).toBeCloseTo(w.holds[counter]!.hold / SEPARATION, 6);
      expect(w.final).toBeGreaterThan(HOLDS[k]![counter]! / (SEPARATION * BRACKET_STOP));
    }
  });

  it("grid shift: moving the search grid 5% moves no final size by a step or more", () => {
    const a = tuneDefend(level(), content, { playFn: stub(), gate: false });
    const b = tuneDefend(level(), content, { playFn: stub(), gate: false, lo: (1 / 16) * 1.05, g0: 1.05 });
    for (const k of [1, 2]) expect(Math.abs(Math.log(a.waves[k]!.final / b.waves[k]!.final))).toBeLessThan(Math.log(BRACKET_STOP));
  });

  it("warns loudly when a size comes from a censored hold", () => {
    const r = tuneDefend(level(), content, { playFn: (m, s) => (m["waves"].length - 1 === 1 ? s === "turrets_first" : stub()(m, s)), gate: false, g0: 1 });
    expect(r.waves[1]!.holds["turrets_first"]!.censored).toBe("hi");
    expect(r.warnings.some((w) => w.startsWith("wave 1: CENSORED"))).toBe(true);
  });
});

describe("defend Phase 1: probe history and money (outpost-ops#273)", () => {
  it("knows who can hurt whom: only guards hurt the warlord, towers hurt raiders", () => {
    // combat.traits is the game-wide content value (31, bit 16 added 2026-12-07): guards pierce warlord plating (bit 2)
    expect(canHurt(content, "guards_first", WL)).toBe(true);
    expect(canHurt(content, "turrets_first", WL)).toBe(false);
    expect(canHurt(content, "drones_first", WL)).toBe(false);
    expect(canHurt(content, "full", WL)).toBe(true);
    expect(canHurt(content, "turrets_first", RA)).toBe(true);
    // without bit 2, plating 9 (content 0.24.0) is above every hit: nothing hurts the warlord (why traits 15 is game-wide)
    expect(Number(content.defaults["combat.traits"])).toBe(31);
    expect(canHurt(content, "full", WL, 31 & ~2)).toBe(false);
  });

  it("drops the attackers an only-X bot cannot hurt from its probe history (the warlord for only-towers), never from the wave measured", () => {
    const lv = level();
    lv["waves"].push({ t: 120, shape: "raider", counts: { [RA]: 20 }, gap: 0.5 });
    HOLDS[3] = { turrets_first: 3, guards_first: 0, drones_first: 0 }; TPL[3] = 20;
    const hist: Record<string, boolean> = {};
    tuneDefend(lv, content, { playFn: stub((m, s) => { if (m["waves"].length === 4) hist[s] = m["waves"].slice(0, 3).some((w: Loose) => (w.counts[WL] ?? 0) > 0); }), gate: false });
    delete HOLDS[3]; delete TPL[3];
    expect(hist).toEqual({ turrets_first: false, guards_first: true, drones_first: false });
  });

  it("keeps the level's price growth (one owner); a run's growth option still overrides it", () => {
    expect(tuneDefend(level(1.02), content, { playFn: stub(), gate: false }).manifest["params"]["pads.defenceGrowth"]).toBe(1.02);
    expect(tuneDefend(level(1.02), content, { playFn: stub(), gate: false, growth: 1.1 }).manifest["params"]["pads.defenceGrowth"]).toBe(1.1);
    expect(tuneDefend(level(), content, { playFn: stub(), gate: false }).manifest["params"]["pads.defenceGrowth"]).toBe(content.defaults["pads.defenceGrowth"]);
  });

  it("stamps the fingerprint on every logged number and flags numbers from other code as stale", () => {
    const recs: Loose[] = [];
    tuneDefend(level(), content, { playFn: stub(), gate: false, fingerprint: { sha: "abc", content: "c1" }, log: (x) => recs.push(x) });
    expect(recs.length).toBeGreaterThan(0);
    expect(recs.every((x) => x["fp"]?.sha === "abc" && typeof x["seed"] === "number" && x["level"] === "p1")).toBe(true);
    expect(staleKeys(recs[0]!, { sha: "abc", content: "c2" })).toEqual(["content"]);
    expect(staleKeys(recs[0]!, { sha: "abc", content: "c1" })).toEqual([]);
  });

  it("the dial keeps the largest size that passed, not the bracket middle (Level 21: passed 0.648, the middle 0.677 lost)", () => {
    // wins up to 0.65; the search halves from 1, then bisects; lastWin must be a size that won, hold may not be
    const r = convergeHold((f) => f <= 0.65, 1, 1 / 16, 1, BRACKET_STOP);
    expect(r.lastWin).toBeGreaterThan(0.65 / BRACKET_STOP);
    expect(r.lastWin).toBeLessThanOrEqual(0.65);
    expect(r.points.find(([g]) => g === r.lastWin)?.[1]).toBe(true);
    expect(convergeHold(() => false, 1, 1 / 16, 1).lastWin).toBe(0);
    expect(convergeHold(() => true, 1, 1 / 16, 1).lastWin).toBe(1);
  });
});
