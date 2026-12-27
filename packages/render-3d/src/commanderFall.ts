/**
 * The commander's fall, roll and get-up. Medic levels (story Level 5) hold him down in the sim (`player.down`) and the clips
 * play as authored. Every other level uses the short knock-down (hp 0: a stun at 0 speed for player.downSeconds, then up
 * with full hp; sim commander.ts), so both clips are sped up to fit inside it and he is on his feet when he can move again.
 */

/** Crew_GetUp on the commander's model, seconds (tools/cinematics/crew_fall_bake.py). */
export const GETUP_S = 2.58;
export const KNOCK_FALL_RATE = 1.6;
export const KNOCK_GETUP_RATE = 2.4;

export interface CommanderFall { down: boolean; fallRate: number; getupRate: number }

export function commanderFall(p: { down?: number; stun: number; stunSlow: number }, ticksPerSecond: number): CommanderFall {
  if (p.down !== undefined) return { down: true, fallRate: 1, getupRate: 1 };
  // only the knock-down stuns to a standstill (an animal's stun leaves some speed)
  const knocked = p.stun > 0 && p.stunSlow === 0;
  // lying until what is left of the stun is just the get-up's length
  return { down: knocked && p.stun / ticksPerSecond > GETUP_S / KNOCK_GETUP_RATE, fallRate: KNOCK_FALL_RATE, getupRate: KNOCK_GETUP_RATE };
}

/** Where he fell (drawn there while down), and the sim's own spot for him when he last could not move. */
export interface FallSpot { x: number; y: number; yaw: number; simX: number; simY: number }

/**
 * True once the sim has moved him since he could move again: he is drawn where he is from then on, get-up finished or not.
 * On slow frames the clip runs behind the stun (the render dt is capped, the sim catches up), and a medic's heal lets him
 * go before the get-up starts. While he cannot move, a shove only moves the remembered spot.
 */
export function leftFallSpot(f: FallSpot, p: { pos: { x: number; y: number }; down?: number; stun: number; stunSlow: number }): boolean {
  const held = p.down !== undefined || (p.stun > 0 && p.stunSlow === 0);
  if (held) { f.simX = p.pos.x; f.simY = p.pos.y; }
  return !held && (p.pos.x !== f.simX || p.pos.y !== f.simY);
}
