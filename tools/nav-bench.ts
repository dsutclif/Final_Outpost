import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROFILES, playBot } from "../packages/bots/src/index.js";

// pnpm vite-node tools/nav-bench.ts -- [--n 8] [--seeds 2]
// Replays sampled pack levels with the good bot and prints total ms plus a hash of every result, so a
// bot speed-up can show "faster, results identical" (outpost-ops#241).
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1]! : d; };
const N = Number(arg("--n", "8")), SEEDS = Number(arg("--seeds", "2"));
const dir = join(root, "levels/packs/s1");
const pack = JSON.parse(readFileSync(join(dir, "pack.json"), "utf8")) as { levels?: { id: string }[] } | { id: string }[];
const fam = arg("--family", ""); const meta = (Array.isArray(pack) ? pack : pack.levels ?? []) as { id: string; family?: string }[];
const pool = meta.filter((l) => !fam || l.family === fam).map((l) => l.id);
const pick = pool.filter((_, i) => i % Math.max(1, Math.floor(pool.length / N)) === 0).slice(0, N);
const h = createHash("sha256");
const t0 = performance.now();
for (const id of pick) {
  const m = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  for (let s = 1; s <= SEEDS; s++) h.update(JSON.stringify(playBot(m, PROFILES["good"]!, s)));
}
console.log(JSON.stringify({ levels: pick.length, ms: Math.round(performance.now() - t0), hash: h.digest("hex").slice(0, 16) }));

// A* alone: the same random start/goal pairs on the old (frozen) and the new Nav; routes must match.
if (argv.includes("--micro")) {
  const { createSim } = await import("../packages/sim/src/index.js");
  const { Nav } = await import("../packages/bots/src/nav.js");
  const { NavRef } = await import("../packages/bots/test/nav-reference.js");
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const rows: { id: string; pairs: { from: { x: number; y: number }; to: { x: number; y: number } }[] }[] = [];
  const sims = new Map<string, ReturnType<typeof createSim>>();
  for (const id of pool.slice(0, 50)) {
    const sim = createSim(JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")));
    sims.set(id, sim);
    rows.push({ id, pairs: Array.from({ length: 60 }, () => ({ from: { x: Math.round(rnd() * sim.compiled.map.w), y: Math.round(rnd() * sim.compiled.map.h) }, to: { x: Math.round(rnd() * sim.compiled.map.w), y: Math.round(rnd() * sim.compiled.map.h) } })) });
  }
  const time = (mk: (cp: never) => { refresh(st: never): void; route(a: never, b: never): unknown }) => {
    const out: unknown[] = [];
    const t = performance.now();
    for (const r of rows) {
      const sim = sims.get(r.id)!, nav = mk(sim.compiled as never);
      nav.refresh(sim.state as never);
      for (const p of r.pairs) out.push(nav.route(p.from as never, p.to as never));
    }
    return { ms: Math.round(performance.now() - t), hash: createHash("sha256").update(JSON.stringify(out)).digest("hex").slice(0, 16) };
  };
  time((cp) => new Nav(cp) as never); // warm up
  console.log(JSON.stringify({ micro: { old: time((cp) => new NavRef(cp) as never), new: time((cp) => new Nav(cp) as never) } }));
}
