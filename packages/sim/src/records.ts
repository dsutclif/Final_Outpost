// Play records (outpost-ops#537): the one record set that both a player's phone and a headless bot run
// write, so the two can be compared line by line. Read-only: it looks at the sim after each step and
// never writes to it, so recording cannot change a run.
//
// Three streams per run:
//   r  event records: {k, t, w, ...}. t = sim tick (30 per second), w = wall clock ms.
//   i  the input of every tick on which it changed: lossless, so level + seed + engine + inputs replay the run.
//   p  commander position, about 4 times a second, only while it moves.
// The upload form (`encodeChunk`) delta-codes i and p; `decodeChunk` gives back plain records.

import type { Sim } from "./sim.js";
import type { SimEvent } from "./events.js";
import { FP, TPS, within } from "./fixed.js";
import { hashOf } from "./hash.js";
import { sectionSide } from "./systems/barriers.js";
import { padCost } from "./systems/economy.js";
import type { Input } from "./systems/player.js";

/** Why a bot acted. Bot records only; a player's records never carry one. */
export interface Decision {
  rule: string;
  planStep?: string;
  reason: string;
  score: number;
  runnerUp?: { rule: string; score: number };
  usedLevelData: boolean;
}

/** What every record of a run has in common (stored once per upload row, on every line of a bot file). */
export interface RunMeta {
  session: string;
  run: string;
  level: string;
  build: string;
  engine: string;
  content: string;
  src: "player" | "bot";
  /** Bot runs: what the bot could see (the `human` profile sees a screen's worth, every other one the whole map). */
  view?: "full-map" | "screen";
}

/** What `start` adds: everything a replay needs besides the inputs. */
export interface StartInfo {
  attempt?: number;
  mode?: string;
  version?: string;
  /** Player's time-target setting, percent (changes a star objective, so it is part of the manifest). */
  timeTarget?: number;
  /** A story retry that starts closer in. */
  startAt?: [number, number];
  profile?: string;
}

export interface Rec { k: string; t: number; w: number; [field: string]: unknown }

export interface Chunk {
  /** Event records. */
  r: Rec[];
  /** Input changes, triples [ticks since the last one, ddx, ddy]; the first triple of a chunk is absolute [t, dx, dy]. */
  i: number[];
  /** Positions, triples in whole world units, coded like `i`. */
  p: number[];
  /** Wall-clock anchor for `i` and `p`: pairs [tick, ms]; a new pair only where the clock and the ticks part by more than SYNC_MS. */
  s: number[];
}

/** A pile, pad or fight that has been quiet this long is finished and gets its record. */
export const IDLE_TICKS = 45;
/** Position sample spacing (8 ticks = 3.75 Hz). */
export const POS_TICKS = 8;
export const SYNC_MS = 250;
/** A frame longer than this is recorded on its own. */
export const STALL_MS = 500;

interface Pile { key: string; res: string; n: number; t0: number; w0: number; last: number; carry0: number; carry1: number }
interface Pay { kind: "pay" | "wallPay"; id: string; section?: number; res?: string; n: number; t0: number; w0: number; last: number }
interface Fight { t0: number; w0: number; last: number; hits: number; kills: number; hp0: number }

export class Recorder {
  private readonly out: Rec[] = [];
  private inputs: number[] = [];
  private pos: number[] = [];
  private sync: number[] = [];
  private anchor: [number, number] | null = null;
  private lastInput: Input = { dx: 0, dy: 0 };
  private lastPos = "";
  private lastHint = "";
  private readonly piles = new Map<string, Pile>();
  private readonly pays = new Map<string, Pay>();
  /** Each pad's price before the purchase in progress (prices climb with every purchase). */
  private readonly prices = new Map<string, Record<string, number>>();
  /** Node index to the tick the commander came within gathering range. */
  private readonly atNode = new Map<number, number>();
  private readonly jobs = new Map<number, string>();
  private fight: Fight | null = null;
  private core: { t0: number; w0: number; n: number } | null = null;
  private kills: Record<string, number> = {};
  private downAt = -1;
  private frames = 0;
  private frameMs = 0;
  private worstMs = 0;
  private lastEvent = "";
  private closed = false;

