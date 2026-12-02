// Structural counter test, Test 1 verdicts from tools/rps-traits.ts output (no sim runs).
// Per scored wave and seed: counter hold / best other only-X hold, counter hold / "everything but the counter" hold, and whether that
// drop-one bot loses the wave at its tuned size. Go (panel 2026-12-02): counter >= 2x the runner-up on every wave (4-seed mean ratio), no seed
// under 1.5x; drop-one loses every wave on every seed; the without-towers bot loses the raider wave 4/4 on Levels 10 and 21.
// Usage: vite-node tools/rps-analyse.ts -- <dir> [steps=A,B,C]
import { existsSync, readFileSync } from "node:fs";

const COUNTER: Record<string, string> = { swarm: "drones_first", raider: "turrets_first", warlord: "guards_first" };
const [dir, stepsArg] = process.argv.slice(2).filter((a) => a !== "--");
const steps = (stepsArg ?? "A,B,C").split(",");
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "inf");
for (const step of steps) {
  let go = true;
  const why: string[] = [];
  console.log(`\n## Step ${step}`);
  console.log(`| level | wave | shape | counter | per seed: counter/best-other-only (c/o), counter/without (c/w), without loses at size | mean c/o | mean c/w | call |`);
  console.log(`|---|---|---|---|---|---|---|---|`);
  for (const L of ["10", "21", "15"]) {
    const p = `${dir}/L${L}-${step}.jsonl`;
    if (!existsSync(p)) { console.log(`| ${L} | missing | | | | | | |`); go = false; why.push(`L${L} missing`); continue; }
    for (const line of readFileSync(p, "utf8").trim().split("\n")) {
      const w = JSON.parse(line);
      if (!w.scored || !w.perSeed) continue;
      const c = COUNTER[w.shape];
      if (!c) continue;
      const wo = `without_${c.split("_")[0]}`;
      const cells: string[] = [];
      let sc = 0, so = 0, sw = 0, minSeed = Infinity, woLoses = 0;
      for (const r of w.perSeed) {
        const h = r.holds;
        const ch = h[c].hold;
        const others = Object.keys(h).filter((s) => s !== c && !s.startsWith("without_"));
        const best = Math.max(...others.map((s) => (h[s].censored === "lo" ? 0 : h[s].hold)));
        const wh = h[wo] ? (h[wo].censored === "lo" ? 0 : h[wo].hold) : 0;
        const ro = ch / best, rw = ch / wh;
        const loses = wh < w.final;
        if (loses) woLoses++;
        minSeed = Math.min(minSeed, ro, rw);
        sc += ch; so += best; sw += wh;
        cells.push(`s${r.seed} ${f2(ro)}/${f2(rw)}${loses ? "" : " WON"}${h[c].censored ? ` (c ${h[c].censored})` : ""}`);
      }
      const mo = sc / so, mw = sc / sw;
      const ok = Math.min(mo, mw) >= 2 && minSeed >= 1.5 && woLoses === w.perSeed.length;
      if (!ok) { go = false; why.push(`L${L} w${w.k} ${w.shape}: mean ${f2(Math.min(mo, mw))}, min seed ${f2(minSeed)}, drop-one loses ${woLoses}/${w.perSeed.length}`); }
      console.log(`| ${L} | ${w.k} | ${w.shape} | ${c.split("_")[0]} ${f2(sc / w.perSeed.length)} | ${cells.join("; ")} | ${f2(mo)} | ${f2(mw)} | ${ok ? "pass" : "FAIL"} |`);
    }
  }
  console.log(`\nStep ${step}: ${go ? "GO" : "NO-GO"}${why.length ? ` (${why.join("; ")})` : ""}`);
}
