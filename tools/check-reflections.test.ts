import { describe, expect, it } from "vitest";
import { parseHeader, stampSource } from "./check-reflections.js";

describe("parseHeader", () => {
  it("reads source and covers with excludes", () => {
    const h = parseHeader("# Sim\nSource: abc12345\nCovers: packages/sim/src :(exclude)packages/sim/src/x.ts\n\nbody");
    expect(h.source).toBe("abc12345");
    expect(h.covers).toEqual(["packages/sim/src", ":(exclude)packages/sim/src/x.ts"]);
  });
  it("reports missing headers", () => {
    expect(parseHeader("# nothing")).toEqual({ source: null, covers: [] });
  });
});

describe("stampSource", () => {
  it("replaces the Source line only", () => {
    expect(stampSource("Source: old\nCovers: a\n", "new12345")).toBe("Source: new12345\nCovers: a\n");
  });
});
