// One generated list of game concepts: id, registry, Mars name, linked ids.
// tools/concepts.ts (`pnpm concepts:build`) writes docs/concepts.generated.json; tools/concepts.test.ts fails when it is stale.
// Ops (outpost-ops scripts/lib/card-face.mjs) reads a committed copy of that file.
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { content } from "../packages/content/src/index.js";
import { canonicalIds, marsGreenhouse } from "../packages/skins/src/index.js";

export interface Concept { id: string; registry: string; name: string; linked: string[] }

export const CONCEPTS_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../docs/concepts.generated.json");

/** Every canonical id found in the string values of one registry entry (not the entry's own id). */
function linkedIds(value: unknown, known: Set<string>, self: string, out: Set<string>): void {
  if (typeof value === "string") { if (value !== self && known.has(value)) out.add(value); }
  else if (Array.isArray(value)) for (const v of value) linkedIds(v, known, self, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) linkedIds(v, known, self, out);
}

export function buildConcepts(): Concept[] {
  const ids = canonicalIds(content);
  const known = new Set(ids);
  const reg = content as unknown as Record<string, Record<string, unknown>>;
  return ids.map((id) => {
    let registry = "contract";
    let entry: unknown;
    for (const [r, v] of Object.entries(reg)) {
      if (!v || typeof v !== "object" || r === "defaults" || r === "version") continue;
      const key = r === "modules" ? id.replace(/^module\./, "") : r === "goals" ? id.replace(/^goal\./, "") : id;
      if (key in v && (r === "modules" ? id.startsWith("module.") : r === "goals" ? id.startsWith("goal.") : true)) { registry = r; entry = v[key]; break; }
    }
    const linked = new Set<string>();
    if (entry !== undefined) linkedIds(entry, known, id, linked);
    return { id, registry, name: marsGreenhouse.names[id] ?? "", linked: [...linked].sort() };
  });
}

export function renderConcepts(): string {
  return JSON.stringify({ skin: marsGreenhouse.id, concepts: buildConcepts() }, null, 1) + "\n";
}
