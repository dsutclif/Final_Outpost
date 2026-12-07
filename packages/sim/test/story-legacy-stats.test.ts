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

// combat.traits is one game-wide content value (panel 2026-12-04, Doug approved): 31 for every level 6+ (bit 16 = guards die outright, 2026-12-07), 0 on story Levels 1-5; a level may not carry it.
describe("combat.traits: game-wide content value, story levels 0", () => {
  it("the content default is 31", () => {
    expect(Number(JSON.parse(readFileSync(new URL("../../content/data/defaults.json", import.meta.url), "utf8"))["combat.traits"])).toBe(31);
  });
  for (const n of [1, 2, 3, 4, 5]) it(`story Level ${n} compiles to traits 0`, () => { expect(compile(story(n)).defense.traits).toBe(0); });
  it("a pack level compiles to the content value; a level carrying the param fails to load (Manifest params, content manifest.ts levelParams)", () => {
    const clean = { ...pack, params: Object.fromEntries(Object.entries(pack.params as Record<string, number>).filter(([k]) => k !== "combat.traits")) };
    expect(compile(clean).defense.traits).toBe(31);
    expect(() => compile({ ...clean, params: { ...clean.params, "combat.traits": 0 } })).toThrow(/combat.traits is a game-wide content value/);
    expect(() => compile({ ...story(1), params: { ...story(1).params, "combat.traits": 15 } })).toThrow(/combat.traits/);
  });

});
