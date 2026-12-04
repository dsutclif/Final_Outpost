import { describe, expect, it } from "vitest";
import { content } from "@fo/content";
import { FULL_BOT, PROFILES, planFor } from "../src/index.js";
import { coverage, coverageHistories, leak, swapUnseen } from "../src/ruler.js";
import level4 from "../../../levels/golden/proto-L004.json";

// Defend framework Phase 0b (outpost-ops#273): the ruler checks. Same constructed defend level as judgment.test.ts, but the last
// wave is the warlord and it is SMALLER than the first (what the old guard rule read from the level file to skip the guards).
type Loose = Record<string, any>;
const tower = (id: string, at: [number, number], site: [number, number]): Loose[] => [
  { type: "pad.build", id, at, cost: { "res.salvage": 3 }, build: "struct.ranged_defense", site },
  { type: "pad.build", id: `${id}_up`, at, cost: { "res.salvage": 6 }, build: "struct.ranged_defense.t2", target: id, requires: { pad: id } },
];
export const WL = "hostile.boss_armoured";
const level = (): Loose => {
  const base = level4 as Loose;
  return {
    ...base, id: "test-ruler",
    entities: [
      ...base.entities.filter((e: Loose) => !e.type.startsWith("pad.") && e.type !== "barrier.line"),
      { type: "barrier.line", id: "north_wall", res: "res.salvage", costPerSection: 1, sections: [
        { a: [0, 230], b: [160, 230], prebuilt: true }, { a: [160, 230], b: [320, 230], gate: true, prebuilt: true }, { a: [320, 230], b: [480, 230], prebuilt: true }] },
      { type: "struct.barracks", id: "barracks", at: [150, 640] },
      { type: "pad.hire", id: "train", at: [150, 720], cost: { "res.salvage": 3 }, role: { role: "role.defender" }, repeatable: true },
      { type: "pad.build", id: "barracks_up", at: [200, 720], cost: { "res.salvage": 12 }, build: "struct.barracks.t2", target: "barracks" },
      ...tower("tower_n1", [190, 290], [190, 260]), ...tower("tower_n2", [290, 290], [290, 260]),
      ...tower("tower_n3", [240, 300], [240, 262]), ...tower("tower_n4", [140, 300], [140, 262]),
    ],
    // a big mite wave first, raiders in the middle, the warlord alone last: the last wave has fewer bodies than the first
    waves: [
      { t: 8, counts: { "hostile.swarmling": 30 }, side: "n", gap: 0.4 },
      { t: 50, counts: { "hostile.raider_humanoid": 8, "hostile.creature": 4 }, side: "n", gap: 0.5 },
      { t: 90, counts: { "hostile.swarmling": 12, "hostile.raider_humanoid": 4 }, side: "n", gap: 0.5 },
      { t: 130, counts: { [WL]: 2, "hostile.creature": 3 }, side: "n", gap: 0.8 },
    ],
  };
};
const clone = <T>(x: T): T => structuredClone(x);

describe("ruler: coverage", () => {
  it("a plan with guards covers the warlord (towers and drones cannot hurt plating 9; guards pierce it under traits bit 2)", () => {
    const m = level(), r = coverage(m, content, planFor(m, content, FULL_BOT));
    expect(r.gaps).toEqual([]);
    expect(r.defences.guard).toBe(3);
    expect(r.defences.tower! - Number(content.hostiles[WL]!.armour)).toBeLessThanOrEqual(0);
  });
  it("planted bug: a game without traits bit 2 leaves the plated warlord uncovered", () => {
    const c = clone(content) as any;
    c.defaults["combat.traits"] = 15 & ~2; // guards pierce plating only under bit 2 of the game-wide value
    const m = level(), r = coverage(m, c, planFor(m, c, FULL_BOT));
    expect(r.ok).toBe(false);
    expect(r.gaps.every((g) => g.type === WL)).toBe(true);
  });
  it("planted bug: guards that do 0 damage leave the warlord uncovered", () => {
    const c = clone(content) as any;
    c.roles["role.defender"].damage = 0;
    const m = level(), r = coverage(m, c, planFor(m, c, FULL_BOT));
    expect(r.ok).toBe(false);
    expect(r.gaps.every((g) => g.type === WL)).toBe(true);
  });
  it("planted bug: an unkillable warlord (armour above every hit) fails", () => {
    const c = clone(content) as any;
    c.hostiles[WL].armour = 99;
    c.defaults["combat.traits"] = 15 & ~2; // armour counts against every hit (guards pierce it under bit 2, so that bit is off here)
    const m = level();
    expect(coverage(m, c, planFor(m, c, FULL_BOT)).ok).toBe(false);
  });
  it("the stand-in bots (every rung and the human) cover every attacker, whole level and each history", () => {
    for (const name of ["good", "average", "weak", "novice", "floor", "human"]) {
      const r = coverageHistories(level(), content, PROFILES[name]!);
      expect(r.ok, `${name}: ${JSON.stringify(r.whole.gaps)}`).toBe(true);
    }
  });
});

describe("ruler: leak", () => {
  it("swapUnseen reverses the waves from k and keeps the slot times", () => {
    const m = level(), s = swapUnseen(m, 2);
    expect(s.waves[2].counts).toEqual(m.waves[3].counts);
    expect(s.waves[3].counts).toEqual(m.waves[2].counts);
    expect(s.waves.map((w: Loose) => w.t)).toEqual(m.waves.map((w: Loose) => w.t));
    expect(s.waves[0]).toEqual(m.waves[0]);
  });
  // money is tight (start 25): every buy is a choice, so a buy that moves with an unseen wave shows up
  it("the stand-in bots do not change a buy for a wave that is not on screen", () => {
    const bad: string[] = [];
    for (const name of ["good", "average", "human"]) for (const seed of [1, 2, 3]) {
      const r = leak(level(), PROFILES[name]!, seed, content);
      expect(r.checked).toBeGreaterThan(0);
      if (!r.ok) bad.push(`${name} s${seed}: ${JSON.stringify(r.first)}`);
    }
    expect(bad, bad.join("; ")).toEqual([]);
  });
});
