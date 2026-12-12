import type { Compiled } from "../compile.js";
import { afterHpLoss, isDown } from "./commander.js";
import type { SimEvent } from "../events.js";
import { FP, isqrt, mulDiv, within, type Vec } from "../fixed.js";
import { below, between } from "../rng.js";
import { spawnOffset } from "../schedule.js";
import type { BarrierState, HostileState, ResidentState, State, TroopState } from "../state.js";
import { attackGate, breakSection, firstCrossing, outsideLines, sectionMid } from "./barriers.js";
import { engages, hitHostile, nearestHostile, shotEvent } from "./combat.js";
import { blockedAt, hint, reachable, ringPoint, stepDown, walkAround } from "./common.js";
import { openMids } from "./wallgrid.js";
import { dropTow } from "./lasso.js";
import { hitGuard, leashedMove, nearestGuard, segDist, wallDist } from "./guards.js";

type Side = HostileState["side"];

/**
 * A spawn point just beyond the given map edge. `defense.spawnY` is the (negative) distance outside it.
 * With an attack gate on that side the wave comes down a narrow lane in line with it, spread
 * laneHalfWidth either way (Batch 3: attackers funnel to the gate); otherwise anywhere along the side.
 */
function spawnPoint(st: State, cp: Compiled, side: Side): Vec {
  const D = cp.defense, W = cp.map.w, H = cp.map.h;
  const g = attackGate(st, side);
  const mid = g ? sectionMid(g.line.sections[g.idx]!) : null;
  const along = (len: number, c: number | null): number => (c === null
    ? between(st.rng, D.spawnMarginX, len - D.spawnMarginX)
    : Math.max(0, Math.min(len, c + between(st.rng, -D.laneHalfWidth, D.laneHalfWidth))));
  switch (side) {
    case "n": return { x: along(W, mid && mid.x), y: D.spawnY };
    case "s": return { x: along(W, mid && mid.x), y: H - D.spawnY };
    case "w": return { x: D.spawnY, y: along(H, mid && mid.y) };
    case "e": return { x: W - D.spawnY, y: along(H, mid && mid.y) };
  }
}

/** The middle of a side's spawn lane on the spawn line: spawnPoint without its random spread (the side's middle without a gate). */
function laneMid(st: State, cp: Compiled, side: Side): Vec {
  const D = cp.defense, W = cp.map.w, H = cp.map.h;
  const g = attackGate(st, side);
  const m = g ? sectionMid(g.line.sections[g.idx]!) : { x: W >> 1, y: H >> 1 };
  const cx = Math.max(0, Math.min(W, m.x)), cy = Math.max(0, Math.min(H, m.y));
  switch (side) {
    case "n": return { x: cx, y: D.spawnY };
    case "s": return { x: cx, y: H - D.spawnY };
    case "w": return { x: D.spawnY, y: cy };
    case "e": return { x: W - D.spawnY, y: cy };
  }
}

/** Ticks an attacker of this speed takes to walk the approach (#83), rounded up so it starts at least spawnDist out. */
const ceilDiv = (a: number, b: number): number => mulDiv(a + b - 1, 1, b);
const leadTicks = (cp: Compiled, speed: number): number => (speed > 0 ? ceilDiv(cp.defense.approach, speed) : 0);

/**
 * #83 (Doug): attackers appear beyond the camera's view (defense.spawnDistance by level family) and walk in, early enough to
 * reach the spawn line on the tick they spawn at today, so every arrival is unchanged. Once a wave's start is known (no wave on
 * the field: it starts at max(its tick, the quiet spell's end)), each of its attackers sets off its walk time (leadTicks) ahead
 * of its spawn tick, straight in along its side's lane. A walk that cannot start in time (an early wave, or the quiet spell is
 * shorter than the walk) goes faster, so it still arrives on its tick. The walkers are out of the fight (st.approaching); on
 * its spawn tick each is replaced by the hostile spawned as before (same id, same random spread), so the rules are unchanged.
 */
function stepApproach(st: State, cp: Compiled): void {
  const D = cp.defense, W = st.waves;
  if (D.approach <= 0) return;
  const A = st.approaching;
  if (A) for (const a of A) {
    // a.due is the planned spawn tick; a stalled rate wave's shift moves it (always 0 on other waves)
    const left = a.due + (W.shift ?? 0) - st.tick, dx = a.to.x - a.pos.x, dy = a.to.y - a.pos.y, d = isqrt(dx * dx + dy * dy);
    const sp = Math.max(cp.hostiles[a.type]!.speed, left > 0 ? ceilDiv(d, left) : d);
    if (d <= sp) a.pos = { ...a.to };
    else { a.pos.x += mulDiv(dx, sp, d); a.pos.y += mulDiv(dy, sp, d); }
  }
  // the spawns planned: the running wave's pending ones, else the next wave's (its start is known while none is on the field)
  const wave = W.active ? null : cp.waves[W.idx];
  if (!W.active && !wave) return;
  const n = wave ? wave.types.length : W.pending.length;
  // random sides: the wave's side is known only once the warning drew it, and it never starts before that
  const drawn = wave && D.sideRandom ? W.nextSide : undefined;
  if (wave && D.sideRandom && !drawn) return;
  const t0 = wave ? Math.max(wave.tick, W.quietUntil, drawn?.start ?? 0) : 0;
  const started = new Set((A ?? []).map((a) => a.id));
  let maxLead = 0;
  for (const h of Object.values(cp.hostiles)) maxLead = Math.max(maxLead, leadTicks(cp, h.speed));
  for (let k = 0; k < n; k++) {
    const plan = wave ? t0 + spawnOffset(wave, k) : W.pending[k]!.tick;
    const due = wave ? plan : plan + (W.shift ?? 0);
    if (due - maxLead > st.tick) break; // spawn ticks only grow down the list
    const type = wave ? wave.types[k]! : W.pending[k]!.type;
    const side = wave ? (drawn ? drawn.side : wave.sides[k % wave.sides.length]!) : W.pending[k]!.side;
    const def = cp.hostiles[type]!, lead = leadTicks(cp, def.speed);
    if (due - lead > st.tick) continue;
    const id = st.nextHostileId + k;
    if (started.has(id)) continue;
    const to = laneMid(st, cp, side), out = lead * def.speed;
    const pos = side === "n" ? { x: to.x, y: to.y - out } : side === "s" ? { x: to.x, y: to.y + out } : side === "w" ? { x: to.x - out, y: to.y } : { x: to.x + out, y: to.y };
    (st.approaching ??= []).push({ id, type, pos, hp: def.hp, hpMax: def.hp, side, target: "core", acc: 0, due: plan, to });
  }
}

