// S5 (outpost-ops#520): the real walks behind the chain fit, shared by tools/rates-s5-chain.ts (gate 1) and tools/rates-s5-tables.ts. No side effects on import.
// See rates-s5-chain.ts for what is stepped and which inputs are read from the measured file.
import { readFileSync } from "node:fs";
import { createSim, FP, TPS, guardPost, outsideLines, within } from "../packages/sim/src/index.js";
import { moveAgent, ringPoint } from "../packages/sim/src/systems/common.js";
import { gatedMove, sectionMid } from "../packages/sim/src/systems/barriers.js";
import { boxedGatedMove } from "../packages/sim/src/systems/guards.js";
import { repin } from "../packages/rater/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";
import { chainTimes, payTicks, tPad, type ChainIn, type Path } from "../packages/generator/src/replacement.js";

type Json = Record<string, any>;
type V = { x: number; y: number };
const dist = (a: V, b: V): number => Math.hypot(a.x - b.x, a.y - b.y);

// ---------- the sim, as rates-s2-chain.ts load() builds it ----------
function load(L: number, withGate: boolean): Json {
  const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"))) as Json;
  defendLevelRules(m);
  ((m["waves"] ?? []) as Json[]).forEach((w, i) => { w["t"] = 99999 + i; });
  if (withGate) { const core = (m["entities"] as Json[]).find((e) => e["type"] === "sink.core")!; (m["entities"] as Json[]).push({ type: "struct.gate", id: "gate", at: [core["at"][0], core["at"][1] + 240], arrivals: { every: 9999, total: 1 } }); }
  return m;
}
const sims = new Map<string, { st: any; cp: any }>();
export const simOf = (L: number, gated: boolean) => { const k = `${L}${gated}`; if (!sims.has(k)) { const s = createSim(load(L, gated) as never); sims.set(k, { st: s.state, cp: s.compiled }); } return sims.get(k)!; };

