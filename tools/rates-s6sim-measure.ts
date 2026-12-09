// outpost-ops#521, S6 sim part: does a replacement guard taking the lowest free post (and a new settler the lowest free slot) change what a defend level does?
// Defend Level 10 as the tuner loads it (repinned, generator defend rules, nothing written to disk), GATELESS (the on-disk level has no gate: a death sends a walk-up settler),
// the content default combat.traits 31 (bit 16 on), the guards-only bot (onlyProfile("guards"), the guard-death smoke's guards arm) with the trunk bots as they are.
// Run it once in a worktree WITH the sim fix and once in one WITHOUT (trunk), same seeds; each prints one JSON row per seed (command and seed in the row) and a SUMMARY.
//   pnpm exec vite-node tools/rates-s6sim-measure.ts -- [--level 10] [--seeds 1,2,3,4,5] [--label with-fix] [--out file.jsonl]
import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { onlyProfile, playBot } from "../packages/bots/src/index.js";
import { createSim, guardPost, within, TPS } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const arg = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const level = Number(arg("level", "10"));
const seeds = arg("seeds", "1,2,3,4,5").split(",").map(Number);
const label = arg("label", "run");
const out = arg("out", "");
const command = `pnpm exec vite-node tools/rates-s6sim-measure.ts -- --level ${level} --seeds ${seeds.join(",")} --label ${label}`;

const load = (): Json => {
  const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${level}.json`, "utf8"))) as Json;
  defendLevelRules(m);
  return m;
};
const cp = createSim(load() as never).compiled as Json;
const isGuard = (r: Json): boolean => cp.roles[r.role]?.behavior === "guard";

const rows: Json[] = [];
for (const seed of seeds) {
  const deaths: number[] = [];                       // tick of each guard_died
  const hires: { tick: number; id: number; post: number; atPost: number }[] = [];
  let peakLive = 0, dupMax = 0, dupTicks = 0, emptyPostTicks = 0, slotDupTicks = 0;
  const r = playBot(load(), onlyProfile("guards" as never), seed, {
    content, maxTicks: 30 * 60 * 30,
    onTick: (st: any, _b: any, evs: any[]) => {
      for (const e of evs) {
        if (e.t === "guard_died") deaths.push(st.tick);
        else if (e.t === "hired" && cp.roles[e.role]?.behavior === "guard") {
          const g = st.residents.find((x: Json) => x.id === e.resident);
          hires.push({ tick: st.tick, id: e.resident, post: g?.assign.post ?? -1, atPost: -1 });
        }
      }
      const gs = st.residents.filter(isGuard);
      peakLive = Math.max(peakLive, gs.length);
      const distinct = new Set(gs.map((g: Json) => g.assign.post ?? 0)).size;
      if (gs.length - distinct > 0) { dupTicks++; dupMax = Math.max(dupMax, gs.length - distinct); }
      if (gs.length > 0 && Math.max(...gs.map((g: Json) => g.assign.post ?? 0)) + 1 > distinct) emptyPostTicks++; // a post below the highest one is empty
      if (new Set(st.residents.map((x: Json) => x.slot)).size < st.residents.length) slotDupTicks++;
      for (const h of hires) if (h.atPost < 0) {
        const g = gs.find((x: Json) => x.id === h.id);
        if (g && within(g.pos, guardPost(st, cp as never, g.assign.post ?? 0, null), cp.residents.arrive)) h.atPost = st.tick;
      }
    },
  } as never);
  // pair each death with the first unpaired hire at or after it (FIFO); the level-start hires come before any death and are skipped
  let hi = 0;
  const pairs = deaths.map((d) => {
    while (hi < hires.length && hires[hi]!.tick < d) hi++;
    const h = hires[hi++];
    return { death: d, hire: h?.tick ?? -1, atPost: h?.atPost ?? -1 };
  });
  const s = (t: number): number => (t < 0 ? -1 : Math.round((t / TPS) * 10) / 10);
  const row = {
    command, label, level, seed, won: r.won, ticks: r.ticks, hash: r.hash, deaths: deaths.length, hires: hires.length, peakLive,
    dupGuardTicks: dupTicks, dupGuardMax: dupMax, emptyPostTicks, slotShareTicks: slotDupTicks,
    deathToHireS: pairs.map((p) => (p.hire < 0 ? -1 : s(p.hire - p.death))), hireToPostS: hires.map((h) => (h.atPost < 0 ? -1 : s(h.atPost - h.tick))),
    deathToPostS: pairs.map((p) => (p.atPost < 0 ? -1 : s(p.atPost - p.death))), postsOfHires: hires.map((h) => h.post),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}
if (out) writeFileSync(out, rows.map((x) => JSON.stringify(x)).join("\n") + "\n");
const sum = (f: (x: Json) => number): number => rows.reduce((a, x) => a + f(x), 0);
console.log(`SUMMARY ${label}: seeds ${seeds.length}, won ${sum((x) => (x["won"] ? 1 : 0))}/${seeds.length}, deaths ${sum((x) => x["deaths"])}, hires ${sum((x) => x["hires"])}, peakLive max ${Math.max(...rows.map((x) => x["peakLive"]))}, dup-guard ticks ${sum((x) => x["dupGuardTicks"])}, empty-post ticks ${sum((x) => x["emptyPostTicks"])}, slot-share ticks ${sum((x) => x["slotShareTicks"])}`);
