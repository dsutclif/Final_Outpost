import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "../src/compile.js";

// Story Levels 1-5 must play exactly as on main: the defend stat changes (raider range 100 and drone/guard armour, tower damage 2
// at slower rates, the faster drone barracks) never reach them. They compile against the legacy stats unless a level opts out.
const story = (n: number) => JSON.parse(readFileSync(new URL(`../../../levels/story/story-L00${n}.json`, import.meta.url), "utf8"));
const pack = JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L010.json", import.meta.url), "utf8"));

describe("story levels keep the legacy defence stats", () => {
  for (const n of [1, 2, 3, 4, 5]) {
    it(`story Level ${n}`, () => {
      const cp = compile(story(n));
      expect(cp.hostiles["hostile.raider_humanoid"]!.shotRange).toBe(compile({ ...story(n), params: { ...story(n).params, "combat.legacy": 1 } }).hostiles["hostile.raider_humanoid"]!.shotRange);
      expect(cp.hostiles["hostile.raider_humanoid"]!.troopArmour).toBe(0);
      expect(cp.hostiles["hostile.raider_humanoid"]!.guardArmour).toBe(0);
      expect(cp.structures["struct.ranged_defense"]!.damage).toBe(1);
      expect(cp.hostiles["hostile.raider_humanoid"]!.shotDamage).toBe(1);
      expect(cp.structures["struct.barracks"]!.troops).toMatchObject({ max: 16, hp: 4 });
    });
  }
  it("a pack defend level plays on the current stats", () => {
    const cp = compile(pack);
    expect(cp.hostiles["hostile.raider_humanoid"]!.troopArmour).toBe(1);
    expect(cp.structures["struct.ranged_defense"]!.damage).toBe(4);
    expect(cp.hostiles["hostile.raider_humanoid"]!.shotDamage).toBe(2);
    expect(cp.structures["struct.barracks"]!.troops).toMatchObject({ max: 40, hp: 14 });
  });
  it("combat.legacy 1 puts the old stats on any level, 0 takes them off a story level", () => {
    expect(compile({ ...pack, params: { ...pack.params, "combat.legacy": 1 } }).structures["struct.ranged_defense"]!.damage).toBe(1);
    const s5 = story(5);
    expect(compile({ ...s5, params: { ...s5.params, "combat.legacy": 0 } }).structures["struct.ranged_defense"]!.damage).toBe(4);
  });
});
