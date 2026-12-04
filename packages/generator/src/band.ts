// The difficulty band: a candidate is on target when its D is inside the band around the slot's target.
// The half-width comes from data/generator.json (search.band), per family, set from the measured seed noise of D
// (docs/reports in outpost-ops: 251-candidate-analysis, section 2). There is no single point tolerance any more.

export interface BandData {
  /** Half-width of the band for a family without its own entry. */
  default: number;
  /** Half-width per family. */
  family: Record<string, number>;
  /** How much wider than the band a quick rating may land and still get the full check (quick ratings run a little off). */
  verifyMargin: number;
}

export function bandHalf(band: BandData, family: string): number {
  return band.family[family] ?? band.default;
}

/** True when D is inside the band of a slot with this target (edges count as inside). */
export function inDifficultyBand(D: number, target: number, half: number): boolean {
  return Math.abs(D - target) <= half + 1e-9;
}
