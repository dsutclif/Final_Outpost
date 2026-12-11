// fit4: (re)build tools/fit4/_wcopy.ts, an uncommitted copy of packages/generator/src/windows.ts with one read-only per-second log (globalThis.__fit4log) and the
// FIT4_CLOCK switch (volley test by the hostile's shot clock instead of 1 / the pairing row's shotsPerSec). Run from the repo root: node tools/fit4/mkcopy.mjs
import { readFileSync, writeFileSync } from "node:fs";
let s = readFileSync("packages/generator/src/windows.ts", "utf8");
const sub = (a, b) => { if (!s.includes(a)) throw new Error(`anchor not found: ${a}`); s = s.replace(a, b); };
sub('from "@fo/sim"', 'from "../../packages/sim/src/index.js"');
for (const f of ["defendModel", "pairing", "replacement"]) sub(`from "./${f}.js"`, `from "../../packages/generator/src/${f}.js"`);
sub("    if (gateFire) S += dt;\n", "    if (gateFire) S += dt;\n    { const G = (globalThis as any).__fit4log as any[] | undefined; if (G && Math.abs(t - Math.round(t)) < dt / 2) { let ng = 0, nb = 0; for (const ty of types) { ng += nGate[ty]!; nb += nBase[ty]!; } G.push({ t: Math.round(t), pool, gateBroken, cmdUp, cDowns, cmdBase, onCmd, gateFire, nGate: ng, stand: stand.length, nBase: nb, damage, live, head }); } }\n");
sub("cs.period > m.cmdDownS + 1e-9", "(process.env.FIT4_CLOCK ? (m.cp.hostiles[m.attackers[ty]!.id]!.shotTicks / TPS) : cs.period) > m.cmdDownS + 1e-9");
writeFileSync("tools/fit4/_wcopy.ts", s);
console.log("wrote tools/fit4/_wcopy.ts");