// ---------- parse the measured file ----------
export interface Run {
  L: number; arm: "walkup" | "gated"; start: V; mode: "asap" | "inside"; keep: number; price: number; D: number; spawn: V;
  m: { moved: number; admit: number; inside: number; atPad: number; hired: number; guardIn: number; atPost: number }; hiredWas: string;
}
export function parse(path: string): Run[] {
  const lines = readFileSync(path, "utf8").split(/\r?\n/), runs: Run[] = [];
  let L = 0, cur: Partial<Run> | null = null;
  const num = (s: string, re: RegExp): number => { const r = s.match(re); return r ? Number(r[1]) : -1; };
  for (const ln of lines) {
    let r: RegExpMatchArray | null;
    if ((r = ln.match(/^={20} Level (\d+) =+/))) L = Number(r[1]);
    else if ((r = ln.match(/^### Level (\d+), (walkup|gated) arm, commander starts at .* \(([\d.]+),([\d.]+)\), mode (asap|inside), spare idle residents kept: (\d+)/))) {
      cur = { L: Number(r[1]), arm: r[2] as "walkup" | "gated", start: { x: Number(r[3]) * FP, y: Number(r[4]) * FP }, mode: r[5] as "asap" | "inside", keep: Number(r[6]) };
    } else if (cur && (r = ln.match(/^replacement hire: .* price (\d+) scrap; commander ([\d.]+) u from/))) { cur.price = Number(r[1]); cur.D = Number(r[2]); }
    else if (cur && (r = ln.match(/^settler_sent: .*"at":\{"x":(\d+),"y":(\d+)\}/))) cur.spawn = { x: Number(r[1]), y: Number(r[2]) };
    else if (cur && ln.startsWith("t=0 guard_died")) {
      const m = { moved: num(ln, /moved_in (\d+) ticks/), admit: num(ln, /recruit_arrived (\d+) ticks/), inside: num(ln, /settler inside the wall (\d+) ticks/), atPad: num(ln, /commander on the pad (\d+) ticks/), hired: num(ln, /; hired (\d+) ticks/), guardIn: num(ln, /new guard inside the wall (\d+) ticks/), atPost: num(ln, /at its post \(within 12 u\) (\d+) ticks/) };
      runs.push({ ...(cur as Run), m, hiredWas: /\(a spare idle resident\)/.test(ln) ? "spare" : "settler" }); cur = null;
    }
  }
  return runs;
}

// ---------- the real walks ----------
const SLOT = 1;       // the victim is guard id 1 (hired first through the pad, post 0); start residents have slot = id (sim.ts:223); the death settler takes the lowest free slot = 1 (common.ts:188)
const CAP = 2400;
function idleTrace(st: any, cp: any, from: V): V[] {
  const target = ringPoint(st.core.pos, SLOT, cp.residents.idleRadiusX, cp.residents.idleRadiusY), pos = { ...from }, tr: V[] = [{ ...pos }];
  for (let i = 0; i < CAP; i++) { gatedMove(st, cp, pos, target, cp.residents.idleSpeed, cp.residents.arrive); tr.push({ ...pos }); }
  return tr;
}
/** ticks for a guard that starts at `from` to stand within one body gap of post 0; boxedGatedMove each tick, as guardStep does. */
const legInfo = { insideN: -1, cross: { x: 0, y: 0 } as V };
function guardLeg(st: any, cp: any, from: V): number {
  const role = cp.roles["role.defender"], post = guardPost(st, cp, 0, null), pos = { ...from }, gap = 2 * cp.guards.radius;
  legInfo.insideN = -1;
  for (let n = 0; n < CAP; n++) {
    if (legInfo.insideN < 0 && !outsideLines(st, pos)) { legInfo.insideN = n; legInfo.cross = { ...pos }; }
    if (within(pos, post, gap)) return n;
    guardMove(st, cp, role, pos, post);
  }
  return -1;
}
/** Middle of the gate section nearest p (residents.ts:247, not exported there). */
function nearestGate(st: any, p: V): V | null {
  let best: V | null = null, bd = 0;
  for (const line of st.barriers) for (const s of line.sections) { if (!s.gate) continue; const m = sectionMid(s), dx = m.x - p.x, dy = m.y - p.y, d = dx * dx + dy * dy; if (!best || d < bd) { best = m; bd = d; } }
  return best;
}
/** One tick of guardStep's movement with no hostile in range and none on the map (residents.ts:228-243). */
function guardMove(st: any, cp: any, role: any, pos: V, post: V): void {
  if (role.sortie && st.barriers.length > 0 && outsideLines(st, pos)) {
    const home = nearestGate(st, pos);
    if (home && !within(pos, home, cp.defense.barrierStop)) { boxedGatedMove(st, cp, pos, home, role.speed, cp.residents.arrive); return; }
  }
  boxedGatedMove(st, cp, pos, post, role.speed, cp.residents.arrive);
}
const walk = (d: number, range: number, spd: number): number => Math.ceil(Math.max(0, d - range) / spd);

interface T3 { inside: number; hired: number; atPost: number }
export interface Fit { r: Run; pred: T3; err: T3; chain: ReturnType<typeof chainTimes>; }
export function fit(r: Run, dS: number, dG: number): Fit {
  const gated = r.arm === "gated", { st, cp } = simOf(r.L, gated);
  const pad = st.pads.find((p: any) => p.id === "train").pos, padRange = cp.pads.range, spd = cp.player.speed;
  let admit = 1, tpGate: number | undefined, from: V[] = [], offset = 0;
  if (gated) {
    const g = cp.gate, admitSpot = { x: g.pos.x, y: g.pos.y + g.admitOffsetY };
    admit = walk(dist(r.start, admitSpot), g.admitRange, spd);
    const k = dist(r.start, admitSpot) > g.admitRange ? g.admitRange / dist(r.start, admitSpot) : 1;
    const stop = { x: admitSpot.x + (r.start.x - admitSpot.x) * k, y: admitSpot.y + (r.start.y - admitSpot.y) * k };
    tpGate = admit + walk(dist(stop, pad), padRange, spd);
    // the settler queues at its spot until admitted: moveAgent at gateSpeed (housing.ts stepGate), then the idle walk from where it stands
    const spot = { x: g.pos.x - g.queueSpacing, y: g.pos.y + g.queueOffsetY }, q = { ...r.spawn };
    for (let i = 0; i < admit; i++) moveAgent(st, cp, q, spot, cp.residents.gateSpeed, cp.residents.arrive);
    from = idleTrace(st, cp, q); offset = admit;
  } else { from = idleTrace(st, cp, r.spawn); offset = 0; }
  const insideN = from.findIndex((p) => !outsideLines(st, p));
  const settlerInside = offset + insideN + dS;
  const posAt = (t: number): V => from[Math.max(0, Math.min(from.length - 1, t - offset - dS))]!;
  const hiredFor = (fromT: number): number => Math.max(tpGate ?? tPad(r.D), fromT) + payTicks(r.price);
  const ci: ChainIn = {
    padDistU: r.D, price: r.price, settlerInsideTicks: settlerInside, admitTicks: admit, ...(tpGate !== undefined ? { gatedPadTicks: tpGate } : {}),
    asapLegTicks: (h) => guardLeg(st, cp, posAt(h + dG)),
    insideLegTicks: guardLeg(st, cp, posAt(hiredFor(gated ? Math.max(admit, settlerInside + 1) : settlerInside + 1) + dG)),
    spareLegTicks: guardLeg(st, cp, spareSpot(st, cp, pad)),
  };
  const chain = chainTimes(ci);
  const path: Path = r.keep > 0 ? "spare" : gated ? (r.mode === "asap" ? "gatedAsap" : "gatedInside") : (r.mode === "asap" ? "walkupAsap" : "walkupInside");
  const o = chain[path];
  // the measured "settler inside the wall" of an asap run is the hired guard crossing, not the idle walk: compare the crossing it makes (guard inside the wall) instead
  const asap = path === "walkupAsap" || path === "gatedAsap";
  let guardIn = -1; if (asap) { guardLeg(st, cp, posAt(o.hired + dG)); guardIn = o.hired + legInfo.insideN; if (process.env.DBG) console.log(`  dbg L${r.L} ${r.arm} hired ${o.hired} at ${JSON.stringify({ x: posAt(o.hired + dG).x / FP, y: posAt(o.hired + dG).y / FP })} crosses at +${legInfo.insideN} (${(legInfo.cross.x / FP).toFixed(0)},${(legInfo.cross.y / FP).toFixed(0)}) measured guard-in ${r.m.guardIn}`); }
  const pred = { inside: asap ? guardIn : settlerInside, hired: o.hired, atPost: o.operational };
  const err = { inside: r.keep > 0 ? 0 : (asap ? r.m.guardIn : r.m.inside) < 0 ? 0 : pred.inside - (asap ? r.m.guardIn : r.m.inside), hired: pred.hired - r.m.hired, atPost: pred.atPost - r.m.atPost };
  return { r, pred, err, chain };
}
/** The spare idle resident: of the start residents' ring spots (slot k = resident id k, residents settled on their idle ring) the one farthest from the pad is hired last, so it is the one left when one idle is kept. */
function spareSpot(st: any, cp: any, pad: V): V {
  const n = st.residents.length; let best: V = { x: 0, y: 0 }, bd = -1;
  for (let k = 0; k < n; k++) { const p = ringPoint(st.core.pos, k, cp.residents.idleRadiusX, cp.residents.idleRadiusY); if (dist(p, pad) > bd) { bd = dist(p, pad); best = p; } }
  return best;
}
