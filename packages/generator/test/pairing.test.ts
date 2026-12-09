import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, type Compiled } from "@fo/sim";
import { repin } from "@fo/rater";
import { landed as simLanded } from "../../sim/src/systems/combat.js";
import { costAt, landedHit, pairingTable, type HitBy } from "../src/pairing.js";

// Calculator A (defend rates plan S3, outpost-ops#518). Level 10 of the pack, compiled by the sim (traits 31 on this trunk).
const level = (n: string): Compiled => compile(repin(JSON.parse(readFileSync(new URL(`../../../levels/packs/s1/s1-L${n}.json`, import.meta.url), "utf8"))));
const L10 = level("010");
const T = pairingTable(L10, { level: "s1-L010" });
const row = (u: string, a: string) => T.rows.find((r) => r.unit === u && r.attacker === a)!;
const RAIDER = "hostile.raider_humanoid", WARLORD = "hostile.boss_armoured";

describe("pairing table: known answers from the plan", () => {
  it("tier-3 tower against a raider: 6 kills/s", () => {
    // Tower damage 4, raider hp 4, armour 0 -> 4 landed, 1 shot. Tier 3 rate 0.18 s -> ticks(0.18) = round(5.4) = 5 ticks
    // (fixed.ts:20, compile.ts:438); a shot resets acc to 5 (defense.ts:343) -> 30 / (1 x 5) = 6 kills/s.
    const r = row("tower.t3", RAIDER);
    expect([r.landed, r.shotsToKill, r.killPeriodTicks, r.killsPerSec]).toEqual([4, 1, 5, 6]);
  });
  it("guard against a raider: 0.5 kills/s", () => {
    // Guard damage 3; bit 2 pierces armour (0 anyway); bit 4 takes the raider's guardArmour 2 off -> 1 landed; hp 4 -> 4 shots.
    // attackInterval 0.5 s -> 15 ticks (ready(), residents.ts:72-77) -> 4 x 15 = 60 ticks a kill -> 0.5 kills/s.
    const r = row("guard", RAIDER);
    expect([r.landed, r.shotsToKill, r.killPeriodTicks, r.killsPerSec]).toEqual([1, 4, 60, 0.5]);
  });
  it("drone against a raider: 0, never engaged", () => {
    // Drone damage 1 minus the raider's troopArmour 1 = 0 landed; bit 1 -> the drone never targets it (combat.ts engages).
    const r = row("drone.l2", RAIDER);
    expect([r.landed, r.engage, r.killsPerSec]).toEqual([0, false, 0]);
  });
});

describe("pairing table: armour rules", () => {
  it("plating stops tower and drone hits; a piercing guard ignores it (bit 2)", () => {
    // Warlord plating 9: tower 4 - 9 -> 0; guard with pierce: 3 - 0 - guardArmour 0 = 3, 12 hp -> 4 shots x 15 = 60 ticks.
    expect(row("tower.t3", WARLORD).landed).toBe(0);
    expect(row("guard", WARLORD)).toMatchObject({ landed: 3, shotsToKill: 4, killsPerSec: 0.5 });
  });
  it("without pierce the guard is plated too", () => {
    const noPierce = pairingTable(L10, { traits: 31 & ~2 });
    const r = noPierce.rows.find((x) => x.unit === "guard" && x.attacker === WARLORD)!;
    expect([r.landed, r.engage, r.killsPerSec]).toEqual([0, false, 0]);
  });
  it("guardArmour applies only with bit 4", () => {
    const noB4 = pairingTable(L10, { traits: 31 & ~4 });
    expect(noB4.rows.find((x) => x.unit === "guard" && x.attacker === RAIDER)!).toMatchObject({ landed: 3, shotsToKill: 2 });
  });
  it("landedHit matches the sim's own landed for every hostile, hit kind and trait set", () => {
    for (const traits of [0, 1, 2, 4, 6, 31]) {
      const cp = { ...L10, defense: { ...L10.defense, traits } } as Compiled;
      for (const [id, h] of Object.entries(L10.hostiles)) for (const by of ["structure", "resident", "troop", "player"] as HitBy[]) for (const dmg of [1, 3, 4, 10])
        expect(landedHit(h, dmg, by, traits), `${id} ${by} ${dmg} t${traits}`).toBe(simLanded(cp, id, dmg, by));
    }
  });
});

describe("pairing table: engage flag (bit 1)", () => {
  it("bit 1 on: a unit that lands 0 does not engage; off: it engages and wastes its fire", () => {
    expect(row("tower.t1", WARLORD)).toMatchObject({ engage: false, wastesFire: false });
    const off = pairingTable(L10, { traits: 31 & ~1 });
    expect(off.rows.find((x) => x.unit === "tower.t1" && x.attacker === WARLORD)!).toMatchObject({ engage: true, wastesFire: true, killsPerSec: 0 });
    // the commander fires at anything in reach whatever the bits (player.ts nearestHostile has no bit-1 filter)
    expect(row("commander", WARLORD)).toMatchObject({ engage: true, wastesFire: true });
  });
});

describe("pairing table: fire absorbed", () => {
  it("towers are not targeted; a guard dies to one raider in 10.5 s under bit 16", () => {
    expect(row("tower.t3", RAIDER).absorbed.targeted).toBe(false);
    // Raider shot 2 every 45 ticks; guard hp 15 -> 8 shots; first at t = 0 -> 7 x 45 = 315 ticks = 10.5 s. Raider reach 100 > guard 75.
    expect(row("guard", RAIDER).absorbed).toMatchObject({ targeted: true, shotsPerSec: 0.6667, shotLanded: 2, fall: "death", hitsToFall: 8, timeToFallSec: 10.5, outranged: true });
  });
});

describe("pairing table: cost", () => {
  it("scrap per kill rate rises by the level's price growth (1.15 on Level 10) per step, up to ceil rounding", () => {
    expect(T.defenceGrowthPm).toBe(1150);
    // Price p(k) = ceil(B(k) / 1000), B(k+1) = floor(B(k) x 1150 / 1000) (economy.ts:48-63), so p(k+1) - 1.15 p(k) lies in (-1.15, 1);
    // the kill rate is fixed, so scrap per kill rate moves by the same ratio.
    const r = row("tower.t3", RAIDER), t3 = T.costs["tower.t3"]!;
    for (let k = 0; k < 20; k++) {
      const p0 = t3[k]!.stepScrap!, p1 = t3[k + 1]!.stepScrap!;
      expect(Math.abs(p1 - 1.15 * p0)).toBeLessThan(1.2);
      expect(r.scrapPerKps[k + 1]!.step! / r.scrapPerKps[k]!.step!).toBeCloseTo(p1 / p0, 3);
    }
    // the guard hire price, through the sim's padCost: 3, 4, then 7 after 5 buys and 50 after 20 (S2 audit table)
    const g = T.units.find((u) => u.id === "guard")!;
    expect([0, 1, 5, 20].map((k) => costAt(L10, g, k).stepScrap)).toEqual([3, 4, 7, 50]);
    expect(row("guard", RAIDER).scrapPerKps[5]).toEqual({ k: 5, step: 14, chain: 14 });
  });
  it("a whole tier-3 tower bought from step k pays three steps on the shared count", () => {
    const t3 = T.units.find((u) => u.id === "tower.t3")!;
    // tower at count 0 (5), level 2 at count 1 (ceil(10 x 1.15) = 12), level 3 at count 2 (ceil(20 x 1.15^2 floored) = 27)
    expect(costAt(L10, t3, 0)).toEqual({ k: 0, stepScrap: 20, chainScrap: 5 + 12 + 27 });
  });
});