  constructor(
    private readonly sim: Pick<Sim, "compiled" | "state" | "hash">,
    readonly meta: RunMeta,
    info: StartInfo = {},
    private readonly now: () => number = Date.now,
  ) {
    const st = sim.state, m = sim.compiled.manifest;
    for (const r of st.residents) this.jobs.set(r.id, `${r.role}/${r.status}`);
    this.reprice();
    this.push("start", {
      ...info, seed: m.seed, mhash: hashOf(m),
      settlers: st.residents.map((r) => ({ id: r.id, role: r.role, status: r.status })),
    });
  }

  /** Call once after every `sim.step`, with the input that step was given. */
  tick(events: readonly SimEvent[], input: Input): void {
    if (this.closed) return;
    const st = this.sim.state, cp = this.sim.compiled, t = st.tick, w = this.now();
    this.clock(t, w);
    if (input.dx !== this.lastInput.dx || input.dy !== this.lastInput.dy) {
      this.lastInput = { dx: input.dx, dy: input.dy };
      this.inputs.push(t, input.dx, input.dy);
    }
    if (t % POS_TICKS === 0) {
      const x = Math.round(st.player.pos.x / FP), y = Math.round(st.player.pos.y / FP), key = `${x},${y}`;
      if (key !== this.lastPos) { this.lastPos = key; this.pos.push(t, x, y); }
    }
    for (let i = 0; i < st.nodes.length; i++) {
      const n = st.nodes[i]!;
      const near = n.enabled && within(st.player.pos, n.pos, cp.nodes[n.type]!.range);
      if (near && !this.atNode.has(i)) this.atNode.set(i, t);
    }
    // carry before this tick's pickups = carry after it minus what was picked up (spending in the same tick is rare)
    let picked = 0;
    for (const e of events) if ((e.t === "gathered" || e.t === "picked") && e.by === undefined) picked++;
    let carry = st.player.stack.length - picked;
    for (const e of events) {
      this.lastEvent = e.t;
      if ((e.t === "gathered" || e.t === "picked") && e.by === undefined) {
        this.pickup(e.t === "gathered" ? `node:${e.node}` : "loose", e.res, carry, t, w);
        carry++;
      } else this.event(e, t, w);
    }
    if (events.some((e) => e.t === "built" || e.t === "hired" || e.t === "unlocked")) this.reprice();
    this.residents();
    if (st.player.down !== undefined) { if (this.downAt < 0) { this.downAt = t; this.push("down", {}); } }
    else if (this.downAt >= 0) { this.push("up", { secs: secs(t - this.downAt) }); this.downAt = -1; }
    for (const p of this.piles.values()) {
      const node = p.key.startsWith("node:") ? Number(p.key.slice(5)) : -1;
      const left = node >= 0 && !within(st.player.pos, st.nodes[node]!.pos, cp.nodes[st.nodes[node]!.type]!.range);
      if (left || t - p.last >= IDLE_TICKS) this.endPile(p, left ? t : p.last);
    }
    for (const i of this.atNode.keys()) {
      const n = st.nodes[i]!;
      if (!n.enabled || !within(st.player.pos, n.pos, cp.nodes[n.type]!.range)) this.atNode.delete(i);
    }
    for (const [key, p] of this.pays) if (t - p.last >= IDLE_TICKS) this.endPay(key, p);
    if (this.fight && t - this.fight.last >= 2 * TPS) this.endFight();
    if (this.core && t - this.core.t0 >= TPS) this.endCore();
  }

  /** A bot started an action (bot records only). `decided`: the tick it chose it, before its reaction delay. */
  act(action: string, decision: Decision, decided: number): void {
    if (!this.closed && this.meta.src === "bot") this.push("act", { action, decided, decision });
  }

  /** A finger went down or came up. */
  drag(on: boolean): void { if (!this.closed) this.push("drag", { on }); }

  /** The page was hidden or shown. */
  visibility(hidden: boolean): void { if (!this.closed) this.push("vis", { hidden }); }

  /** One rendered frame while the level is played. */
  frame(ms: number): void {
    if (this.closed || !(ms > 0)) return;
    this.frames++;
    this.frameMs += ms;
    if (ms > this.worstMs) this.worstMs = ms;
    if (ms > STALL_MS) this.push("stall", { ms: Math.round(ms), after: this.lastEvent });
  }

