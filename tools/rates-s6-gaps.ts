// S6 (outpost-ops#521): the judge's pick margins on the pack sample levels (good bot, noiseless): for every judgment whose best differs from the previous pick,
// the gap the new best has over the old pick, in raw margin and in the judge's normalised units (margin / max(|best|, 0.05)). Used to choose the pick-hysteresis margin.
// Usage: pnpm exec vite-node tools/rates-s6-gaps.ts -- [seeds]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { PROFILES, playBot } from "../packages/bots/src/index.js";
import { Judge } from "../packages/bots/src/judgment.js";
const n = Number(process.argv.filter((a) => /^\d+$/.test(a))[0] ?? 2);
const pack = JSON.parse(readFileSync("levels/packs/s1/pack.json", "utf8")) as { levels: { id: string; file: string }[] };
const L = pack.levels.length;
const sample = [0, Math.floor(L / 4), Math.floor(L / 2), Math.floor((3 * L) / 4), L - 1].map((i) => pack.levels[i]!);
const extra = ["s1-L010", "s1-L015", "s1-L021"].map((id) => pack.levels.find((e) => e.id === id)).filter(Boolean) as typeof sample;
const gaps: { id: string; seed: number; j: number; raw: number; norm: number; from: string; to: string }[] = [];
for (const e of [...new Map([...sample, ...extra].map((x) => [x.id, x])).values()]) {
  const m = JSON.parse(readFileSync(`levels/packs/s1/${e.file}`, "utf8"));
  if (!(m.family === "defend")) { console.log(`${e.id}: ${m.family} (no judge)`); continue; }
  for (let seed = 1; seed <= n; seed++) {
    let log: any[] = []; const orig = Judge.prototype.report;
    Judge.prototype.report = function (this: any) { log = this.log; return orig.call(this); };
    playBot(m, PROFILES["good"]!, seed, { content } as any);
    Judge.prototype.report = orig;
    let prev: string | null = null;
    log.forEach((l, j) => {
      const ms = l.margins as Record<string, number>, best = Math.max(...Object.values(ms)), den = Math.max(Math.abs(best), 0.05);
      if (prev && l.pick !== prev) gaps.push({ id: e.id, seed, j: j + 1, raw: ms[l.pick]! - ms[prev]!, norm: (ms[l.pick]! - ms[prev]!) / den, from: prev, to: l.pick });
      prev = l.pick;
    });
    console.log(`${e.id} s${seed}: ${log.length} judgments, picks ${log.map((l) => l.pick[0]).join("")}`);
  }
}
gaps.sort((a, b) => a.norm - b.norm);
console.log("flips (sorted by normalised gap):");
for (const g of gaps) console.log(`  ${g.id} s${g.seed} j${g.j} ${g.from[0]}->${g.to[0]} raw ${g.raw.toFixed(3)} norm ${g.norm.toFixed(3)}`);
