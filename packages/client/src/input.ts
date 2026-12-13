import { FP, type Input } from "@fo/sim";
import { screenToWorld } from "@fo/render-3d";

// Floating virtual joystick (drag anywhere on the stage) and arrow/WASD keys, both turned
// into one fixed-point direction per tick. The maths is pure so it is unit tested. Both
// read in screen directions and turn them to the world with the camera (screenToWorld).

export const JOY_DEAD = 6;
export const JOY_SAT = 50;
/** Drag distance beyond which the joystick base follows the finger. */
export const JOY_FOLLOW = 70;
/** A tap: released within this many px of where it went down... */
export const TAP_PX = 8;
/** ...and within this many ms. */
export const TAP_MS = 250;

/** Whether a press was a tap (inspect) rather than a joystick drag. */
export const isTap = (maxMove: number, ms: number): boolean => maxMove < TAP_PX && ms < TAP_MS;

/** Drag offset in CSS px to a fixed-point direction: zero inside the dead zone, full at saturation. */
export function joystickVector(dx: number, dy: number, dead = JOY_DEAD, sat = JOY_SAT): Input {
  const m = Math.hypot(dx, dy);
  if (!(m >= dead)) return { dx: 0, dy: 0 };
  const k = Math.min(1, m / sat) / m;
  // trunc toward zero keeps the magnitude at or below FP
  return { dx: Math.trunc(dx * k * FP) || 0, dy: Math.trunc(dy * k * FP) || 0 };
}

/** Knob offset for drawing: the drag clamped to the saturation radius. */
export function knobOffset(dx: number, dy: number, sat = JOY_SAT): { x: number; y: number } {
  const m = Math.hypot(dx, dy);
  if (m <= sat || m === 0) return { x: dx, y: dy };
  return { x: (dx * sat) / m, y: (dy * sat) / m };
}

export interface KeyState { left: boolean; right: boolean; up: boolean; down: boolean }

/** Arrow/WASD keys to a unit fixed-point direction (diagonals normalised). */
export function keysVector(k: KeyState): Input {
  const x = (k.right ? 1 : 0) - (k.left ? 1 : 0);
  const y = (k.down ? 1 : 0) - (k.up ? 1 : 0);
  if (x === 0 && y === 0) return { dx: 0, dy: 0 };
  const m = Math.hypot(x, y);
  return { dx: Math.trunc((x / m) * FP) || 0, dy: Math.trunc((y / m) * FP) || 0 };
}

/** A screen-direction input to the world direction under the turned camera (trunc keeps it within FP). */
export function toWorld(v: Input): Input {
  if (!v.dx && !v.dy) return v;
  const w = screenToWorld(v.dx, v.dy);
  return { dx: Math.trunc(w.x) || 0, dy: Math.trunc(w.y) || 0 };
}

const KEYMAP: Record<string, keyof KeyState> = {
  arrowleft: "left", a: "left", arrowright: "right", d: "right",
  arrowup: "up", w: "up", arrowdown: "down", s: "down",
};

/** DOM side: pointer and keyboard listeners plus the joystick visuals. */
export class InputController {
  private keys: KeyState = { left: false, right: false, up: false, down: false };
  private pointer: number | null = null;
  private ox = 0;
  private oy = 0;
  private x = 0;
  private y = 0;
  private readonly base: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly off: (() => void)[] = [];
  private downAt = 0;
  private maxMove = 0;
  /** When false, input reads as zero and the joystick is hidden (menus open). */
  enabled = false;
  /** A tap on the stage (stage CSS px); the joystick ignores it. */
  onTap: ((x: number, y: number) => void) | null = null;
  /** A steering finger went down or came up (play records). */
  onDrag: ((on: boolean) => void) | null = null;
  private dragging = false;

  constructor(private readonly stage: HTMLElement) {
    const doc = stage.ownerDocument;
    this.base = doc.createElement("div");
    this.base.className = "joy-base";
    this.knob = doc.createElement("div");
    this.knob.className = "joy-knob";
    this.base.appendChild(this.knob);
    stage.appendChild(this.base);
    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions): void => {
      el.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    on(stage, "pointerdown", (e) => {
      if (!this.enabled || this.pointer !== null) return;
      // story taps too: capturing here retargets their click to the stage, so a line never advances
      if ((e.target as HTMLElement).closest(".overlay, button, .hud, .story-layer")) return;
      this.pointer = e.pointerId;
      const r = stage.getBoundingClientRect();
      this.ox = this.x = e.clientX - r.left;
      this.oy = this.y = e.clientY - r.top;
      this.downAt = e.timeStamp || performance.now();
      this.maxMove = 0;
      try { stage.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      this.draw();
      e.preventDefault();
    }, { passive: false });
    on(stage, "pointermove", (e) => {
      if (e.pointerId !== this.pointer) return;
      const r = stage.getBoundingClientRect();
      this.x = e.clientX - r.left;
      this.y = e.clientY - r.top;
      this.maxMove = Math.max(this.maxMove, Math.hypot(this.x - this.ox, this.y - this.oy));
      // floating base: dragging past the rim pulls the base along, so reversing is instant
      const dx = this.x - this.ox, dy = this.y - this.oy, m = Math.hypot(dx, dy);
      if (m > JOY_FOLLOW) { this.ox = this.x - (dx / m) * JOY_FOLLOW; this.oy = this.y - (dy / m) * JOY_FOLLOW; }
      this.draw();
    });
    const end = (e: PointerEvent, cancelled: boolean): void => {
      if (e.pointerId !== this.pointer) return;
      this.pointer = null;
      this.draw();
      if (!cancelled && this.enabled && isTap(this.maxMove, (e.timeStamp || performance.now()) - this.downAt)) this.onTap?.(this.ox, this.oy);
    };
    on(stage, "pointerup", (e) => end(e, false));
    on(stage, "pointercancel", (e) => end(e, true));
    const win = doc.defaultView ?? window;
    on(win, "keydown", (e) => {
      const k = KEYMAP[(e as KeyboardEvent).key.toLowerCase()];
      if (k) { this.keys[k] = true; if (this.enabled) e.preventDefault(); }
    });
    on(win, "keyup", (e) => {
      const k = KEYMAP[(e as KeyboardEvent).key.toLowerCase()];
      if (k) this.keys[k] = false;
    });
    on(win, "blur", () => { this.keys = { left: false, right: false, up: false, down: false }; this.pointer = null; this.draw(); });
  }

  read(): Input {
    if (!this.enabled) return { dx: 0, dy: 0 };
    return toWorld(this.pointer !== null ? joystickVector(this.x - this.ox, this.y - this.oy) : keysVector(this.keys));
  }

  release(): void {
    this.pointer = null;
    this.keys = { left: false, right: false, up: false, down: false };
    this.draw();
  }

  private draw(): void {
    const on = this.pointer !== null && this.enabled;
    if (on !== this.dragging) { this.dragging = on; this.onDrag?.(on); }
    this.base.style.display = on ? "block" : "none";
    if (!on) return;
    this.base.style.transform = `translate(${this.ox}px, ${this.oy}px)`;
    const k = knobOffset(this.x - this.ox, this.y - this.oy);
    this.knob.style.transform = `translate(${k.x}px, ${k.y}px)`;
  }

  dispose(): void {
    for (const f of this.off) f();
    this.base.remove();
  }
}
