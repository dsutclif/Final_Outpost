import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSim } from "../packages/sim/src/index.js";
import { Recorder, decodeChunk, type Chunk, type RunMeta } from "../packages/sim/src/records.js";
import { Reporter } from "../packages/client/src/report.js";
import { batches, BATCH_BYTES } from "../packages/client/src/telemetry.js";
import type { TelemetryEvent } from "../packages/client/src/save.js";
// @ts-expect-error plain JS endpoint
import { validate } from "../api/telemetry.js";
import { recordBotRun } from "./record-run.js";
import { replay } from "./replay-run.js";

const L10 = JSON.parse(readFileSync("levels/packs/s1/s1-L010.json", "utf8"));
const bytes = (c: Chunk): number => JSON.stringify(c).length;
const meta: RunMeta = { session: "s", run: "r", level: "s1-L010", build: "b", engine: "e", content: "c", src: "player" };

describe("play records", () => {
  const run = recordBotRun(L10, "average", 1);
  const kinds = new Set(run.records.map((r) => r.k));
  const minutes = run.records.at(-1)!.t / 30 / 60;

  it("covers the events of a defend run, each with tick and wall clock", () => {
    for (const k of ["start", "input", "pos", "pickup", "pay", "build", "hire", "guard", "job", "warn", "wave", "cleared", "fight", "end"]) expect(kinds, k).toContain(k);
    for (const r of run.records) { expect(Number.isInteger(r.t)).toBe(true); expect(r.w).toBeGreaterThan(0); }
    for (const p of run.records.filter((r) => r.k === "pay" && r["bought"])) expect(p["n"]).toBeLessThanOrEqual(p["cost"] as number);
    const hire = run.records.find((r) => r.k === "hire")!;
    expect(hire).toMatchObject({ role: expect.any(String), scrap: expect.any(Number), cash: expect.any(Number) });
    expect(run.records.find((r) => r.k === "pickup")).toMatchObject({ pile: expect.any(String), n: expect.any(Number), secs: expect.any(Number), carry0: expect.any(Number), carry1: expect.any(Number) });
  });

  it("records the core being hit and the wall breached when nobody plays", () => {
    const sim = createSim({ ...L10, seed: 1 });
    const rec = new Recorder(sim, meta);
    while (!sim.state.over && sim.state.tick < 9000) rec.tick(sim.step({ dx: 0, dy: 0 }), { dx: 0, dy: 0 });
    rec.end("lose", "test");
    const got = new Set(rec.drain()!.r.map((r) => r.k));
    expect([...got]).toEqual(expect.arrayContaining(["core", "warn", "wave"]));
  });

  it("replays from level, seed and inputs to the identical end state", () => {
    const r = replay(L10, run.records);
    expect(r).toEqual({ sameLevel: true, hash: run.hash, recorded: run.hash, tick: run.records.at(-1)!.t });
  });

  it("stays small: a bot run, and a finger that turns on every tick", () => {
    const perMin = bytes(run.chunk) / minutes;
    const sim = createSim({ ...L10, seed: 1 });
    let now = 1_000_000;
    const rec = new Recorder(sim, meta, {}, () => now);
    for (let i = 0; i < 1800 && !sim.state.over; i++) {
      const a = i / 20, input = { dx: Math.round(900 * Math.cos(a)), dy: Math.round(900 * Math.sin(a)) };
      now += 33 + (i % 3 === 0 ? 1 : 0);
      rec.tick(sim.step(input), input);
    }
    const worst = bytes(rec.drain()!) / (sim.state.tick / 1800);
    console.log(`bytes per minute: bot ${Math.round(perMin)}, every-tick steering ${Math.round(worst)}`);
    expect(perMin).toBeLessThan(12_000);
    expect(worst).toBeLessThan(25_000);
  });

  it("is uploaded by the game's reporter in rows the endpoint keeps, and replays from them", () => {
    const sent: TelemetryEvent[] = [];
    const rep = new Reporter({ record: async (e) => { sent.push(e); } }, () => ({ install: "install-0001", np: "new" }), "abc1234");
    const sim = createSim({ ...L10, seed: L10.seed });
    rep.levelStart("s1-L010", 1);
    rep.startRecords("s1-L010", sim, { attempt: 1 });
    rep.drag(true);
    for (let i = 0; i < 600; i++) {
      const input = { dx: i % 90 < 45 ? 1000 : -1000, dy: 0 };
      rep.tick(sim.state, sim.step(input), input);
      if (i === 300) rep.visibility(true);
    }
    rep.levelEnd({ outcome: "quit", reason: "quit", ticks: sim.state.tick, quits: 0, stars: 0 });
    const rows = sent.filter((e) => e.kind === "rec");
    expect(rows.length).toBeGreaterThanOrEqual(3);
    const stored = validate({ v: 2, events: sent }).events as TelemetryEvent[];
    expect(stored.filter((e) => e.kind === "rec")).toEqual(rows);
    const records = rows.flatMap((e) => decodeChunk(e["data"] as Chunk));
    expect(records.some((r) => r.k === "drag")).toBe(true);
    expect(records.some((r) => "decision" in r)).toBe(false);
    expect(replay(L10, records)).toMatchObject({ sameLevel: true, hash: sim.hash(), recorded: sim.hash() });
  });

  it("keeps a bot's decisions on bot records only, with what the bot could see", () => {
    const acts = run.records.filter((r) => r.k === "act");
    expect(acts.length).toBeGreaterThan(20);
    expect(acts[0]!["decision"]).toMatchObject({ rule: expect.any(String), reason: expect.any(String), score: expect.any(Number), usedLevelData: expect.any(Boolean) });
    expect(run.meta.view).toBe("full-map");
    expect(recordBotRun(L10, "human", 1).meta.view).toBe("screen");
    const sim = createSim({ ...L10, seed: 1 });
    const rec = new Recorder(sim, meta);
    rec.act("gather", { rule: "r", reason: "x", score: 1, usedLevelData: false }, 0);
    expect(rec.drain()!.r.filter((r) => r.k === "act")).toEqual([]);
  });

  it("cuts uploads by bytes as well as by count", () => {
    const row = (seq: number, size: number) => ({ v: 2 as const, kind: "rec" as const, seq, sent: false, ts: 1, install: "i", session: "s", build: "b", engine: "e", content: "c", np: null, data: "x".repeat(size) });
    const parts = batches([row(1, 30_000), row(2, 30_000), row(3, 100)]);
    expect(parts.map((p) => p.map((r) => r.seq))).toEqual([[1], [2, 3]]);
    for (const p of parts) expect(JSON.stringify(p).length).toBeLessThan(BATCH_BYTES);
  });
});
