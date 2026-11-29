// Defend counters rethink (B3b, outpost-ops#273): what-if overrides for tools/defend-probe.ts and tools/defend-diag.ts.
// They change only this process's copy of the manifest and content (nothing on disk). Packs bake pad prices in, so a
// price change goes on the manifest; tower stats live in content.
//   --idle N            the level starts with N idle colonists (the guard count is capped by colonists who can train)
//   --guard-cost N      the guard-hire pad(s) cost N salvage
//   --tower-rate a,b,c  tower seconds per shot at Lv1,Lv2,Lv3 (content structures.json; now 1.0,0.55,0.35)
type Json = Record<string, any>;

export function applyOverrides(args: readonly string[], m: Json, c: Json): string[] {
  const at = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const notes: string[] = [];
  const idle = at("idle");
  if (idle !== undefined) { m["people"] = Array.from({ length: Number(idle) }, () => ({ role: "idle" })); notes.push(`idle ${idle}`); }
  const gc = at("guard-cost");
  if (gc !== undefined) {
    for (const e of m["entities"] as Json[]) if (e["type"] === "pad.hire" && e["role"]?.["role"] === "role.defender") e["cost"] = { "res.salvage": Number(gc) };
    notes.push(`guard-cost ${gc}`);
  }
  const tr = at("tower-rate");
  if (tr !== undefined) {
    const rates = tr.split(",").map(Number);
    const tiers = c["structures"]["struct.ranged_defense"]["tiers"] as Json[];
    rates.forEach((r, i) => { if (tiers[i]) tiers[i]!["rate"] = r; });
    notes.push(`tower-rate ${tr}`);
  }
  return notes;
}