/**
 * Where a hostile walks this tick (Batch 3). Walls cannot be broken, so from outside the barrier it makes
 * for the nearest opening facing its attack side (an unbuilt wall section, or its gate once broken), else
 * for that side's gate, which it hits until it breaks; once inside it heads straight for the core.
 */
function walkTarget(st: State, cp: Compiled, h: HostileState): Vec {
  if (st.barriers.length === 0 || !outsideLines(st, h.pos)) return st.core.pos;
  // An opening is walked through: aim a stand-off past its middle, toward the core.
  const through = (m: Vec): Vec => {
    const dx = st.core.pos.x - m.x, dy = st.core.pos.y - m.y, d = isqrt(dx * dx + dy * dy);
    const k = 2 * cp.defense.barrierStop;
    return d <= k ? st.core.pos : { x: m.x + mulDiv(dx, k, d), y: m.y + mulDiv(dy, k, d) };
  };
  let best: Vec | null = null, bd = 0;
  for (const m of openMids(st, h.side)) {
    const dx = m.x - h.pos.x, dy = m.y - h.pos.y, d = dx * dx + dy * dy;
    if (!best || d < bd) { best = m; bd = d; }
  }
  if (best) return through(best);
  const g = attackGate(st, h.side);
  return g ? fanPoint(st, cp, h, g) : st.core.pos;
}

/**
 * #91: attackers fan out in front of the gate instead of queueing at its middle. Each takes a stand-off spot by id:
 * a column (`defense.fanSlots` across, `fanStep` apart, centred on the gate), `barrierStop` out on the side facing away
 * from the core. Bodies that cannot fit are pushed back by the ones in front, so the fan thickens behind its front.
 */
function fanPoint(st: State, cp: Compiled, h: HostileState, gate: { line: BarrierState; idx: number }): Vec {
  const D = cp.defense, s = gate.line.sections[gate.idx]!, m = sectionMid(s);
  const tx = s.b.x - s.a.x, ty = s.b.y - s.a.y, len = isqrt(tx * tx + ty * ty);
  if (len === 0) return m;
  let nx = -ty, ny = tx;
  if (nx * (m.x - st.core.pos.x) + ny * (m.y - st.core.pos.y) < 0) { nx = -nx; ny = -ny; }
  const lat = ((h.id % D.fanSlots) - ((D.fanSlots - 1) >> 1)) * D.fanStep, depth = D.barrierStop;
  return { x: m.x + mulDiv(tx, lat, len) + mulDiv(nx, depth, len), y: m.y + mulDiv(ty, lat, len) + mulDiv(ny, depth, len) };
}

/** The gate this hostile is standing at, hitting it: outside, no opening on its side, and within a stand-off of the gate. */
function gateStand(st: State, cp: Compiled, h: HostileState, busy: Map<BarrierState, number>): { line: BarrierState; idx: number; wait: boolean } | null {
  if (st.barriers.length === 0 || !outsideLines(st, h.pos)) return null;
  if (openMids(st, h.side).length > 0) return null;
  const g = attackGate(st, h.side);
  if (!g) return null;
  // the old reach: a body hits the gate once it is a stand-off (plus a step) from it, wherever along it, so the number of
  // hitters is the front of the fan and the damage a wave does to the gate matches the queue's
  const s = g.line.sections[g.idx]!;
  if (segDist(h.pos, s.a, s.b) > cp.defense.barrierStop + cp.hostiles[h.type]!.speed) return null;
  // only gateHitters bodies work on a gate at once, in body order; the rest of the fan holds its place and waits its turn
  const key = g.line, n = busy.get(key) ?? 0;
  busy.set(key, n + 1);
  return { line: g.line, idx: g.idx, wait: n >= cp.defense.gateHitters };
}

/** A hit on the gate from a hostile standing at it. */
function hitGate(st: State, cp: Compiled, line: BarrierState, idx: number, h: HostileState, dmg: number, out: SimEvent[]): void {
  const s = line.sections[idx]!;
  s.hp = Math.max(0, s.hp - cp.defense.barrierDamage * dmg);
  out.push({ t: "hit", target: "barrier", id: idx, at: { ...h.pos }, by: "hostile" });
  if (s.hp <= 0) breakSection(st, line, idx, out);
}

/**
 * Random sides (defense.sideMode 1, spec 1.3): once the next wave's earliest start is known, draw its side from its `sides` with the
 * sim rng at that start minus max(warnTicks, the approach walk-in lead), store it in waves.nextSide and tell the renderers
 * (wave_warning). If the start is already nearer than the warning (a short quiet spell), the draw is made at once and the start
 * is pushed back so the warning is never shorter than warnTicks.
 */
