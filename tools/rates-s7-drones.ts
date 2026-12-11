// S7 fix B, drones timing (outpost-ops#522): why 12-14% of the inside-the-wall raider fire on Level 10 finds no drone (sim measured, fourth session).
// Copy of the cell setup in rates-s7-fix-shots.ts. No sim source change: reads the event stream and the state each tick.
// At each hostile shot that lands, by an attacker inside the wall: the drones' state (ring / returning / chasing / attacking), the chasers' prey (outside / inside),
// the shooter's distance to the nearest drone and that drone's state, and the nearest ring point. Plus a time series of the drone states every 0.5 s.
//   pnpm exec vite-node tools/rates-s7-drones.ts -- --level 10 --wave 1 --bot drones_first --size 1.9 --gap 0.1 --seeds 1,2,3 --traits 31 [--out file.json]
import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { commanderOnlyProfile, onlyProfile, playBot, strategyProfile } from "../packages/bots/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";
import { scaleShaped } from "../packages/generator/src/counterCheck.js";
import { TPS, attackGate, commanderIsDown, compile, outsideLines, sectionMid, type State } from "../packages/sim/src/index.js";
import { engages } from "../packages/sim/src/systems/combat.js";
import { ringPoint } from "../packages/sim/src/systems/common.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const level = Number(sv("level", "10")), wave = Number(sv("wave", "1")), bot = sv("bot", "drones_first"), size = Number(sv("size", "1.9"));
const seeds = sv("seeds", "1,2,3").split(",").map(Number), traits = Number(sv("traits", "31")), gapArg = sv("gap", "0.1"), outFile = sv("out", "");
(content as any).defaults["combat.traits"] = traits;

