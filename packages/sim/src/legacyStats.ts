import type { Content } from "@fo/content";

/**
 * The defence stats story Levels 1-5 were built and balanced on (the values on main before the defend counter work: raider shot
 * range 80 and damage 1 and no drone/guard armour, tower damage 1 at rates 1.0/0.55/0.35, drones every 5 s, max 16, hp 4, range 20, speed 60).
 * A level plays on them when `combat.legacy` is 1, and every story level (id `story-L...`) does by default, so the defend stat
 * changes never reach story levels. Other levels play on the current content. Pinned by sim/test/story-legacy-stats.test.ts.
 */
const raider = (c: Content): Content["hostiles"][string] => ({
  ...c.hostiles["hostile.raider_humanoid"]!, troopArmour: 0, guardArmour: 0, shot: { ...c.hostiles["hostile.raider_humanoid"]!.shot!, range: 80, damage: 1 },
} as Content["hostiles"][string]);

const cache = new WeakMap<Content, Content>();

export const isLegacyLevel = (id: string, params: Record<string, number>): boolean => (params["combat.legacy"] ?? (id.startsWith("story-") ? 1 : 0)) === 1;

/** The content a legacy level compiles against: current content with the defence stats above put back. */
export function legacyContent(c: Content): Content {
  let r = cache.get(c);
  if (r) return r;
  const hostiles = { ...c.hostiles, "hostile.raider_humanoid": raider(c) };
  const structures = {
    ...c.structures,
    "struct.barracks": { ...c.structures["struct.barracks"]!, troops: { fromLevel: 2, every: 5, max: 16, hp: 4, damage: 1, attackInterval: 1, attackRange: 20, speed: 60 } },
    "struct.ranged_defense": { ...c.structures["struct.ranged_defense"]!, damage: 1, tiers: [{ range: 115, rate: 1.0 }, { range: 135, rate: 0.55 }, { range: 150, rate: 0.35 }] },
  } as Content["structures"];
  r = { ...c, hostiles, structures };
  cache.set(c, r);
  return r;
}

/**
 * combat.traits is one game-wide content value (panel 2026-12-04, Doug approved): every level 6+ plays with `defaults["combat.traits"]`
 * (31: units ignore what they cannot hurt, guards pierce plating, guardArmour trims guard hits, bots buy for the live wave first, guards die outright and each death sends one settler); a level
 * may not carry it (content manifest.ts levelParams rejects the file at Manifest parsing). Legacy levels (story Levels 1-5) always play with 0. Every reader
 * (sim compile, bots ruler and defend model, generator tuner) goes through here.
 */
export function combatTraits(id: string, params: Record<string, number> | undefined, c: Pick<Content, "defaults">): number {
  return isLegacyLevel(id, params ?? {}) ? 0 : Math.round(Number(c.defaults["combat.traits"] ?? 0));
}