  /** The heartbeat (every ~5 s): frame rate since the last one and the kills others made. A run with beats and no `end` died. */
  beat(): void {
    if (this.closed) return;
    this.push("beat", {
      ...(this.frames ? { fps: Math.round((10000 * this.frames) / this.frameMs) / 10, worst: Math.round(this.worstMs) } : {}),
      ...(Object.keys(this.kills).length ? { kills: this.kills } : {}),
    });
    this.frames = 0; this.frameMs = 0; this.worstMs = 0; this.kills = {};
  }

  end(outcome: string, reason: string): void {
    if (this.closed) return;
    for (const p of [...this.piles.values()]) this.endPile(p, p.last);
    for (const [key, p] of [...this.pays]) this.endPay(key, p);
    if (this.fight) this.endFight();
    if (this.core) this.endCore();
    this.beat();
    const st = this.sim.state;
    this.push("end", { outcome, reason, hp: st.meters.baseHealth, hash: this.sim.hash() });
    this.closed = true;
  }

  /** Everything recorded since the last call, or null when there is nothing. */
  drain(): Chunk | null {
    if (!this.out.length && !this.inputs.length && !this.pos.length) return null;
    const c: Chunk = { r: this.out.splice(0), i: delta(this.inputs), p: delta(this.pos), s: this.sync };
    // every chunk carries its own anchor, so it decodes without the ones before it
    if (!c.s.length && this.anchor) c.s = [...this.anchor];
    this.inputs = []; this.pos = []; this.sync = [];
    return c;
  }

  private clock(t: number, w: number): void {
    if (this.anchor && Math.abs(w - wallAt(this.anchor, t)) <= SYNC_MS) return;
    this.anchor = [t, w];
    this.sync.push(t, w);
  }

  private push(k: string, fields: Record<string, unknown>, t = this.sim.state.tick, w = this.now()): void {
    this.out.push({ k, t, w, ...fields });
  }

  private carrying(res: string): number { return this.sim.state.player.stack.filter((r) => r === res).length; }

  private pickup(key: string, res: string, carry: number, t: number, w: number): void {
    const id = `${key}|${res}`;
    let p = this.piles.get(id);
    if (!p) {
      p = { key, res, n: 0, t0: t, w0: w, last: t, carry0: carry, carry1: carry };
      this.piles.set(id, p);
    }
    p.n++; p.last = t; p.carry1 = carry + 1;
  }

  private endPile(p: Pile, leftAt: number): void {
    this.piles.delete(`${p.key}|${p.res}`);
    const node = p.key.startsWith("node:") ? Number(p.key.slice(5)) : -1;
    const from = node >= 0 ? this.atNode.get(node) ?? p.t0 : p.t0;
    this.push("pickup", {
      pile: node >= 0 ? `${this.sim.state.nodes[node]!.type}#${node}` : "loose",
      res: p.res, n: p.n, secs: secs(leftAt - from), carry0: p.carry0, carry1: p.carry1,
    }, p.t0, p.w0);
  }

  private pay(kind: Pay["kind"], id: string, t: number, w: number, more: { section?: number; res?: string; n: number }): void {
    const key = `${kind}|${id}|${more.section ?? ""}`;
    let p = this.pays.get(key);
    if (!p) { p = { kind, id, ...more, n: 0, t0: t, w0: w, last: t }; this.pays.set(key, p); }
    p.n += more.n; p.last = t;
  }

  private reprice(): void {
    for (const pad of this.sim.state.pads) {
      const e = this.sim.compiled.entityById[pad.id];
      if (e && (e.type === "pad.hire" || e.type === "pad.build")) this.prices.set(pad.id, padCost(this.sim.state, this.sim.compiled, e));
    }
  }

  /** `bought`: the payment completed the purchase (the pad may already be reset for the next one). */
  private endPay(key: string, p: Pay, bought = false): void {
    this.pays.delete(key);
    const st = this.sim.state;
    if (p.kind === "pay") {
      const pad = st.pads.find((x) => x.id === p.id);
      this.push("pay", {
        pad: p.id, res: p.res, n: p.n, ...(bought ? { bought } : { paid: pad?.paid[p.res!] ?? 0 }), cost: this.prices.get(p.id)?.[p.res!] ?? 0,
        carry: this.carrying(p.res!), cash: st.currency,
      }, p.t0, p.w0);
    } else {
      const line = st.barriers.find((x) => x.id === p.id), s = line?.sections[p.section!];
      this.push("wallPay", { line: p.id, section: p.section, n: p.n, paid: s?.built ? line!.costPerSection : s?.paid, cost: line?.costPerSection, carry: line ? this.carrying(line.res) : 0 }, p.t0, p.w0);
    }
  }

