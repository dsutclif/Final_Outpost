// S7 fix (outpost-ops#522), copy of rates-s4-shots.ts plus the commander bot and his downs / down time / engaged time (for fix B). S4 probe (scrum option 2): who do the attackers actually shoot? Counts every hostile shot by attacker type and by target kind during one wave,
// plus attacker-seconds alive and the time each type spent with a guard / drone / the commander as the person pickPerson would pick (defense.ts:484).
// No sim source change: reads the event stream (a hostile `shot` event is followed at once by its `hit` event, which names the target kind) and the state.
//   pnpm exec vite-node tools/rates-s4-shots.ts -- --level 10 --wave 1 --bot guards_first --size 3.36 [--gap 0.1] [--pin boss_armoured] [--seeds 1,2,3] [--traits 15]
// Same cell as tools/exp-guards.ts (claude/exp-guards): level repinned, one wave at a time, cut to wave k, wave k scaled with the warlords pinned, gap in seconds.
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { PROFILES, commanderOnlyProfile, onlyProfile, playBot, strategyProfile, withoutProfile, type BotProfile } from "../packages/bots/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";
import { scaleShaped } from "../packages/generator/src/counterCheck.js";
import { TPS, attackGate, commanderIsDown, compile, guardPost, outsideLines, sectionMid, type State } from "../packages/sim/src/index.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const level = Number(sv("level", "10")), wave = Number(sv("wave", "1")), bot = sv("bot", "guards_first"), size = Number(sv("size", "1"));
const seeds = sv("seeds", "1").split(",").map(Number), traits = Number(sv("traits", "15")), pinTypes = sv("pin", "").split(",").filter(Boolean);
const gapArg = sv("gap", "");
(content as any).defaults["combat.traits"] = traits; // the exp-guards Level 10 file carried traits 15 (bit 16 off); set in this process only

