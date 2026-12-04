import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createSim } from "@fo/sim";
import { Nav } from "../src/index.js";
import { NavRef } from "./nav-reference.js";

// outpost-ops#241: the faster A* must return the very routes the old one did (same cells, same order),
// with and without soft-avoid pads, on every pack level. A reused-scratch bug shows up as a diff here.
const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../levels/packs/s1");
const pack = JSON.parse(readFileSync(join(dir, "pack.json"), "utf8")) as { levels: { id: string }[] };
const ids = pack.levels.map((l) => l.id).slice(0, 20);

describe("nav routes equal the pre-speed-up routes", () => {
  it("route() and waypoint() match on every pack level", () => {
    expect(ids.length).toBe(20);
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    let routes = 0, long = 0;
    for (const id of ids) {
      const sim = createSim(JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")));
      const cp = sim.compiled, st = sim.state;
      const a = new Nav(cp), b = new NavRef(cp);
      a.refresh(st); b.refresh(st);
      const pt = () => ({ x: Math.round(rnd() * cp.map.w), y: Math.round(rnd() * cp.map.h) });
      for (let k = 0; k < 50; k++) {
        const from = pt(), to = pt();
        const avoid = k % 2 ? [{ ...pt(), r: 14000 }, { ...pt(), r: 10000 }] : [];
        expect(a.route(from, to), `${id} route ${k}`).toEqual(b.route(from, to));
        const wa = a.waypoint(from, to, avoid), wb = b.waypoint(from, to, avoid);
        expect(wa, `${id} waypoint ${k}`).toEqual(wb);
        routes++;
        if (a.route(from, to).length > 1) long++;
      }
    }
    // the sample must contain real detours, or the comparison proves nothing
    expect(long).toBeGreaterThan(50);
    expect(routes).toBe(1000);
  });
});
