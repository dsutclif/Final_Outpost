import { FP, type State } from "@fo/sim";
import type { ShownModel } from "@fo/render-3d";
import type { StoryAction, StoryCue } from "@fo/skins";

// The presentation log (outpost-ops#566): what was on screen when each story cue fired, so two plays can be compared ("the same play
// every time"). Per cue: when it fired, each model it puts on stage, whether that model's file was in and the model drawn on the
// first frame after, when it was first drawn, and how far it was drawn from where the sim has it. Dev and test builds only.

export interface PresentItem {
  /** Renderer key: "player", "r:<resident>", "h:<hostile>", "c:<customer>", "vehicle:<id>". */
  key: string;
  /** The model's id; null while nothing says which it will be. */
  model: string | null;
  /** On the first frame after the cue: the model's file was in, and the model (not a stand-in) was drawn. */
  loaded: boolean;
  drawn: boolean;
  /** Ms from the cue to the first frame it was drawn; null while it has not been. */
  drawnMs: number | null;
  /** Drawn against sim place, world units: on the first frame it was drawn, and the most since. Null without a sim place. */
  dist: number | null;
  maxDist: number | null;
}
export interface PresentRow { cue: string; n: number; tick: number; ms: number; items: PresentItem[] }

/** A cue's models are watched this long after it fires. */
export const WATCH_MS = 10_000;

export interface PresentSource {
  /** The renderer's word on a key. */
  shown(key: string): ShownModel | null;
  castKey(who: string, st: State): string | null;
  customerOf(who: string): number | null;
}

/** The renderer keys of the figures and vehicles a cue puts on stage (voices and buildings have none). */
export function cueKeys(actions: readonly StoryAction[], src: Pick<PresentSource, "castKey" | "customerOf">, st: State): string[] {
  const out = new Set<string>();
  const who = (w: string | undefined): void => {
    if (w === undefined) return;
    const c = src.customerOf(w), k = src.castKey(w, st) ?? (c === null ? null : `c:${c}`);
    if (k) out.add(k);
  };
  for (const a of actions) {
    if ("vehicle" in a) { out.add(`vehicle:${a.vehicle}`); who(a.rider); }
    else if ("walk" in a) who(a.walk);
    else if ("stage" in a) who(a.stage);
    else if ("line" in a || "crew" in a) who(a.who);
  }
  return [...out];
}

function simAt(key: string, st: State): { x: number; y: number } | null {
  const id = Number(key.slice(2));
  const p = key === "player" ? st.player.pos
    : key.startsWith("r:") ? st.residents.find((r) => r.id === id)?.pos
    : key.startsWith("h:") ? (st.hostiles.find((h) => h.id === id) ?? st.fleeing?.find((h) => h.id === id))?.pos
    : key.startsWith("c:") ? (st.sales?.queue.find((c) => c.id === id) ?? st.sales?.leaving.find((c) => c.id === id))?.pos : undefined;
  return p ? { x: p.x / FP, y: p.y / FP } : null;
}

export class PresentLog {
  readonly rows: PresentRow[] = [];
  private fresh = new Set<PresentRow>();
  private readonly from: number;

  constructor(private readonly src: PresentSource, private readonly now: () => number) { this.from = now(); }

  cue(c: StoryCue, st: State): void {
    const row: PresentRow = {
      cue: c.id ?? JSON.stringify(c.on), n: this.rows.length, tick: st.tick, ms: Math.round(this.now() - this.from),
      items: cueKeys(c.do, this.src, st).map((key) => ({ key, model: null, loaded: false, drawn: false, drawnMs: null, dist: null, maxDist: null })),
    };
    this.rows.push(row);
    this.fresh.add(row);
  }

  /** Once a frame, after the renderer has drawn. */
  frame(st: State): void {
    const ms = this.now() - this.from;
    for (const row of this.rows) {
      const first = this.fresh.has(row);
      if (!first && ms - row.ms > WATCH_MS) continue;
      for (const it of row.items) {
        const s = this.src.shown(it.key);
        it.model = s?.model ?? it.model;
        if (first) { it.loaded = !!s?.loaded; it.drawn = !!s?.drawn; }
        if (!s?.drawn) continue;
        it.drawnMs ??= Math.round(ms - row.ms);
        const p = s.at && simAt(it.key, st);
        if (!s.at || !p) continue;
        const d = Math.round(Math.hypot(s.at.x - p.x, s.at.z - p.y) * 10) / 10;
        it.dist ??= d;
        it.maxDist = Math.max(it.maxDist ?? 0, d);
      }
    }
    this.fresh.clear();
  }
}
