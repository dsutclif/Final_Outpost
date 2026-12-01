import type { Content } from "@fo/content";
import { repin } from "@fo/rater";
import { playBot, onlyProfile, FULL_BOT } from "@fo/bots";
import { GAP_STRATEGIES, countsHp, type ModelStrategy } from "@fo/bots";
import { TPS } from "@fo/sim";
import { GEN, shapeWaves, type WaveShape } from "./build.js";
import { CHOICE_RULES, choiceMatters, cutToWave, holdFromShares, scaleGap, scaleWave, type ChoiceRules, type ChoiceVerdict, type Hold } from "./defendProbe.js";

// Defend counters B4 (outpost-ops#474/#470/#471, Doug 2026-11-29): the scripted tuning method for every defend level, no LLM
// and no hand edit per level. It plays the whole level in order (waves 0..k-1 at their final size, wave k scaled, maxLive 1),
// finds each strategy's hold on a coarse grid and then a finer one inside the bracket where its win share crosses 1/2, fixes
// wave k at its own size but never past holdMargin x the best hold, and runs the choice check on the waves where every
// strategy can afford its own first purchase before the wave (salvage dropped by the earlier waves, plus any start salvage).
type Json = Record<string, any>;

export interface TuneOptions {
  lo?: number;
  hi?: number;
  /** Coarse grid points (geometric lo..hi). Default 6. */
  points?: number;
  /** Extra points inside the crossing bracket, per strategy. Default 3. */
  fine?: number;
  seeds?: number;
  holdMargin?: number;
  escalate?: { last: number; step: number };
  tailSeconds?: number;
  strategies?: readonly ModelStrategy[];
  rules?: ChoiceRules;
  playFn?: (m: Json, s: ModelStrategy, seed: number) => boolean;
  onWave?: (w: TuneWave) => void;
  /** Recompose every wave by shape first (mite/raider/warlord groups, no mixed "long" wave), see reshapeWaves. Default off. */
  reshape?: boolean;
  /** Also find the full planner bot's hold (LADDER[0], buys everything); the wave is sized by that hold (winnable), the choice check uses only the only-X holds. Default: on unless playFn is given. */
  full?: boolean;
  /** Size each shaped wave to its counter (see tuneDefend). Default on; false = the older ramp x margin x best-hold rule. */
  counterSize?: boolean;
  /** Full-bot real-history check on every scored wave (default on). */
  realHistory?: boolean;
}

const COUNTER_OF: Record<string, ModelStrategy> = { swarm: "drones_first", raider: "turrets_first", warlord: "guards_first" };

/** Scripted shape sequence for a tuned defend level: wave 0 swarm (mites), then raider / swarm / warlord cycle. No LLM, no per-level edit. */
export function tuneShapes(n: number): WaveShape[] {
  const cyc: WaveShape[] = ["raider", "swarm", "warlord"];
  return Array.from({ length: n }, (_, k) => (k === 0 ? "swarm" : cyc[(k - 1) % cyc.length]!));
}

/** Recompose the manifest's waves by tuneShapes (each wave keeps its points); warlords come in small groups (generator.json warlord.max). */
export function reshapeWaves(m: Json, c: Content): void {
  const ws = m["waves"] as any[];
  shapeWaves(ws, new Set(ws), c, GEN.defendCounters.shapes, { seed: 0, spawnMax: GEN.defendWaves.spawnMax, minGap: GEN.defendWaves.minGap, seq: tuneShapes(ws.length) });
}

/**
 * Opening rule (outpost-ops#273, Doug 2026-11-30): no wave arrives before a defence can be afforded, so the first wave is never earlier than `minFirst` s
 * (20 s: the earliest first wave of the levels where every strategy gets scored waves). A level whose first wave is earlier has the whole wave list moved
 * later by the shortfall (spacing between waves unchanged). Returns the shift in seconds.
 */
