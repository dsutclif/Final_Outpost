import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkManifest, mergeSeedResults, runSeedTask, seedTasks, type SeedResult } from "./check-level.js";

describe("levels:check seed spreading", () => {
  const m = JSON.parse(readFileSync(new URL("../levels/packs/s1/" + (JSON.parse(readFileSync(new URL("../levels/packs/s1/pack.json", import.meta.url), "utf8")) as { levels: { file: string }[] }).levels[0]!.file, import.meta.url), "utf8")) as { id: string; family?: string };
  it("seeds run in any order and merge back to the one-process row", () => {
    const tasks = seedTasks(2, 1);
    const res: SeedResult[] = new Array(tasks.length);
    for (const i of tasks.map((_, k) => k).reverse()) res[i] = runSeedTask(m, tasks[i]!);
    const merged = mergeSeedResults(m, 2, 1, res, 0);
    const whole = checkManifest(m, 2, 1);
    expect({ ...merged, seconds: 0 }).toEqual({ ...whole, seconds: 0 });
  });
  it("refuses a merge with missing seeds", () => {
    expect(() => mergeSeedResults(m, 2, 1, [], 0)).toThrow(/expected/);
  });
});
