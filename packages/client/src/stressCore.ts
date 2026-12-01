// Hidden enemy stress page (?stress=1): the pure parts (flag, steps, frame-time stats), kept apart from the DOM and the renderer so a test can pin them.

/** True only when the page address carries stress=1. Off by default, so normal play never reaches the stress code. */
export function stressOn(search: string): boolean {
  return new URLSearchParams(search).get("stress") === "1";
}

/** Live-enemy counts the page steps through (each held for STEP_SECONDS). */
export const STEPS: readonly number[] = [60, 80, 120, 200];
export const STEP_SECONDS = 15;
/** Seconds at the start of each step left out of its numbers (new enemies loading in, shaders warming). */
export const SETTLE_SECONDS = 2;

export interface StepResult { live: number; frames: number; avgFps: number; low1Fps: number; avgMs: number; worstMs: number; workMs: number }

/** Average fps, 1%-low fps (the mean of the slowest 1% of frames, as fps) and frame-time ms from a list of frame times in ms. */
export function summarise(live: number, ms: readonly number[], work: readonly number[] = []): StepResult {
  const workMs = work.length ? work.reduce((a, b) => a + b, 0) / work.length : 0;
  const n = ms.length;
  if (n === 0) return { live, frames: 0, avgFps: 0, low1Fps: 0, avgMs: 0, worstMs: 0, workMs };
  const sum = ms.reduce((a, b) => a + b, 0);
  const sorted = [...ms].sort((a, b) => b - a);
  const k = Math.max(1, Math.ceil(n * 0.01));
  const slow = sorted.slice(0, k).reduce((a, b) => a + b, 0) / k;
  return { live, frames: n, avgFps: 1000 * n / sum, low1Fps: 1000 / slow, avgMs: sum / n, worstMs: sorted[0]!, workMs };
}

/** The enemy mix: mostly mites (swarmlings and creatures), some raiders, a few warlords. */
export const MIX: readonly { type: string; share: number }[] = [
  { type: "hostile.swarmling", share: 0.35 },
  { type: "hostile.creature", share: 0.25 },
  { type: "hostile.raider_humanoid", share: 0.3 },
  { type: "hostile.boss_armoured", share: 0.1 },
];

/** Type of the i-th enemy, spreading MIX evenly (so every step keeps the same mix). */
export function typeAt(i: number): string {
  let f = ((i * 0.6180339887) % 1);
  for (const m of MIX) { if (f < m.share) return m.type; f -= m.share; }
  return MIX[0]!.type;
}

/** Plain-text results table Doug can screenshot. */
export function resultsTable(rows: readonly StepResult[], device: string): string {
  const pad = (s: string, n: number) => s.padStart(n);
  const lines = [`Enemy stress results · ${device}`, "", `${pad("Live", 5)} ${pad("Avg fps", 8)} ${pad("1% low", 8)} ${pad("Avg ms", 8)} ${pad("Worst ms", 9)} ${pad("Work ms", 8)}`];
  for (const r of rows) lines.push(`${pad(String(r.live), 5)} ${pad(r.avgFps.toFixed(1), 8)} ${pad(r.low1Fps.toFixed(1), 8)} ${pad(r.avgMs.toFixed(1), 8)} ${pad(r.worstMs.toFixed(1), 9)} ${pad(r.workMs.toFixed(1), 8)}`);
  return lines.join("\n");
}