function warnSide(st: State, cp: Compiled, wave: Compiled["waves"][number], liveN: number, out: SimEvent[]): void {
  const D = cp.defense, W = st.waves;
  let T: number;
  if (liveN === 0) T = Math.max(wave.tick, W.quietUntil);
  else if (D.maxLive > 1 && liveN < D.maxLive) T = Math.max(wave.tick, (W.lastStart ?? 0) + D.overlapMinTicks);
  else return; // the start is not known yet
  let maxLead = 0;
  for (const h of Object.values(cp.hostiles)) maxLead = Math.max(maxLead, leadTicks(cp, h.speed));
  // fixed sides: the warning time does not depend on the walk-in lead, so the fight stays the same with or without it
  if (st.tick < T - Math.max(D.warnTicks, D.sideRandom ? maxLead : 0)) return;
  // fixed sides (defend phase 5): the same warning, drawn from nothing: no rng, the start is never pushed back, and it never names the attacker type
  if (!D.sideRandom) {
    W.nextSide = { idx: W.idx + 1, side: wave.sides[0]!, start: Math.max(T, st.tick) };
    out.push({ t: "wave_warning", idx: W.idx + 1, side: wave.sides[0]!, inTicks: Math.max(0, T - st.tick) });
    return;
  }
  const start = Math.max(T, st.tick + D.warnTicks);
  const side = wave.sides.length > 1 ? wave.sides[between(st.rng, 0, wave.sides.length)]! : wave.sides[0]!;
  W.nextSide = { idx: W.idx + 1, side, start };
  out.push({ t: "wave_warning", idx: W.idx + 1, side, inTicks: start - st.tick });
  hint(st, out, "wave_side");
}

/**
 * One wave at a time: a wave starts at its tick, but never while the last one is still on the field,
 * and only after a quiet spell once it is cleared (Doug, 2026-10-18).
 * Waves spawn beyond their attack side(s); hostiles walk to their gate (or an opening), hit the gate
 * until it breaks, then go on to hit the base.
 */
/**
 * Live hostile budget (outpost-ops#273, Doug 2026-11-30: 200). A spawn waits in the queue while this many hostiles are
 * alive; the wave still counts in full (same total HP, it arrives as a stream). Change here to move the limit; the defend tuner plays with it on.
 */
export const LIVE_HOSTILE_BUDGET = 200;

