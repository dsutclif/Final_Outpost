import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { lifetimeVisibility, type Manifest } from "../src/padRepair.js";

// Shared by pad-view-pack.test.ts and the pad-view-lifetime-<k>.test.ts shards. The lifetime measure takes about 100 s for
// all levels, so it runs lazily inside the tests (never at collection) and in SHARDS files that vitest runs in parallel.
export const SHARDS = 3;
export const LIFE_FILE = fileURLToPath(new URL("./pad-view-lifetime-baseline.json", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));

export function shippedLevelFiles(): string[] {
  const out: string[] = [];
  for (const [dir, re] of [["levels/packs/s1", /^s1-L\d+\.json$/], ["levels/story", /^story-L\d+\.json$/]] as const) {
    for (const f of readdirSync(root + dir).filter((x) => re.test(x)).sort()) out.push(`${root}${dir}/${f}`);
  }
  return out;
}

/** Hidden pad ids per level for shard `k` of SHARDS (every SHARDS-th level file, so the cost spreads evenly). */
export function lifetimeHidden(k: number, shards = SHARDS): Record<string, string[]> {
  const now: Record<string, string[]> = {};
  shippedLevelFiles().forEach((path, i) => {
    if (i % shards !== k) return;
    const m = JSON.parse(readFileSync(path, "utf8")) as Manifest;
    now[m.id] = lifetimeVisibility(m).filter((p) => p.hidden > 0).map((p) => p.id);
  });
  return now;
}

export function levelIdsOfShard(k: number, shards = SHARDS): string[] {
  return shippedLevelFiles().filter((_, i) => i % shards === k).map((p) => (JSON.parse(readFileSync(p, "utf8")) as { id: string }).id);
}

export function checkShard(k: number): { worse: string[]; count: number } {
  const base = JSON.parse(readFileSync(LIFE_FILE, "utf8")) as { total: number; levels: Record<string, string[]> };
  const now = lifetimeHidden(k);
  return {
    worse: Object.entries(now).flatMap(([id, l]) => l.filter((p) => !(base.levels[id] ?? []).includes(p)).map((p) => `${id}: ${p}`)),
    count: Object.keys(now).length,
  };
}
