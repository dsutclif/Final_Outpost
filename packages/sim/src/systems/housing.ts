import type { Compiled } from "../compile.js";
import type { SimEvent } from "../events.js";
import { FP, TPS, within, type Vec } from "../fixed.js";
import { between } from "../rng.js";
import type { ResidentState, State } from "../state.js";
import { admitRecruit, freeSlots, moveAgent, newResident } from "./common.js";

/** Waiting residents walk to the waiting area and move in as soon as a slot frees; releasing containers free their recruit. */
export function stepHousing(st: State, cp: Compiled, out: SimEvent[]): void {
  for (const r of st.residents) {
    if (r.status !== "waiting") continue;
    if (freeSlots(st, cp) > 0) {
      r.status = "ok";
      r.role = "idle";
      out.push({ t: "moved_in", resident: r.id });
      continue;
    }
    moveAgent(st, cp, r.pos, cp.waiting, cp.residents.waitingSpeed, cp.residents.arrive);
  }
  for (const c of [...st.captures]) {
    if (c.state !== "releasing") continue;
    c.timer--;
    if (c.timer > 0) continue;
    st.captures.splice(st.captures.indexOf(c), 1);
    if (c.decoy) { out.push({ t: "decoy_opened", capture: c.id, at: { ...c.pos } }); continue; }
    const r = newResident(st, c.pos, "idle", "ok", "rescue");
    admitRecruit(st, cp, r, out);
    out.push({ t: "released", capture: c.id, resident: r.id, at: { ...c.pos } });
    // A crew pod: the recruit goes straight to its job, as if hired (no pad, no cost). Crew bunk in
    // the ship, so they never queue for a hab pod.
    if (c.joins) {
      if (r.status === "waiting") { r.status = "ok"; out.push({ t: "moved_in", resident: r.id }); }
      r.role = c.joins.role;
      r.assign = { from: c.joins.from, to: c.joins.to, node: c.joins.node, post: null };
      if (cp.roles[r.role]?.behavior === "guard") r.assign.post = st.residents.filter((x) => x.role === r.role).length - 1;
      out.push({ t: "joined", capture: c.id, resident: r.id, role: r.role });
    }
  }
}

/** Ticks a recruit waits for a hostile-free lull (arrivals.after) before it appears regardless. */
const GATE_LULL_WAIT = 20 * TPS;

/** A new settler appears just past the map edge at the gate's x and joins the gate queue (scheduled arrivals and guard-death settlers alike). */
function spawnAtGate(st: State, cp: Compiled): ResidentState {
  const g = cp.gate!;
  const pos = { x: g.pos.x + between(st.rng, -g.spawnSpread, g.spawnSpread + 1), y: cp.map.h + g.spawnOffsetY };
  const r = newResident(st, pos, "idle", "arriving", "gate");
  st.gateQueue.push(r.id);
  return r;
}

/**
 * Combat traits bit 16 (Doug, 2026-12-07): a guard died, so one new settler is sent at once; the commander then pays at the hire pad to turn it into a guard.
 * With an arrivals gate it joins the same queue and is admitted the same way as a scheduled arrival (the commander stands at the gate). It does not use up
 * `arrivals.total`, and `arrivals.after`, the gate's timer and `gate.queueMax` do not hold it back: one death, one settler.
 * With no gate (Doug, 2026-12-08: "settlers just walk up and don't need to be welcomed") it enters on foot past the map edge, at the core's x, and needs no
 * admission: it starts waiting for housing like any recruit with no slot yet, and the housing step moves it in (an idle settler, `moved_in`) on the next tick if the
 * dead guard's slot is free, after any recruit already waiting; it walks in through the wall gates like any resident. Either way one `settler_sent` event.
 */
export function guardDeathSettler(st: State, cp: Compiled, guard: ResidentState, out: SimEvent[]): void {
  if (cp.gate) {
    const r = spawnAtGate(st, cp);
    out.push({ t: "settler_sent", resident: r.id, guard: guard.id, at: { ...r.pos }, walkUp: false });
    return;
  }
  const spread = cp.residents.walkUpSpread;
  const pos = { x: st.core.pos.x + between(st.rng, -spread, spread + 1), y: cp.map.h + cp.residents.walkUpOffsetY };
  const r = newResident(st, pos, "idle", "waiting", "walkup");
  out.push({ t: "settler_sent", resident: r.id, guard: guard.id, at: { ...r.pos }, walkUp: true });
}

