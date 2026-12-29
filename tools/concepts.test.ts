import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { content } from "../packages/content/src/index.js";
import { CONTRACT_IDS } from "../packages/skins/src/index.js";
import { CONCEPTS_PATH, buildConcepts, renderConcepts } from "./concepts-lib.js";

describe("generated concepts file", () => {
  it("is up to date (run `pnpm concepts:build` after changing content or skin names)", () => {
    expect(readFileSync(CONCEPTS_PATH, "utf8")).toBe(renderConcepts());
  });

  it("gives every id a Mars name", () => {
    const nameless = buildConcepts().filter((c) => !c.name.trim()).map((c) => c.id);
    expect(nameless, `no Mars name for: ${nameless.join(", ")}`).toEqual([]);
  });

  it("does not hand-list an id a registry already supplies", () => {
    const keys = new Set<string>();
    for (const v of Object.values(content as unknown as Record<string, unknown>)) {
      if (v && typeof v === "object") for (const k of Object.keys(v)) keys.add(k);
    }
    expect(CONTRACT_IDS.filter((id) => keys.has(id))).toEqual([]);
  });
});