function profileFor(b: string, swarm: boolean): BotProfile {
  if (b === "commander") return commanderOnlyProfile();
  if (b === "weak" || b === "average" || b === "human") return PROFILES[b]!;
  if (b.startsWith("without_")) return withoutProfile(b.slice(8) as any);
  if (b === "drones_first" && swarm) return strategyProfile("drones_first");
  return onlyProfile(b.replace("_first", "") as any);
}
const file = `levels/packs/s1/s1-L${String(level).padStart(3, "0")}.json`;
const m0 = repin(JSON.parse(readFileSync(file, "utf8"))) as Json;
m0["params"] = { ...(m0["params"] ?? {}), "defense.maxLive": 1 };
defendLevelRules(m0);
const w0 = (m0["waves"] as Json[])[wave]!;
const base = { ...(w0["counts"] as Record<string, number>) };
const x = cutToWave(m0, wave);
delete x["modes"];
const pinN = pinTypes.length ? Math.max(...pinTypes.map((t) => base[`hostile.${t}`] ?? 0)) : undefined;
(x["waves"] as Json[])[wave]!["counts"] = scaleShaped(base, size, content as any, pinN);
if (gapArg) (x["waves"] as Json[])[wave]!["gap"] = Number(gapArg);
const counts = (x["waves"] as Json[])[wave]!["counts"] as Record<string, number>;
const n = Object.values(counts).reduce((a, b) => a + b, 0), gap = Number((x["waves"] as Json[])[wave]!["gap"] ?? 0);
const lastT = Math.max(...(x["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
const maxTicks = Math.round((lastT + n * gap + 900) * TPS);
const shape = String(w0["shape"] ?? "?");

// shot range per type in FP units and the guard roles, read once from the compiled content
const cp0 = compile(x as any);
const reachOf = (t: string): number => cp0.hostiles[t]!.shotRange;
const guardRole = (r: string): boolean => cp0.roles[r]?.behavior === "guard" && cp0.roles[r]!.hp > 0;
const shotTicksOf = (t: string): number => cp0.hostiles[t]!.shotTicks;

const KINDS = ["guard", "drone", "commander", "base", "gate", "none"] as const;
type Kind = (typeof KINDS)[number];
const kindOfHit = (t: string): Kind => (t === "resident" ? "guard" : t === "troop" ? "drone" : t === "player" ? "commander" : t === "base" ? "base" : t === "barrier" ? "gate" : "none");
interface Acc { aliveTicks: number; shots: Record<Kind, number>; nearest: Record<Kind, number>; inReachAny: number; lungeHits: Record<Kind, number>; interval: number }
const zero = (): Record<Kind, number> => ({ guard: 0, drone: 0, commander: 0, base: 0, gate: 0, none: 0 });

interface Row { seed: number; won: boolean; peakLive: number; guardsAtWave: number; guardsLost: number; dronesAtWave: number; types: Record<string, Acc>; totalShots: Record<Kind, number>; guardDmg: number; downs: number; heals: number; okGuardTicks: number; downedGuardTicks: number; shotsOnDowned: number }
const rows: Row[] = [];
// fix B reach (fourth session): every hostile shot that lands, by the shooter's zone (outside the wall = gate zone, inside = base zone) and target kind;
// drone hits also by the drone's distance from its barracks (idle ring: ringPoint(home, id, 2 postOffset, 1.5 postOffset), defense.ts:423);
// distances in world units (positions are fixed-point thousandths). Geometry of the level read once at the wave start (seed 1).
const W = (v: { x: number; y: number }, u: { x: number; y: number }): number => Math.hypot(v.x - u.x, v.y - u.y) / 1000;
const zoneShots: Record<string, Record<Kind, number>> = { gate: zero(), base: zero() };
const droneHits: Record<string, { ring: number; out: number; dBarracks: number[]; dShooter: number[]; dCore: number[] }> = { gate: { ring: 0, out: 0, dBarracks: [], dShooter: [], dCore: [] }, base: { ring: 0, out: 0, dBarracks: [], dShooter: [], dCore: [] } };
const guardHits: Record<string, { dShooter: number[]; dCore: number[] }> = { gate: { dShooter: [], dCore: [] }, base: { dShooter: [], dCore: [] } };
const baseHitsDCore: number[] = [], baseHitLog: Json[] = [], brokeLog: Json[] = [], cmdBaseLog: { drones: number; dCmd: number }[] = [], peakDrones: number[] = [];
let geo: Json | null = null;
const q = (a: number[]): string => { if (!a.length) return "-"; const s = [...a].sort((x, y) => x - y), p = (f: number) => s[Math.min(s.length - 1, Math.floor(f * s.length))]!.toFixed(0); return `${p(0)}/${p(0.5)}/${p(0.99)} n${a.length}`; };
for (const seed of seeds) {
  const acc: Record<string, Acc> = {};
  let pkD = 0, active = false, guardsAtWave = -1, dronesAtWave = 0, guardsLost = 0, peak = 0, guardDmg = 0, downs = 0, heals = 0, okGuardTicks = 0, downedGuardTicks = 0, shotsOnDowned = 0, cDowns = 0, cDownTicks = 0, cEngTicks = 0, activeTicks = 0, firstEng = -1, cKills = 0, dShotsChase = 0, dShotsIdle = 0, chaseTicks = 0;
  const profile = profileFor(bot, shape === "swarm");
  const r = playBot(x, profile, seed, {
    content, maxTicks,
    onTick: (st: State, _b: unknown, evs: any[]) => {
      let pend: string | null = null, lunge = false, pFrom: any = null, pTo: any = null;
      if (active && !geo && st.hostiles.length > 0) {
        const side = st.hostiles[0]!.side, g = attackGate(st, side), core = st.core.pos, gm = g ? sectionMid(g.line.sections[g.idx]!) : null;
        const bar = st.structures.filter((s) => cp0.structures[s.type]?.troops);
        geo = { side, postOffset: cp0.defense.postOffset / 1000, baseRange: cp0.defense.baseRange / 1000, barrierStop: cp0.defense.barrierStop / 1000,
          shotRange: Object.fromEntries(Object.entries(cp0.hostiles).filter(([, h]) => h.shotRange > 0).map(([k, h]) => [k.replace("hostile.", ""), h.shotRange / 1000])),
          gateCore: gm ? +W(gm, core).toFixed(1) : null,
          barracks: bar.map((s) => ({ type: s.type, core: +W(s.pos, core).toFixed(1), gate: gm ? +W(s.pos, gm).toFixed(1) : null })),
          rallyPosts: gm ? [0, 1, 2, 3, 4].map((k) => { const p = guardPost(st, cp0, k, side); return { core: +W(p, core).toFixed(1), gate: +W(p, gm).toFixed(1) }; }) : [],
          guards: st.residents.filter((r) => guardRole(r.role)).map((r) => ({ core: +W(r.pos, core).toFixed(1), gate: gm ? +W(r.pos, gm).toFixed(1) : null })) };
      }
      for (const e of evs) {
        if (e.t === "wave_started" && e.idx === wave + 1) {
          active = true;
          guardsAtWave = st.residents.filter((q) => /defender|guard/.test(q.role)).length; dronesAtWave = st.troops?.length ?? 0;
        }
        if (!active) continue;
        if (e.t === "shot" && e.by === "hostile") { pFrom = e.from; pTo = e.to; }
        if (e.t === "hit" && e.by === "hostile" && pend && pFrom) {
          const k = kindOfHit(e.target), z = outsideLines(st, pFrom) ? "gate" : "base", core = st.core.pos;
          zoneShots[z]![k]++;
          if (k === "drone") {
            const bar = st.structures.filter((s) => cp0.structures[s.type]?.troops), db = Math.min(...bar.map((s) => W(pTo, s.pos)));
            const dh = droneHits[z]!; if (db <= 2 * cp0.defense.postOffset / 1000 + 5) dh.ring++; else dh.out++;
            dh.dBarracks.push(db); dh.dShooter.push(W(pFrom, pTo)); dh.dCore.push(W(pFrom, core));
          }
          if (k === "guard") { guardHits[z]!.dShooter.push(W(pFrom, pTo)); guardHits[z]!.dCore.push(W(pFrom, core)); }
          if (k === "base") { baseHitsDCore.push(W(pFrom, core)); baseHitLog.push({ seed, s: +(activeTicks / TPS).toFixed(1), drones: st.troops?.length ?? 0, cmdDown: st.player.stun > 0 || commanderIsDown(st), dCmd: +W(pFrom, st.player.pos).toFixed(0) }); }
          if (k === "commander" && z === "base") cmdBaseLog.push({ drones: st.troops?.length ?? 0, dCmd: +W(pFrom, st.player.pos).toFixed(0) });
        }
        if (e.t === "barrier_broken") brokeLog.push({ seed, s: +(activeTicks / TPS).toFixed(1), drones: st.troops?.length ?? 0, hostiles: st.hostiles.length });
        if (e.t === "guard_died") guardsLost++;
        if (e.t === "guard_down") downs++;
        if (e.t === "downed") cDowns++;
        if (e.t === "died" && e.by === "player") cKills++;
        if (e.t === "healed") heals++;
        if (e.t === "shot" && e.by === "hostile") { pend = String(e.kind); lunge = false; continue; }
        if (e.t === "lunge" && !e.windup) { pend = null; lunge = true; continue; }
        if (e.t === "hit" && e.by === "hostile") {
          const k = kindOfHit(e.target);
          if (pend) { const a = (acc[pend] ??= { aliveTicks: 0, shots: zero(), nearest: zero(), inReachAny: 0, lungeHits: zero(), interval: 0 }); a.shots[k]++; if (k === "drone") { if (st.hostiles.some((h) => cp0.hostiles[h.type]!.hp > 0 && h.type !== "hostile.raider_humanoid" && h.type !== "hostile.boss_armoured")) dShotsChase++; else dShotsIdle++; } if (k === "guard") { guardDmg += 1; const gr = st.residents.find((q) => q.id === e.id); if (gr && gr.status !== "ok") shotsOnDowned++; } pend = null; }
          else if (lunge) { const a = (acc["lunge"] ??= { aliveTicks: 0, shots: zero(), nearest: zero(), inReachAny: 0, lungeHits: zero(), interval: 0 }); a.lungeHits[k]++; lunge = false; }
          continue;
        }
        pend = null;
      }
      if (!active) return;
      peak = Math.max(peak, st.hostiles.length); pkD = Math.max(pkD, st.troops?.length ?? 0); activeTicks++; if (st.hostiles.some((h) => h.type !== "hostile.raider_humanoid" && h.type !== "hostile.boss_armoured")) chaseTicks++; if (st.player.stun > 0 || commanderIsDown(st)) cDownTicks++;
      { const R = cp0.player.rangedRange; if (st.hostiles.some((h) => { const dx = st.player.pos.x - h.pos.x, dy = st.player.pos.y - h.pos.y; return dx * dx + dy * dy <= R * R; })) { cEngTicks++; if (firstEng < 0) firstEng = activeTicks; } }
      for (const q of st.residents) if (guardRole(q.role)) { if (q.status === "ok") okGuardTicks++; else downedGuardTicks++; }
      // per attacker this tick: who pickPerson would pick (nearest guard or drone within reach, else the commander, else nobody)
      for (const h of st.hostiles) {
        const sr = reachOf(h.type), a = (acc[h.type] ??= { aliveTicks: 0, shots: zero(), nearest: zero(), inReachAny: 0, lungeHits: zero(), interval: 0 });
        a.aliveTicks++;
        const R2 = Math.max(sr, h.standoff ?? 0) ** 2;
        let bd = R2, kind: Kind = "none";
        for (const g of st.residents) {
          if ((g.status !== "ok" && g.status !== "injured") || !guardRole(g.role)) continue;
          const dx = g.pos.x - h.pos.x, dy = g.pos.y - h.pos.y, d = dx * dx + dy * dy;
          if (d < bd) { bd = d; kind = "guard"; }
        }
        for (const t of st.troops ?? []) { const dx = t.pos.x - h.pos.x, dy = t.pos.y - h.pos.y, d = dx * dx + dy * dy; if (d < bd) { bd = d; kind = "drone"; } }
        if (kind === "none" && st.player.stun === 0 && !commanderIsDown(st)) { const dx = st.player.pos.x - h.pos.x, dy = st.player.pos.y - h.pos.y; if (dx * dx + dy * dy < R2) kind = "commander"; }
        a.nearest[kind]++;
      }
    },
  });
  void r; peakDrones.push(pkD);
  rows.push({ seed, won: r.won, peakLive: peak, guardsAtWave, guardsLost, dronesAtWave, types: acc, totalShots: zero(), guardDmg, downs, heals, okGuardTicks, downedGuardTicks, shotsOnDowned, cDowns, cDownS: +(cDownTicks / TPS).toFixed(1), cEngS: +(cEngTicks / TPS).toFixed(1), activeS: +(activeTicks / TPS).toFixed(1), firstEngS: +(firstEng / TPS).toFixed(1), cKills, dShotsChase, dShotsIdle, chaseTicks } as any);
}


const out: Json = { level, wave, shape, bot, size, gap, n, counts, traits, seeds, guardsAtWave: rows.map((r) => r.guardsAtWave), guardsLost: rows.map((r) => r.guardsLost), guardDowns: rows.map((r) => r.downs), heals: rows.map((r) => r.heals), okGuardSeconds: rows.map((r) => +(r.okGuardTicks / TPS).toFixed(1)), downedGuardSeconds: rows.map((r) => +(r.downedGuardTicks / TPS).toFixed(1)), shotsOnDownedGuards: rows.map((r) => r.shotsOnDowned), won: rows.map((r) => r.won), peakLive: rows.map((r) => r.peakLive), cmdr: rows.map((r: any) => ({ downs: r.cDowns, downS: r.cDownS, engS: r.cEngS, activeS: r.activeS, firstEngS: r.firstEngS, kills: r.cKills, dShotsChase: r.dShotsChase, dShotsIdle: r.dShotsIdle, chaseS: +(r.chaseTicks / TPS).toFixed(1) })), types: {} };
out.reach = { geo, zoneShots, droneHits: Object.fromEntries(Object.entries(droneHits).map(([z, h]) => [z, { ring: h.ring, out: h.out, dBarracks: q(h.dBarracks), dShooter: q(h.dShooter), shooterCore: q(h.dCore) }])),
  guardHits: Object.fromEntries(Object.entries(guardHits).map(([z, h]) => [z, { dShooter: q(h.dShooter), shooterCore: q(h.dCore) }])), baseHitsShooterCore: q(baseHitsDCore),
  gateBroke: brokeLog, baseHits: baseHitLog.slice(0, 12), baseHitsN: baseHitLog.length, cmdHitsInside: { n: cmdBaseLog.length, dronesAlive: q(cmdBaseLog.map((c) => c.drones)), shooterToCmd: q(cmdBaseLog.map((c) => c.dCmd)) }, peakDrones };
if (args.includes("--reach")) { console.log(JSON.stringify({ bot, size, traits, won: out.won, ...out.reach })); process.exit(0); }
const types = new Set<string>(); for (const r of rows) for (const k of Object.keys(r.types)) types.add(k);
for (const t of types) {
  if (t === "lunge") continue;
  const sum = { alive: 0, shots: zero(), nearest: zero() };
  for (const r of rows) { const a = r.types[t]; if (!a) continue; sum.alive += a.aliveTicks; for (const k of KINDS) { sum.shots[k] += a.shots[k]; sum.nearest[k] += a.nearest[k]; } }
  const total = KINDS.reduce((s, k) => s + sum.shots[k], 0), sT = shotTicksOf(t);
  const aliveS = sum.alive / TPS;
  const fullRate = aliveS * TPS / (sT || 1); // shots an attacker would fire alive-time / interval if it always had a target
  out.types[t] = { aliveSeconds: +aliveS.toFixed(1), shots: sum.shots, shotsTotal: total,
    guardShareOfShots: total ? +(sum.shots.guard / total).toFixed(3) : null,
    guardShotsPerFullRate: fullRate ? +(sum.shots.guard / fullRate).toFixed(4) : null,
    timeNearestGuardShare: sum.alive ? +(sum.nearest.guard / sum.alive).toFixed(4) : null, timeNearestDroneShare: sum.alive ? +(sum.nearest.drone / sum.alive).toFixed(4) : null,
    timeNearestCommanderShare: sum.alive ? +(sum.nearest.commander / sum.alive).toFixed(4) : null, timeNobodyInReachShare: sum.alive ? +(sum.nearest.none / sum.alive).toFixed(4) : null };
}
console.log(JSON.stringify(out));
