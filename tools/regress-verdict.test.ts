import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkManifest, rowVerdict, shippedPacks, type Row } from "./check-level.js";

// The bot regression suite (outpost-ops#100): `pnpm levels:check` fails a pack on a stall or an infeasible level.
// This test pins the verdict on rows and on real replays: one good shipped level passes, a seeded infeasible level fails.
const levelsDir = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "levels");
const human = { mean: 3, recorded: 3, earned: [], three: 1, miss: "" };
const goodRow: Row = { id: "x", family: "f", feasible: true, refMinMargin: 0.5, stalls: [], wins: {}, stars: {}, goodThree: 1, loopBad: [], human, seconds: 0 };

describe("levels:check verdict", () => {
  it("passes a good row and flags a stall, an infeasible level and a loop over its cap", () => {
    expect(rowVerdict(goodRow)).toEqual({ ok: true, reasons: [] });
    expect(rowVerdict({ ...goodRow, stalls: ["good#2@900"] }).reasons[0]).toMatch(/stalls good#2@900/);
    expect(rowVerdict({ ...goodRow, feasible: false, refMinMargin: -1 }).reasons[0]).toMatch(/infeasible/);
    expect(rowVerdict({ ...goodRow, feasible: false, refMinMargin: 0.1 }).reasons[0]).toMatch(/margin 0.10/);
    expect(rowVerdict({ ...goodRow, loopBad: ["9 x k"] }).ok).toBe(false);
  });

  it("reports a human-star miss only when the level recorded a mean (or in strict mode)", () => {
    const miss = { ...human, miss: "no three-star seed" };
    expect(rowVerdict({ ...goodRow, human: miss }).ok).toBe(false);
    expect(rowVerdict({ ...goodRow, human: { ...miss, recorded: null } }).ok).toBe(true);
    expect(rowVerdict({ ...goodRow, human: { ...miss, recorded: null } }, true).ok).toBe(false);
    expect(rowVerdict({ ...goodRow, human: miss }, false, true).ok).toBe(true);
    expect(rowVerdict({ ...goodRow, stalls: ["a"], human: miss }, false, true).ok).toBe(false);
  });

  it("every pack in index.json exists with its level files, so --all covers every shipped pack", () => {
    const packs = shippedPacks(levelsDir);
    expect(packs.length).toBeGreaterThan(0);
    for (const dir of packs) {
      expect(existsSync(join(dir, "pack.json"))).toBe(true);
      const pack = JSON.parse(readFileSync(join(dir, "pack.json"), "utf8")) as { levels: { file: string }[] };
      for (const l of pack.levels) expect(existsSync(join(dir, l.file)), `${dir} ${l.file}`).toBe(true);
    }
  });

  it("replays a shipped level as good and the same level with no time as failing", { timeout: 120_000 }, () => {
    const m = JSON.parse(readFileSync(join(levelsDir, "packs", "s1", "s1-L006.json"), "utf8")) as { id: string; params: Record<string, number> };
    expect(rowVerdict(checkManifest(m, 1, 1)).ok).toBe(true);
    const seeded = { ...m, params: { ...m.params, "level.budgetSeconds": 3 } };
    const bad = rowVerdict(checkManifest(seeded, 1, 1));
    expect(bad.ok).toBe(false);
    expect(bad.reasons.join(" ")).toMatch(/infeasible|stalls/);
  });
});
