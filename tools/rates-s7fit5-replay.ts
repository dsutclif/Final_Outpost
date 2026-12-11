// fit5 (outpost-ops#523 refit): replay the eval defend traces (levels/eval/s1, one run per ladder profile, seed 1, the same call as rater detail.ts evalManifest)
// and record what the bot actually stands in each wave: ranged-defense structures (type, level, pos), guards (role behavior "guard", as rater defendTrace.ts:59),
// drones alive (st.troops) and the barracks level, at three moments: the wave start, first contact (the wave's first hostile shot) and the wave end (the tick
// before the next wave starts, or the run end). The eval traces carry only tower and guard COUNTS at the wave start (defendTrace.ts:58-59), not pads, tiers or
// what the bot buys during the wave; this replay gives the exact stand so the fit does not have to guess it.
// Determinism check: each replay's hash must equal the stored trace hash (else the row is marked and the fit skips it). Read-only: writes only the output JSON.
// pnpm exec vite-node tools/rates-s7fit5-replay.ts [--out <file>] [--only 010,015]
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { defendTrace } from "../packages/rater/src/index.js";
import { LADDER, PROFILES } from "../packages/bots/src/index.js";
import { content } from "../packages/content/src/index.js";

const argv = process.argv.slice(2), arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const out = arg("out") ?? "C:/Users/dougl/fo-tune-data/defend-rates/S7-fix/fit5/plans.json";
const only = arg("only")?.split(",").map((s) => `s1-L${s}`);
export interface Snap { tick: number; towers: { type: string; level: number; pos: [number, number] }[]; guards: number; troops: number; barracks: number }
export interface Stand { wave: number; start: Snap; contact: Snap | null; end: Snap | null }
export interface ReplayRow { id: string; profile: string; hash: string; traceHash: string; match: boolean; stands: Stand[] }
type S = { tick: number; structures: { type: string; level: number; pos: { x: number; y: number } | [number, number] }[]; residents: { role: string }[]; troops?: unknown[] };
const xy = (v: { x: number; y: number } | [number, number]): [number, number] => (Array.isArray(v) ? [v[0], v[1]] : [v.x, v.y]);
const roles = content.roles as Record<string, { behavior?: string }>;
const snap = (s: S): Snap => ({ tick: s.tick,
  towers: s.structures.filter((x) => x.type.startsWith("struct.ranged_defense")).map((x) => ({ type: x.type, level: x.level, pos: xy(x.pos) })),
  guards: s.residents.filter((r) => roles[r.role]?.behavior === "guard").length, troops: s.troops?.length ?? 0,
  barracks: Math.max(0, ...s.structures.filter((x) => x.type === "struct.barracks").map((x) => x.level)) });
const rows: ReplayRow[] = [];
for (const f of readdirSync("levels/eval/s1").filter((f) => f !== "index.json").sort()) {
  const ev = JSON.parse(readFileSync(`levels/eval/s1/${f}`, "utf8")) as { id: string; defendTraceByProfile?: { profile: string; hash: string }[] };
  if (!ev.defendTraceByProfile?.length || (only && !only.includes(ev.id))) continue;
  const man = JSON.parse(readFileSync(`levels/packs/s1/${f}`, "utf8"));
  for (const p of LADDER) {
    const stands: Stand[] = [], t0 = Date.now();
    let cur: Stand | null = null, prev: Snap | null = null;
    const tr = defendTrace(man, PROFILES[p.name]!, 1, {
      onTick: (st, _b, events) => {
        const s = st as unknown as S;
        for (const e of events) {
          if (e.t === "wave_started") { if (cur) cur.end = prev; cur = { wave: (e as { idx: number }).idx - 1, start: snap(s), contact: null, end: null }; stands.push(cur); }
          else if (cur && !cur.contact && e.t === "shot" && (e as { by?: string }).by === "hostile") cur.contact = snap(s);
        }
        if (cur) prev = snap(s);
      },
    });
    if (cur) (cur as Stand).end = prev;
    const ref = ev.defendTraceByProfile.find((t) => t.profile === p.name)?.hash ?? "";
    rows.push({ id: ev.id, profile: p.name, hash: tr.hash, traceHash: ref, match: tr.hash === ref, stands });
    console.log(`${ev.id} ${p.name} hash ${tr.hash} ${tr.hash === ref ? "=" : "!="} ${ref} waves ${stands.length} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}
writeFileSync(out, JSON.stringify(rows));
console.log(`rows ${rows.length}, hash match ${rows.filter((r) => r.match).length}; wrote ${out}`);
