// Pure part of tools/calc-sim-gap.ts: flags known gaps between the defend-rates calculator and the sim (tools/CHECKS.md, "When the calculator and the sim disagree").
// A row is one quantity read both ways: calc = what the calculator says, sim = what the sim measured. Pure: no sim or render imports.
//   pnpm exec vite-node tools/calc-sim-gap.ts -- [rows.json]     (default tools/calc-sim-gaps.json)
// Prints one line per row; exits 1 when a row is flagged and not marked `known: true` (a recorded bias is reported, it does not fail).

export interface GapRow {
  id: string;
  what: string;
  calc: number;
  sim: number;
  /** Allowed ratio (calc/sim or its inverse, whichever is larger). Falls back to opts.limit, then DEFAULT_LIMIT. */
  limit?: number;
  /** True once the bias is recorded in the ops repo's docs/decisions/models.md. */
  known?: boolean;
}

export interface GapResult extends GapRow {
  ratio: number;
  direction: "calc-high" | "calc-low" | "match";
  flagged: boolean;
}

/** The project's settled margin between calculator and sim. */
export const DEFAULT_LIMIT = 1.25;

export function flagGaps(rows: GapRow[], opts: { limit?: number } = {}): GapResult[] {
  const dflt = opts.limit ?? DEFAULT_LIMIT;
  return rows.map((r) => {
    const limit = r.limit ?? dflt;
    const ratio = r.sim === 0 ? (r.calc === 0 ? 1 : Infinity) : r.calc / r.sim;
    const worst = ratio === 0 ? Infinity : Math.max(ratio, 1 / ratio);
    const flagged = worst > limit;
    const direction = !flagged ? "match" : ratio > 1 ? "calc-high" : "calc-low";
    return { ...r, limit, ratio, direction, flagged };
  });
}
