import { Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { CLINK_COLORS, Fx } from "../src/scene/fx.js";

describe("clink spark", () => {
  it("uses pale steel / white-yellow colours distinct from the normal hit burst", () => {
    expect(CLINK_COLORS.length).toBeGreaterThan(1);
    expect(CLINK_COLORS).not.toContain("#ff0000");
  });
  it("clink() spawns a short burst via burst()", () => {
    const calls: unknown[][] = [];
    const fake = { burst: (...a: unknown[]) => { calls.push(a); } };
    (Fx.prototype as unknown as { clink: (at: Vector3) => void }).clink.call(fake, new Vector3(1, 2, 3));
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toBe(CLINK_COLORS);
    expect(calls[0]![6]).toBeLessThanOrEqual(0.2); // short-lived
  });
});
