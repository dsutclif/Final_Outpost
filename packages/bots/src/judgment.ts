import { TPS, interleaveTypes, type Compiled, type State } from "@fo/sim";
import type { Content } from "@fo/content";
import type { Manifest } from "@fo/content";
import { DEFEND_FIT, defendInput, meanSpacing, predictRho, rateOffsets, type DefendInput } from "./defendModel.js";
import { STRATEGIES, type Strategy } from "./profiles.js";
import type { Plan } from "./plan.js";
import { warlordCard } from "./plan.js";

// Defend S3 (outpost-ops#273, spec section 2): the judgment dial. At level start and at each wave decision point (the
// wave_warning, or the wave start where sides are not random) a bot scores every fixed strategy with the defend model
// from its live state over a horizon of 1 + round(2j) waves and picks argmax(margin + noise), noise sigma = 0.5 (1 - j) on
// margins normalised to the best. All noise comes from a hash of the bot's own seed (never the sim rng), so a choice is
// a pure function of (seed, profile, state) and does not depend on how many draws came before.
//
// Phase 0b (defend framework): the judge sees only what a player sees. Waves already started are known as they were; the waves to come are a
// belief built from the screen: the mix of the waves seen so far at the size of the latest, a warlord on the last wave when the goal card names
// one, the next wave's side only from the new-wave warning's arrow. The manifest's future waves are never read (tools/defend-ruler.ts checks it).

/** Coins -> salvage equivalent (generator.json defendCosts.currencyPerSalvage). */
export const COIN_RATE = 1.5;

/**
 * Bit 16 pick hysteresis (S6 option a, outpost-ops#521), in the judge's normalised margin units (margin / max(|best|, 0.05)). Measured on the pack sample
 * levels plus L10 and L15 (`tools/rates-s6-gaps.ts`, good bot, seeds 1-2): 9 of the 23 pick changes are exact ties (gap 0.000, the first strategy listed wins
 * a tie), the smallest real gap is 0.088 (L15 j6, L10 j3). 0.05 sits between the two: ties stop flipping the pick, every real gap still moves it.
 */
export const PICK_HYSTERESIS = 0.05;

const count = (stack: readonly string[], res: string): number => { let n = 0; for (const s of stack) if (s === res) n++; return n; };

