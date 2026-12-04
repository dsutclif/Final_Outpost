import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyModeOverlay, content } from "@fo/content";
import { compile, createSim } from "../src/index.js";

// Defend Phase 4 slice 1: the `modes` overlay and its one apply function.
const L10 = JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L010.json", import.meta.url), "utf8")) as any;
const withModes = (modes: unknown): any => ({ ...JSON.parse(JSON.stringify(L10)), modes });
const WL = "hostile.boss_armoured";

describe("mode overlay", () => {
  it("a level without modes compiles identically with or without a mode", () => {
    const a = JSON.stringify(compile(L10).manifest);
    for (const mode of ["cadet", "pilot", "captain"] as const) expect(JSON.stringify(compile(L10, content, mode).manifest)).toBe(a);
    expect(applyModeOverlay(L10, "cadet")).toBe(L10);
  });
  it("story levels (1-5) are untouched by a mode", () => {
    for (const f of ["L001", "L002", "L003", "L004", "L005"]) {
      let file: string | undefined;
      for (const dir of ["levels/story", "levels/golden"]) for (const n of [`${f}.json`, `story-${f}.json`, `s0-${f}.json`, `proto-${f}.json`]) { try { readFileSync(new URL(`../../../${dir}/${n}`, import.meta.url)); file = `${dir}/${n}`; } catch { /* next */ } }
      if (!file) continue;
      const m = JSON.parse(readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8"));
      expect(m.modes).toBeUndefined();
      expect(applyModeOverlay(m, "captain")).toBe(m);
    }
  });
  it("scales attackers, never the warlord", () => {
    const x = applyModeOverlay(withModes({ captain: { waveScale: 2 } }), "captain", (h) => h === WL);
    L10.waves.forEach((w: any, k: number) => {
      for (const [h, n] of Object.entries(w.counts as Record<string, number>)) expect(x.waves[k].counts[h]).toBe(h === WL ? n : Math.max(1, Math.round(n * 2)));
    });
    expect(L10.waves.some((w: any) => w.counts[WL] > 0)).toBe(true);
    const c = compile(withModes({ captain: { waveScale: [1, 3] } }), content, "captain");
    const w = c.manifest.waves;
    for (const [i, h] of w.entries()) if (h.counts[WL]) expect(h.counts[WL]).toBe(L10.waves[i].counts[WL]);
  });
  it("colonists and params overlay", () => {
    const x = applyModeOverlay(withModes({ cadet: { colonists: 7, params: { "core.burn": 1 } } }), "cadet");
    expect(x.people.filter((p: any) => p.role === "idle").length).toBe(7);
    expect(x.params["core.burn"]).toBe(1);
    expect(x.params["lots.block"]).toBe(L10.params["lots.block"]);
    expect(applyModeOverlay(withModes({ cadet: { colonists: 2 } }), "cadet").people.length).toBe(2);
  });
  it("params are validated against the content defaults", () => {
    expect(() => compile(withModes({ cadet: { params: { "no.such.param": 1 } } }))).toThrow(/no.such.param/);
    expect(() => compile(withModes({ cadet: { waveScale: 0 } }))).toThrow();
    expect(() => compile(withModes({ cadet: { bogus: 1 } }))).toThrow();
    expect(() => compile(withModes({ cadet: { waveScale: Array(L10.waves.length + 1).fill(1) } }))).toThrow(/waveScale/);
  });
  it("is idempotent per mode and leaves the other overlays out", () => {
    const l = withModes({ cadet: { waveScale: 0.5, colonists: 3 }, captain: { waveScale: 1.5 } });
    for (const mode of ["cadet", "pilot", "captain"] as const) {
      const once = applyModeOverlay(l, mode);
      expect(once.modes).toBeUndefined();
      expect(applyModeOverlay(once, mode)).toEqual(once);
    }
    expect(JSON.stringify(applyModeOverlay(l, "pilot"))).toBe(JSON.stringify({ ...L10, modes: undefined }));
  });
  it("createSim accepts a mode", () => {
    const sim = createSim(withModes({ cadet: { colonists: 2 } }), { mode: "cadet" });
    expect(sim.compiled.manifest.people.length).toBe(2);
  });
});