export function shiftOpening(m: Json, minFirst = 20): number {
  const ws = m["waves"] as Json[];
  const t0 = Math.min(Infinity, ...ws.map((w) => Number(w["t"] ?? 0)));
  const d = Number.isFinite(t0) && t0 < minFirst ? minFirst - t0 : 0;
  if (d > 0) for (const w of ws) w["t"] = Number(w["t"] ?? 0) + d;
  return d;
}

/** scaleWave with the warlord group capped at generator.json warlord.max: hp beyond the cap becomes creatures (filler). */
export function scaleShaped(counts: Record<string, number>, mult: number, c: Content): Record<string, number> {
  const WL = "hostile.boss_armoured", CR = "hostile.creature";
  const out = scaleWave(counts, mult);
  const max = GEN.defendCounters.shapes.warlord?.max ?? 3;
  const n = out[WL] ?? 0;
  if (n > max) {
    const extra = (n - max) * (c.hostiles[WL]?.hp ?? 1);
    out[WL] = max;
    out[CR] = (out[CR] ?? 0) + Math.round(extra / (c.hostiles[CR]?.hp ?? 1));
  }
  return out;
}

export interface TuneWave {
  k: number;
  holds: Record<string, Hold & { grid: number[] }>;
  /** The full planner bot's hold (sizes the wave); absent when off. */
  full?: Hold & { grid: number[] };
  final: number;
  counts: Record<string, number>;
  /** Salvage dropped before wave k (earlier waves at final size) plus start salvage. */
  budget: number;
  /** Each strategy's first own purchase price open at wave k (Infinity: none on the level). */
  firstBuy: Record<string, number>;
  scored: boolean;
  shape?: string;
  notes: string[];
}

export interface TuneResult { id: string; waves: TuneWave[]; verdict: ChoiceVerdict; rules: ChoiceRules; manifest: Json }

const salvage = (e: Json): number => Number(e["cost"]?.["res.salvage"] ?? Infinity);
const openAt = (e: Json, k: number): boolean => Number(e["requires"]?.["wave"] ?? 0) <= k;

/** Each strategy's first own purchase price open by wave k: a tower (cheapest open socket), a guard (train), drones (guard post Lv2). */
export function firstBuys(m: Json, k: number): Record<ModelStrategy, number> {
  const ents = (m["entities"] as Json[]).filter((e) => e["type"] === "pad.build" || e["type"] === "pad.hire");
  const min = (xs: Json[]) => Math.min(Infinity, ...xs.map(salvage));
  return {
    turrets_first: min(ents.filter((e) => e["build"] === "struct.ranged_defense" && openAt(e, k))),
    guards_first: min(ents.filter((e) => e["type"] === "pad.hire" && e["role"]?.["role"] === "role.defender")),
    drones_first: min(ents.filter((e) => e["build"] === "struct.barracks.t2")),
  } as Record<ModelStrategy, number>;
}

/** Salvage dropped by the waves that start before wave k, plus the level's start salvage. */
export function budgetBefore(m: Json, k: number, c: Content): number {
  const ws = m["waves"] as Json[];
  const tk = Number(ws[k]?.["t"] ?? 0);
  const start = Number(m["params"]?.["start.salvage"] ?? 0);
  return start + ws.filter((w, i) => i !== k && Number(w["t"] ?? 0) < tk).reduce((a, w) =>
    a + Object.entries(w["counts"] as Record<string, number>).reduce((b, [h, n]) => b + n * (c.hostiles[h]?.drops["res.salvage"] ?? 0), 0), 0);
}

/** The choice rules for n scored waves: "best on 2+ waves" becomes 1+ below 4 scored waves (2 strategies can each be best only once on 2-3). */
export function rulesFor(n: number, r: ChoiceRules = CHOICE_RULES): ChoiceRules {
  return n < 4 ? { ...r, minBestWaves: 1 } : r;
}

