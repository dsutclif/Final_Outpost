import { describe, expect, it } from "vitest";
import { stressOn, summarise, typeAt, STEPS } from "../src/stressCore.js";

describe("stress page flag", () => {
  it("is off by default and for other values", () => {
    expect(stressOn("")).toBe(false);
    expect(stressOn("?wave=3")).toBe(false);
    expect(stressOn("?stress=0")).toBe(false);
    expect(stressOn("?stress=1")).toBe(true);
    expect(stressOn("?look=1&stress=1")).toBe(true);
  });
  it("steps up through 60, 80, 120 and 200", () => { expect([...STEPS]).toEqual([60, 80, 120, 200]); });
  it("reads fps and the 1% low from frame times", () => {
    const ms = Array.from({ length: 100 }, (_, i) => (i === 0 ? 50 : 10));
    const r = summarise(60, ms);
    expect(r.avgFps).toBeCloseTo(1000 * 100 / 1040, 3);
    expect(r.low1Fps).toBeCloseTo(20, 3);
    expect(r.worstMs).toBe(50);
  });
  it("mixes the three enemy kinds", () => {
    const seen = new Set(Array.from({ length: 60 }, (_, i) => typeAt(i)));
    expect(seen.size).toBe(4);
  });
});
