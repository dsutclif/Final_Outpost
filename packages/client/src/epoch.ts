// No imports: vite.config.ts reads this to stamp release.json.

/**
 * Bumped when a regenerated pack reuses level ids for different levels. A save from an older
 * epoch keeps its coach marks and discoveries; the player chooses whether its level progress
 * (cleared levels and the current one) carries over or starts again at L1.
 * 2: Batch 3 (engine 0.13.0), the 50-level pack.
 * 3: Story levels 1-5 and the plot layout (engine 0.14.0): levels 6-50 regenerated.
 * 4: Backlog round 5 rules (engine 0.15.0): levels 6-50 regenerated.
 * 5: Enemy drops match HP (engine 0.16.0): levels 6-50 regenerated.
 * 6: Beta (engine 0.38.0, defend rework, Levels 6-25 rebuilt, 26+ removed): a one-time full reset, no choice.
 */
export const PROGRESS_EPOCH = 6;

/** Saves from before this epoch are wiped once, learned hints, discoveries and films included, so every player
 * gets the first-time experience (Doug 2026-12-12, Alpha to Beta). Later epochs go back to keep/reset. */
export const WIPE_EPOCH = 6;
