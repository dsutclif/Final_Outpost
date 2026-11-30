import { describe, expect, it } from "vitest";
import { checkShard } from "./padViewLifetime.js";

// Shard 2 of the lifetime pad-visibility baseline (see pad-view-pack.test.ts and padViewLifetime.ts).
describe("pads hidden during their lifetime, shard 2 (baseline: can only go down)", () => {
  it("no level in this shard hides a pad that the baseline does not", () => {
    const { worse, count } = checkShard(2);
    expect(count).toBeGreaterThan(0);
    expect(worse).toEqual([]);
  });
}, 300_000);