export function stepDefense(st: State, cp: Compiled, out: SimEvent[]): void {
  const W = st.waves;
  const wave = cp.waves[W.idx], M = cp.defense.maxLive;
  // maxLive 1 (default): one wave at a time, the quiet spell after it. More: a wave also starts while fewer than maxLive are live,
  // no sooner than overlapMin after the last start (spec 1.2). `live` and the `w` tags exist only then, so the default state is unchanged.
  const liveN = M > 1 ? (W.live?.length ?? 0) : W.active ? 1 : 0;
  const startOk = M > 1 && liveN > 0 ? liveN < M && st.tick >= (W.lastStart ?? 0) + cp.defense.overlapMinTicks : liveN === 0 && st.tick >= W.quietUntil;
  if (wave && !W.nextSide) warnSide(st, cp, wave, liveN, out);
  if (wave && st.tick >= wave.tick && startOk && (!cp.defense.sideRandom || (W.nextSide && st.tick >= W.nextSide.start))) {
    const drawnSide = cp.defense.sideRandom ? W.nextSide!.side : null;
    delete W.nextSide;
    wave.types.forEach((type, k) => {
      const p: (typeof W.pending)[number] = { tick: st.tick + spawnOffset(wave, k), type, side: drawnSide ?? wave.sides[k % wave.sides.length]! };
      if (M > 1) p.w = W.idx + 1;
      if (wave.retreatPct !== undefined && cp.hostiles[type]!.boss) p.retreatPct = wave.retreatPct;
      if (wave.standoff !== undefined && cp.hostiles[type]!.boss) p.standoff = wave.standoff;
      W.pending.push(p);
    });
    W.idx++;
    W.active = true;
    // S9b: a rewarded wave remembers the sides it attacks from, so its reward falls along the routes it walked
    if (wave.reward) (W.rewardSides ??= []).push({ idx: W.idx, sides: drawnSide ? [drawnSide] : [...new Set(wave.sides)] });
    if (M > 1) {
      (W.live ??= []).push(W.idx);
      W.lastStart = st.tick;
      W.pending.sort((a, b) => a.tick - b.tick); // stable: two overlapping waves interleave by spawn tick
    }
    out.push({ t: "wave_started", idx: W.idx });
    // outpost-ops#474: a shaped wave's hint names its shape
    hint(st, out, wave.shape ? (`wave_${wave.shape}` as const) : "wave_incoming");
  }
  stepApproach(st, cp);
  // A pending spawn is due at its tick plus the running rate wave's shift (absent, so 0, on every other wave).
  while (W.pending.length > 0 && st.tick >= W.pending[0]!.tick + (W.shift ?? 0) && st.hostiles.length < LIVE_HOSTILE_BUDGET) {
    const { type, side, retreatPct, standoff, w } = W.pending.shift()!;
    const def = cp.hostiles[type]!;
    const h: HostileState = { id: st.nextHostileId++, type, pos: spawnPoint(st, cp, side), hp: def.hp, hpMax: def.hp, side, target: "core", acc: 0, shotCd: 0, windup: 0, lungeCd: 0 };
    if (st.approaching) st.approaching = st.approaching.filter((a) => a.id !== h.id);
    if (w !== undefined) h.w = w;
    if (retreatPct !== undefined) h.retreatHp = Math.max(1, mulDiv(def.hp, retreatPct, 100));
    if (standoff !== undefined) h.standoff = standoff;
    st.hostiles.push(h);
    if (def.boss) out.push({ t: "boss_spawned", id: h.id, kind: type, at: { ...h.pos } });
  }
  // S8 decision 5: on a rate wave (maxLive 1, so the queue is the last started wave's), a due spawn the live cap held slips the rest
  // of the wave one tick, so they come at their scheduled spacing from the tick the cap frees. Other waves keep the catch-up burst.
  if (W.pending.length > 0 && st.tick >= W.pending[0]!.tick + (W.shift ?? 0) && M <= 1 && cp.waves[W.idx - 1]?.offsets) W.shift = (W.shift ?? 0) + 1;
  if (W.shift !== undefined && W.pending.length === 0) delete W.shift;

  const D = cp.defense;
  const busy = new Map<BarrierState, number>(); // bodies working each gate this tick (#91)
  for (const h of [...st.hostiles]) {
    const def = cp.hostiles[h.type]!;
    const shooter = def.shotRange > 0;
    h.shotCd = stepDown(h.shotCd ?? 0);
    h.lungeCd = stepDown(h.lungeCd ?? 0);
    // #18 lunge: a settler within reach is dashed at after a wind-up spent standing still
    if (def.lungeRange > 0) {
      if ((h.windup ?? 0) > 0) {
        h.windup = h.windup! - 1;
        if (h.windup === 0) lungeDash(st, cp, h, def, out);
        continue;
      }
      if (h.lungeCd! <= 0 && pickPerson(st, cp, h.pos, def.lungeRange)) {
        h.windup = Math.max(1, def.lungeWindTicks);
        out.push({ t: "lunge", id: h.id, at: { ...h.pos }, to: { ...h.pos }, windup: true });
        continue;
      }
    }
    // #91: at the gate, only the first gateHitters bodies hit it (counted once per tick)
    const stand = gateStand(st, cp, h, busy);
    // #17 ranged attack: fired while walking on (nobody stops to shoot)
    if (shooter && h.shotCd! <= 0) fireShot(st, cp, h, def, stand, out);
    // a stand-off boss holds where it is while a defender is that close (it shoots from there: fireShot)
    if (h.standoff !== undefined && pickPerson(st, cp, h.pos, h.standoff)) { h.target = "troop"; continue; }
    // a soldier in reach is fought where it stands (Batch 3: the clash on the road); shooters keep their distance
    const foe = shooter ? null : nearestTroop(st, h.pos, D.troopContact);
    if (foe) {
      h.target = "troop";
      h.acc = stepDown(h.acc);
      if (h.acc <= 0) {
        h.acc = D.barrierHitTicks;
        foe.hp -= def.damage;
        out.push({ t: "hit", target: "troop", id: foe.id, at: { ...foe.pos }, by: "hostile" });
        if (foe.hp <= 0) {
          st.troops = st.troops!.filter((x) => x !== foe);
          out.push({ t: "died", kind: "unit.troop", id: foe.id, at: { ...foe.pos } });
        }
      }
      continue;
    }
    // R5 #26: a guard in reach is fought too (it has health now)
    const guard = shooter ? null : nearestGuard(st, cp, h.pos, D.troopContact);
    if (guard) {
      h.target = "troop";
      h.acc = stepDown(h.acc);
      if (h.acc <= 0) { h.acc = D.barrierHitTicks; hitGuard(st, cp, guard, def.damage, out); }
      continue;
    }
    if (stand) {
      h.target = "barrier";
      h.acc = stepDown(h.acc);
      if (h.acc <= 0 && !shooter && !stand.wait) { h.acc = D.barrierHitTicks; hitGate(st, cp, stand.line, stand.idx, h, def.damage, out); }
      continue;
    }
    const goal = walkTarget(st, cp, h);
    const dx = goal.x - h.pos.x, dy = goal.y - h.pos.y, d = isqrt(dx * dx + dy * dy);
    // Look one step plus the stand-off distance ahead; a built section in the way stops the walk.
    const look = def.speed + D.barrierStop;
    const ahead = d === 0 ? null : firstCrossing(st, h.pos, { x: h.pos.x + mulDiv(dx, look, d), y: h.pos.y + mulDiv(dy, look, d) });
    // A standing wall only blocks (walls cannot be broken); a gate in the way is hit until it breaks.
    if (ahead && !ahead.line.sections[ahead.idx]!.gate) { h.target = "core"; continue; }
    if (ahead) {
      h.target = "barrier";
      h.acc = stepDown(h.acc);
      if (h.acc <= 0 && !shooter) {
        h.acc = D.barrierHitTicks;
        const s = ahead.line.sections[ahead.idx]!;
        s.hp = Math.max(0, s.hp - D.barrierDamage * def.damage);
        out.push({ t: "hit", target: "barrier", id: ahead.idx, at: { ...h.pos }, by: "hostile" });
        if (s.hp <= 0) breakSection(st, ahead.line, ahead.idx, out);
      }
      continue;
    }
    if (within(h.pos, st.core.pos, D.baseRange)) {
      h.target = "base";
      h.acc = stepDown(h.acc);
      if (h.acc <= 0 && !shooter) {
        h.acc = D.baseHitTicks;
        hitBase(st, cp, def.damage, out);
      }
      continue;
    }
    h.target = "core";
    walkAround(st, cp, h.pos, goal, def.speed);
  }

  separate(st, cp);
  stepFleeing(st, cp);
  hitPlayer(st, cp, out);
  stepTroops(st, cp, out);

  for (const s of st.structures) {
    const def = cp.structures[s.type]!;
    if (!def.tiers) continue;
    const tier = def.tiers[Math.min(s.level, def.tiers.length) - 1]!;
    s.acc = stepDown(s.acc);
    const foe = nearestHostile(st, s.pos, tier.range, { cp, dmg: def.damage, by: "structure" });
    if (foe && s.acc <= 0) {
      s.acc = tier.rateTicks;
      shotEvent(out, s.pos, foe.pos, foe.id, "structure");
      hitHostile(st, cp, foe, def.damage, "structure", out);
    }
  }

  if (M > 1 && W.live) {
    const still = new Set<number>();
    for (const p of W.pending) if (p.w !== undefined) still.add(p.w);
    for (const h of st.hostiles) if (h.w !== undefined) still.add(h.w);
    for (const idx of W.live) if (!still.has(idx)) { out.push({ t: "wave_cleared", idx }); dropReward(st, cp, idx, out); }
    W.live = W.live.filter((idx) => still.has(idx));
    if (W.active && W.live.length === 0) { W.active = false; W.quietUntil = st.tick + cp.defense.waveQuietTicks; }
  } else if (W.active && W.pending.length === 0 && st.hostiles.length === 0) {
    W.active = false;
    W.quietUntil = st.tick + cp.defense.waveQuietTicks;
    out.push({ t: "wave_cleared", idx: W.idx });
    dropReward(st, cp, W.idx, out);
  }
}

