// Test E report: node tools/rps-teste-report.mjs <dir> <out.md>   (reads <dir>/L<level>-k<k>.jsonl written by tools/rps-teste.ts)
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
const [dir, out] = process.argv.slice(2);
const recs = [];
for (const f of readdirSync(dir).filter((n) => /^L\d+-k\d+(-x)?\.jsonl$/.test(n))) for (const l of readFileSync(`${dir}/${f}`, "utf8").trim().split("\n").filter(Boolean)) recs.push({ level: Number(f.match(/^L(\d+)/)[1]), ...JSON.parse(l) });
const wins = (rs) => rs.filter((r) => r.won).length;
const hold = (r, row, i) => Math.max(0, ...r.sizes.filter((g) => r.res[`${row}@${g}`]?.[i]?.won));
let md = "# Test E per wave (real level files)\n\nCell = wins / seeds. Hold = largest listed size won on that seed (0 = lost even the smallest).\n\n";
const verdicts = [];
const rec = new Map();
for (const r of recs.sort((a, b) => a.level - b.level || a.k - b.k)) {
  const key = `${r.level}-${r.k}`;
  if (rec.has(key)) { for (const [k, v] of Object.entries(r.res)) rec.get(key).res[k] = v; r.sizes.forEach((g) => { if (!rec.get(key).sizes.includes(g)) rec.get(key).sizes.push(g); }); } else rec.set(key, r);
}
for (const r of rec.values()) {
  const n = Object.values(r.res)[0].length, idx = [...Array(n).keys()];
  const rows = [...new Set(Object.keys(r.res).map((k) => k.split("@")[0]))];
  const tag = `L${r.level} k${r.k} (${r.shape})`;
  md += `## ${tag} ${JSON.stringify(r.counts)}\n\n| row | ${r.sizes.map((g) => g + "x").join(" | ")} |\n|---|${r.sizes.map(() => "---").join("|")}|\n`;
  for (const b of rows) md += `| ${b} | ${r.sizes.map((g) => (r.res[`${b}@${g}`] ? `${wins(r.res[`${b}@${g}`])}/${n}` : "-")).join(" | ")} |\n`;
  const H = (b) => idx.map((i) => hold(r, b, i));
  const ratio = (a, b) => idx.map((i) => { const x = hold(r, a, i), y = typeof b === "string" ? hold(r, b, i) : Math.max(...b.map((q) => hold(r, q, i))); return y === 0 ? (x > 0 ? 99 : NaN) : x / y; }).filter((x) => !Number.isNaN(x));
  const fmt = (a) => a.map((x) => (x >= 99 ? "inf" : x.toFixed(2))).join(", ");
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const at = (b, g) => (r.res[`${b}@${g}`] ? wins(r.res[`${b}@${g}`]) : null);
  const L = [];
  if (r.shape === "raider") {
    const q = ratio("towers", "no_towers"); const ok = q.length > 0 && mean(q.map((x) => Math.min(x, 99))) >= 2 && Math.min(...q) >= 1.5;
    L.push(`${ok ? "GO" : "NO-GO"} towers >= 2x everything-but-towers, no seed < 1.5x: holds towers [${H("towers")}] vs no_towers [${H("no_towers")}] ratios ${fmt(q)}${H("towers").some((h) => h === r.sizes[r.sizes.length - 1]) ? " (towers hold censored at the top size)" : ""}`);
    const g3 = r.sizes.includes(3) ? ["guards", "guards_noheal", "drones"].map((b) => `${b} ${at(b, 3)}/${n}`) : [];
    const lose = r.sizes.includes(3) && ["guards", "guards_noheal", "drones"].every((b) => at(b, 3) === 0);
    L.push(`${lose ? "GO" : "NO-GO"} guards-only, guards-only no heal and drones-only lose at 3x: ${g3.join(", ")}`);
    L.push(`${at("full", 1) === n ? "GO" : "NO-GO"} full kit wins 1x: ${at("full", 1)}/${n}`);
    if (at("no_towers", 1) !== null) L.push(`drop-one at 1x: without towers ${at("no_towers", 1)}/${n}${at("no_towers", 1) === 0 ? " (loses: separated)" : " (still wins: TIED/not separated)"}`);
  } else if (r.shape === "swarm") {
    const q = ratio("drones", ["towers", "guards", "guards_noheal"]); const ok = q.length > 0 && Math.min(...q) >= 1.25;
    L.push(`${ok ? "GO" : "NO-GO"} drones >= 1.25x the next best single-defence row: drones [${H("drones")}], towers [${H("towers")}], guards [${H("guards")}] ratios ${fmt(q)}${H("drones").some((h) => h === r.sizes[r.sizes.length - 1]) ? " (drones hold censored at the top size)" : ""}`);
    if (at("no_drones", 1) !== null) L.push(`drop-one at 1x: without drones ${at("no_drones", 1)}/${n}${at("no_drones", 1) === 0 ? " (loses: separated)" : " (still wins: TIED/not separated)"}`);
  } else {
    const fu = [0.5, 1, 2].filter((g) => r.sizes.includes(g)).map((g) => `${g}x ${at("full", g)}/${n}`);
    L.push(`${at("full", 1) === n ? "GO" : "NO-GO"} full kit passes: ${fu.join(", ")}`);
    L.push(`${at("no_guards", 1) === 0 ? "GO" : "NO-GO"} the bot without guards loses: ${r.sizes.map((g) => `${g}x ${at("no_guards", g)}/${n}`).join(", ")}`);
    L.push(`drop-one at 1x: without guards ${at("no_guards", 1)}/${n}${at("no_guards", 1) === 0 ? " (loses: separated)" : " (TIED)"}; without towers ${at("no_towers", 1)}/${n}; without drones ${at("no_drones", 1) ?? "-"}/${n}`);
  }
  md += `\n${L.map((l) => `- ${l}`).join("\n")}\n\n`;
  verdicts.push(...L.map((l) => `${tag}: ${l}`));
}
md += `## All verdict lines\n\n${verdicts.map((v) => `- ${v}`).join("\n")}\n`;
writeFileSync(out, md);
console.log(verdicts.join("\n"));
