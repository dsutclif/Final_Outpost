import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assignPool, type PoolSlot } from "../packages/generator/src/index.js";
import { sequenceRange } from "../packages/sequencer/src/index.js";
import sequencer from "../packages/sequencer/data/sequencer.json";
import { ENGINE_VERSION } from "../packages/sim/src/index.js";
import type { PoolRow } from "./build-levels.js";

// The pool of old levels (tools/old-levels-pool.ts) is read by the generator's own placement.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rows = JSON.parse(readFileSync(join(root, "levels", "candidates", "pool", "old-26plus", "rows.json"), "utf8")) as PoolRow[];

describe("old-26plus pool", () => {
  it("every row has its manifest and assignPool places it on a matching slot", () => {
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(existsSync(join(root, r.manifest))).toBe(true);
    const slots: PoolSlot[] = rows.map((r, i) => ({
      index: i + 1, family: r.family, secondary: r.secondary, goal: r.goal, features: r.features, target: r.D,
      funThreshold: r.family === "defend" ? sequencer.funThresholds.defend : sequencer.funThresholds.band,
    }));
    const placed = assignPool(slots, rows);
    expect(placed.assignments.length).toBe(rows.length);
    expect(placed.empty).toEqual([]);
  });

  it("dry run on the current sequencer's slots 26-200", () => {
    const slots: PoolSlot[] = sequenceRange(1, 200, [], { engine: ENGINE_VERSION }).slice(25)
      .map((q) => ({ index: q.index, family: q.family, secondary: q.secondary, goal: q.goalType, features: q.features, target: q.target, funThreshold: q.funThreshold }));
    const placed = assignPool(slots, rows);
    console.log(`dry run: ${placed.assignments.length} of ${slots.length} slots (26-200) filled from ${rows.length} pool rows`);
    expect(placed.assignments.length + placed.empty.length).toBe(slots.length);
  });
});
