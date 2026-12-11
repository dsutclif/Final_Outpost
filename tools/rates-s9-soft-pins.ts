// S9a phase B: the soft-counter regression pins (plan section 7), a tool with a stored expected file (slow: about 10 to 20 minutes; run under the heavy-check lock).
//   pnpm exec vite-node tools/rates-s9-soft-pins.ts -- [--record] [--out C:/Users/dougl/fo-tune-data/defend-rates/S9] [--demo L010.json]
// Pins (S7 margin.md, rate axis = the tuner's "s7" axis: counts x s and rate x s; level as tuneDefend loads it):
//   A  Level 10 wave 1 (raiders): the check passes at margin 1.25; the binding wrong bot is the drones bot.
//   B1 Level 10 wave 2 (swarm), before the mix dial: the check fails (S7: ratio 0.63).
//   B2 Level 10 wave 2 after the mix dial: passes or pools (read from the demo tuning's JSON, `--demo`; skipped when no file is given). The expected outcome is recorded, not assumed.
// Expected file: tools/rates-s9-soft-pins.expected.json. Default = check against it (exit 1 on a mismatch); --record writes it from this run. Hold values bisect to 3%, so ratios are
// compared inside the stored band, flags and bot names exactly.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { SOFT, softCounterCheck, type SoftCounter } from "../packages/generator/src/counterCheck.js";
import { loadLevel, commit } from "./rates-s7-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const record = args.includes("--record");
const out = sv("out") ?? "C:/Users/dougl/fo-tune-data/defend-rates/S9";
const EXPECTED = new URL("./rates-s9-soft-pins.expected.json", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
mkdirSync(out, { recursive: true });

interface PinRow { id: string; level: string; wave: number; pass: boolean; bestWrong: string; ratio: number | null; untestable: boolean; holds: Record<string, { s: number; rate: number; censored: string | null }>; runs: number }
const measure = (lv: string, k: number, id: string): PinRow => {
  const r = softCounterCheck(loadLevel(lv), k, content, { axis: "s7" }) as SoftCounter;
  const row: PinRow = { id, level: lv, wave: k, pass: r.pass, bestWrong: r.bestWrong, ratio: r.ratio === null ? null : Math.round(r.ratio * 1000) / 1000, untestable: r.untestable,
    holds: Object.fromEntries(Object.entries(r.holds).map(([b, h]) => [b, { s: Math.round(h.s * 1000) / 1000, rate: Math.round(h.rate * 1000) / 1000, censored: h.censored }])), runs: r.runs };
  console.log(`${id}: L${lv} w${k} ${r.shape}  ratio ${row.ratio}  ${r.pass ? "PASS" : "FAIL"}  best wrong ${r.bestWrong}  holds ${Object.entries(row.holds).map(([b, h]) => `${b} ${h.s}`).join(", ")}  (${r.runs} runs)`);
  return row;
};
const t0 = Date.now();
const rows = [measure("010", 1, "A"), measure("010", 2, "B1")];
let b2: { outcome: string; detail: string } | null = null;
const demo = sv("demo");
if (demo && existsSync(demo)) {
  const j = JSON.parse(readFileSync(demo, "utf8"));
  const w = (j.waves ?? []).find((x: any) => x.k === 2);
  if (w) {
    b2 = { outcome: w.pool ? "pool" : w.soft?.pass ? "pass" : w.soft?.untestable ? "untestable" : "fail", detail: JSON.stringify({ soft: w.soft ?? null, pool: w.pool ?? null, mix: w.mix?.length ?? null }) };
    console.log(`B2 (after the mix dial, from ${demo}): ${b2.outcome}  ${b2.detail}`);
  } else console.log("B2: the demo file has no wave 2 row");
}
const now = { commit: commit(), margin: SOFT.margin, seconds: Math.round((Date.now() - t0) / 1000), rows, b2 };
writeFileSync(`${out}/soft-pins-latest.json`, JSON.stringify(now, null, 1) + "\n");
if (record) {
  writeFileSync(EXPECTED, JSON.stringify({ note: "recorded by tools/rates-s9-soft-pins.ts --record; ratio band = recorded ratio +/- 8% (holds bisect to 3%)", commit: now.commit, margin: SOFT.margin, rows, b2 }, null, 1) + "\n");
  console.log(`recorded ${EXPECTED}`);
} else {
  const exp = JSON.parse(readFileSync(EXPECTED, "utf8")) as { rows: PinRow[]; b2: { outcome: string } | null };
  const bad: string[] = [];
  for (const e of exp.rows) {
    const g = rows.find((x) => x.id === e.id)!;
    if (g.pass !== e.pass) bad.push(`${e.id}: pass ${g.pass}, expected ${e.pass}`);
    if (g.bestWrong !== e.bestWrong) bad.push(`${e.id}: best wrong ${g.bestWrong}, expected ${e.bestWrong}`);
    if (g.untestable !== e.untestable) bad.push(`${e.id}: untestable ${g.untestable}, expected ${e.untestable}`);
    if (e.ratio !== null && (g.ratio === null || Math.abs(g.ratio - e.ratio) > 0.08 * e.ratio)) bad.push(`${e.id}: ratio ${g.ratio}, expected ${e.ratio} +/- 8%`);
  }
  if (exp.b2 && b2 && b2.outcome !== exp.b2.outcome) bad.push(`B2: ${b2.outcome}, expected ${exp.b2.outcome}`);
  console.log(bad.length ? `PINS FAIL (${bad.length}):\n  ${bad.join("\n  ")}` : "pins ok");
  process.exit(bad.length ? 1 : 0);
}