const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${String(level).padStart(3, "0")}.json`, "utf8"))) as Json;
m0["params"] = { ...(m0["params"] ?? {}), "defense.maxLive": 1 };
defendLevelRules(m0);
const w0 = (m0["waves"] as Json[])[wave]!;
const x = cutToWave(m0, wave);
delete x["modes"];
(x["waves"] as Json[])[wave]!["counts"] = scaleShaped({ ...(w0["counts"] as Record<string, number>) }, size, content as any);
if (gapArg) (x["waves"] as Json[])[wave]!["gap"] = Number(gapArg);
const counts = (x["waves"] as Json[])[wave]!["counts"] as Record<string, number>;
const n = Object.values(counts).reduce((a, b) => a + b, 0), gap = Number((x["waves"] as Json[])[wave]!["gap"] ?? 0);
const lastT = Math.max(...(x["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
const maxTicks = Math.round((lastT + n * gap + 900) * TPS);
const swarm = String(w0["shape"] ?? "") === "swarm";
const profile = bot === "commander" ? commanderOnlyProfile() : bot === "drones_first" && swarm ? strategyProfile("drones_first") : onlyProfile(bot.replace("_first", "") as any);

const cp = compile(x as any);
const D = cp.defense, postOff = D.postOffset, arrive = cp.residents.arrive;
const W = (v: { x: number; y: number }, u: { x: number; y: number }): number => Math.hypot(v.x - u.x, v.y - u.y) / 1000;
const RAIDER = "hostile.raider_humanoid";

type DState = "ring" | "returning" | "chasing" | "attacking";
/** Each drone's state this tick, by the rules in defense.ts:399-425: attacking if prey it can hurt is within attackRange, else chasing if any prey it can hurt is alive, else on its ring point or flying back to it. */
function droneStates(st: State): { id: number; pos: { x: number; y: number }; s: DState; dRing: number }[] {
  const res: { id: number; pos: { x: number; y: number }; s: DState; dRing: number }[] = [];
  for (const t of st.troops ?? []) {
    const home = st.structures.find((s) => s.id === t.home);
    const T = home ? cp.structures[home.type]?.troops : undefined;
    if (!home || !T) continue;
    const rp = ringPoint(home.pos, t.id, postOff * 2, (postOff * 3) / 2);
    const prey = st.hostiles.filter((h) => engages(cp, h, T.damage, "troop"));
    const near = prey.some((h) => (h.pos.x - t.pos.x) ** 2 + (h.pos.y - t.pos.y) ** 2 < T.attackRange ** 2);
    const dRing = W(t.pos, rp);
    res.push({ id: t.id, pos: t.pos, s: near ? "attacking" : prey.length ? "chasing" : dRing * 1000 <= arrive + 1000 ? "ring" : "returning", dRing });
  }
  return res;
}
const tally = (ds: { s: DState }[]): Record<DState, number> => { const c = { ring: 0, returning: 0, chasing: 0, attacking: 0 }; for (const d of ds) c[d.s]++; return c; };

interface ShotLog { seed: number; s: number; target: string; drones: Record<DState, number> & { alive: number }; preyOut: number; preyIn: number; raidersIn: number; cmdStunned: boolean; dCore: number; dBarracks: number; nearestDrone: number | null; nearestState: DState | null; nearestDRing: number | null; nearestRingPt: number; occupiedRingPts: number; nearestOccupiedRingPt: number | null; /** probe extras (ring points, reach, distances) */ [k: string]: unknown }
const insideShots: ShotLog[] = [];
const series: Json[] = [];
const summary: Json[] = [];
const bins: Record<string, Record<string, number>> = {}; // inside raider shots by target, per seed and 4 s bin
let gateDir: [number, number] | null = null;
let barracksPos = null as { x: number; y: number } | null, corePos = null as { x: number; y: number } | null; // set inside the tick callback: `as` keeps TS from narrowing to null

for (const seed of seeds) {
  let spawned = 0, droneDied = 0;
  let active = false, ticks = 0, pendKind: string | null = null, pendFrom: any = null, gateBrokeS = -1, firstPreyGoneS = -1;
  const cnt = { insideRaiderShots: 0, toDrone: 0, toCmd: 0, toBase: 0, toOther: 0 };
  const r = playBot(x, profile, seed, {
    content, maxTicks,
    onTick: (st: State, _b: unknown, evs: any[]) => {
      for (const e of evs) {
        if (e.t === "wave_started" && e.idx === wave + 1) active = true;
        if (!active) continue;
        if (e.t === "barrier_broken" && gateBrokeS < 0) gateBrokeS = ticks / TPS;
        if (e.t === "troop_spawned") spawned++;
        if (e.t === "died" && e.kind === "unit.troop") droneDied++;
        if (e.t === "shot" && e.by === "hostile") { pendKind = String(e.kind); pendFrom = e.from; continue; }
        if (e.t === "hit" && e.by === "hostile" && pendKind) {
          const inside = !outsideLines(st, pendFrom);
          if (inside && pendKind === RAIDER) {
            cnt.insideRaiderShots++;
            const tgt = e.target === "troop" ? "drone" : e.target === "player" ? "commander" : e.target === "base" ? "base" : String(e.target);
            if (tgt === "drone") cnt.toDrone++; else if (tgt === "commander") cnt.toCmd++; else if (tgt === "base") cnt.toBase++; else cnt.toOther++;
            const bk = `${seed}:${Math.floor(ticks / TPS / 4) * 4}`, bn = (bins[bk] ??= { drone: 0, commander: 0, base: 0, inReachPts: 0 }); bn[tgt] = (bn[tgt] ?? 0) + 1;
            if (tgt === "drone") { const k = `p${((e.id % 12) + 12) % 12}`; bn[k] = (bn[k] ?? 0) + 1; }
            if (tgt === "commander" || tgt === "base") {
              const ds = droneStates(st), bar = st.structures.find((s) => cp.structures[s.type]?.troops);
              let nd: (typeof ds)[number] | null = null, bd = Infinity;
              for (const d of ds) { const dd = W(d.pos, pendFrom); if (dd < bd) { bd = dd; nd = d; } }
              const occ = new Set(ds.map((d) => ((d.id % 12) + 12) % 12));
              const pts = bar ? Array.from({ length: 12 }, (_, k) => ({ k, d: W(ringPoint(bar.pos, k, postOff * 2, (postOff * 3) / 2), pendFrom) })) : [];
              const prey = st.hostiles.filter((h) => h.type !== RAIDER && cp.hostiles[h.type]!.hp > 0);
              insideShots.push({ seed, s: +(ticks / TPS).toFixed(1), target: tgt, drones: { ...tally(ds), alive: ds.length }, preyOut: prey.filter((h) => outsideLines(st, h.pos)).length, preyIn: prey.filter((h) => !outsideLines(st, h.pos)).length,
                raidersIn: st.hostiles.filter((h) => h.type === RAIDER && !outsideLines(st, h.pos)).length, cmdStunned: st.player.stun > 0 || commanderIsDown(st),
                dCore: +W(pendFrom, st.core.pos).toFixed(0), dBarracks: bar ? +W(pendFrom, bar.pos).toFixed(0) : -1, nearestDrone: nd ? +bd.toFixed(0) : null, nearestState: nd?.s ?? null, nearestDRing: nd ? +nd.dRing.toFixed(0) : null,
                nearestRingPt: pts.length ? +Math.min(...pts.map((p) => p.d)).toFixed(0) : -1, occupiedRingPts: occ.size, emptyPts: pts.filter((p) => !occ.has(p.k)).map((p) => p.k), inReachPts: pts.filter((p) => p.d <= 100).map((p) => p.k), dCmd: +W(pendFrom, st.player.pos).toFixed(0), nearestOccupiedRingPt: pts.length ? +Math.min(...pts.filter((p) => occ.has(p.k)).map((p) => p.d)).toFixed(0) : null });
            }
          }
          pendKind = null;
          continue;
        }
        pendKind = null;
      }
      if (!active) return;
      ticks++;
      if (!gateDir && st.hostiles.length > 0) { const g = attackGate(st, st.hostiles[0]!.side); if (g) { const m = sectionMid(g.line.sections[g.idx]!), dx = (m.x - st.core.pos.x) / 1000, dy = (m.y - st.core.pos.y) / 1000, L = Math.hypot(dx, dy); gateDir = [dx / L, dy / L]; } }
      if (!barracksPos) { const bar = st.structures.find((s) => cp.structures[s.type]?.troops); if (bar) barracksPos = bar.pos; corePos = st.core.pos; }
      const prey = st.hostiles.filter((h) => h.type !== RAIDER && cp.hostiles[h.type]!.hp > 0);
      if (firstPreyGoneS < 0 && ticks > TPS && prey.length === 0) firstPreyGoneS = ticks / TPS;
      if (ticks % (TPS / 2) === 0 && st.hostiles.length > 0) {
        const ds = droneStates(st);
        series.push({ seed, s: ticks / TPS, ...tally(ds), alive: ds.length, preyOut: prey.filter((h) => outsideLines(st, h.pos)).length, preyIn: prey.filter((h) => !outsideLines(st, h.pos)).length,
          pts: Array.from({ length: 12 }, (_, k) => ds.filter((d) => ((d.id % 12) + 12) % 12 === k).length), spawned, droneDied, dCmdCore: +W(st.player.pos, st.core.pos).toFixed(0),
          crowd: gateDir ? st.hostiles.filter((h) => h.type === RAIDER && !outsideLines(st, h.pos) && h.target === "base").map((h) => { const vx = (h.pos.x - st.core.pos.x) / 1000, vy = (h.pos.y - st.core.pos.y) / 1000; return [Math.round((Math.atan2(vx * gateDir![1] - vy * gateDir![0], vx * gateDir![0] + vy * gateDir![1]) * 180) / Math.PI), Math.round(Math.hypot(vx, vy))]; }) : [],
          raidersOut: st.hostiles.filter((h) => h.type === RAIDER && outsideLines(st, h.pos)).length, raidersIn: st.hostiles.filter((h) => h.type === RAIDER && !outsideLines(st, h.pos)).length, cmdStunned: st.player.stun > 0 });
      }
    },
  });
  summary.push({ seed, won: r.won, gateBrokeS: +gateBrokeS.toFixed(1), preyGoneS: +firstPreyGoneS.toFixed(1), ...cnt });
}

const out = { level, wave, bot, size, gap, traits, counts, seeds, geo: { core: corePos && barracksPos ? +W(corePos, barracksPos).toFixed(1) : null, barracksToCoreVec: corePos && barracksPos ? [(corePos.x - barracksPos.x) / 1000, (corePos.y - barracksPos.y) / 1000] : null, ring: [2 * postOff / 1000, 1.5 * postOff / 1000], baseRange: D.baseRange / 1000 }, summary, bins, insideShots, series };
if (outFile) writeFileSync(outFile, JSON.stringify(out));
console.log(JSON.stringify({ size, geo: out.geo, summary }));