/** S9b: scrap is scrap (the salvage the attackers drop), and the reward is paid in it. */
const REWARD_RES = "res.salvage";

/**
 * The route a wave walked from one side, cut to the part the commander can reach: from where its lane enters his walk box
 * (the lane's middle on the spawn line, pulled inside the box) to the outer face of its gate (barrierStop out from the gate's
 * middle, where the attackers stood), or the core on a level with no gate on that side.
 */
export function rewardRoute(st: State, cp: Compiled, side: Side): { from: Vec; to: Vec } {
  const wb = cp.player.walkBox, r = cp.player.radius;
  const inBox = (q: Vec): Vec => ({ x: Math.max(wb.x0 + r, Math.min(wb.x1 - r, q.x)), y: Math.max(wb.y0 + r, Math.min(wb.y1 - r, q.y)) });
  const from = inBox(laneMid(st, cp, side));
  const g = attackGate(st, side);
  if (!g) return { from, to: inBox(st.core.pos) };
  const s = g.line.sections[g.idx]!, m = sectionMid(s);
  const tx = s.b.x - s.a.x, ty = s.b.y - s.a.y, len = isqrt(tx * tx + ty * ty);
  if (len === 0) return { from, to: inBox(m) };
  let nx = -ty, ny = tx;
  if (nx * (m.x - st.core.pos.x) + ny * (m.y - st.core.pos.y) < 0) { nx = -nx; ny = -ny; }
  const k = cp.defense.barrierStop;
  return { from, to: inBox({ x: m.x + mulDiv(nx, k, len), y: m.y + mulDiv(ny, k, len) }) };
}

/**
 * S9b (Doug 2026-12-11: "scrap should fall all along the trail at once after the wave is beaten, like when the commander used to
 * drop all the scrap on his back"): the moment a wave with a reward is beaten, the whole amount lands at once as scrap pickups
 * spread evenly along its route(s), each with the drop scatter (drops.scatterX/Y, seeded), placed where he can reach it (#32).
 * It is income only: the drops carry `reward`, so picking them up counts toward no salvage goal. No reward = nothing happens.
 */
function dropReward(st: State, cp: Compiled, idx: number, out: SimEvent[]): void {
  const n = cp.waves[idx - 1]?.reward ?? 0;
  if (n <= 0) return;
  const W = st.waves, i = W.rewardSides?.findIndex((x) => x.idx === idx) ?? -1;
  const sides = i >= 0 ? W.rewardSides![i]!.sides : [cp.waves[idx - 1]!.sides[0]!];
  if (i >= 0) W.rewardSides!.splice(i, 1);
  if (W.rewardSides?.length === 0) delete W.rewardSides;
  const sx = cp.drops.scatterX, sy = cp.drops.scatterY;
  sides.forEach((side, j) => {
    const m = Math.floor(n / sides.length) + (j < n % sides.length ? 1 : 0);
    const { from, to } = rewardRoute(st, cp, side);
    for (let k = 0; k < m; k++) {
      // the k-th of m even steps along the route, middle of each step, so none lands on the gate itself
      const at = { x: from.x + mulDiv(to.x - from.x, 2 * k + 1, 2 * m), y: from.y + mulDiv(to.y - from.y, 2 * k + 1, 2 * m) };
      const pos = reachable(st, cp, { x: at.x + between(st.rng, -sx, sx + 1), y: at.y + between(st.rng, -sy, sy + 1) });
      st.drops.push({ id: st.nextDropId++, res: REWARD_RES, pos, reward: true });
      out.push({ t: "drop", res: REWARD_RES, at: { ...pos } });
    }
  });
}

function nearestTroop(st: State, p: Vec, r: number): TroopState | null {
  let best: TroopState | null = null, bd = r * r;
  for (const t of st.troops ?? []) {
    const dx = t.pos.x - p.x, dy = t.pos.y - p.y, d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = t; }
  }
  return best;
}

/**
 * Guard posts at their troop level train a soldier every interval (up to their max alive). A soldier marches
 * out to the nearest attacker (through that side's gate), fights it hand to hand and can die; with the field
 * clear it walks back to its post (Batch 3, after Kingshot).
 */