export function tuneDefend(manifest: unknown, c: Content, o: TuneOptions = {}): TuneResult {
  const ss = o.strategies ?? GAP_STRATEGIES;
  const lo0 = o.lo ?? 1, ceil = o.hi ?? 64, seeds = Math.max(1, o.seeds ?? 4), margin = o.holdMargin ?? 0.8;
  const nFine = Math.max(0, o.fine ?? 3);
  const tail = o.tailSeconds ?? 900;
  const play = o.playFn ?? ((m: Json, s: ModelStrategy, seed: number) => {
    const last = Math.max(0, ...(m["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
    return playBot(m, s === ("full" as string) ? FULL_BOT : onlyProfile(s.replace("_first", "") as "turrets" | "guards" | "drones"), seed, { maxTicks: Math.round((last + tail) * TPS) }).won;
  });
  const m = JSON.parse(JSON.stringify(o.playFn ? manifest : repin(manifest))) as Json;
  m["params"] = { ...((m["params"] as Json | undefined) ?? {}), "defense.maxLive": 1 };
  if (o.reshape) { reshapeWaves(m, c); shiftOpening(m); }
  const waves = m["waves"] as Json[];
  // probe history (counter sizing): a strategy's hold on wave k is measured with the earlier waves at a size every only-X bot survives (0.8 x the weakest only-X hold),
  // so a wave sized to its counter (the others lose it, on purpose) does not zero the others' holds on every later wave. The level itself keeps the final sizes.
  const probe = JSON.parse(JSON.stringify(m)) as Json;
  const out: TuneWave[] = [];
  let prevHp = 0;
  for (let k = 0; k < waves.length; k++) {
    const tpl = { ...(waves[k]!["counts"] as Record<string, number>) };
    const gap0 = waves[k]!["gap"] === undefined ? undefined : Number(waves[k]!["gap"]);
    // B5 floor: the bot prepares for the last wave of the manifest, so a last wave much smaller than the one before makes it lose that one (tested on Level 10: wave 4 at 1x lost wave 3, at 1.5x won). A wave is never searched or sized below the biggest earlier wave (by HP).
    const hp1 = countsHp(scaleShaped(tpl, 1, c), c);
    // a warlord wave is small by hp (a few armoured warlords, only guards hurt them), so the never-below-the-biggest-earlier-wave floor does not apply to it
    // the scrap dropped by the earlier waves (at their final size) decides whether every strategy can afford its first purchase before wave k
    const budget = budgetBefore(m, k, c);
    const fb = firstBuys(m, k);
    const scored = ss.every((s) => budget >= fb[s]);
    // counter sizing applies to scored waves only: before the first defence is affordable the old, safe rule sizes the wave
    const counter = o.counterSize !== false && scored ? COUNTER_OF[String(waves[k]!["shape"] ?? "")] : undefined;
    const lo = counter || waves[k]!["shape"] === "warlord" ? lo0 : Math.max(lo0, hp1 > 0 ? prevHp / hp1 : 0);
    const cut = cutToWave(o.counterSize === false ? m : probe, k);
    const share = (s: ModelStrategy, g: number): number => {
      const x = JSON.parse(JSON.stringify(cut)) as Json;
      x["waves"][k]["counts"] = scaleShaped(tpl, g, c);
      if (gap0 !== undefined) x["waves"][k]["gap"] = scaleGap(gap0, g);
      let w = 0;
      for (let sd = 1; sd <= seeds; sd++) if (play(x, s, sd)) w++;
      return w / seeds;
    };
    const holds: TuneWave["holds"] = {};
    const useFull = o.full ?? !o.playFn;
    for (const s of (useFull ? [...ss, "full" as ModelStrategy] : ss)) {
      // B5: search from the template size (1x) upward by doubling until the first loss (share < 1/2) or the ceiling, then fine geometric steps
      // between the last win and the first loss, so the hold is a real number and not a grid-top tie.
      const pts = new Map<number, number>();
      let g = Math.min(ceil, Math.max(lo, 1)), lastWin = 0, loss = 0;
      // start at the template size (1x): a win climbs by doubling, a loss descends by halving (bot plans differ with a tiny wave, so lo is no good start)
      const v0 = share(s, g); pts.set(g, v0);
      if (v0 < 0.5) {
        loss = g;
        for (let h = g / 2; g > lo && h >= lo / 2; h /= 2) {
          const v = share(s, Math.max(h, lo)); pts.set(Math.max(h, lo), v);
          if (v >= 0.5) { lastWin = Math.max(h, lo); break; }
          loss = Math.max(h, lo);
          if (h <= lo) break;
        }
      } else {
        for (;;) {
          if (!pts.has(g)) pts.set(g, share(s, g));
          if (pts.get(g)! < 0.5) { loss = g; break; }
          lastWin = g;
          if (g >= ceil) break;
          g = Math.min(ceil, g * 2);
        }
      }
      if (loss > 0 && lastWin > 0 && nFine > 0) {
        for (let i = 1; i <= nFine; i++) { const f = lastWin * Math.pow(loss / lastWin, i / (nFine + 1)); pts.set(f, share(s, f)); }
      }
      const grid = [...pts.keys()].sort((x, y) => x - y);
      holds[s] = { ...holdFromShares(grid, grid.map((x) => pts.get(x)!)), grid };
    }
    const notes: string[] = [];
    const fullHold = holds["full"];
    delete holds["full"];
    const bestOnly = Math.max(...Object.values(holds).map((h) => h.hold));
    const best = fullHold ? fullHold.hold : bestOnly;
    // B5 growth rule: final size = ramped share of the best hold (0.5 + 0.5 x k/last) x safety margin
    const ramp = 0.5 + 0.5 * (k / Math.max(1, waves.length - 1));
    // growth limit: a wave is at most 2x the biggest earlier wave by HP (swarm holds run away, 100x+, and would pin every later wave to that size); never below the floor
    const growCap = prevHp > 0 && hp1 > 0 ? (2 * prevHp) / hp1 : Infinity;
    const want = ramp * margin * best;
    let final = Math.max(lo, Math.min(growCap, want));
    if (counter && holds[counter]) {
      // Doug 2026-11-30: size each wave to its counter. Its only-X counter holds it (ramp x 0.8 x counter hold, at most 0.9 x), the other two only-X bots lose it
      // (at least 1.1 x the best of them, when the counter's hold is far enough above); the full planner bot must still hold it (0.8 x its hold). No growth cap, no floor.
      const cH = holds[counter]!.hold, nb = Math.max(0, ...ss.filter((s) => s !== counter).map((s) => holds[s]!.hold));
      let w = Math.min(0.9 * cH, Math.max(ramp * margin * cH, 1.1 * nb));
      if (fullHold && w > margin * fullHold.hold) { notes.push(`full-bot-limited: ${w.toFixed(2)} -> ${(margin * fullHold.hold).toFixed(2)}`); w = margin * fullHold.hold; }
      final = Math.max(lo0, w);
      notes.push(`counter ${counter.split("_")[0]} ${cH.toFixed(2)} next ${nb.toFixed(2)} -> ${final.toFixed(2)}${final <= nb ? " NOT-SEPARATED" : ""}`);
    } else {
      if (growCap < want) notes.push(`growth-limited: ${want.toFixed(2)} -> ${growCap.toFixed(2)}`);
      notes.push(`size ${ramp.toFixed(2)} x ${margin} x best ${best.toFixed(2)}`);
    }
    if (Object.values(holds).every((h) => h.censored === "lo")) notes.push(`noHold: no strategy holds ${lo.toFixed(2)}x (floor)`);
    // real-history check: the probe history keeps earlier waves small for the only-X bots, but the level keeps the final sizes. The full planner bot, on the level as it
    // stands (earlier waves at their final size), must win through wave k on every seed; else the wave shrinks (x0.85) until it does.
    if (useFull && o.realHistory !== false && scored) {
      const winsFull = (g: number): boolean => {
        const x = JSON.parse(JSON.stringify(m)) as Json; // the whole level, later waves still at the template: the bot plans for the waves to come, as in the real level
        (x["waves"] as Json[])[k]!["counts"] = scaleShaped(tpl, g, c);
        if (gap0 !== undefined) (x["waves"] as Json[])[k]!["gap"] = scaleGap(gap0, g);
        for (let sd = 1; sd <= seeds; sd++) if (!play(x, "full" as ModelStrategy, sd)) return false;
        return true;
      };
      const f0 = final;
      for (let i = 0; i < 12 && final > lo0 && !winsFull(final); i++) final = Math.max(lo0, final * 0.85);
      if (final < f0) notes.push(`real-history: ${f0.toFixed(2)} -> ${final.toFixed(2)}`);
    }
    const counts = scaleShaped(tpl, final, c);
    waves[k]!["counts"] = counts;
    prevHp = Math.max(prevHp, countsHp(counts, c));
    if (gap0 !== undefined) waves[k]!["gap"] = scaleGap(gap0, final);
    {
      const safe = o.counterSize === false ? final : Math.max(lo0, Math.min(final, margin * Math.min(...ss.map((s) => holds[s]!.hold))));
      probe["waves"][k]["counts"] = scaleShaped(tpl, safe, c);
      if (gap0 !== undefined) probe["waves"][k]["gap"] = scaleGap(gap0, safe);
    }
    if (!scored) notes.push(`not scored: ${ss.filter((s) => budget < fb[s]).map((s) => `${s.split("_")[0]} needs ${fb[s]}`).join(", ")} (budget ${budget})`);
    const tw: TuneWave = { k, holds, final, counts, budget, firstBuy: fb, scored, notes, ...(fullHold ? { full: fullHold } : {}), ...(waves[k]!["shape"] ? { shape: String(waves[k]!["shape"]) } : {}) };
    out.push(tw);
    o.onWave?.(tw);
  }
  const sc = out.filter((w) => w.scored);
  const rules = rulesFor(sc.length, o.rules);
  const verdict = choiceMatters(sc.map((w) => Object.fromEntries(Object.entries(w.holds).map(([s, h]) => [s, h.hold]))), rules);
  // rows carry the scored waves' own indices
  verdict.rows.forEach((r, i) => { r.k = sc[i]!.k; });
  return { id: String(m["id"] ?? ""), waves: out, verdict, rules, manifest: m };
}

/** Per-wave markdown table (every wave; unscored ones marked), then the verdict line. */
export function tuneTable(r: TuneResult): string {
  const ss = Object.keys(r.waves[0]?.holds ?? {});
  const fmt = (h: Hold): string => (h.censored === "lo" ? "<" : h.censored === "hi" ? ">=" : "") + h.hold.toFixed(2);
  const lines = [`| wave | shape | ${ss.map((s) => s.split("_")[0]).join(" | ")} | best | ratio | full | scored | final |`, `|---|---|${ss.map(() => "---").join("|")}|---|---|---|---|---|`];
  for (const w of r.waves) {
    const hs = ss.map((s) => w.holds[s]!.hold), top = Math.max(...hs), bot = Math.min(...hs);
    const tops = ss.filter((s) => w.holds[s]!.hold >= top - 1e-6);
    lines.push(`| ${w.k} | ${w.shape ?? "-"} | ${ss.map((s) => fmt(w.holds[s]!)).join(" | ")} | ${tops.length === 1 ? tops[0]!.split("_")[0] : "tie"} | ${bot > 0 ? (top / bot).toFixed(2) : "inf"} | ${w.full ? fmt(w.full) : "-"} | ${w.scored ? "yes" : "no"} | ${w.final.toFixed(2)} |`);
  }
  return `${lines.join("\n")}\n\n${r.verdict.verdict}`;
}
