import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { DEFEND_FIT, defendInput, modelBreak } from "../packages/bots/src/index.js";
import { repin } from "../packages/rater/src/index.js";

// Defend framework Phase 0b model-vs-sim check (QA seat): the bots' fight model must predict every hard counter the sim shows. The sim's
// counters (generator defendTune COUNTER_OF, measured by the only-X bots): swarm -> drones, raider -> towers, warlord -> guards.
// Only the waves the sim's tuner run scored (the -s1.json beside each manifest, waves[].scored: wave 1 on, every class's first purchase affordable
// before the wave): on the others the sim showed no counter, only who could afford one (every wave 0; Level 15 waves 1-2, drone barracks 40 > budget).
// For each shaped wave of the tuned Levels 10, 15 and 21 (the wave alone, earlier waves' drops banked at 0.35), the fight model's largest
// holding volume per defence class (only that class bought) must be highest for the counter, by 5% at least.
//   pnpm exec vite-node tools/defend-model-sim.ts -- [--levels 10,15,21] [--manifest file.json ...]
const args = process.argv.slice(2).filter((a) => a !== "--");
const val = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const D = "C:/Users/dougl/fo-tune-data/defend/tuned";
const files: [string, string, string?][] = args.flatMap((a, i) => (args[i - 1] === "--manifest" ? [[a, a] as [string, string]] : []));
if (files.length === 0) for (const L of val("levels", "10,15,21").split(",")) files.push([`L${L}`, `${D}/L${L}-s1-manifest.json`, `${D}/L${L}-s1.json`]);
const COUNTER: Record<string, "tower" | "guard" | "drone"> = { swarm: "drone", raider: "tower", warlord: "guard" };
let fails = 0;
for (const [name, file, run] of files) {
  const m = repin(JSON.parse(readFileSync(file, "utf8"))) as any;
  const scored = run ? new Set(((JSON.parse(readFileSync(run, "utf8")) as any).waves as any[]).filter((x) => x.scored).map((x) => Number(x.k))) : null;
  (m.waves as any[]).forEach((w, k) => {
    const want = COUNTER[String(w.shape ?? "")];
    if (!want) return;
    if (scored && !scored.has(k)) { console.log(`SKIP ${name} wave ${k} (${w.shape}): not scored in the sim's tuner run`); return; }
    const bank = (m.waves as any[]).slice(0, k).reduce((a, x) => a + 0.35 * Object.entries(x.counts as Record<string, number>).reduce((b, [t, n]) => b + n * Number((content.hostiles[t] as any)?.drops?.["res.salvage"] ?? 0), 0), 0);
    const one = { ...m, waves: [{ ...w, t: 8 }], params: { ...m.params, "start.currency": Number(m.params?.["start.currency"] ?? 0) + bank * 1.5 } };
    const inp = defendInput(one, content, 1.5);
    const hold: Record<string, number> = {};
    for (const only of ["tower", "guard", "drone"] as const) hold[only] = modelBreak(inp, DEFEND_FIT, undefined, DEFEND_FIT.eta, 0.02, 60, 12, { fight: true, only }).multiplier;
    const rest = Math.max(...Object.entries(hold).filter(([c]) => c !== want).map(([, v]) => v));
    const ok = hold[want]! >= 1.05 * rest && hold[want]! > 0;
    if (!ok) fails++;
    console.log(`${ok ? "PASS" : "FAIL"} ${name} wave ${k} (${w.shape}, sim counter ${want}): model holds tower ${hold["tower"]!.toFixed(2)} guard ${hold["guard"]!.toFixed(2)} drone ${hold["drone"]!.toFixed(2)}`);
  });
}
console.log(fails === 0 ? "MODEL-VS-SIM: all hard counters predicted" : `MODEL-VS-SIM: ${fails} counter(s) not predicted`);
process.exit(fails === 0 ? 0 : 1);