function stepTroops(st: State, cp: Compiled, out: SimEvent[]): void {
  for (const s of st.structures) {
    const T = cp.structures[s.type]?.troops;
    if (!T || s.level < T.fromLevel) continue;
    // #28: drones dock between waves (keeping their hp) and launch one a tick when the next wave starts; new ones are only trained during a wave
    if (st.waves.active && s.docked && s.docked.length > 0) {
      const hp = s.docked.shift()!;
      const t: TroopState = { id: st.nextTroopId ?? 0, pos: { x: s.pos.x, y: s.pos.y + cp.defense.postOffset }, hp, hpMax: T.hp, acc: 0, home: s.id };
      st.nextTroopId = t.id + 1;
      (st.troops ??= []).push(t);
      out.push({ t: "troop_spawned", id: t.id, at: { ...t.pos }, home: s.id });
    }
    if (!st.waves.active) continue;
    s.acc = stepDown(s.acc);
    const alive = (st.troops ?? []).filter((t) => t.home === s.id).length + (s.docked?.length ?? 0);
    if (s.acc > 0 || alive >= T.max) continue;
    s.acc = T.everyTicks;
    const t: TroopState = { id: st.nextTroopId ?? 0, pos: { x: s.pos.x, y: s.pos.y + cp.defense.postOffset }, hp: T.hp, hpMax: T.hp, acc: 0, home: s.id };
    st.nextTroopId = t.id + 1;
    (st.troops ??= []).push(t);
    out.push({ t: "troop_spawned", id: t.id, at: { ...t.pos }, home: s.id });
  }
  for (const t of [...(st.troops ?? [])]) {
    const home = st.structures.find((x) => x.id === t.home);
    const T = home ? cp.structures[home.type]!.troops! : null;
    if (!home || !T) continue;
    t.acc = stepDown(t.acc);
    const foe = nearestHostile(st, t.pos, T.attackRange, { cp, dmg: T.damage, by: "troop" });
    if (foe) {
      if (t.acc <= 0) { t.acc = T.attackTicks; shotEvent(out, t.pos, foe.pos, foe.id, "troop"); hitHostile(st, cp, foe, T.damage, "troop", out); }
      continue;
    }
    if (!st.waves.active && st.hostiles.length === 0 && within(t.pos, home.pos, cp.defense.postOffset * 3)) {
      (home.docked ??= []).push(t.hp);
      st.troops = st.troops!.filter((x) => x !== t);
      out.push({ t: "troop_docked", id: t.id, home: home.id });
      continue;
    }
    let target: HostileState | null = null, bd = 0;
    for (const h of st.hostiles) {
      if (!engages(cp, h, T.damage, "troop")) continue;
      const dx = h.pos.x - t.pos.x, dy = h.pos.y - t.pos.y, d = dx * dx + dy * dy;
      if (!target || d < bd) { target = h; bd = d; }
    }
    // Drones fly (#28): no wall, gate or guard leash holds them, so they go straight at the nearest attacker (B6: the leash and gate
    // routing froze them ~108 units short of raiders for 78% of their time, with a range of 20).
    const goal: Vec = target ? target.pos : ringPoint(home.pos, t.id, cp.defense.postOffset * 2, cp.defense.postOffset * 3 / 2);
    flyMove(cp, t.pos, goal, T.speed, target ? mulDiv(T.attackRange, 3, 5) : cp.residents.arrive);
  }
}

/** Straight-line move that ignores walls, gates and the leash (drones fly). */
function flyMove(cp: Compiled, pos: Vec, target: Vec, step: number, arrive: number): void {
  const dx = target.x - pos.x, dy = target.y - pos.y, d = isqrt(dx * dx + dy * dy);
  if (d < arrive || d === 0) return;
  const s = d < step ? d : step;
  const wb = cp.player.walkBox;
  pos.x = Math.min(wb.x1, Math.max(wb.x0, pos.x + mulDiv(dx, s, d)));
  pos.y = Math.min(wb.y1, Math.max(wb.y0, pos.y + mulDiv(dy, s, d)));
}

function nearestGateMid(st: State, p: Vec): Vec | null {
  let best: Vec | null = null, bd = 0;
  for (const line of st.barriers) for (const s of line.sections) {
    if (!s.gate) continue;
    const m = sectionMid(s), dx = m.x - p.x, dy = m.y - p.y, d = dx * dx + dy * dy;
    if (!best || d < bd) { best = m; bd = d; }
  }
  return best;
}

/** A hostile in contact hits the player (no health of its own); a hit makes the tow drop its rearmost captive. */
function hitPlayer(st: State, cp: Compiled, out: SimEvent[]): void {
  const p = st.player;
  p.hitCd = stepDown(p.hitCd);
  if (p.hitCd > 0) return;
  const foe = nearestHostile(st, p.pos, cp.defense.playerHitRange);
  if (!foe) return;
  p.hitCd = cp.defense.playerHitTicks;
  out.push({ t: "hit", target: "player", id: 0, at: { ...p.pos }, by: "hostile" });
  if (p.tow.length > 0) dropTow(st, p.tow[p.tow.length - 1]!, "hit", out);
}

export const wavesDone = (st: State, cp: Compiled): boolean =>
  cp.waves.length > 0 && st.waves.idx >= cp.waves.length && st.waves.pending.length === 0 && st.hostiles.length === 0;

