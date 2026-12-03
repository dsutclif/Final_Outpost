import { FP, blockedAt, type Compiled, type State, type Vec } from "@fo/sim";

// Movement: straight-line steering when the way is clear, otherwise a coarse grid A* around
// blocked zones, built wall sections and the core (gates are passable, so a target across a
// line routes through the nearest gate on its own). Pads the bot does not want to pay are soft
// obstacles: the path avoids them unless there is no other way.

export interface Circle { x: number; y: number; r: number }

const CELL = 8 * FP;
const PROBE = 5 * FP;
const AVOID_COST = 80;

export class Nav {
  readonly w: number;
  readonly h: number;
  private blocked: Uint8Array;
  /** Connected-component label per free cell (0 = blocked). */
  private label: Int32Array;
  private key = "";
  private pathKey = "";
  private path: Vec[] = [];

  constructor(private readonly cp: Compiled) {
    this.w = Math.ceil(cp.map.w / CELL);
    this.h = Math.ceil(cp.map.h / CELL);
    this.blocked = new Uint8Array(this.w * this.h);
    this.label = new Int32Array(this.w * this.h);
  }

  /** Rebuild the blocked grid when walls or zones change. Cheap to call every tick. */
  refresh(st: State): void {
    let k = "";
    // a rockslide being dug shrinks: its rect is part of the key
    for (const z of st.zones) k += (z.cleared ? "1" : "0") + (z.digEdge !== undefined ? `${z.rect.x},${z.rect.y},${z.rect.w},${z.rect.h};` : "");
    for (const l of st.barriers) for (const s of l.sections) k += s.built ? "1" : "0";
    if (k === this.key) return;
    this.key = k;
    this.pathKey = "";
    const cp = this.cp, r = cp.player.radius;
    const coreR = cp.player.walkThrough ? 0 : cp.core.exclusion + 6 * FP;
    for (let j = 0; j < this.h; j++) {
      for (let i = 0; i < this.w; i++) {
        const x = i * CELL + CELL / 2, y = j * CELL + CELL / 2;
        let b = x < r || y < r || x > cp.map.w - r || y > cp.map.h - r;
        if (!b) {
          const dx = x - st.core.pos.x, dy = y - st.core.pos.y;
          b = dx * dx + dy * dy < coreR * coreR;
        }
        if (!b) b = blockedAt(st, cp, x, y) || blockedAt(st, cp, x + PROBE, y) || blockedAt(st, cp, x - PROBE, y)
          || blockedAt(st, cp, x, y + PROBE) || blockedAt(st, cp, x, y - PROBE);
        this.blocked[j * this.w + i] = b ? 1 : 0;
      }
    }
    this.labelComponents();
  }

  private labelComponents(): void {
    const W = this.w, N = W * this.h;
    this.label.fill(0);
    const q = new Int32Array(N);
    let next = 0;
    for (let s = 0; s < N; s++) {
      if (this.blocked[s] || this.label[s]) continue;
      next++;
      let head = 0, tail = 0;
      q[tail++] = s; this.label[s] = next;
      while (head < tail) {
        const c = q[head++]!;
        const ci = c % W, cj = Math.floor(c / W);
        if (ci > 0) this.visit(c - 1, next, q, tail) && tail++;
        if (ci < W - 1) this.visit(c + 1, next, q, tail) && tail++;
        if (cj > 0) this.visit(c - W, next, q, tail) && tail++;
        if (cj < this.h - 1) this.visit(c + W, next, q, tail) && tail++;
      }
    }
  }

  private visit(n: number, lab: number, q: Int32Array, tail: number): boolean {
    if (this.blocked[n] || this.label[n]) return false;
    this.label[n] = lab;
    q[tail] = n;
    return true;
  }

  cellOf(p: Vec): number {
    const i = Math.min(this.w - 1, Math.max(0, Math.floor(p.x / CELL)));
    const j = Math.min(this.h - 1, Math.max(0, Math.floor(p.y / CELL)));
    return j * this.w + i;
  }

  center(c: number): Vec {
    return { x: (c % this.w) * CELL + CELL / 2, y: Math.floor(c / this.w) * CELL + CELL / 2 };
  }

  isBlocked(p: Vec): boolean {
    return this.blocked[this.cellOf(p)] === 1;
  }

