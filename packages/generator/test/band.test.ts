import { describe, expect, it } from "vitest";
import { GEN } from "../src/build.js";
import { bandHalf, inDifficultyBand } from "../src/index.js";

describe("difficulty band (the generator's accept rule)", () => {
  const band = GEN.search.band;
  it("accepts D inside the family's band, edges included, and rejects D outside it", () => {
    const half = bandHalf(band, "defend");
    expect(inDifficultyBand(0.5 + half * 0.99, 0.5, half)).toBe(true);
    expect(inDifficultyBand(0.5 - half, 0.5, half)).toBe(true);
    expect(inDifficultyBand(0.5 + half + 0.01, 0.5, half)).toBe(false);
    expect(inDifficultyBand(0.5 - half - 0.01, 0.5, half)).toBe(false);
  });
  it("the band is wider for the noisy families than the old 0.05 point tolerance, never narrower", () => {
    expect(bandHalf(band, "defend")).toBeGreaterThan(0.05);
    expect(bandHalf(band, "rescue")).toBeGreaterThan(0.05);
    for (const f of ["shelter", "harvest", "industrialize", "defend", "rescue", "unknown-family"]) expect(bandHalf(band, f)).toBeGreaterThanOrEqual(0.05);
  });
  it("a family without its own entry uses the default; the old point settings are gone", () => {
    expect(bandHalf(band, "no-such-family")).toBe(band.default);
    const search = GEN.search as unknown as Record<string, unknown>;
    expect(search["tolerance"]).toBeUndefined();
    expect(search["verifyWithin"]).toBeUndefined();
  });
});
