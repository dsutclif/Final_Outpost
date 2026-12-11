// S7 drones step 3 (outpost-ops#522): the gate phase of a defend cell in the sim, to compare with the calculator's runWaveDecoys.
// Copy of the cell setup in rates-s7-drones.ts. No sim source change: reads the event stream and the state each tick.
// Logs every hit on the gate (shooter type, shot or contact, the commander stunned or not), every hit on the commander (type), his downs, every hostile death (by whom),
// and every 0.5 s: the gate's hp, the commander's hp / stun / distance to the gate, and the attackers by type and place (walking, at the gate, inside).
//   pnpm exec vite-node tools/rates-s7-gatephase.ts -- --level 10 --wave 1 --bot commander --size 0.82 --gap 0.1 --seeds 1,2,3 --traits 31 [--out file.json]
import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { commanderOnlyProfile, onlyProfile, playBot, strategyProfile } from "../packages/bots/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";
import { scaleShaped } from "../packages/generator/src/counterCheck.js";
import { TPS, attackGate, commanderIsDown, compile, outsideLines, sectionMid, type State } from "../packages/sim/src/index.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const level = Number(sv("level", "10")), wave = Number(sv("wave", "1")), bot = sv("bot", "commander"), size = Number(sv("size", "0.82"));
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
const W = (v: { x: number; y: number }, u: { x: number; y: number }): number => Math.hypot(v.x - u.x, v.y - u.y) / 1000;
const sh = (k: string): string => k.replace(/^hostile\./, "");
const out: Json = { level, wave, bot, size, gap, traits, counts, seeds, consts: { barrierDamage: cp.defense.barrierDamage, gateHitters: cp.defense.gateHitters, barrierHitS: cp.defense.barrierHitTicks / TPS, cmdHp: cp.player.hp, downS: cp.player.downTicks / TPS,
  hostiles: Object.fromEntries(Object.entries(cp.hostiles).filter(([k]) => counts[k]).map(([k, h]) => [sh(k), { hp: h.hp, speed: (h.speed * TPS) / 1000, damage: h.damage, shotRange: h.shotRange / 1000, shotDamage: h.shotDamage, shotS: h.shotTicks / TPS }])) }, runs: [] as Json[] };

for (const seed of seeds) {
  let active = false, ticks = 0, pendKind: string | null = null, gate0 = -1, gateBrokeS = -1, lastPos = new Map<number, { x: number; y: number; type: string }>();
  const gateHits: Json[] = [], cmdHits: Json[] = [], downs: number[] = [], deaths: Json[] = [], series: Json[] = [];
  let cmdShots = 0, cmdHitsOnHostiles = 0;
  const gateLine = (st: State) => { const h = st.hostiles[0]; if (!h) return null; return attackGate(st, h.side); };
  let gl: ReturnType<typeof gateLine> = null;
  const r = playBot(x, profile, seed, {
    content, maxTicks,
    onTick: (st: State, _b: unknown, evs: any[]) => {
      const s = +(ticks / TPS).toFixed(2), stunned = st.player.stun > 0 || commanderIsDown(st);
      for (const e of evs) {
        if (e.t === "wave_started" && e.idx === wave + 1) active = true;
        if (!active) continue;
        if (e.t === "barrier_broken" && gateBrokeS < 0) gateBrokeS = s;
        if (e.t === "downed") downs.push(s);
        if (e.t === "shot" && e.by === undefined) cmdShots++;
        if (e.t === "hit" && e.by === "player" && e.target === "hostile") cmdHitsOnHostiles++;
        if (e.t === "died" && String(e.kind).startsWith("hostile.")) deaths.push({ s, type: sh(e.kind), by: e.by ?? "?", dGate: gl ? +W(e.at, sectionMid(gl.line.sections[gl.idx]!)).toFixed(0) : -1, inside: !outsideLines(st, e.at) });
        if (e.t === "shot" && e.by === "hostile") { pendKind = String(e.kind); continue; }
        if (e.t === "hit" && e.by === "hostile") {
          let kind = pendKind, how = "shot";
          if (!kind) { // a contact hit: the hostile standing at e.at (positions before or after this tick's move)
            how = "contact";
            const hh = st.hostiles.find((h) => h.pos.x === e.at.x && h.pos.y === e.at.y);
            kind = hh ? hh.type : [...lastPos.values()].find((p) => p.x === e.at.x && p.y === e.at.y)?.type ?? "?";
          }
          if (e.target === "barrier") gateHits.push({ s, type: sh(kind!), how, stunned });
          if (e.target === "player") cmdHits.push({ s, type: sh(kind!), how });
          pendKind = null;
          continue;
        }
        pendKind = null;
      }
      if (!active) return;
      ticks++;
      if (!gl) gl = gateLine(st);
      lastPos = new Map(st.hostiles.map((h) => [h.id, { x: h.pos.x, y: h.pos.y, type: h.type }]));
      if (gl && gate0 < 0) gate0 = gl.line.sections[gl.idx]!.hp;
      if (ticks % (TPS / 2) === 0) {
        const by: Json = {};
        for (const h of st.hostiles) { const t = sh(h.type), b = (by[t] ??= { walk: 0, gate: 0, inside: 0 }); if (!outsideLines(st, h.pos)) b.inside++; else if (h.target === "barrier") b.gate++; else b.walk++; }
        series.push({ s, gateHp: gl ? gl.line.sections[gl.idx]!.hp : null, cmdHp: st.player.hp, stunned, cmdGate: gl ? +W(st.player.pos, sectionMid(gl.line.sections[gl.idx]!)).toFixed(0) : -1, cmdCore: +W(st.player.pos, st.core.pos).toFixed(0), by, base: st.meters.baseHealth });
      }
    },
  });
  out.runs.push({ seed, won: r.won, gate0, gateBrokeS, downs, cmdShots, cmdHitsOnHostiles, gateHits, cmdHits, deaths, series });
  // summary line
  const gBy: Record<string, number> = {}; for (const g of gateHits) { const k = `${g.type}/${g.how}/${g.stunned ? "stun" : "up"}`; gBy[k] = (gBy[k] ?? 0) + 1; }
  const cBy: Record<string, number> = {}; for (const c of cmdHits) cBy[`${c.type}/${c.how}`] = (cBy[`${c.type}/${c.how}`] ?? 0) + 1;
  console.log(JSON.stringify({ seed, won: r.won, gate0, gateBrokeS, downs, cmdShots, cmdHitsOnHostiles, gateHitsBy: gBy, cmdHitsBy: cBy, deaths: deaths.map((d) => `${d.s}:${d.type}:${d.by}`).join(" ") }));
}
console.log(JSON.stringify(out.consts));
if (outFile) writeFileSync(outFile, JSON.stringify(out));
