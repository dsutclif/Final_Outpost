// S7 audit row 21: analysis of tools/rates-s7-trip.ts rows (commander position per tick). Testing only.
//   pnpm exec vite-node tools/rates-s7-trip-analyze.ts -- --in <trip-rows.jsonl> [--gap 5] [--run L15,drones_mix,1] [--out trips.json]
// Two trip definitions, both reported:
//   brief   delayed picks (pick tick - drop tick > 0 ticks, paired by (res, x, y) as tools/rates-s5-lag.ts) split into trips at gaps over --gap seconds.
//   task    contiguous stretches where the bot's current task is "drop" (brain.current.kind), tolerating --join seconds between stretches.
// Per trip: start spot = where he stood when the trip began (the tick before the first walking tick), first pick spot, last pick spot, out walk = path length from the start spot to the first pick,
//   back walk = path length from the last pick until he is within --home u of the start spot (capped at --cap seconds), duration, picks, distance start -> first pick (straight line).
import { readFileSync, writeFileSync } from "node:fs";
type Row = { arm: string; bot: string; seed: number; ticks: number; waveT: number[]; waveStart: [number, number][]; kills: [number, string][]; drops: [number, number, number, string, number][]; picks: [number, number, number, string][]; kinds: [number, string][]; x: number[]; y: number[] };
const args = process.argv.slice(2).filter((a) => a !== "--");
const arg = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const rows: Row[] = readFileSync(arg("in", ""), "utf8").split("\n").filter(Boolean).map((l) => { const r = JSON.parse(l) as Row; r.x.unshift(r.x[0]!); r.y.unshift(r.y[0]!); return r; });   // x[i] = position at tick i (the logger starts at tick 1)
const TPS = 30, GAP = Number(arg("gap", "5")) * TPS, JOIN = Number(arg("join", "2")) * TPS, HOME = Number(arg("home", "60")), CAP = Number(arg("cap", "20")) * TPS;
const only = arg("run", "");
const median = (a: number[]): number => { const s = [...a].sort((p, q) => p - q); return s.length ? (s.length % 2 ? s[s.length >> 1]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN; };
const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / (a.length || 1);
const q = (a: number[], p: number): number => { const s = [...a].sort((u, v) => u - v); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))]! : NaN; };
const fmt = (v: number, d = 1): string => (Number.isFinite(v) ? v.toFixed(d) : "-");
const path = (r: Row, a: number, b: number): number => { let s = 0; for (let t = Math.max(1, a); t <= Math.min(b, r.x.length - 1); t++) s += Math.hypot(r.x[t]! - r.x[t - 1]!, r.y[t]! - r.y[t - 1]!); return s; };
const dist = (r: Row, t: number, px: number, py: number): number => Math.hypot(r.x[Math.min(t, r.x.length - 1)]! - px, r.y[Math.min(t, r.x.length - 1)]! - py);
const kindAt = (r: Row): string[] => { const k = new Array<string>(r.x.length).fill("-"); for (let i = 0; i < r.kinds.length; i++) { const [t, v] = r.kinds[i]!, e = r.kinds[i + 1]?.[0] ?? r.x.length; for (let u = t; u < e && u < k.length; u++) k[u] = v; } return k; };
// tick index of x/y: onTick is called once per tick, so index i = i-th call; ticks in events are st.tick. Map tick -> index by the first call's tick.
// (rows log st.tick in events; x[] is one per call. The first call is tick 1 or 0: offset is read from the smallest tick in kinds/picks and checked below.)