/** Retreating hostiles walk straight back out past their attack edge and are gone once they reach it. */
function stepFleeing(st: State, cp: Compiled): void {
  const F = st.fleeing;
  if (!F || F.length === 0) return;
  const D = cp.defense, W = cp.map.w, H = cp.map.h;
  for (const h of [...F]) {
    const goal: Vec = h.side === "n" ? { x: h.pos.x, y: D.spawnY } : h.side === "s" ? { x: h.pos.x, y: H - D.spawnY }
      : h.side === "w" ? { x: D.spawnY, y: h.pos.y } : { x: W - D.spawnY, y: h.pos.y };
    const speed = D.fleeSpeed > 0 ? D.fleeSpeed : cp.hostiles[h.type]!.speed;
    const dx = goal.x - h.pos.x, dy = goal.y - h.pos.y, d = isqrt(dx * dx + dy * dy);
    if (d <= speed) { F.splice(F.indexOf(h), 1); continue; }
    h.pos.x += mulDiv(dx, speed, d);
    h.pos.y += mulDiv(dy, speed, d);
  }
}

// ---------- attackers' ranged hits, lunges, bodies (Release 2 combat) ----------

type Person = { kind: "guard"; g: ResidentState } | { kind: "troop"; t: TroopState } | { kind: "player" };

/** Nearest settler an attacker can hurt within r: a guard, a drone or the commander (medics are never hurt). */
function pickPerson(st: State, cp: Compiled, p: Vec, r: number): Person | null {
  let best: Person | null = null, bd = r * r;
  const consider = (q: Vec, who: Person): void => {
    const dx = q.x - p.x, dy = q.y - p.y, d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = who; }
  };
  const g = nearestGuard(st, cp, p, r);
  if (g) consider(g.pos, { kind: "guard", g });
  const t = nearestTroop(st, p, r);
  if (t) consider(t.pos, { kind: "troop", t });
  // the commander is the last choice: guards and drones draw fire first (he is hit only when nobody else is in reach)
  if (!best && st.player.stun === 0 && !isDown(st)) consider(st.player.pos, { kind: "player" });
  return best;
}

const personPos = (w: Person, st: State): Vec => (w.kind === "guard" ? w.g.pos : w.kind === "troop" ? w.t.pos : st.player.pos);
const personId = (w: Person): number => (w.kind === "guard" ? w.g.id : w.kind === "troop" ? w.t.id : 0);

function hurt(st: State, cp: Compiled, w: Person, dmg: number, out: SimEvent[]): void {
  if (w.kind === "guard") return hitGuard(st, cp, w.g, dmg, out);
  if (w.kind === "troop") {
    w.t.hp -= dmg;
    out.push({ t: "hit", target: "troop", id: w.t.id, at: { ...w.t.pos }, by: "hostile" });
    if (w.t.hp <= 0) {
      st.troops = st.troops!.filter((x) => x !== w.t);
      out.push({ t: "died", kind: "unit.troop", id: w.t.id, at: { ...w.t.pos } });
    }
    return;
  }
  damagePlayer(st, cp, dmg, out);
}

/** #21: attackers can hurt the commander. At 0 hp he is down for downTicks (the pack spills, the tow drops), then up healed. */
export function damagePlayer(st: State, cp: Compiled, dmg: number, out: SimEvent[]): void {
  const p = st.player;
  out.push({ t: "hit", target: "player", id: 0, at: { ...p.pos }, by: "hostile" });
  p.healCd = cp.player.healDelayTicks;
  p.hp = Math.max(0, p.hp - dmg);
  if (afterHpLoss(st, cp, out) !== "down") return;
  let k = 0;
  while (p.stack.length > 0) {
    const at = { x: p.pos.x + (k & 1 ? -1 : 1) * ((k + 1) >> 1) * 12 * FP, y: p.pos.y + 10 * FP };
    const pos = blockedAt(st, cp, at.x, at.y) ? { ...p.pos } : at;
    const res = p.stack.pop()!;
    st.drops.push({ id: st.nextDropId++, res, pos });
    out.push({ t: "drop", res, at: { ...pos } });
    k++;
  }
  while (p.tow.length > 0) dropTow(st, p.tow[p.tow.length - 1]!, "hit", out);
}

function hitBase(st: State, cp: Compiled, dmg: number, out: SimEvent[]): void {
  st.meters.baseHealth = Math.max(0, st.meters.baseHealth - cp.defense.baseDamage * dmg);
  out.push({ t: "hit", target: "base", id: 0, at: { ...st.core.pos }, by: "hostile" });
  // medics are never hurt (#21); guards have their own health
  const victims = st.residents.filter((r) => r.status === "ok" && cp.roles[r.role]?.behavior !== "guard" && cp.roles[r.role]?.behavior !== "medic");
  if (victims.length > 0) {
    const v = victims[below(st.rng, victims.length)]!;
    v.status = "injured"; v.n = 0; v.carry = null; v.mode = "gather"; v.target = null; v.timer = cp.residents.selfHealTicks;
    out.push({ t: "injured", resident: v.id });
  }
}

