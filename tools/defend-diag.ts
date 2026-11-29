import { readFileSync } from "node:fs";
import { repin } from "../packages/rater/src/index.js";
import { playBot, strategyProfile, type Strategy } from "../packages/bots/src/index.js";
import { content } from "../packages/content/src/index.js";
import { applyOverrides } from "./defend-overrides.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave, scaleGap, scaleWave } from "../packages/generator/src/defendProbe.js";

// Defend counters rethink (B3b, outpost-ops#273): one run per strategy on wave k at multiplier m (the probe's setup:
// waves 0..k-1 at x1, maxLive 1, wave k scaled with its gap / m). Prints what each strategy bought and spent per class,
// hits and kills by source per attacker type, base damage taken, and the result.
//   pnpm exec vite-node tools/defend-diag.ts -- manifest.json --wave 3 --m 2.53 [--seed 1] [--strats turrets_first,guards_first]
const args = process.argv.slice(2).filter((a) => a !== "--");
const val = (n: string, d: number): number => { const i = args.indexOf(`--${n}`); return i >= 0 ? Number(args[i + 1]) : d; };
const sv = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a) => a.endsWith(".json"))!;
const k = val("wave", 0), mult = val("m", 1), seed = val("seed", 1);
const strats = (sv("strats") ?? "turrets_first,guards_first,drones_first").split(",") as Strategy[];
const base = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(file, "utf8")))));
console.log(applyOverrides(args, base, content as any).join(", "));
base.params = { ...(base.params ?? {}), "defense.maxLive": 1 };
const x = cutToWave(base, k);
const w = x.waves[k];
w.counts = scaleWave(w.counts, mult);
if (w.gap !== undefined) w.gap = scaleGap(Number(w.gap), mult);
const ents: Record<string, any> = Object.fromEntries(x.entities.map((e: any) => [e.id, e]));
const cls = (id: string): string => { const e = ents[id]; if (!e) return "other"; if (e.type === "pad.hire") return e.role?.role === "role.defender" ? "guards" : e.role?.role ?? "hire"; const b: string = e.build ?? ""; return b.startsWith("struct.ranged_defense") ? "towers" : b.startsWith("struct.barracks") ? "drones" : b || e.type; };
const last = Math.max(...x.waves.map((v: any) => Number(v.t ?? 0)));
console.log(`wave ${k} x${mult} counts ${JSON.stringify(w.counts)} gap ${w.gap}`);
for (const s of strats) {
  const spend: Record<string, number> = {}, bought: string[] = [];
  const kind = new Map<number, string>();
  const hits: Record<string, Record<string, number>> = {}, kills: Record<string, Record<string, number>> = {};
  const leaks: Record<string, Record<string, number>> = {};
  let baseHits = 0, waveAt = -1, guardsDown = 0;
  const bump = (o: Record<string, Record<string, number>>, a: string, b: string) => { (o[a] ??= {})[b] = (o[a]![b] ?? 0) + 1; };
  const r = playBot(x, strategyProfile(s), seed, {
    maxTicks: Math.round((last + 900) * TPS),
    onTick: (st, _b, ev) => {
      for (const h of st.hostiles) kind.set(h.id, h.type);
      for (const e of ev as any[]) {
        if (e.t === "built" || e.t === "hired") {
          const c = Number(ents[e.pad]?.cost?.["res.salvage"] ?? 0);
          spend[cls(e.pad)] = (spend[cls(e.pad)] ?? 0) + c;
          if (waveAt >= 0) spend["(during wave k)"] = (spend["(during wave k)"] ?? 0) + c;
          if (c > 0) bought.push(`${(st.tick / TPS).toFixed(0)}:${String(e.pad).replace("tower_", "T")}`);
        }
        if (e.t === "wave_started" && waveAt < 0 && (e.idx ?? e.i ?? -1) === k) waveAt = st.tick / TPS;
        if (waveAt < 0) continue; // hits, kills and leaks on wave k only
        if (e.t === "hit" && e.target === "hostile") bump(hits, e.by, kind.get(e.id) ?? "?");
        if (e.t === "hit" && e.target === "base") {
          baseHits++;
          let best = "?", bd = Infinity;
          for (const h of st.hostiles) { const d = Math.hypot(h.pos.x - st.core.pos.x, h.pos.y - st.core.pos.y); if (d < bd) { bd = d; best = h.type; } }
          bump(leaks, "near", best);
        }
        if (e.t === "died" && e.by) bump(kills, e.by, e.kind);
        if (e.t === "guard_down") guardsDown++;
      }
    },
  });
  console.log(`\n== ${s}: won ${r.won} (${r.reason}) baseHits ${baseHits}`);
  console.log(`spend ${JSON.stringify(spend)}`);
  console.log(`bought ${bought.join(" ")}`);
  console.log(`hits  ${JSON.stringify(hits)}`);
  console.log(`kills ${JSON.stringify(kills)}  leaks ${JSON.stringify(leaks.near ?? {})} guardsDown ${guardsDown}`);
}
