// S6 (outpost-ops#521): the `good` bot on a pack level over seeds: result, pick string, per-judgment margins and the hire/death/bay timeline.
// Usage: pnpm exec vite-node tools/rates-s6-hold.ts -- [levelId] [seeds] [v]   (v = print margins and timeline)
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { PROFILES, playBot } from "../packages/bots/src/index.js";
import { Judge } from "../packages/bots/src/judgment.js";
import { TPS } from "../packages/sim/src/index.js";
const id = process.argv.filter((a) => /^s\d+-L\d+$/.test(a))[0] ?? "s1-L021";
const n = Number(process.argv.filter((a) => /^\d+$/.test(a))[0] ?? 6);
const verbose = process.argv.includes("v");
const m = JSON.parse(readFileSync(`levels/packs/s1/${id}.json`, "utf8"));
let wins = 0;
for (let seed = 1; seed <= n; seed++) {
  let log: any[] = []; const orig = Judge.prototype.report;
  Judge.prototype.report = function (this: any) { log = this.log; return orig.call(this); };
  const tl: string[] = [];
  const r: any = playBot(m, PROFILES["good"]!, seed, { content, onTick: (st: any, _b: any, evs: any[]) => {
    const s = (st.tick / TPS).toFixed(0);
    for (const e of evs) {
      if (e.t === "guard_died") tl.push(`${s}:died`); else if (e.t === "hired") tl.push(`${s}:hire`);
      else if (e.t === "built") tl.push(`${s}:built(${String(e.build).replace("struct.", "")})`); else if (e.t === "wave_started") tl.push(`${s}:W${e.idx}`);
    }
  } } as any);
  Judge.prototype.report = orig;
  if (r.won) wins++;
  console.log(`s${seed}: ${r.won ? "WIN " : "lose"} margin ${r.margin.toFixed(2)} t ${Math.round(r.ticks / TPS)}  picks ${log.map((l) => l.pick[0]).join("")}  bay ${tl.filter((x) => x.includes("barracks.t2")).join(",") || "never"}`);
  if (verbose) {
    for (const [i, l] of log.entries()) console.log(`   j${i + 1} t${Math.round(l.tick / TPS)} tur ${l.margins.turrets_first.toFixed(3)} gua ${l.margins.guards_first.toFixed(3)} dro ${l.margins.drones_first.toFixed(3)} pick ${l.pick}`);
    console.log("   " + tl.join(" ").slice(0, 900));
  }
}
console.log(`${id}: ${wins}/${n} won`);
