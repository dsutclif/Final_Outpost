// Step D verdicts (Test 1 criteria 2026-12-02 + Doug's ruling): from tools/rps-traits.ts output with RPS_EXTRA=commander,full_worker,full_surge (no sim runs).
// Per scored wave: counter / best other only-X, counter / without-counter (drop-one), drop-one loses at size, commander-alone / towers on raider waves
// (<= 1/4), full_surge vs full_worker per seed (surge hold > worker hold on >= 3 of 4 seeds).
// Usage: vite-node tools/rps-analyse-d.ts -- <dir> <file stem, e.g. D or D1>
import { existsSync, readFileSync } from "node:fs";

const COUNTER: Record<string, string> = { swarm: "drones_first", raider: "turrets_first", warlord: "guards_first" };
const [dir, stem] = process.argv.slice(2).filter((a) => a !== "--");
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "inf");
const hv = (h: any) => (!h ? NaN : h.censored === "lo" ? 0 : h.hold);
let go = true;
const why: string[] = [];
console.log(`## Step ${stem}`);
console.log(`| level | wave | shape | counter hold | mean c/o | mean c/w | min seed | drop-one loses | commander/counter | surge>worker seeds | call |`);
console.log(`|---|---|---|---|---|---|---|---|---|---|---|`);
for (const L of ["10", "21", "15"]) {
  const p = `${dir}/L${L}-${stem}.jsonl`;
  if (!existsSync(p)) { console.log(`| ${L} | missing |`); go = false; continue; }
  for (const line of readFileSync(p, "utf8").trim().split("\n")) {
    const w = JSON.parse(line);
    if (!w.scored || !w.perSeed || !COUNTER[w.shape]) continue;
    const c = COUNTER[w.shape]!, wo = `without_${c.split("_")[0]}`;
    let sc = 0, so = 0, sw = 0, sm = 0, minSeed = Infinity, woLoses = 0, sBeat = 0, hasPair = false;
    for (const r of w.perSeed) {
      const h = r.holds;
      const ch = hv(h[c]);
      const best = Math.max(...["turrets_first", "drones_first", "guards_first"].filter((s) => s !== c).map((s) => hv(h[s])));
      const wh = hv(h[wo]);
      minSeed = Math.min(minSeed, ch / best, ch / wh);
      if (wh < w.final) woLoses++;
      sc += ch; so += best; sw += wh; sm += hv(h["commander"]) || 0;
      if (h["full_surge"] && h["full_worker"]) { hasPair = true; if (hv(h["full_surge"]) > hv(h["full_worker"])) sBeat++; }
    }
    const n = w.perSeed.length, mo = sc / so, mw = sc / sw, cm = sm / sc;
    const isRaider = w.shape === "raider";
    const ok = Math.min(mo, mw) >= 2 && minSeed >= 1.5 && woLoses === n && (!isRaider || cm <= 0.25);
    if (!ok) { go = false; why.push(`L${L} w${w.k} ${w.shape}: mean ${f2(Math.min(mo, mw))}, min seed ${f2(minSeed)}, drop-one loses ${woLoses}/${n}${isRaider ? `, commander ${f2(cm)} of counter` : ""}`); }
    console.log(`| ${L} | ${w.k} | ${w.shape} | ${c.split("_")[0]} ${f2(sc / n)} | ${f2(mo)} | ${f2(mw)} | ${f2(minSeed)} | ${woLoses}/${n} | ${f2(cm)} | ${hasPair ? `${sBeat}/${n}` : "-"} | ${ok ? "pass" : "FAIL"} |`);
  }
}
console.log(`\nStep ${stem}: ${go ? "GO" : "NO-GO"}${why.length ? ` (${why.join("; ")})` : ""}`);