/** Deterministic uniform [0,1) from three integers. */
export function hash01(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul(c + 0x165667b1, 0x27d4eb2f);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
/** Standard normal from the hash (Box-Muller). */
export const gauss = (a: number, b: number, c: number): number => Math.sqrt(-2 * Math.log(Math.max(1e-12, hash01(a, b, c)))) * Math.cos(2 * Math.PI * hash01(a, b, c + 7919));

export interface JudgeLog { tick: number; wave: number; margins: Record<Strategy, number>; best: Strategy; pick: Strategy }

export class Judge {
  chosen: Strategy = "turrets_first";
  readonly log: JudgeLog[] = [];
  private key = "";
  private n = 0;
  private readonly inp: DefendInput;
  /** Hostile hit points still to come from each side, over the waves not yet started (equal split where the side is random). */
  private pool: Record<string, number> = {};

  constructor(private readonly cp: Compiled, content: Content, readonly judgment: number, private readonly seed: number, private readonly omniscient = false) {
    this.inp = defendInput(cp.manifest as unknown as Manifest, content, COIN_RATE);
    this.content = content;
    this.card = warlordCard(cp.manifest as unknown as Manifest, content);
  }
  private readonly content: Content;
  private brain: { plan: Plan; hiresByPad: Record<string, number>; lostByPad?: Record<string, number> } | null = null;
  private readonly card: boolean;
  /** The brain tells its judge who it belongs to: the plan (guards it will train) and the hires made so far. */
  attach(brain: { plan: Plan; hiresByPad: Record<string, number>; lostByPad?: Record<string, number> }): void { this.brain = brain; }

  get sigma(): number { return 0.5 * (1 - this.judgment); }
  get horizon(): number { return 1 + Math.round(2 * this.judgment); }

  /** Re-decide when a decision point passed (level start, a new wave_warning, a wave start). */
  refresh(st: State): void {
    const k = `${st.waves.idx}|${st.waves.nextSide?.start ?? ""}`; // what a player sees: waves started, and the warning's countdown
    if (k === this.key) return;
    this.key = k; this.n++;
    const inp = this.omniscient ? this.inp : { ...this.inp, waves: beliefWaves(this.inp.waves, st.waves.idx, Object.keys(this.inp.laneLen), st.waves.nextSide?.side ?? null, this.card, this.content) };
    this.refreshPool(st, inp);
    const guardPad = (p: string): boolean => { const e = this.cp.entityById[p] as { type?: string; role?: { role: string } } | undefined; return e?.type === "pad.hire" && this.cp.roles[e.role?.role ?? ""]?.behavior === "guard"; };
    const hiresSoFar = this.brain ? Object.entries(this.brain.hiresByPad).filter(([p]) => guardPad(p)).reduce((a, [, n]) => a + n, 0) : 0;
    const planned = this.brain ? this.brain.plan.steps.filter((x) => guardPad(x.pad)).reduce((a, x) => a + x.repeat, 0) : inp.colonists ?? DEFEND_FIT.guardsMax;
    const idleNow = st.residents.filter((r) => r.role === "idle" && r.status === "ok").length;
    // bit 16 (S6): guards that died free their planned hire again; the price still counts every hire (the shared count only goes up)
    const lost = this.brain?.lostByPad ? Object.entries(this.brain.lostByPad).filter(([p]) => guardPad(p)).reduce((a, [, n]) => a + n, 0) : 0;
    const from = {
      t: st.tick / TPS,
      scrap: count(st.player.stack, "res.salvage") + st.currency / COIN_RATE,
      bought: new Set(st.pads.filter((p) => p.done).map((p) => p.id)),
      guards: st.residents.filter((r) => this.cp.roles[r.role]?.behavior === "guard" && r.status === "ok").length,
      drone: !!this.inp.drone && st.pads.some((p) => p.id === this.inp.drone!.id && p.done),
      waveIdx: st.waves.idx,
      waves: this.horizon,
      hires: hiresSoFar,
      hiresLeft: Math.max(0, Math.min(planned - hiresSoFar + lost, idleNow)),
      troops: (st.troops ?? []).length,
      medic: st.residents.some((r) => r.status === "ok" && this.cp.roles[r.role]?.behavior === "medic"),
      defenceBought: st.defenceBought ?? 0,
    };
    // Margin = share of attacker hit points the defence kills in the horizon minus the share of the gate and base lost, plus a
    // 0.3 weight on the defender dps standing at each wave start (relative to the best strategy): on a level that every strategy
    // holds, the dps is what tells the buy orders apart, and it is what breaks the level first when the volume rises.
    const rs = STRATEGIES.map((s) => predictRho(inp, DEFEND_FIT, 1, { dt: 0.5, strategy: s, from, fight: true }));
    const mdps = rs.map((r) => (r.perWave.length ? r.perWave.reduce((a, p) => a + p.dps, 0) / r.perWave.length : 0));
    const topDps = Math.max(...mdps, 1e-9);
    const margins = {} as Record<Strategy, number>;
    STRATEGIES.forEach((s, i) => { const r = rs[i]!; margins[s] = (r.hpTotal > 0 ? r.hpDealt / r.hpTotal : 1) - r.rho + 0.3 * (mdps[i]! / topDps); });
    const bestM = Math.max(...STRATEGIES.map((s) => margins[s]));
    const den = Math.max(Math.abs(bestM), 0.05);
    let best = STRATEGIES[0]!, pick = STRATEGIES[0]!, bv = -Infinity, pv = -Infinity;
    const noisyV: number[] = [];
    STRATEGIES.forEach((s, i) => {
      const v = margins[s] / den;
      if (v > bv + 1e-12) { bv = v; best = s; }
      const noisy = v + this.sigma * gauss(this.seed, this.n, i);
      noisyV.push(noisy);
      if (noisy > pv) { pv = noisy; pick = s; }
    });
    // bit 16 (S6 option a): the current pick stays unless another beats it by more than PICK_HYSTERESIS (normalised units), so a tie does not flip it
    if (this.n > 1 && (this.cp.defense.traits & 16) !== 0 && pick !== this.chosen && pv - noisyV[STRATEGIES.indexOf(this.chosen)]! <= PICK_HYSTERESIS) pick = this.chosen;
    this.chosen = pick;
    this.log.push({ tick: st.tick, wave: st.waves.idx, margins, best, pick });
  }

  /** Believed hit points still to come per side: the waves from the next on, spread over the sides seen (the arrow's side for the next wave). */
  private refreshPool(st: State, inp: DefendInput): void {
    this.pool = {};
    const seenSides = [...new Set(this.inp.waves.slice(0, st.waves.idx).map((w) => w.side))];
    const fallback = seenSides.length ? seenSides : Object.keys(this.inp.laneLen);
    for (let k = Math.min(st.waves.idx, inp.waves.length); k < inp.waves.length; k++) {
      const hp = inp.waves[k]!.bodies.reduce((a, b) => a + b.hp, 0);
      const sides = this.omniscient ? [inp.waves[k]!.side] : k === st.waves.idx && st.waves.nextSide ? [st.waves.nextSide.side as string] : fallback;
      for (const side of sides) this.pool[side] = (this.pool[side] ?? 0) + hp / sides.length;
    }
  }

  /**
   * Site choice (spec 2.2): value = covered share of the side pool / price; the key is its inverse (lower buys first), times
   * log-normal noise per pad and decision point. `price` includes what a required rubble clear still costs.
   */
  siteKey(padId: string, side: string | null, price: number): number {
    const total = Object.values(this.pool).reduce((a, n) => a + n, 0);
    const covered = total > 0 && side ? (this.pool[side] ?? 0) / total : 0;
    let h = 0; for (let i = 0; i < padId.length; i++) h = (Math.imul(h, 31) + padId.charCodeAt(i)) | 0;
    return (Math.max(price, 0.5) / (covered + 0.05)) * Math.exp(this.sigma * gauss(this.seed ^ h, this.n, 101));
  }

  /**
   * Carry hook for S6 (spec 2.3, med bay without a medic): true when the bot lifts a downed guard now. `gain` is the guard's
   * remaining-level value, `loss` the shots and pickups the round trip costs; the same noise rule as the other choices.
   */
  carryNow(gain: number, loss: number, salt = 0): boolean {
    return gain - loss + Math.max(gain, loss, 1e-9) * this.sigma * gauss(this.seed, this.n, 200 + salt) > 0;
  }

  /** Share of decisions where the pick equals the noiseless best. */
  report(): { n: number; hits: number; picks: Strategy[] } {
    return { n: this.log.length, hits: this.log.filter((l) => l.pick === l.best).length, picks: this.log.map((l) => l.pick) };
  }
}

/**
 * The wave list a player can know. Waves already started are as they were. The waves to come repeat the mix (by hit points) of the waves seen,
 * at the size of the latest one (nothing seen yet: equal thirds of mites, raiders and creatures at a nominal opening), at the rhythm seen so
 * far, from the side of the latest wave or of the new-wave arrow for the next one; when the goal card names a warlord the last wave holds one.
 */
export function beliefWaves(trueWaves: DefendInput["waves"], idx: number, laneSides: string[], arrow: string | null, card: boolean, c: Content): DefendInput["waves"] {
  const n = trueWaves.length;
  const seen = trueWaves.slice(0, Math.min(idx, n));
  const hpOf = (bs: { hp: number }[]): number => bs.reduce((a, b) => a + b.hp, 0);
  const share: Record<string, number> = {};
  let seenHp = 0;
  for (const w of seen) for (const b of w.bodies) { const t = b.type ?? "?"; share[t] = (share[t] ?? 0) + b.hp; seenHp += b.hp; }
  const prior = seenHp === 0;
  if (prior) { for (const t of ["hostile.swarmling", "hostile.raider_humanoid", "hostile.creature"]) share[t] = 1; seenHp = 3; }
  const size = prior ? 120 : hpOf(seen[seen.length - 1]!.bodies);
  const gap = prior ? 0.3 : seen.reduce((a, w) => a + w.gap, 0) / seen.length;
  const lastSide = prior ? (laneSides[0] ?? "n") : seen[seen.length - 1]!.side;
  const S = seen.length >= 2 ? (seen[seen.length - 1]!.t - seen[0]!.t) / (seen.length - 1) : 56;
  const warlord = Object.keys(c.hostiles).find((h) => Number((c.hostiles[h] as { armour?: number }).armour ?? 0) > 0) ?? Object.keys(c.hostiles).find((h) => (c.hostiles[h] as { boss?: boolean }).boss);
  const bodiesOf = (counts: Record<string, number>): DefendInput["waves"][number]["bodies"] => Object.entries(counts).flatMap(([k, cnt]) => {
    const h = c.hostiles[k] as Record<string, any> | undefined;
    if (!h || !(cnt > 0)) return [];
    const shot = (h["shot"] ? Number(h["shot"].damage ?? 0) / Math.max(0.05, Number(h["shot"].interval ?? 1)) : 0) + (h["lunge"] ? Number(h["damage"] ?? 1) / Math.max(0.05, Number(h["lunge"].cooldown ?? 2)) : 0);
    return Array.from({ length: Math.round(cnt) }, () => ({ hp: Number(h["hp"]), speed: Number(h["speed"]), dmg: Number(h["damage"] ?? 1), drop: Number(h["drops"]?.["res.salvage"] ?? 0), armour: Number(h["armour"] ?? 0), troopArmour: Number(h["troopArmour"] ?? 0), guardArmour: Number(h["guardArmour"] ?? 0), type: k, shot }));
  });
  const counts: Record<string, number> = {};
  for (const [t, v] of Object.entries(share)) { const h = Number((c.hostiles[t] as { hp?: number } | undefined)?.hp ?? 1); const k = Math.round(((v / seenHp) * size) / h); if (k > 0) counts[t] = k; }
  const out: DefendInput["waves"] = [];
  for (let k = 0; k < n; k++) {
    if (k < idx) { out.push(trueWaves[k]!); continue; }
    // only the countdown of the next wave is on the HUD; later starts follow the rhythm seen so far
    const t = idx === 0 ? trueWaves[0]!.t + k * S : seen[seen.length - 1]!.t + (k - idx + 1) * S;
    const mix = { ...counts };
    if (k === n - 1 && card && warlord && !mix[warlord]) mix[warlord] = 1;
    const side = k === idx && arrow ? arrow : lastSide, tk = k === idx ? trueWaves[k]!.t : t;
    // S8: after a rate wave the player expects the next ones to stream the same way: its rate and ramp, the mix interleaved as the game does
    const last = seen[seen.length - 1];
    if (!prior && last?.rate !== undefined) {
      const order = interleaveTypes(Object.fromEntries(Object.entries(mix).map(([h, v]) => [h, Math.round(v)]))), bodies = order.flatMap((h) => bodiesOf({ [h]: 1 }));
      const sched = { rate: last.rate, ...(last.ramp !== undefined ? { ramp: last.ramp } : {}), ...(last.rampFrom !== undefined ? { rampFrom: last.rampFrom } : {}) }, at = rateOffsets(sched, bodies.length);
      out.push({ t: tk, gap: meanSpacing(at, sched.rate), side, ...sched, at, bodies });
      continue;
    }
    out.push({ t: tk, gap, side, bodies: bodiesOf(mix) });
  }
  return out;
}
