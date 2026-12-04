import { createSim } from "@fo/sim";
import { describe, expect, it } from "vitest";
import level1 from "../../../levels/golden/proto-L001.json";
import type { Manifest } from "@fo/content";
import { MISSION_CONTROL_FAILS, easier, effectiveMode, levelForMode, needsPicker, recordFail, recordWin, type Mode, type ModeProgress } from "../src/modes.js";
import { Reporter } from "../src/report.js";
import { DEFAULT_SETTINGS, MemoryStore, mergeProgress, mergeSettings, type TelemetryEvent } from "../src/save.js";

const prog = (): ModeProgress => ({ fails: {}, stepped: {} });

describe("difficulty modes", () => {
  it("the picker shows only from Level 11 (index 10), and only until a mode is picked", () => {
    for (let i = 0; i < 10; i++) expect(needsPicker(i, null)).toBe(false);
    expect(needsPicker(10, null)).toBe(true);
    expect(needsPicker(10, "pilot")).toBe(false);
    for (let i = 0; i < 10; i++) expect(effectiveMode(`L${i}`, i, "captain", prog())).toBe("cadet");
    expect(effectiveMode("L10", 10, "captain", prog())).toBe("captain");
  });

  it("Mission Control steps one mode easier after 2 fails, never below Cadet", () => {
    const p = prog();
    expect(recordFail("L20", 19, "captain", p)).toBeNull();
    expect(recordFail("L20", 19, "captain", p)).toBe("pilot");
    expect(effectiveMode("L20", 19, "captain", p)).toBe("pilot");
    expect(recordFail("L20", 19, "captain", p)).toBeNull();
    expect(recordFail("L20", 19, "captain", p)).toBe("cadet");
    for (let i = 0; i < 6; i++) expect(recordFail("L20", 19, "captain", p)).toBeNull();
    expect(effectiveMode("L20", 19, "captain", p)).toBe("cadet");
    expect(easier("cadet")).toBe("cadet");
    // Levels 1-10 are Cadet: nothing to step to
    const q = prog();
    for (let i = 0; i < MISSION_CONTROL_FAILS * 3; i++) expect(recordFail("L3", 2, null, q)).toBeNull();
    recordWin("L20", p);
    expect(p).toEqual({ fails: {}, stepped: {} });
  });

  it("the mode round-trips through the save", () => {
    expect(mergeSettings({ mode: "pilot" }).mode).toBe("pilot");
    expect(mergeSettings({ mode: "nope" }).mode).toBeNull();
    expect(DEFAULT_SETTINGS.mode).toBeNull();
    const p = mergeProgress({ ...mergeProgress({}), fails: { a: 1 }, stepped: { b: "cadet", c: "bad" } });
    expect(p.fails).toEqual({ a: 1 });
    expect(p.stepped).toEqual({ b: "cadet" });
  });

  it("the mode round-trips through a store", async () => {
    const s = new MemoryStore();
    await s.setSettings({ ...DEFAULT_SETTINGS, mode: "captain" });
    expect((await s.getSettings()).mode).toBe("captain");
  });

  it("levelForMode: a level without modes is returned unchanged; one with modes gets that mode's overlay", () => {
    const r = levelForMode(level1 as never, "pilot");
    expect(r.manifest).toBe(level1);
    expect(r.version).toBe("base");
    const base = { ...(level1 as object), waves: [{ t: 10, counts: { "hostile.creature": 10 } }], modes: { captain: { waveScale: 2 } } } as never as Manifest;
    const c = levelForMode(base, "captain");
    expect((c.manifest as any).waves[0].counts["hostile.creature"]).toBe(20);
    expect((c.manifest as any).modes).toBeUndefined();
    expect(c.version).toBe("captain");
    expect((levelForMode(base, "pilot").manifest as any).waves[0].counts["hostile.creature"]).toBe(10);
  });

  it("level telemetry carries mode, version and attempt", () => {
    const rows: TelemetryEvent[] = [];
    const r = new Reporter({ record: async (e: TelemetryEvent) => { rows.push(e); } }, () => ({ install: "i", np: null }), "b");
    const mode: Mode = "captain";
    r.levelStart("L12", 3, { mode, version: "captain" });
    createSim({ ...(level1 as object), seed: 1 });
    r.levelEnd({ outcome: "lose", reason: "x", ticks: 5, quits: 0, stars: 0 });
    for (const k of ["level_start", "level_end", "play_shape"]) expect(rows.find((e) => e.kind === k)).toMatchObject({ levelId: "L12", attempt: 3, mode: "captain", version: "captain" });
  });
});
