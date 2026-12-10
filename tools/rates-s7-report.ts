// S7 Part A report (outpost-ops#522): merges the part files into margin-L<nnn>.jsonl and writes margin.md (+ margin-detail.md) from the summaries.
//   pnpm exec vite-node tools/rates-s7-report.ts -- [--out C:/Users/dougl/fo-tune-data/defend-rates/S7]
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gapTicksOf, loadLevel, sizedLevel, waveSetup } from "./rates-s7-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const OUT = args.includes("--out") ? args[args.indexOf("--out") + 1]! : "C:/Users/dougl/fo-tune-data/defend-rates/S7";
const parts = readdirSync(`${OUT}/parts`).filter((f) => f.endsWith(".summary.json")).sort();
type S = any;
const sums: S[] = parts.map((f) => JSON.parse(readFileSync(`${OUT}/parts/${f}`, "utf8")));
const order = (a: S, b: S): number => a.level.localeCompare(b.level) || a.wave - b.wave || a.axis.localeCompare(b.axis);
sums.sort(order);

// raw rows per level
for (const lv of [...new Set(sums.map((s) => s.level))]) {
  const rows: string[] = [];
  for (const s of sums.filter((x) => x.level === lv)) { const p = `${OUT}/parts/margin-L${lv}-w${s.wave}-${s.axis}.jsonl`; if (existsSync(p)) rows.push(...readFileSync(p, "utf8").split("\n").filter(Boolean)); }
  writeFileSync(`${OUT}/margin-L${lv}.jsonl`, rows.join("\n") + "\n");
}

const NAME: Record<string, string> = { raider: "raiders", swarm: "swarm", warlord: "warlord" };
const botName = (b: string): string => ({ turrets_first: "towers", guards_first: "guards", drones_first: "drones", without_turrets: "all but towers", without_drones: "all but drones", without_guards: "all but guards", commander: "commander only" }[b] ?? b);
const f2 = (x: number | null | undefined): string => (x === null || x === undefined ? "-" : x >= 10 ? x.toFixed(1) : x.toFixed(2));
const ratioStr = (s: S): string => (s.H_wrong <= 0 ? "no wrong bot holds" : `${s.ctrCensoredHi ? ">= " : ""}${f2(s.H_ctr / s.H_wrong)}`);
const hStr = (h: number, s: S, axis: string, isCtr: boolean, bot: string): string => {
  const hi = isCtr && s.ctrCensoredHi;
  const base = `${hi ? ">= " : ""}${f2(h)}`;
  if (axis !== "rate" || h <= 0) return base;
  const ws = waveSetup(loadLevel(s.level), s.wave);
  return `${base} (${(30 / gapTicksOf(sizedLevel(ws, "rate", h), s.wave, ws.gap)).toFixed(1)}/s)`; void bot;
};
const med = (xs: number[]): number => { const a = [...xs].sort((p, q) => p - q); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2]! : (a[a.length / 2 - 1]! + a[a.length / 2]!) / 2) : NaN; };
const rng = (xs: number[], d = 2): string => (xs.length ? `${med(xs).toFixed(d)} (${Math.min(...xs).toFixed(d)} to ${Math.max(...xs).toFixed(d)})` : "-");
const cell = (s: S, M: number): string => {
  const d = s.directs.find((x: S) => x.M === M);
  if (d.overCap) return `not testable (S_M over the cap)`;
  const wl = Math.min(...s.wrong.map((b: string) => d.wrongLosses[b]));
  return `${wl}/6 · ${d.counterWins}/6 · ${d.fits ? "yes" : "no"} · **${d.pass ? "PASS" : "fail"}**`;
};

/** How the wrong bots lose, from the loser rows at one margin (or all). */
function howLose(s: S, Ms: number[]): string[] {
  const out: string[] = [];
  for (const b of s.wrong) {
    const rows: S[] = s.directs.filter((d: S) => Ms.includes(d.M) && d.wrongRuns[b]).flatMap((d: S) => d.wrongRuns[b].filter((r: S) => !r.won));
    const all: S[] = s.directs.filter((d: S) => Ms.includes(d.M) && d.wrongRuns[b]).flatMap((d: S) => d.wrongRuns[b]);
    if (!all.length) continue;
    const waves = new Map<number, number>();
    for (const r of rows) waves.set(r.death, (waves.get(r.death) ?? 0) + 1);
    const ws = [...waves.entries()].sort((a, c) => a[0] - c[0]).map(([w, n]) => `wave ${w} x${n}`).join(", ");
    out.push(`${botName(b)}: lost ${rows.length} of ${all.length}; died on ${ws || "-"}; share of that wave's attackers killed ${rng(rows.filter((r) => r.killedShare !== null).map((r) => r.killedShare * 100), 0)}%; seconds from that wave's start to the loss ${rng(rows.filter((r) => r.tLoss !== null).map((r) => r.tLoss), 0)}`);
  }
  return out;
}