  /** Nearest free point to p (p itself when free). */
  free(p: Vec): Vec {
    if (!this.isBlocked(p)) return p;
    const c0 = this.cellOf(p);
    const i0 = c0 % this.w, j0 = Math.floor(c0 / this.w);
    for (let rad = 1; rad < 40; rad++) {
      let best = -1, bd = Infinity;
      for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== rad) continue;
        const i = i0 + di, j = j0 + dj;
        if (i < 0 || j < 0 || i >= this.w || j >= this.h) continue;
        const c = j * this.w + i;
        if (this.blocked[c]) continue;
        const d = di * di + dj * dj;
        if (d < bd) { bd = d; best = c; }
      }
      if (best >= 0) return this.center(best);
    }
    return p;
  }

  /** Clear straight line from a to b: no blocked cell and no avoided pad circle (unless an end is inside it). */
  los(a: Vec, b: Vec, avoid: readonly Circle[]): boolean {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    const n = Math.ceil(len / (4 * FP));
    for (let k = 1; k <= n; k++) {
      const p = { x: a.x + (dx * k) / n, y: a.y + (dy * k) / n };
      if (this.blocked[this.cellOf(p)]) return false;
    }
    for (const c of avoid) {
      if (inCircle(a, c) || inCircle(b, c)) continue;
      if (segCircle(a, b, c)) return false;
    }
    return true;
  }

  /** The point to steer at this tick on the way to target. */
  waypoint(from: Vec, target: Vec, avoid: readonly Circle[]): Vec {
    const goal = this.free(target);
    if (this.los(from, goal, avoid)) return goal === target ? target : goal;
    if (!this.reachable(from, goal)) return goal;
    const gc = this.cellOf(goal);
    const key = `${gc}|${avoid.map((c) => `${c.x},${c.y}`).join(";")}`;
    if (key !== this.pathKey || this.path.length === 0 || !this.onPath(from)) {
      this.path = this.astar(from, goal, avoid);
      this.pathKey = key;
    }
    // Drop nodes already reached.
    while (this.path.length > 1) {
      const q = this.path[0]!, dx = q.x - from.x, dy = q.y - from.y;
      if (dx * dx + dy * dy > (5 * FP) * (5 * FP)) break;
      this.path.shift();
    }
    if (this.path.length === 0) return goal;
    // Drop nodes already passed, then aim at the farthest node still in sight.
    let best = 0;
    for (let k = 0; k < this.path.length && k < 14; k++) if (this.los(from, this.path[k]!, avoid)) best = k;
    if (best > 0) this.path.splice(0, best);
    return this.path[0]!;
  }

  /**
   * The whole walk from `from` to `to` as a few corner points (ending at `to`, start excluded):
   * the grid path pulled tight so it only bends where a wall is in the way. For guide arrows; the
   * steering path above is left alone.
   */
  route(from: Vec, to: Vec): Vec[] {
    const goal = this.free(to);
    if (this.los(from, goal, [])) return [goal];
    if (!this.reachable(from, goal)) return [goal];
    const raw = this.astar(from, goal, []);
    if (raw.length === 0) return [goal];
    const out: Vec[] = [];
    let at = from, i = 0;
    while (i < raw.length) {
      let k = i;
      for (let j = raw.length - 1; j > i; j--) if (this.los(at, raw[j]!, [])) { k = j; break; }
      at = raw[k]!;
      out.push(at);
      i = k + 1;
    }
    return out;
  }

  private onPath(p: Vec): boolean {
    for (let k = 0; k < this.path.length && k < 6; k++) {
      const q = this.path[k]!;
      const dx = q.x - p.x, dy = q.y - p.y;
      if (dx * dx + dy * dy < (40 * FP) * (40 * FP)) return true;
    }
    return false;
  }

  // Scratch for astar, reused across calls: a call stamps the cells it touches with `gen`, so nothing is refilled.
  private gen = 0;
  private seen = new Int32Array(0);
  private closed = new Int32Array(0);
  private g = new Float64Array(0);
  private prev = new Int32Array(0);
  private readonly heap = new Heap();

  private astar(from: Vec, goal: Vec, avoid: readonly Circle[]): Vec[] {
    const W = this.w, H = this.h, N = W * H;
    if (this.seen.length !== N) {
      this.seen = new Int32Array(N); this.closed = new Int32Array(N);
      this.g = new Float64Array(N); this.prev = new Int32Array(N); this.gen = 0;
    }
    const gen = ++this.gen, seen = this.seen, closed = this.closed, g = this.g, prev = this.prev, blocked = this.blocked;
    const start = this.cellOf(this.free(from)), end = this.cellOf(goal);
    const heap = this.heap;
    heap.clear();
    const ei = end % W, ej = (end - ei) / W;
    const na = avoid.length;
    seen[start] = gen; g[start] = 0; prev[start] = -1;
    heap.push(start, 10 * Math.max(Math.abs((start % W) - ei), Math.abs(Math.floor(start / W) - ej))
      + 4 * Math.min(Math.abs((start % W) - ei), Math.abs(Math.floor(start / W) - ej)));
    while (heap.size > 0) {
      const c = heap.pop();
      if (closed[c] === gen) continue;
      closed[c] = gen;
      if (c === end) break;
      const ci = c % W, cj = (c - ci) / W;
      const gc = g[c]!;
      for (let dj = -1; dj <= 1; dj++) {
        const j = cj + dj;
        if (j < 0 || j >= H) continue;
        for (let di = -1; di <= 1; di++) {
          if (di === 0 && dj === 0) continue;
          const i = ci + di;
          if (i < 0 || i >= W) continue;
          const n = j * W + i;
          if (blocked[n] || closed[n] === gen) continue;
          const diag = di !== 0 && dj !== 0;
          // No corner cutting past a blocked cell.
          if (diag && (blocked[cj * W + i] || blocked[j * W + ci])) continue;
          let soft = 0;
          if (na > 0) {
            const px = i * CELL + CELL / 2, py = j * CELL + CELL / 2;
            for (let k = 0; k < na; k++) {
              const a = avoid[k]!, dx = px - a.x, dy = py - a.y;
              if (dx * dx + dy * dy < a.r * a.r) { soft = AVOID_COST; break; }
            }
          }
          const ng = gc + (diag ? 14 : 10) + soft;
          if (seen[n] !== gen || ng < g[n]!) {
            seen[n] = gen; g[n] = ng; prev[n] = c;
            const hi = Math.abs(i - ei), hj = Math.abs(j - ej);
            heap.push(n, ng + 10 * Math.max(hi, hj) + 4 * Math.min(hi, hj));
          }
        }
      }
    }
    if ((seen[end] !== gen || prev[end] === -1) && end !== start) return [];
    const out: Vec[] = [];
    for (let c = end; c !== -1 && c !== start; c = prev[c]!) out.push(this.center(c));
    out.reverse();
    if (out.length > 0) out[out.length - 1] = goal;
    return out;
  }

  /** Grid reachability from a point, for "can the bot get there at all" questions. */
  reachable(from: Vec, to: Vec): boolean {
    return this.label[this.cellOf(this.free(from))] === this.label[this.cellOf(this.free(to))];
  }
}

