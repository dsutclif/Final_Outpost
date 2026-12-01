import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("stress script runs, prints the table and a top-5 profile, and writes the report", () => {
  const out = join(mkdtempSync(join(tmpdir(), "stress-")), "r.json");
  const text = execFileSync("pnpm", ["exec", "vite-node", "tools/stress-waves.ts", "--", "--mult", "1,2", "--maxSeconds", "8", "--out", out], { encoding: "utf8" });
  expect(text).toContain("top 5 by self time");
  const r = JSON.parse(readFileSync(out, "utf8"));
  expect(r.rows.map((x: { mult: number }) => x.mult)).toEqual([1, 2]);
  expect(r.top.length).toBeGreaterThan(0);
}, 120_000);