  /** Scrap and cash in hand, for build and hire records. */
  private purse(): { scrap: number; cash: number } {
    return { scrap: this.carrying("res.salvage"), cash: this.sim.state.currency };
  }

  private wall(line: string, section: number): { line: string; section: number; side?: string } {
    const st = this.sim.state, s = st.barriers.find((x) => x.id === line)?.sections[section];
    return { line, section, ...(s ? { side: sectionSide(st, s) } : {}) };
  }

  private fighting(t: number, w: number): Fight {
    const st = this.sim.state;
    if (!this.fight) this.fight = { t0: t, w0: w, last: t, hits: 0, kills: 0, hp0: st.player.hp };
    this.fight.last = t;
    return this.fight;
  }

  private endFight(): void {
    const f = this.fight!;
    this.fight = null;
    this.push("fight", { secs: secs(f.last - f.t0), hits: f.hits, kills: f.kills, hp0: f.hp0, hp1: this.sim.state.player.hp }, f.t0, f.w0);
  }

  private endCore(): void {
    const c = this.core!;
    this.core = null;
    this.push("core", { n: c.n, hp: this.sim.state.meters.baseHealth }, c.t0, c.w0);
  }

  private counts(): { live: number; hp: number; scrap: number; cash: number; settlers: number; idle: number; guards: number } {
    const st = this.sim.state;
    let settlers = 0, idle = 0, guards = 0;
    for (const r of st.residents) {
      if (r.status === "dead") continue;
      settlers++;
      if (r.role === "idle") idle++;
      else if (this.sim.compiled.roles[r.role]?.behavior === "guard") guards++;
    }
    return { live: st.hostiles.filter((h) => h.hp > 0).length, hp: st.meters.baseHealth, ...this.purse(), settlers, idle, guards };
  }

  private residents(): void {
    for (const r of this.sim.state.residents) {
      const now = `${r.role}/${r.status}`, was = this.jobs.get(r.id);
      if (was === now) continue;
      this.jobs.set(r.id, now);
      this.push("job", { id: r.id, role: r.role, status: r.status });
    }
  }

  private event(e: SimEvent, t: number, w: number): void {
    const st = this.sim.state;
    switch (e.t) {
      case "collected": this.push("pickup", { pile: "cash", res: e.res, n: e.n, secs: 0, carry0: st.currency - e.n, carry1: st.currency }); break;
      case "deposited": break;
      case "pad_paid": this.pay("pay", e.pad, t, w, { res: e.res, n: 1 }); break; // the event's n is the pad's running total
      case "barrier_progress": this.pay("wallPay", e.line, t, w, { section: e.section, n: 1 }); break;
      case "built": case "hired": case "unlocked": {
        for (const [key, p] of this.pays) if (p.kind === "pay" && p.id === e.pad) this.endPay(key, p, true);
        if (e.t === "built") this.push("build", { pad: e.pad, what: e.build, ...this.purse() });
        else if (e.t === "unlocked") this.push("build", { pad: e.pad, what: `unlock:${e.target}`, ...this.purse() });
        else {
          const guard = this.sim.compiled.roles[e.role]?.behavior === "guard";
          this.push("hire", { pad: e.pad, role: e.role, id: e.resident, ...this.purse() });
          if (guard) this.push("guard", { what: "assigned", id: e.resident, post: st.residents.find((r) => r.id === e.resident)?.assign.post ?? null });
        }
        break;
      }
      case "core_upgraded": this.push("build", { what: "core", level: e.level, ...this.purse() }); break;
      case "converter_upgraded": this.push("build", { what: e.conv, level: e.level, ...this.purse() }); break;
      case "zone_cleared": this.push("zone", { zone: e.zone }); break;
      case "barrier_built": {
        for (const [key, p] of this.pays) if (p.kind === "wallPay" && p.id === e.line && p.section === e.section) this.endPay(key, p);
        this.push("wall", this.wall(e.line, e.section));
        break;
      }
      case "barrier_broken": this.push("breach", this.wall(e.line, e.section)); break;
      case "guard_down": this.push("guard", { what: "down", id: e.resident }); break;
      case "guard_died": this.push("guard", { what: "died", id: e.resident }); break;
      case "settler_sent": this.push("settler", { what: "sent", id: e.resident, guard: e.guard }); break;
      case "moved_in": this.push("settler", { what: "moved_in", id: e.resident }); break;
      case "recruit_arrived": this.push("settler", { what: "arrived", id: e.resident }); break;
      case "gate_arrival": this.push("settler", { what: "at_gate", id: e.resident }); break;
      case "downed": break;
      case "captured": this.push("capture", { what: "looped", id: e.capture }); break;
      case "released": this.push("capture", { what: "released", id: e.capture, resident: e.resident }); break;
      case "wave_warning": this.push("warn", { wave: e.idx, side: e.side, inS: secs(e.inTicks) }); break;
      case "wave_started": this.push("wave", { wave: e.idx, ...this.counts() }); break;
      case "wave_cleared": this.push("cleared", { wave: e.idx, ...this.counts() }); break;
      case "boss_spawned": this.push("boss", { kind: e.kind, id: e.id }); break;
      case "hit":
        if (e.target === "base") { this.core ??= { t0: t, w0: w, n: 0 }; this.core.n++; }
        else if (e.by === "player" && (e.target === "hostile" || e.target === "prey")) this.fighting(t, w).hits++;
        break;
      case "died":
        if (e.by === "player") this.fighting(t, w).kills++;
        else { const by = e.by ?? "other"; this.kills[by] = (this.kills[by] ?? 0) + 1; }
        break;
      case "objective": this.push("goal", { id: e.id, kind: e.kind, done: e.done, failed: e.failed }); break;
      case "hint": if (e.key !== this.lastHint) { this.lastHint = e.key; this.push("hint", { key: e.key }); } break;
      case "core_fuel_out": this.push("fuel", { out: true }); break;
      case "core_fuel_restored": this.push("fuel", { out: false }); break;
      case "hazard_start": this.push("hazard", { on: true }); break;
      case "hazard_end": this.push("hazard", { on: false }); break;
      default: break;
    }
  }
}

