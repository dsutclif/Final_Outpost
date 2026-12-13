import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GEN } from "../src/index.js";

// Doug 2026-11-14 and again 2026-12-13: attacks come only from the camera side (viewClear.attackSides: south and east).
// The generator had the rule, but Levels 10, 15 and 21 kept older waves from the north and west: check the shipped files.
const levels = join(dirname(fileURLToPath(import.meta.url)), "../../../levels");
const files = [join(levels, "story"), ...readdirSync(join(levels, "packs"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(levels, "packs", d.name))]
  .flatMap((dir) => readdirSync(dir).filter((f) => /L\d+\.json$/.test(f)).map((f) => join(dir, f)));
type Ent = { type: string; points?: [number, number][]; gates?: number[] };
type M = { id: string; waves?: { side?: string | string[] }[]; entities: Ent[] };
const read = (f: string) => JSON.parse(readFileSync(f, "utf8")) as M;
const allowed: readonly string[] = GEN.viewClear.attackSides;

/** Which wall of a rectangular ring section i (point i to i + 1) stands on. */
const wallSide = (pts: [number, number][], i: number): string => {
  const p = pts[i]!, q = pts[(i + 1) % pts.length]!;
  if (p[1] === q[1]) return p[1] === Math.min(...pts.map((r) => r[1])) ? "n" : "s";
  return p[0] === Math.max(...pts.map((r) => r[0])) ? "e" : "w";
};

describe("attack waves come only from the camera side", () => {
  it("every wave of every shipped level names its side, and it is south or east", () => {
    expect(files.length).toBeGreaterThan(20);
    const bad = files.flatMap((f) => {
      const m = read(f);
      // a wave without a side comes from the north (sim compile.ts)
      const sides = (m.waves ?? []).flatMap((w) => [w.side ?? "none"].flat()).filter((s) => !allowed.includes(s));
      return sides.length ? [`${m.id}: ${[...new Set(sides)].join(",")}`] : [];
    });
    expect(bad).toEqual([]);
  });

  it("every gate of a level with waves stands on the south or east wall", () => {
    const bad = files.flatMap((f) => {
      const m = read(f);
      if (!m.waves?.length) return [];
      return m.entities.filter((e) => e.type === "barrier.line").flatMap((r) =>
        (r.gates ?? []).map((i) => wallSide(r.points!, i)).filter((s) => !allowed.includes(s)).map((s) => `${m.id}: gate on ${s}`));
    });
    expect(bad).toEqual([]);
  });
});
