// Bot-only decision log (outpost-ops#538): why the bot chose each action it took. Opt-in: nothing is built unless a sink is attached
// (Brain.onDecision, or BotOptions.onDecision on playBot). It only reads; a run with a sink plays exactly as one without.
// The `decision` shape is the contract with the shared player/bot records; do not change it here alone.

export interface Decision {
  /** The scoring rule that offered the chosen task, in plain words. */
  rule: string;
  /** The build-plan step the task serves, when it serves one. */
  planStep?: string;
  reason: string;
  score: number;
  /** The best other task on offer at the same moment ("wait" never counts). */
  runnerUp?: { rule: string; score: number };
  /** The choice relied on knowledge a player does not have (level data, hidden pads or contents, waves to come). */
  usedLevelData: boolean;
}

export interface DecisionRecord {
  /** Tick the decision was made; the bot starts on it after its reaction delay. */
  tick: number;
  action: string;
  decision: Decision;
}

export type DecisionSink = (r: DecisionRecord) => void;

/** One plain sentence per action, for reading a run by eye. */
export function describeDecision(r: DecisionRecord, ticksPerSecond: number): string {
  const s = Math.floor(r.tick / ticksPerSecond), d = r.decision;
  const at = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const step = d.planStep ? ` Plan step: ${d.planStep}.` : "";
  const next = d.runnerUp ? ` Next best: ${d.runnerUp.rule} (${Math.round(d.runnerUp.score)}).` : "";
  const data = d.usedLevelData ? " [uses knowledge a player does not have]" : "";
  return `${at}  ${r.action} because ${d.reason}. Rule: ${d.rule} (${Math.round(d.score)}).${step}${next}${data}`;
}
