import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { FULL_BOT, PROFILES } from "../packages/bots/src/index.js";
import { coverageHistories, leak } from "../packages/bots/src/ruler.js";
import { repin } from "../packages/rater/src/index.js";

// Defend framework Phase 0b ruler (outpost-ops#273): coverage and leak on the tuned Levels 10, 15 and 21. Prints pass or fail per check; exit 1 on any fail.
// Run it before every tuning run. A planted bug (guards doing 0 damage, an unkillable warlord) must make it fail: see packages/bots/test/ruler.test.ts.
//   pnpm exec vite-node tools/defend-ruler.ts -- [--levels 10,15,21] [--manifest file.json ...] [--dials 1,0.1] [--seeds 1,2] [--no-leak]
// Dials scale every wave (each type keeps at least 1), the way a version dial does: a last wave smaller than the first is what used to hide the guards.
const args = process.argv.slice(2).filter((a) => a !== "--");
const val = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const D = "C:/Users/dougl/fo-tune-data/defend/tuned";
const files: [string, string][] = args.flatMap((a, i) => (args[i - 1] === "--manifest" ? [[a, a] as [string, string]] : []));
if (files.length === 0) for (const L of val("levels", "10,15,21").split(",")) files.push([`L${L}`, `${D}/L${L}-s1-manifest.json`]);
const dials = val("dials", "1,0.1").split(",").map(Number);
const seeds = val("seeds", "1,2").split(",").map(Number);
const doLeak = !args.includes("--no-leak");
const dial = (m: any, f: number): any => {
  if (f === 1) return m;
  return { ...m, waves: m.waves.map((w: any) => ({ ...w, counts: Object.fromEntries(Object.entries(w.counts as Record<string, number>).map(([k, n]) => [k, Math.max(1, Math.round(n * f))])) })) };
};
const STAND_INS: [string, any][] = [...["good", "average", "weak", "novice", "floor", "human"].map((n): [string, any] => [n, PROFILES[n]]), ["full", FULL_BOT]];
let fails = 0;
const say = (ok: boolean, s: string): void => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"} ${s}`); };
for (const [name, file] of files) {
  const m0 = repin(JSON.parse(readFileSync(file, "utf8"))) as any;
  for (const f of dials) {
    const m = dial(m0, f);
    for (const [bn, prof] of STAND_INS) {
      const r = coverageHistories(m, content, prof);
      const bad = [r.whole, ...r.histories.map((h) => h.result)].flatMap((x) => x.gaps);
      const first = r.ok ? "" : `: ${r.whole.ok ? `history up to wave ${r.histories.find((h) => !h.result.ok)!.upTo}${r.histories.find((h) => !h.result.ok)!.probe !== undefined ? ` (last wave x${r.histories.find((h) => !h.result.ok)!.probe})` : ""}` : "whole level"}, ${[...new Set(bad.map((g) => `${g.type} (armour ${g.armour})`))].join(", ")} not hurt by ${Object.keys(r.whole.defences).join("+") || "no defence"}`;
      say(r.ok, `coverage ${name} dial ${f} ${bn}${first}`);
    }
    if (doLeak) {
      for (const bn of ["average", "human"]) for (const sd of seeds) {
        const r = leak(m, PROFILES[bn]!, sd, content);
        say(r.ok, `leak ${name} dial ${f} ${bn} seed ${sd} (${r.checked} swaps)${r.first ? `: with waves ${r.first.swapFrom}.. swapped the buy at tick ${r.first.tick} changed (${r.first.played} vs ${r.first.swapped})` : ""}`);
      }
    }
  }
}
console.log(fails === 0 ? "RULER: all pass" : `RULER: ${fails} fail`);
process.exit(fails === 0 ? 0 : 1);
