import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Defend level rule 4: a defend level whose last wave holds warlords ends on "Defeat the warlord" with n = warlords on that wave.
const WARLORD = "hostile.boss_armoured";
const root = join(__dirname, "..", "..", "..", "levels", "packs");

function levelFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return levelFiles(p);
    return f.endsWith(".json") && f !== "index.json" ? [p] : [];
  });
}

describe("defend levels with a warlord last wave", () => {
  const found = levelFiles(root).map((p) => ({ p, l: JSON.parse(readFileSync(p, "utf8")) }))
    .filter(({ l }) => l.family === "defend" && Array.isArray(l.waves) && l.waves.length > 0)
    .map(({ p, l }) => ({ p, l, n: (l.waves[l.waves.length - 1].counts?.[WARLORD] ?? 0) as number }))
    .filter((x) => x.n > 0);
  it("finds the shipped warlord levels", () => { expect(found.length).toBeGreaterThanOrEqual(3); });
  for (const { p, l, n } of found) {
    it(`${l.id}: goal is boss with n = ${n}`, () => {
      expect(l.goal.type, p).toBe("boss");
      expect(l.goal.n, p).toBe(n);
      const main = (l.objectives ?? []).find((o: { id: string }) => o.id === "main");
      expect(main?.kind, p).toBe("boss");
      expect(main?.params?.n, p).toBe(n);
    });
  }
});
