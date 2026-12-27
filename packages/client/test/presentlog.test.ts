import type { State } from "@fo/sim";
import type { StoryCue } from "@fo/skins";
import { describe, expect, it } from "vitest";
import { gpuText } from "../src/app.js";
import { PresentLog, WATCH_MS } from "../src/story/presentlog.js";

describe("the presentation log", () => {
  const st = { tick: 90, player: { pos: { x: 10_000, y: 20_000 } }, residents: [], hostiles: [], sales: null } as unknown as State;
  const cue = { id: "arrive", on: { start: true }, do: [{ vehicle: "buggy" }, { line: "hello", who: "commander" }] } as unknown as StoryCue;

  it("one cue gives one row: model, loaded, drawn, and how far from its sim place", () => {
    let now = 1000, buggy = false, px = 13;
    const log = new PresentLog({
      shown: (k) => (k === "player" ? { model: "unit.player", loaded: true, drawn: true, at: { x: px, z: 24 } }
        : k === "vehicle:buggy" ? { model: "decor.buggy", loaded: buggy, drawn: buggy, at: buggy ? { x: 0, z: 0 } : null } : null),
      castKey: (w) => (w === "commander" ? "player" : null),
      customerOf: () => null,
    }, () => now);
    now = 1500;
    log.cue(cue, st);
    log.frame(st);
    // the buggy's file comes in late: the row keeps "not loaded when the cue fired" and says when it was drawn
    now = 2100; buggy = true; px = 40;
    log.frame(st);
    now = 1500 + WATCH_MS + 1; px = 500;
    log.frame(st);
    expect(log.rows).toEqual([{ cue: "arrive", n: 0, tick: 90, ms: 500, items: [
      { key: "vehicle:buggy", model: "decor.buggy", loaded: false, drawn: false, drawnMs: 600, dist: null, maxDist: null },
      { key: "player", model: "unit.player", loaded: true, drawn: true, drawnMs: 0, dist: 5, maxDist: 30.3 },
    ] }]);
  });

  it("the overlay line carries the estimate, the ratio, the canvas and the contexts", () => {
    const f = { cw: 1170, ch: 2532, lookDpr: 2.75, geos: 1, texs: 1, texMissing: 0, estMB: 300, lost: 0 };
    expect(gpuText(f, { target: 200e6, texture: 90e6, geometry: 10e6, total: 300e6 }, 2))
      .toBe("GPU ~300 MB (targets 200, textures 90, geometry 10) · canvas 1170x2532 · ratio 2.75 · contexts 2");
    expect(gpuText(null, null, 0)).toBe("GPU: no level");
  });
});
