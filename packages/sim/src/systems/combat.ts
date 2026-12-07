import type { Compiled } from "../compile.js";
import type { SimEvent } from "../events.js";
import { within, type Vec } from "../fixed.js";
import type { HostileState, PreyState, State } from "../state.js";
import { firstCrossing } from "./barriers.js";
import { spawnDrops } from "./common.js";

export type Attacker = "player" | "resident" | "structure" | "troop";

/** Damage a hit of dmg by this attacker does to a hostile of type t: armour off (none for a piercing guard under traits bit 2), troop armour off drone hits. */
export function landed(cp: Compiled, t: string, dmg: number, by: Attacker): number {
  const d = cp.hostiles[t];
  const pierce = by === "resident" && (cp.defense.traits & 2) !== 0;
  const gA = by === "resident" && (cp.defense.traits & 4) !== 0 ? d?.guardArmour ?? 0 : 0;
  return Math.max(0, dmg - (pierce ? 0 : d?.armour ?? 0) - (by === "troop" ? d?.troopArmour ?? 0 : 0) - gA);
}

/**
 * Traits bit 16 (Doug, 2026-12-07): guards die outright. A guard fights until 0 hp and dies there: no downed state, no medic or med bay heal,
 * no commander revive. Each guard death sends one settler to the arrivals gate (housing.ts guardDeathSettler); the dead guard frees its slot.
 */
export const guardsDie = (cp: Compiled): boolean => (cp.defense.traits & 16) !== 0;

/** Under traits bit 1 a unit only engages (targets, chases) attackers its hit can hurt; otherwise every attacker. */
export const engages = (cp: Compiled, h: HostileState, dmg: number, by: Attacker): boolean => (cp.defense.traits & 1) === 0 || landed(cp, h.type, dmg, by) > 0;

/** Nearest living hostile strictly within r of p, or null; with `hit`, only one that hit can hurt (traits bit 1). */
export function nearestHostile(st: State, p: Vec, r: number, hit?: { cp: Compiled; dmg: number; by: Attacker }): HostileState | null {
  let best: HostileState | null = null, bd = r * r;
  for (const h of st.hostiles) {
    if (hit && !engages(hit.cp, h, hit.dmg, hit.by)) continue;
    const dx = h.pos.x - p.x, dy = h.pos.y - p.y, d2 = dx * dx + dy * dy;
    if (d2 < bd) { bd = d2; best = h; }
  }
  return best;
}

/** A shot at prey needs a clear line: no built wall section between the shooter and the animal (hostiles are shot over walls). */
export const clearLine = (st: State, a: Vec, b: Vec): boolean => firstCrossing(st, a, b) === null;

export function nearestPrey(st: State, p: Vec, r: number): PreyState | null {
  let best: PreyState | null = null, bd = r * r;
  for (const d of st.prey) {
    if (!d.alive) continue;
    const dx = d.pos.x - p.x, dy = d.pos.y - p.y, d2 = dx * dx + dy * dy;
    if (d2 < bd && clearLine(st, p, d.pos)) { bd = d2; best = d; }
  }
  return best;
}

/** Nearest living dangerous animal strictly within r of p (the ranged auto-fire picks these; plain prey is left alone). */
export function nearestDangerousPrey(st: State, cp: Compiled, p: Vec, r: number): PreyState | null {
  let best: PreyState | null = null, bd = r * r;
  for (const d of st.prey) {
    if (!d.alive || cp.animals[st.preyZones[d.zone]!.animal]!.aggroRange <= 0) continue;
    const dx = d.pos.x - p.x, dy = d.pos.y - p.y, d2 = dx * dx + dy * dy;
    if (d2 < bd && clearLine(st, p, d.pos)) { bd = d2; best = d; }
  }
  return best;
}

/** A real shot event for every ranged hit by anyone but the commander (#30, #31); `id` is the target's id. */
export function shotEvent(out: SimEvent[], from: Vec, to: Vec, id: number, by: "hostile" | "structure" | "troop" | "resident", kind?: string): void {
  const e: SimEvent = { t: "shot", from: { ...from }, to: { ...to }, id, by };
  if (kind !== undefined) (e as { kind?: string }).kind = kind;
  out.push(e);
}

/** Hostile hp removed per attacker kind for a run (outpost-ops#273); kept beside the state, not in it, so state hashes are unchanged. */
export const DAMAGE_BY = new WeakMap<object, Record<string, number>>();

export function hitHostile(st: State, cp: Compiled, h: HostileState, dmg: number, by: Attacker, out: SimEvent[]): void {
  const before = h.hp;
  h.hp -= landed(cp, h.type, dmg, by);
  const dealt = before - Math.max(0, h.hp);
  if (dealt > 0) { let d = DAMAGE_BY.get(st); if (!d) DAMAGE_BY.set(st, (d = {})); d[by] = (d[by] ?? 0) + dealt; }
  const hitEv: SimEvent = { t: "hit", target: "hostile", id: h.id, at: { ...h.pos }, by };
  // Clink: a guard's hit that guardArmour (traits bit 4) trimmed; the renderer shows a steel spark instead of the normal flash. Absent with the flag off.
  if (by === "resident" && (cp.defense.traits & 4) !== 0 && (cp.hostiles[h.type]?.guardArmour ?? 0) > 0 && dmg > 0) (hitEv as { clink?: boolean }).clink = true;
  out.push(hitEv);
  if (h.hp > 0 && h.retreatHp !== undefined && h.hp <= h.retreatHp) {
    // A boss breaking off leaves the fight at once (counts as beaten) and drops its loot as it turns.
    st.hostiles = st.hostiles.filter((x) => x !== h);
    (st.fleeing ??= []).push(h);
    out.push({ t: "retreated", kind: h.type, id: h.id, at: { ...h.pos } });
    spawnDrops(st, cp, cp.hostiles[h.type]!.drops, h.pos, out);
    dropHeld(st, cp, h);
    return;
  }
  if (h.hp > 0) return;
  st.hostiles = st.hostiles.filter((x) => x !== h);
  out.push({ t: "died", kind: h.type, id: h.id, at: { ...h.pos }, by });
  dropHeld(st, cp, h);
  // Loot stays where the attacker fell, out on the road too: running out for it is the game (Batch 3).
  spawnDrops(st, cp, cp.hostiles[h.type]!.drops, h.pos, out);
}

export function hitPrey(st: State, cp: Compiled, d: PreyState, dmg: number, by: Attacker, out: SimEvent[]): void {
  d.hp -= dmg;
  out.push({ t: "hit", target: "prey", id: d.id, at: { ...d.pos }, by });
  if (d.hp > 0) return;
  const zone = st.preyZones[d.zone]!;
  d.alive = false;
  d.respawn = cp.animals[zone.animal]!.respawnTicks;
  out.push({ t: "died", kind: zone.animal, id: d.id, at: { ...d.pos } });
  spawnDrops(st, cp, cp.animals[zone.animal]!.drops, d.pos, out);
}

export const inRange = (a: Vec, b: Vec, r: number): boolean => within(a, b, r);

/** A boss breaking off or dying leaves what it carried (heldBy captures) where it was hit. */
function dropHeld(st: State, cp: Compiled, h: HostileState): void {
  if (!cp.hostiles[h.type]!.boss) return;
  for (const c of st.captures) {
    if (c.heldBy !== "boss") continue;
    c.pos = { ...h.pos };
    delete c.heldBy;
  }
}