/** Recruits appear at the arrivals gate on a timer, queue, and are admitted when the player stands by the gate. */
export function stepGate(st: State, cp: Compiled, out: SimEvent[]): void {
  const g = cp.gate;
  if (!g) return;
  const T = st.timers;
  // opt-in (arrivals.after): the timer waits for that objective, and a recruit only appears with no hostile alive
  const waiting = g.after !== null && !st.objectives.some((o) => o.id === g.after && o.done);
  if (!waiting) T.gateAcc--;
  // a hostile that never dies must not hold the settlers back for good: after GATE_LULL_WAIT of waiting they come anyway
  const lull = g.after === null || st.hostiles.length === 0 || T.gateAcc <= -GATE_LULL_WAIT;
  if (!waiting && T.gateAcc <= 0 && T.gateLeft > 0 && lull && st.gateQueue.length < g.queueMax) {
    T.gateAcc = g.everyTicks;
    T.gateLeft--;
    const r = spawnAtGate(st, cp);
    if (g.after !== null) out.push({ t: "gate_arrival", resident: r.id });
  }
  if (g.walkIn) { stepGateWalkIn(st, cp, out); return; }
  st.gateQueue.forEach((id, k) => {
    const r = st.residents.find((x) => x.id === id)!;
    moveAgent(st, cp, r.pos, { x: g.pos.x - g.queueSpacing + k * g.queueSpacing, y: g.pos.y + g.queueOffsetY }, cp.residents.gateSpeed, cp.residents.arrive);
  });
  if (st.gateQueue.length > 0 && within(st.player.pos, { x: g.pos.x, y: g.pos.y + g.admitOffsetY }, g.admitRange)) {
    const id = st.gateQueue.shift()!;
    const r = st.residents.find((x) => x.id === id)!;
    out.push({ t: "recruit_arrived", resident: r.id, at: { ...r.pos } });
    admitRecruit(st, cp, r, out);
  }
}

/**
 * Opt-in (param gate.walkIn): a settler counts only once it has walked through the gate. The first in the queue starts
 * its walk in when it has reached its queue spot and the commander stands by the gate; once past the wall line it keeps
 * going even if the commander steps away. gate.sideX != 0: the gate is in a vertical wall and the queue forms outside it, east of it.
 */
function stepGateWalkIn(st: State, cp: Compiled, out: SimEvent[]): void {
  const g = cp.gate!;
  const side = g.sideX !== 0;
  const spot = (k: number): Vec => side
    ? { x: g.pos.x + g.sideX + k * g.queueSpacing, y: g.pos.y }
    : { x: g.pos.x - g.queueSpacing + k * g.queueSpacing, y: g.pos.y + g.queueOffsetY };
  const inside: Vec = side ? { x: g.pos.x - g.sideX, y: g.pos.y } : { x: g.pos.x, y: g.pos.y - g.admitRange };
  const stand: Vec = side ? { x: g.pos.x - g.sideX / 2, y: g.pos.y } : { x: g.pos.x, y: g.pos.y + g.admitOffsetY };
  // through the wall line, and in line with the gate (a settler spawned beside the gate is not 'inside' yet)
  const past = (p: Vec): boolean => (side ? p.x < g.pos.x && Math.abs(p.y - g.pos.y) < 30 * FP : p.y < g.pos.y && Math.abs(p.x - g.pos.x) < 60 * FP);
  const near = 15 * FP;
  st.gateQueue.forEach((id, k) => {
    const r = st.residents.find((x) => x.id === id)!;
    const s0 = spot(0);
    // on the way in already (past its queue spot, on the line to the gate): do not turn back at the edge of the arrival radius
    const onWay = side ? r.pos.x < s0.x - 4 * FP && Math.abs(r.pos.y - g.pos.y) < 12 * FP : r.pos.y < s0.y - 4 * FP && Math.abs(r.pos.x - g.pos.x) < 40 * FP;
    const going = k === 0 && (past(r.pos) || ((within(r.pos, s0, near) || onWay) && within(st.player.pos, stand, g.admitRange)));
    moveAgent(st, cp, r.pos, going ? inside : spot(k), cp.residents.gateSpeed, cp.residents.arrive);
  });
  const first = st.gateQueue.length > 0 ? st.residents.find((x) => x.id === st.gateQueue[0])! : null;
  if (first && past(first.pos) && within(first.pos, inside, near)) {
    st.gateQueue.shift();
    out.push({ t: "recruit_arrived", resident: first.id, at: { ...first.pos } });
    admitRecruit(st, cp, first, out);
  }
}