/** One shot at the nearest settler in range, else the gate ahead, else the base. Damage is the shot's, times the gate/base params. */
function fireShot(st: State, cp: Compiled, h: HostileState, def: Compiled["hostiles"][string], stand: ReturnType<typeof gateStand>, out: SimEvent[]): void {
  const D = cp.defense;
  const who = pickPerson(st, cp, h.pos, Math.max(def.shotRange, h.standoff ?? 0));
  if (who) {
    h.shotCd = def.shotTicks;
    shotEvent(out, h.pos, personPos(who, st), personId(who), "hostile", h.type);
    hurt(st, cp, who, def.shotDamage, out);
    return;
  }
  if (within(h.pos, st.core.pos, D.baseRange)) {
    h.shotCd = def.shotTicks;
    shotEvent(out, h.pos, st.core.pos, 0, "hostile", h.type);
    hitBase(st, cp, def.shotDamage, out);
    return;
  }
  if (stand) {
    if (stand.wait) return;
    h.shotCd = def.shotTicks;
    shotEvent(out, h.pos, sectionMid(stand.line.sections[stand.idx]!), stand.idx, "hostile", h.type);
    hitGate(st, cp, stand.line, stand.idx, h, def.shotDamage, out);
    return;
  }
  const goal = walkTarget(st, cp, h);
  const dx = goal.x - h.pos.x, dy = goal.y - h.pos.y, d = isqrt(dx * dx + dy * dy);
  if (d === 0) return;
  // gates are hit from the stand-off distance only (as the old contact blow was); range matters for people, not walls
  const reach = Math.min(d, def.speed + D.barrierStop);
  const hit = firstCrossing(st, h.pos, { x: h.pos.x + mulDiv(dx, reach, d), y: h.pos.y + mulDiv(dy, reach, d) });
  if (!hit) return;
  const sec = hit.line.sections[hit.idx]!;
  if (!sec.gate) return;
  h.shotCd = def.shotTicks;
  shotEvent(out, h.pos, sectionMid(sec), hit.idx, "hostile", h.type);
  sec.hp = Math.max(0, sec.hp - D.barrierDamage * def.shotDamage);
  out.push({ t: "hit", target: "barrier", id: hit.idx, at: { ...h.pos }, by: "hostile" });
  if (sec.hp <= 0) breakSection(st, hit.line, hit.idx, out);
}

/** The dash ends touching its victim and hits for the hostile's damage; a victim that got away costs only the cooldown. */
function lungeDash(st: State, cp: Compiled, h: HostileState, def: Compiled["hostiles"][string], out: SimEvent[]): void {
  h.lungeCd = def.lungeCoolTicks;
  const who = pickPerson(st, cp, h.pos, def.lungeRange + (def.lungeRange >> 1));
  if (!who) return;
  const q = personPos(who, st), dx = q.x - h.pos.x, dy = q.y - h.pos.y, d = isqrt(dx * dx + dy * dy);
  const touch = def.radius + (who.kind === "guard" ? cp.guards.radius : who.kind === "troop" ? cp.defense.troopRadius : cp.player.radius);
  if (d > touch) {
    const to = { x: h.pos.x + mulDiv(dx, d - touch, d), y: h.pos.y + mulDiv(dy, d - touch, d) };
    if (!blockedAt(st, cp, to.x, to.y)) h.pos = to;
  }
  out.push({ t: "lunge", id: h.id, at: { ...h.pos }, to: { ...q }, windup: false });
  hurt(st, cp, who, def.damage, out);
}

/**
 * #20/#29: no body overlaps another. Ground bodies (attackers, guards) push each other apart, drones only drones;
 * the commander walks through everyone. A spatial hash (cells in a Map, visited in body order) keeps ~200 bodies
 * near O(n) and the result deterministic. A push that would land in a wall or rubble is not taken.
 */
function separate(st: State, cp: Compiled): void {
  const bodies: { pos: Vec; r: number; fly: boolean }[] = [];
  for (const h of st.hostiles) bodies.push({ pos: h.pos, r: cp.hostiles[h.type]!.radius, fly: false });
  for (const r of st.residents) if (r.status === "ok" && cp.roles[r.role]?.behavior === "guard") bodies.push({ pos: r.pos, r: cp.guards.radius, fly: false });
  for (const t of st.troops ?? []) bodies.push({ pos: t.pos, r: cp.defense.troopRadius, fly: true });
  if (bodies.length < 2) return;
  const CELL = 32 * FP, key = (cx: number, cy: number): number => (cx + 64) * 1024 + (cy + 64);
  const grid = new Map<number, number[]>();
  bodies.forEach((b, i) => {
    const k = key(Math.floor(b.pos.x / CELL), Math.floor(b.pos.y / CELL)), cell = grid.get(k);
    if (cell) cell.push(i); else grid.set(k, [i]);
  });
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i]!, cx = Math.floor(a.pos.x / CELL), cy = Math.floor(a.pos.y / CELL);
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) {
      for (const j of grid.get(key(gx, gy)) ?? []) {
        if (j <= i) continue;
        const b = bodies[j]!;
        if (a.fly !== b.fly) continue;
        let dx = b.pos.x - a.pos.x, dy = b.pos.y - a.pos.y, d = isqrt(dx * dx + dy * dy);
        const gap = a.r + b.r;
        if (d >= gap) continue;
        if (d === 0) { dx = FP; dy = 0; d = FP; }
        const push = (gap - d + 1) >> 1;
        const mx = mulDiv(dx, push, d), my = mulDiv(dy, push, d);
        // a push never carries a body across a wall or gate line, nor within the stand-off distance of one, nor into rubble
        const stop = cp.defense.barrierStop, ext = (k: number): number => (push === 0 ? 0 : mulDiv(k, push + stop, push));
        const ax = a.pos.x - mx, ay = a.pos.y - my, bx = b.pos.x + mx, by = b.pos.y + my;
        // (a sideways shove may not carry a body in toward a wall either: it stays outside the stand-off, or no nearer than it was)
        const nearer = (nx: number, ny: number, p: Vec): boolean => st.barriers.length > 0 && wallDist(st, { x: nx, y: ny }) < Math.min(stop, wallDist(st, p));
        if (!blockedAt(st, cp, ax, ay) && !firstCrossing(st, a.pos, { x: a.pos.x - ext(mx), y: a.pos.y - ext(my) }) && !nearer(ax, ay, a.pos)) { a.pos.x = ax; a.pos.y = ay; }
        if (!blockedAt(st, cp, bx, by) && !firstCrossing(st, b.pos, { x: b.pos.x + ext(mx), y: b.pos.y + ext(my) }) && !nearer(bx, by, b.pos)) { b.pos.x = bx; b.pos.y = by; }
      }
    }
  }
}
