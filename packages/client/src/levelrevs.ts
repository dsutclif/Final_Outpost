// Imported by vite.config.ts as well as tests, so it stays free of app imports.

/** FNV-1a of a string as 8 hex chars. */
export function fnv8(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * pack.json as shipped, with each level's own content hash as `rev`. Phones cache level files under
 * `?v=<hash of pack.json>` (CacheFirst), so a level edit that left pack.json alone kept the old level on
 * every returning phone (Levels 10/21 south-east fix, 2026-12-13). The stamp makes pack.json, and so every
 * level URL, change whenever any level file changes. `readLevel` returns the level file's text, or null.
 */
export function stampLevelRevs(packText: string, readLevel: (file: string) => string | null): string {
  const pack = JSON.parse(packText) as { levels?: { id: string; file?: string; rev?: string }[] };
  for (const l of pack.levels ?? []) {
    const s = readLevel(l.file || `${l.id}.json`);
    if (s !== null) l.rev = fnv8(s);
  }
  return JSON.stringify(pack, null, 1);
}
