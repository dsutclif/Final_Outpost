// outpost-ops#233: how does the sim cope when waves are 2x, 5x and 10x today's size? Dev-only: the multiplier scales the wave counts of a COPY of
// the manifest in this script; the game never reads it. Prints sim ms per step per multiplier and a top-5 profile at the largest one, writes a JSON report.
//   pnpm stress:waves [-- --level levels/packs/s1/s1-L021.json --mult 1,2,5,10 --out out/stress-waves.json --maxSeconds 200]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Session } from "node:inspector";
import { createSim, TPS } from "../packages/sim/src/index.js";

const argv = process.argv.slice(2);
const arg = (n: string, d: string): string => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1]! : d; };
const LEVEL = arg("--level", "levels/packs/s1/s1-L021.json"), OUT = arg("--out", "out/stress-waves.json");
const MULTS = arg("--mult", "1,2,5,10").split(",").map(Number), MAX_S = Number(arg("--maxSeconds", "175"));

interface Wave { t: number; counts: Record<string, number> }
const base = JSON.parse(readFileSync(LEVEL, "utf8")) as { id: string; waves: Wave[] };
// Only the base-health fail stays, and the loop tops it up, so the run goes on: nobody defends here, and the point is the step time while the crowd is on the map.
const scaled = (k: number) => ({ ...base, fail: ["meter.base_health"], waves: base.waves.map((w) => ({ ...w, counts: Object.fromEntries(Object.entries(w.counts).map(([id, n]) => [id, n * k])) })) });
const pct = (xs: number[], p: number): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0; };

interface Row { mult: number; steps: number; hostilesPeak: number; msMean: number; msP95: number; msMax: number; msMeanCrowded: number; ended: string }
function run(k: number): Row {
  const sim = createSim({ ...scaled(k), seed: 1 } as never);
  sim.state.meters.baseHealth = sim.state.meters.baseHealthMax = 1_000_000_000; // the base cannot fall, so the crowd keeps arriving and fighting
  const ms: number[] = [], crowded: number[] = [];
  let peak = 0, why = "time";
  for (let t = 0; t < MAX_S * TPS && !sim.state.over; t++) {
    const t0 = performance.now();
    for (const e of sim.step({ dx: 0, dy: 0 })) if (e.t === "level_end") why = e.reason;
    const d = performance.now() - t0, n = sim.state.hostiles.length;
    ms.push(d); if (n >= 20) crowded.push(d); if (n > peak) peak = n;
  }
  const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return { mult: k, steps: ms.length, hostilesPeak: peak, msMean: mean(ms), msP95: pct(ms, 0.95), msMax: Math.max(0, ...ms), msMeanCrowded: mean(crowded), ended: why };
}

const f2 = (x: number): string => x.toFixed(3);
const rows = MULTS.map(run);
console.log(`stress ${base.id}: sim ms per step (30 steps = 1 s of play; a phone frame budget is about 16 ms of which the sim gets a few)`);
console.log("mult  steps  hostilesPeak  mean   p95    max    meanWith20+Hostiles  ended");
for (const r of rows) console.log(`${String(r.mult).padEnd(5)} ${String(r.steps).padEnd(6)} ${String(r.hostilesPeak).padEnd(13)} ${f2(r.msMean)} ${f2(r.msP95)} ${f2(r.msMax)} ${f2(r.msMeanCrowded)}${" ".repeat(12)}${r.ended}`);

// Profile the largest multiplier: self time by function from the V8 sampling profiler.
const session = new Session(); session.connect();
const post = <T>(m: string, p?: object): Promise<T> => new Promise((res, rej) => session.post(m, p ?? {}, (e, r) => (e ? rej(e) : res(r as T))));
await post("Profiler.enable"); await post("Profiler.setSamplingInterval", { interval: 200 }); await post("Profiler.start");
run(Math.max(...MULTS));
const { profile } = await post<{ profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[]; samples: number[]; timeDeltas: number[] } }>("Profiler.stop");
const self = new Map<number, number>();
profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
const byFn = new Map<string, number>();
for (const n of profile.nodes) {
  if (n.callFrame.url.startsWith("node:") || n.callFrame.functionName === "(program)" || n.callFrame.functionName === "(idle)") continue;
  const key = `${n.callFrame.functionName || "(anonymous)"} ${n.callFrame.url.replace(/^.*\/packages\//, "")}:${n.callFrame.lineNumber + 1}`;
  byFn.set(key, (byFn.get(key) ?? 0) + (self.get(n.id) ?? 0));
}
const total = [...byFn.values()].reduce((a, b) => a + b, 0) || 1;
const top = [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([fn, us]) => ({ fn, share: us / total }));
console.log(`top 5 by self time at ${Math.max(...MULTS)}x:`);
for (const t of top) console.log(`  ${(t.share * 100).toFixed(1).padStart(5)}%  ${t.fn}`);
mkdirSync(dirname(OUT), { recursive: true });
const worst = rows[rows.length - 1]!;
const SIM_BUDGET_MS = 4; // a few ms of a 16 ms phone frame
const verdict = worst.msP95 <= SIM_BUDGET_MS ? `sim holds at ${worst.mult}x (p95 ${f2(worst.msP95)} ms, budget ${SIM_BUDGET_MS} ms): drawing breaks first` : `sim breaks at ${worst.mult}x (p95 ${f2(worst.msP95)} ms over ${SIM_BUDGET_MS} ms)`;
console.log(verdict);
console.log("not measured here: draw calls, skinned meshes and frame time need the browser (pnpm review:probe with a throttle).");
writeFileSync(OUT, JSON.stringify({ level: base.id, rows, top, verdict }, null, 1));
console.log(`report: ${OUT}`);
