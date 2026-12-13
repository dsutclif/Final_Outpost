/**
 * Guards who die outright (combat.traits bit 16) leave the sim the same tick, so they used to blink out. This keeps each one
 * drawn where he was for a moment so his fall plays. Renderer only.
 */
export const CORPSE_S = 2.5;

export class GuardCorpses<T> {
  private seen = new Map<number, T>();
  private dead: { body: T; until: number }[] = [];

  /** A guard drawn this frame: where and how. */
  note(id: number, body: T): void { this.seen.set(id, body); }

  /** The sim's guard_died. Nothing for a guard that was never drawn. */
  died(id: number, now: number): void {
    const body = this.seen.get(id);
    if (body === undefined) return;
    this.seen.delete(id);
    this.dead.push({ body, until: now + CORPSE_S });
  }

  /** The bodies still to draw. */
  lying(now: number): T[] {
    this.dead = this.dead.filter((d) => d.until > now);
    return this.dead.map((d) => d.body);
  }

  clear(): void { this.seen.clear(); this.dead = []; }
}
