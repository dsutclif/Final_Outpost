import { describe, expect, it } from "vitest";
import { content } from "../packages/content/src/index.js";
import { BRACKET_STOP, tuneDefend } from "../packages/generator/src/defendTune.js";
import { handDamage, handHold, knownLevel, playIdle, ratePoint } from "./defend-known-answer.js";

// Known-answer level (defend framework plan): one lane, one raider wave, one built tower. The hand formula and its numbers are in
// tools/defend-known-answer.ts; the tuner's own search must land within one step (BRACKET_STOP) of the hand answer.
describe("defend tuner known-answer level", () => {
  it("the hand formula has the expected shape: no hits below the rate point (30 x 2.2 / 11 = 6.0 with tower damage 4), a loss past the hold", () => {
    const mStar = ratePoint();
    expect(mStar).toBeCloseTo(6.0, 6);
    expect(handDamage(mStar * (2.9 / 3))).toBe(0);
    const h = handHold();
    expect(h).toBeGreaterThan(mStar);
    expect(h).toBeLessThan(1.2 * mStar);
    expect(handDamage(h)).toBeLessThan(15);
    expect(handDamage(h * 1.05)).toBeGreaterThanOrEqual(15);
  });

  it("tuneDefend (only-turrets search) lands within one step of the hand answer", () => {
    const hand = handHold();
    const r = tuneDefend(knownLevel(), content, { playFn: (x, _s, sd) => playIdle(x, sd), strategies: ["turrets_first"], gate: false, full: false, counterSize: false, realHistory: false });
    const h = r.waves[0]!.holds["turrets_first"]!;
    expect(h.censored).toBeNull();
    expect(h.hold / hand).toBeGreaterThanOrEqual(1 / BRACKET_STOP);
    expect(h.hold / hand).toBeLessThanOrEqual(BRACKET_STOP);
  }, 20000);
});
