import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { flagGaps } from "./calc-sim-gap-core.js";

const toolsDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(toolsDir, "..");

/** Every check script: tools/*.ts|cjs and tools/review/*.ts|cjs, tests excluded. */
function scripts(): string[] {
  const out: string[] = [];
  for (const sub of ["tools", "tools/review"]) {
    for (const f of readdirSync(join(root, sub))) {
      if (/\.(ts|cjs)$/.test(f) && !/\.test\.ts$/.test(f)) out.push(`${sub}/${f}`);
    }
  }
  return out.sort();
}

describe("tools/CHECKS.md", () => {
  const text = readFileSync(join(toolsDir, "CHECKS.md"), "utf8");

  it("names every script in backticks", () => {
    const missing = scripts().filter((s) => !text.includes("`" + s + "`"));
    expect(missing).toEqual([]);
  });

  it("has no stale entries", () => {
    const named = [...text.matchAll(/`(tools\/[^`\s]+)`/g)].map((m) => m[1]!);
    const stale = named.filter((n) => !existsSync(join(root, n)));
    expect(stale).toEqual([]);
  });
});

describe("flagGaps", () => {
  const rows = [
    { id: "a", what: "high", calc: 2.0, sim: 1.0 },
    { id: "b", what: "close", calc: 1.1, sim: 1.0 },
    { id: "c", what: "low", calc: 0.5, sim: 1.0 },
    { id: "d", what: "own limit", calc: 2.0, sim: 1.0, limit: 3 },
  ];
  const out = flagGaps(rows);

  it("flags a calculator that reads high", () => {
    expect(out[0]).toMatchObject({ flagged: true, direction: "calc-high" });
  });
  it("passes a gap inside the default limit", () => {
    expect(out[1]).toMatchObject({ flagged: false, direction: "match" });
  });
  it("flags a calculator that reads low", () => {
    expect(out[2]).toMatchObject({ flagged: true, direction: "calc-low" });
  });
  it("uses a row's own limit", () => {
    expect(out[3]).toMatchObject({ flagged: false });
  });
  it("guards sim 0", () => {
    expect(flagGaps([{ id: "z", what: "zero", calc: 1, sim: 0 }])[0]).toMatchObject({ ratio: Infinity, flagged: true });
  });
});