const secs = (ticks: number): number => Math.round((10 * ticks) / TPS) / 10;
const wallAt = ([t0, w0]: readonly [number, number], t: number): number => w0 + Math.round(((t - t0) * 1000) / TPS);

function delta(a: readonly number[]): number[] {
  const out = a.slice(0, 3);
  for (let i = 3; i < a.length; i++) out.push(a[i]! - a[i - 3]!);
  return out;
}

function undelta(a: readonly number[]): number[] {
  const out = a.slice(0, 3);
  for (let i = 3; i < a.length; i++) out.push(a[i]! + out[i - 3]!);
  return out;
}

/** A chunk as plain records in tick order: the events, plus one `input` and `pos` record per entry. */
export function decodeChunk(c: Chunk): Rec[] {
  const wall = (t: number): number => {
    let at: [number, number] = [c.s[0] ?? 0, c.s[1] ?? 0];
    for (let i = 2; i < c.s.length && c.s[i]! <= t; i += 2) at = [c.s[i]!, c.s[i + 1]!];
    return wallAt(at, t);
  };
  const out: Rec[] = [...c.r];
  const i = undelta(c.i), p = undelta(c.p);
  for (let k = 0; k + 2 < i.length; k += 3) out.push({ k: "input", t: i[k]!, w: wall(i[k]!), dx: i[k + 1]!, dy: i[k + 2]! });
  for (let k = 0; k + 2 < p.length; k += 3) out.push({ k: "pos", t: p[k]!, w: wall(p[k]!), x: p[k + 1]!, y: p[k + 2]! });
  return out.sort((a, b) => a.t - b.t);
}

/** Feed a run's `input` records back into a fresh sim of the same manifest, up to tick `until`. */
export function replayInputs(sim: Pick<Sim, "step" | "state">, records: readonly Rec[], until: number): void {
  const inputs = records.filter((r) => r.k === "input").sort((a, b) => a.t - b.t);
  let k = 0, cur: Input = { dx: 0, dy: 0 };
  while (sim.state.tick < until && !sim.state.over) {
    const t = sim.state.tick + 1;
    while (k < inputs.length && inputs[k]!.t <= t) { cur = { dx: inputs[k]!["dx"] as number, dy: inputs[k]!["dy"] as number }; k++; }
    sim.step(cur);
  }
}