const inCircle = (p: Vec, c: Circle): boolean => {
  const dx = p.x - c.x, dy = p.y - c.y;
  return dx * dx + dy * dy < c.r * c.r;
};

function segCircle(a: Vec, b: Vec, c: Circle): boolean {
  const abx = b.x - a.x, aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  let t = len2 === 0 ? 0 : ((c.x - a.x) * abx + (c.y - a.y) * aby) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const px = a.x + abx * t - c.x, py = a.y + aby * t - c.y;
  return px * px + py * py < c.r * c.r;
}

/** Binary min-heap of (cell, priority) on reused typed arrays; the sift rules are fixed so A* is deterministic. */
class Heap {
  private c = new Int32Array(256);
  private p = new Float64Array(256);
  private n = 0;
  get size(): number { return this.n; }
  clear(): void { this.n = 0; }
  push(cell: number, pr: number): void {
    if (this.n === this.c.length) {
      const c2 = new Int32Array(this.n * 2), p2 = new Float64Array(this.n * 2);
      c2.set(this.c); p2.set(this.p); this.c = c2; this.p = p2;
    }
    const c = this.c, p = this.p;
    let i = this.n++;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (p[up]! <= pr) break;
      c[i] = c[up]!; p[i] = p[up]!; i = up;
    }
    c[i] = cell; p[i] = pr;
  }
  pop(): number {
    const c = this.c, p = this.p;
    const top = c[0]!;
    const n = --this.n;
    const lc = c[n]!, lp = p[n]!;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i, mp = lp;
        if (l < n && p[l]! < mp) { m = l; mp = p[l]!; }
        if (r < n && p[r]! < mp) { m = r; mp = p[r]!; }
        if (m === i) break;
        c[i] = c[m]!; p[i] = p[m]!; i = m;
      }
      c[i] = lc; p[i] = lp;
    }
    return top;
  }
}