interface Trip { stopX: number; stopY: number; stopS: number; excursionS: number; detourS: number; arm: string; bot: string; seed: number; def: string; t0: number; t1: number; dur: number; picks: number; startX: number; startY: number; firstX: number; firstY: number; lastX: number; lastY: number; outPath: number; backPath: number; direct: number; outS: number; backS: number; totalS: number; prev: string; next: string; wave: number }
const trips: Trip[] = [];
for (const r of rows) {
  if (only && `${r.arm},${r.bot},${r.seed}` !== only) continue;
  const kind = kindAt(r), N = r.x.length;
  const waveOf = (t: number): number => { let w = -1; for (const [i, tk] of r.waveStart) if (tk <= t) w = i; return w; };
  // ---- task trips
  const segs: [number, number][] = [];
  for (let t = 0; t < N; t++) if (kind[t] === "drop") { const last = segs[segs.length - 1]; if (last && t - last[1] <= JOIN) last[1] = t; else segs.push([t, t]); }
  const mk = (def: string, t0: number, t1: number, ps: [number, number, number, string][], prev: string, next: string): void => {
    if (!ps.length) return;
    const sIdx = Math.max(0, t0 - 1), first = ps[0]!, last = ps[ps.length - 1]!;
    const fi = Math.min(N - 1, first[0]), li = Math.min(N - 1, last[0]);
    const outPath = path(r, sIdx, fi);
    // back: from last pick until within HOME u of the start spot (or cap)
    let bt = li; while (bt < N - 1 && bt - li < CAP && dist(r, bt, r.x[sIdx]!, r.y[sIdx]!) > HOME) bt++;
    const backPath = path(r, li, bt);
    // stop: first tick at or after the last pick from which he stays within 3 u for the next 10 ticks (the spot his next task parks him), capped at CAP
    let st = li; while (st < N - 11 && st - li < CAP && dist(r, st + 10, r.x[st]!, r.y[st]!) > 3) st++;
    const stopS = (st - li) / TPS, excursionS = (st - sIdx) / TPS, direct0 = Math.hypot(r.x[st]! - r.x[sIdx]!, r.y[st]! - r.y[sIdx]!), allPath = path(r, sIdx, st), detourS = Math.max(0, allPath - direct0) / 155;
    trips.push({ stopX: r.x[st]!, stopY: r.y[st]!, stopS, excursionS, detourS, arm: r.arm, bot: r.bot, seed: r.seed, def, t0: sIdx, t1: li, dur: (li - sIdx) / TPS, picks: ps.length, startX: r.x[sIdx]!, startY: r.y[sIdx]!, firstX: first[1], firstY: first[2], lastX: last[1], lastY: last[2],
      outPath, backPath, direct: dist(r, sIdx, first[1], first[2]), outS: (fi - sIdx) / TPS, backS: (bt - li) / TPS, totalS: (bt - sIdx) / TPS, prev, next, wave: waveOf(sIdx) });
  };
  for (const [a, b] of segs) {
    const ps = r.picks.filter((p) => p[0] >= a && p[0] <= b + 1);
    mk("task", a, b, ps, kind[Math.max(0, a - 1)]!, kind[Math.min(N - 1, b + 1)]!);
  }
  // ---- brief trips: delayed picks, split at gaps
  const pend = new Map<string, number>(), delayed: [number, number, number, string][] = [];
  const evs = [...r.drops.map((d) => ({ t: d[0], k: "d", x: d[1], y: d[2], res: d[3] })), ...r.picks.map((p) => ({ t: p[0], k: "p", x: p[1], y: p[2], res: p[3] }))].sort((a, b) => a.t - b.t || (a.k === "d" ? -1 : 1));
  for (const e of evs) { const key = `${e.res}|${e.x}|${e.y}`; if (e.k === "d") pend.set(key, e.t); else { const d = pend.get(key); if (d !== undefined) { pend.delete(key); if (e.t - d > 0) delayed.push([e.t, e.x, e.y, e.res]); } } }
  delayed.sort((a, b) => a[0] - b[0]);
  let cur: [number, number, number, string][] = [];
  const flush = (): void => { if (cur.length) { const a = cur[0]![0]; let s = a; while (s > 0 && kind[s - 1] === "drop") s--; mk("brief", s, cur[cur.length - 1]![0], cur, kind[Math.max(0, s - 1)]!, kind[Math.min(N - 1, cur[cur.length - 1]![0] + 1)]!); cur = []; } };
  for (const p of delayed) { if (cur.length && p[0] - cur[cur.length - 1]![0] > GAP) flush(); cur.push(p); }
  flush();
}
const sum = (def: string, sel: (t: Trip) => boolean = () => true): void => {
  const T = trips.filter((t) => t.def === def && sel(t));
  console.log(`${def.padEnd(6)} n=${String(T.length).padStart(3)} | picks med ${fmt(median(T.map((t) => t.picks)), 0)} mean ${fmt(mean(T.map((t) => t.picks)), 1)} | outS med ${fmt(median(T.map((t) => t.outS)))} p25-p75 ${fmt(q(T.map((t) => t.outS), 0.25))}-${fmt(q(T.map((t) => t.outS), 0.75))} | backS med ${fmt(median(T.map((t) => t.backS)))} | toStop med ${fmt(median(T.map((t) => t.stopS)))} excursion med ${fmt(median(T.map((t) => t.excursionS)))} mean ${fmt(mean(T.map((t) => t.excursionS)))} p75 ${fmt(q(T.map((t) => t.excursionS), 0.75))} detour med ${fmt(median(T.map((t) => t.detourS)))} mean ${fmt(mean(T.map((t) => t.detourS)))} | totalS med ${fmt(median(T.map((t) => t.totalS)))} mean ${fmt(mean(T.map((t) => t.totalS)))} p25 ${fmt(q(T.map((t) => t.totalS), 0.25))} p75 ${fmt(q(T.map((t) => t.totalS), 0.75))} p90 ${fmt(q(T.map((t) => t.totalS), 0.9))} max ${fmt(Math.max(...T.map((t) => t.totalS)))} | direct u med ${fmt(median(T.map((t) => t.direct)), 0)} | outPath u med ${fmt(median(T.map((t) => t.outPath)), 0)}`);
};
for (const def of ["task", "brief"]) {
  console.log(`--- ${def}, all runs`);
  sum(def);
  for (const arm of ["L10", "L15", "L21"]) for (const bot of ["drones_mix", "full"]) { process.stdout.write(`${arm} ${bot.padEnd(10)} `); sum(def, (t) => t.arm === arm && t.bot === bot); }
}
const o = arg("out", ""); if (o) writeFileSync(o, JSON.stringify(trips));