const md: string[] = [];
const head = (axis: string): string => (axis === "size" ? "Size axis (counts x s at the wave's own gap; what the 1.25 was set on)" : "Rate axis (counts x r and gap / r: same duration, arrival rate x r)");
const levelsSeen = [...new Set(sums.map((s) => s.level))];
md.push(`# S7 Part A: the counter margin on Levels ${levelsSeen.map(Number).join(", ")}`, "",
  `Measured with \`tools/rates-s7-margin.ts\` at commit ${sums[0]?.commit ?? "?"} on the trunk \`claude/defend-rates\` (b3e40ac3), trunk default traits. Set-up copied from the tuner's rule-1 ladder (\`floorFirst\`); consistency checks in S7-REPORT.md. Waves are numbered from 0 as in the level files and S4 (wave 0 is the opening swarm; the tuner does not score it).`, "",
  `**How to read a row.** H = the tuner's hold: the largest multiplier the bot wins on at least 5 of the 6 seeds (found by bisection to 3%, not on the tuner's ladder grid). **Ratio** = counter H / best wrong bot's H (a ">=" ratio is a lower bound: the counter won at the top of the axis). **Spread needed** = the worst wrong bot's (second-highest seed cliff / H): the smallest margin at which that bot loses at least 5 of 6 seeds. For each margin M the wave was **re-run directly** at S = M x (best wrong bot's H): cell = *worst wrong bot's losses /6 · counter wins /6 · fits (counter H >= M x M x best wrong H) · pass*. Pass = every wrong bot loses at least 5 of 6, the counter wins at least 5 of 6, and it fits.`, "");
for (const axis of ["size", "rate"]) {
  const ss = sums.filter((s) => s.axis === axis);
  if (!ss.length) continue;
  md.push(`## ${head(axis)}`, "",
    `| Level and wave | counter and its H | best wrong bot and its H | ratio | spread needed (worst wrong bot) | margin 1.15 | margin 1.2 | margin 1.25 |`, "|---|---|---|---|---|---|---|---|");
  for (const s of ss) {
    const sp = s.wrong.map((b: string) => ({ b, v: s.spread[b] as number | null })).filter((x: S) => x.v !== null);
    const worst = sp.length ? sp.reduce((a: S, c: S) => (c.v > a.v ? c : a)) : null;
    const spreadStr = s.H_wrong <= 0 ? "none holds" : worst ? `${f2(worst.v)} (${botName(worst.b)})` : "-";
    md.push(`| Level ${Number(s.level)}, wave ${s.wave} (${NAME[s.shape] ?? s.shape}) | ${botName(s.counter)} ${hStr(s.H_ctr, s, axis, true, s.counter)} | ${botName(s.bestWrong)} ${hStr(s.H_wrong, s, axis, false, s.bestWrong)} | ${ratioStr(s)} | ${spreadStr} | ${cell(s, 1.15)} | ${cell(s, 1.2)} | ${cell(s, 1.25)} |`);
  }
  md.push("", `Axis cap: ${ss.map((s) => `Level ${Number(s.level)} wave ${s.wave} ${s.cap.toFixed(2)} (${s.capBy})`).join("; ")}.`, "");
  md.push("**How the wrong bots lose** (direct runs at margin 1.15, the narrowest; every loss counted):", "");
  for (const s of ss) { md.push(`- Level ${Number(s.level)}, wave ${s.wave} (${NAME[s.shape] ?? s.shape}):`); for (const l of howLose(s, [1.15])) md.push(`  - ${l}`); }
  md.push("");
}
writeFileSync(`${OUT}/margin.md`, md.join("\n") + "\n");

// detail: per wave and axis, every bot's seed cliffs, H, spread, and the loss record at each margin
const dt: string[] = [`# S7 Part A detail: seed cliffs and loss records`, ""];
for (const s of sums) {
  dt.push(`## Level ${Number(s.level)}, wave ${s.wave} (${NAME[s.shape] ?? s.shape}), ${s.axis} axis`, "", `Axis cap ${s.cap.toFixed(3)} (${s.capBy}); manifest gap ${s.gapTicks} ticks; ${s.attackers} attackers ${JSON.stringify(s.counts)}; counter pads opened at level start: ${s.openedEarly.length ? s.openedEarly.join(", ") : "none"}. Non-monotone points: ${s.nonMonotone.points} of ${s.nonMonotone.totalPoints} runs (${s.nonMonotone.seedsAffected} bot-seeds). Runs: ${s.runs.distinct} distinct, ${s.runs.seconds.toFixed(0)} s.`, "",
    "| bot | seed 1 | seed 2 | seed 3 | seed 4 | seed 5 | seed 6 | H (2nd lowest) | 2nd highest | spread needed |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const b of s.bots) {
    const cs = s.cliffs[b], sorted = cs.map((c: S) => c.cliff).sort((p: number, q: number) => p - q);
    dt.push(`| ${botName(b)}${b === s.counter ? " (counter)" : ""} | ${cs.map((c: S) => (c.censored === "lo" ? "<1/16" : c.censored === "hi" ? `>=${f2(c.cliff)}` : f2(c.cliff))).join(" | ")} | ${f2(s.H[b])} | ${f2(sorted[4])} | ${b === s.counter || b === "commander" ? "-" : s.H[b] > 0 ? f2(sorted[4] / s.H[b]) : "-"} |`);
  }
  dt.push("");
  for (const d of s.directs) {
    dt.push(`- margin ${d.M}: S = ${d.S === null ? "-" : d.S.toFixed(3)}${d.testedAtFloor ? " (best wrong H below the 1/16 floor: tested at M x 1/16)" : ""}; counter wins ${d.counterWins}/6; wrong-bot losses ${Object.entries(d.wrongLosses).map(([b, n]) => `${botName(b)} ${n}/6`).join(", ")}; needs counter H >= ${d.need.toFixed(3)} (has ${s.H_ctr.toFixed(3)}); ${d.pass ? "PASS" : `fail: ${d.why.join("; ")}`}`);
  }
  dt.push("", "Loss record at every margin:", "");
  for (const l of howLose(s, [1.15, 1.2, 1.25])) dt.push(`- ${l}`);
  dt.push("");
}
writeFileSync(`${OUT}/margin-detail.md`, dt.join("\n") + "\n");
console.log(`wrote margin.md, margin-detail.md and margin-L*.jsonl from ${sums.length} summaries`);
