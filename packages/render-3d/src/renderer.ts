import { LOOK, PLOT, modelScaleFor, content as defaultContent, type Content, type Manifest } from "@fo/content";
import { FP, TPS, beltEnds, commanderBeingHealed, commanderDownLeft, downLeft, lyingDown, padCost, compile, safeRadius, type Compiled, type CustomerState, type SimEvent, type State } from "@fo/sim";
import { floaterText, hintText, mix, nameOf, purposeOf, uiText, workerName, workerPurpose, type Skin, type WorkerVars } from "@fo/skins";
import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  Color,
  InstancedMesh,
  DataTexture,
  Frustum,
  ExtrudeGeometry,
  KeepStencilOp,
  NotEqualStencilFunc,
  Group,
  AdditiveBlending,
  NormalBlending,
  DoubleSide,
  Matrix4,
  Material,
  Mesh,
  MeshBasicMaterial,
  type SkinnedMesh,
  MeshLambertMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  RGBAFormat,
  ACESFilmicToneMapping,
  Object3D,
  PCFShadowMap,
  PointLight,
  Quaternion,
  Shape,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Sprite,
  type Light,
  SRGBColorSpace,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderer,
  type BufferGeometry,
  type Camera as ThreeCamera,
  type ColorSpace,
  type ShadowMapType,
  type ToneMapping,
} from "three";
import { lookFor, type Anim, type Look } from "./assets/characters.js";
import { disposeGeo, getAnchor, mesh, model, type BuildCtx, type Model } from "./assets/common.js";
import { createBuildCtx, disposeBuildCtx } from "./assets/context.js";
import { buildTurret } from "./assets/buildings.js";
import { markOccluder } from "./materials.js";
import { commanderFall, leftFallSpot, type FallSpot } from "./commanderFall.js";
import { GuardCorpses } from "./guardCorpses.js";
import { converterCue, padPulse } from "./converterCue.js";
import { PAD_FILL_STEPS, padFillStep, padPinFillKey } from "./padring.js";
import { FALL_CAM_IN, FALL_CAM_OUT, FALL_LEAD, FALL_PITCH, FALL_ZOOM, ROLL_S, helmetMiddle, rollPose, wearHelmet, type Pose } from "./scene/fallstage.js";
import { applyMeshy, gateDoorFit, loadMeshy, meshyRig, meshyBase, meshyBelt, meshyBeltTop, meshyBounds, meshyEntries, meshyIdsFor, meshyGeometry, meshyScene, meshyTools, type MeshyEntry } from "./assets/meshy.js";
import { buildModel, hasModel } from "./assets/registry.js";
import { BELT_TOP, buildCrateGeo } from "./assets/props.js";
import { PadIcons, buildIcon, hireIcon, resourceIcon } from "./scene/padicons.js";
import { buildRubble, buildTerrain, buildWallPanel, buildBarrierDash, hash01 } from "./assets/scatter.js";
import { type FallScene, type LiveLook, type StoryPresentation, type AlertMark, type Camera, type CoachMark, type GpuBytes, type GpuFacts, type GuideMark, type RenderStats, type Renderer, type ShownModel } from "./contract.js";
import { ContextWatch, gpuFacts } from "./gpuFacts.js";
import { dropContext, gpuBytes, liveContexts, trackContext } from "./gpuBytes.js";
import { GeoBuilder, ROCKS } from "./geom.js";
import { ghostSpec, type GhostSpec } from "./ghost.js";
import { Interp, type V } from "./interp.js";
import { turnToward, yawTo } from "./facing.js";
import { DomCoach, DomPointers, injectStyle, type PointerTarget } from "./scene/dom.js";
import { Fx } from "./scene/fx.js";
import { GroundMarks } from "./scene/groundmarks.js";
import { createCoreSpirit, createSpiritPortrait, type CoreSpirit, type SpiritPortrait } from "./scene/corespirit.js";
import { StoryLights, nightFloor, storyLightColors, storyLighting } from "./scene/storylights.js";
import { StoryPresent } from "./scene/storypresent.js";
import { Environment, SLAB_TOP, type Road, type Site } from "./scene/environment.js";
import { Rigged } from "./scene/rigged.js";
import { viewFrustum } from "./scene/animCull.js";
import { characterHeadScreen, collectDebugScene, type DebugScene } from "./probe.js";
import { LOOK_TUNE, LookTest } from "./lookTest.js";
import { Batch, Blobs, Crowd } from "./scene/instancing.js";
import { Items } from "./scene/items.js";
import { ItemIcons } from "./scene/itemicons.js";
import { Labels, drawIcon, drawResIcon, roundRect, FONT, type CanvasMaker, type LabelArt } from "./scene/labels.js";
import { heldJob, padLockReason } from "./padlock.js";
import { resToken, type Tokens } from "./tokens.js";
import { cameraPose, followStep, type FrameOpts } from "./camframe.js";
import { ART_M, BUILD_K, CHAR_K, DRONE_K, FOV_DEG, ITEM_K, LABEL_VIEW_W, PITCH_DEG, TEXT, TIERS, YAW_DEG, viewWFor, textSprite, type QualityTier } from "./units.js";

/** Shelf items keep their pre-R3 size so they still fit the kiosk crates. */
/** How far the old orange pod's hatch hangs open on its hinge, radians (a Halcyon lander pod opened from inside long ago). */
const DECOY_LID = 1.35;
const SHELF_K = 1.05 / ITEM_K;

/** The subset of WebGLRenderer the 3D renderer uses; tests inject a fake (no WebGL in Node). */
export interface GLLike {
  domElement: HTMLCanvasElement;
  info: { render: { calls: number; triangles: number }; memory?: { geometries: number; textures: number }; programs?: ArrayLike<unknown> | null };
  properties?: { get(o: unknown): unknown };
  shadowMap: { enabled: boolean; type: ShadowMapType };
  outputColorSpace: ColorSpace;
  toneMapping: ToneMapping;
  toneMappingExposure: number;
  setPixelRatio(r: number): void;
  setSize(w: number, h: number, updateStyle?: boolean): void;
  render(scene: Scene, camera: ThreeCamera): void;
  /** Builds shader programs ahead of use (three's WebGLRenderer has it; test fakes may not). */
  compile?(scene: Object3D, camera: ThreeCamera, targetScene?: Scene | null): unknown;
  compileAsync?(scene: Object3D, camera: ThreeCamera, targetScene?: Scene | null): Promise<unknown>;
  /** Releases the WebGL context at once; dispose() alone leaves it to the garbage collector (three's has it; fakes may not). */
  forceContextLoss?(): void;
  dispose(): void;
}

/** Per-session graphics counters for the probe: contexts opened, contexts released, and what each level load compiled. */
export interface GLLog { opened: number; closed: number; loads: { programs: number; geometries: number; textures: number }[] }
export function glLog(): GLLog {
  const g = globalThis as { __foGlLog?: GLLog };
  return (g.__foGlLog ??= { opened: 0, closed: 0, loads: [] });
}

export interface Renderer3DOptions {
  now?: () => number;
  dpr?: () => number;
  content?: Content;
  quality?: QualityTier;
  /** Look test (?look=1): image-based light, bloom, dynamic full-retina resolution. */
  look?: boolean;
  /** WebGL factory; defaults to three's WebGLRenderer on the given canvas. */
  createGL?: (canvas: HTMLCanvasElement) => GLLike;
}

interface PadInfo { id: string; kind: "hire" | "build"; cost: Record<string, number>; label: string; big: boolean; what: string; site?: V; worker?: { vars: WorkerVars; res?: string }; targetType?: string; requiresPad?: string; requiresCoreLevel?: number; goal?: boolean; target?: string }

/** Pad label art: canvas height with one and two rows of cost pills, pills per row, world height of one row. */
/** Order bubble sprite height (world): font 56 px on a 180 px canvas; ORDER_H_OLD is the first design (font 52 on 120), whose tail tip the new one keeps. */
const ORDER_H = textSprite(TEXT.main, 56, 180), ORDER_H_OLD = textSprite(TEXT.main, 52, 120);
/** Floating pin height in label units: half the old 5, so a quarter of the area. */
const PIN_SIZE = 2.5;
const PAD_ART_H = 132, PAD_ART_H2 = 208, PAD_PER_ROW = 3, PAD_LABEL_H = textSprite(TEXT.main, 44, PAD_ART_H), PAD_LOCK_H = 54;
/** Height of the flat pad decals (world units); anything loose on the ground that can lie on a pad sits above it. */
const DECAL_Y = 2.4;
/** Pad label canvas height: the (optional) name, the lock reason, then one or two rows of cost pills. */
function padArtH(named: boolean, rows: number, lock: boolean): number {
  const top = named ? 48 + (lock ? PAD_LOCK_H : 0) : lock ? 58 : 4;
  return top + (rows === 2 ? 144 : 68) + (named ? 16 : 8);
}
/** Back-stack columns per row behind the hero before a second row starts. */
const BACK_PER_ROW = 3;
/** Drone: size against a character, hover height, and the four rotor mounts [x, z] / height (drone-model art metres). */
const DRONE_HOVER = 0.9;
const DRONE_ROTOR_Y = 0.285;
/** Drone.glb has its muzzle and chin gun on -X; a quarter turn puts them at the +Z front every model flies toward. */
const DRONE_FRONT_YAW = Math.PI / 2;
const DRONE_ROTORS: readonly (readonly [number, number])[] = [[0.22, 0.37], [-0.22, 0.37], [0.22, -0.37], [-0.22, -0.37]];
/** Kinds whose models are kept ready-built and copied on placement (#23): buildings, nodes, pods, pad plates; never characters or items. */
const KEEPABLE = /^(sink|conv|struct|node|capture|pad)./;
/** Events that put something new up: their frame builds models itself, so it prepares none ahead. */
const BUSY_EVENTS = new Set(["built", "hired", "unlocked", "core_upgraded", "level_end"]);
/** Time a frame may spend preparing models ahead (ms); one is always allowed, so a slow phone still gets through the list. */
const KEEP_BUDGET_MS = 6;
/** Spare label canvases kept made ahead (scene/labels.ts pool). */
const LABEL_SPARES = 24;
/** Decor that looks like scrap: left out where scrap heaps can be picked over. */
const SCRAP_DECOR: ReadonlySet<string> = new Set(["decor.ship_scrap", "decor.ship_wreck", "decor.scrap_field"]);

/** Story handle before init: every call is dropped. */
/** How far a dark core sits in the sand, in art metres. */
const CORE_BURIED = 0.9;

const NO_STORY: StoryPresentation = {
  dots() {}, pod() {}, light() {}, lightLevel() {}, flashLight() {}, removeLight() {}, ridgeGlow: null, tally() {}, ridge() {}, ridgeSlow() {}, ridgeFlash() {}, ghosts() {}, lighting() {}, beat() {}, solid() {}, actor() {}, actorAt: () => null, spot() {}, converse() {}, customerModel() {}, fleeingModel() {}, showDropped() {}, fall: () => Promise.resolve(false), kneel: () => Promise.resolve(false),
  spirit: { setState() {}, setStrength() {}, bloom() {}, follow() {} },
  beating: false,
  scene: null,
  kioskLit: true,
  kioskRestore: null,
};
/** Highest a big pad's floating name and price sit (art metres), whatever its blueprint's height. */
const BIG_LABEL_LIFT = 3.2;
/** Items drawn per carried column at most. */
const BACK_MAX_DRAWN = 30;

/** A placed model and its per-entity animation state. */
interface Placed { key: string; model: Model; born: number; seen: boolean; data: Record<string, unknown>; sprites: Sprite[]; extra: Object3D[] }

const PITCH = (PITCH_DEG * Math.PI) / 180, YAW = (YAW_DEG * Math.PI) / 180;
const SAFE_RING_K = 1;
/**
 * Never fade: gates belong to the (instanced, always solid) walls, belts and barriers are flat; the grow
 * dome, the warehouse and resource nodes stay solid by Doug's call (backlog R6 #5 + N7), the hero's
 * (no silhouette any more). Wall turrets are dropped at their call site. Captures (pods, crates, the recorder,
 * the helmet: anything towed or carried) and resources may hide the hero and stay solid (Doug 2026-11-07).
 */
const NO_FADE = /^(struct\.(gate|conveyor|depot)$|barrier\.|node\.|capture\.|res\.)/;
const FADE_TO = 0.28;
/**
 * What of a placed model can hide the hero (backlog R5 #4), in art units about its root: the ground
 * box and top of every mesh rising above half the hero's height, and the see-through material copies
 * swapped in while it fades (made and compiled at placement, so a fade never recompiles a shader).
 */
interface Occ { mul?: number; x0: number; x1: number; z0: number; z1: number; top: number; fade: number; on: boolean; swaps: [Mesh, Material | Material[], Material | Material[]][]; see: { m: Material; a: number }[] }
const v3 = (x = 0, y = 0, z = 0): Vector3 => new Vector3(x, y, z);
const up3 = (p: Vector3, h: number): Vector3 => new Vector3(p.x, p.y + h, p.z);
const tmpM = new Matrix4(), tmpV = new Vector3(), tmpV2 = new Vector3();
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Whether the segment from (px, pz) along (dx, dz) touches the box [x0, x1] x [z0, z1] (slab test). */
function segHitsBox(px: number, pz: number, dx: number, dz: number, x0: number, x1: number, z0: number, z1: number): boolean {
  if (x0 > x1 || z0 > z1) return false;
  let t0 = 0, t1 = 1;
  for (const [p, d, lo, hi] of [[px, dx, x0, x1], [pz, dz, z0, z1]]) {
    if (Math.abs(d!) < 1e-9) { if (p! < lo! || p! > hi!) return false; continue; }
    let a = (lo! - p!) / d!, b = (hi! - p!) / d!;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    if (t0 > t1) return false;
  }
  return true;
}
const tmpBox = new Box3();
/** Meshy wall sections below half hp: darker, on top of the broken silhouette. */
const CRACKED = new Color(0.78, 0.74, 0.7);

/**
 * A wall section knocked down to a jagged top: every vertex above a ragged cut line along the
 * section drops onto it (the texture squashes there, which reads as broken edges).
 */
function crackGeo(src: BufferGeometry): BufferGeometry {
  const geo = src.clone();
  const p = geo.getAttribute("position");
  const box = src.boundingBox!, h = box.max.y - box.min.y, w = box.max.x - box.min.x;
  for (let i = 0; i < p.count; i++) {
    const u = (p.getX(i) - box.min.x) / w;
    const cut = box.min.y + h * (0.55 + 0.14 * Math.sin(u * 9.4 + 0.6) + 0.08 * Math.sin(u * 23 + 2) - 0.12 * Math.max(0, 1 - Math.abs(u - 0.62) * 6));
    if (p.getY(i) > cut) p.setY(i, cut);
  }
  geo.computeBoundingBox();
  return geo;
}

/** Tap-to-inspect: characters within this many CSS px of the tap win over buildings. */
const PICK_PX = 28;


/** three.js renderer (Contract 2). State drives every visual; events add juice only. */
/** Flat pad glyphs, centred on (x, y), about 2r across; ink outlines, light fills. */
function drawGlyph(g: CanvasRenderingContext2D, kind: string, x: number, y: number, r: number, ink: string, light: string): void {
  g.save();
  g.translate(x, y);
  g.lineJoin = "round"; g.lineCap = "round";
  g.strokeStyle = ink; g.fillStyle = light; g.lineWidth = r * 0.16;
  const box = (x0: number, y0: number, w: number, h: number, fill = light): void => { g.fillStyle = fill; g.beginPath(); g.rect(x0 * r, y0 * r, w * r, h * r); g.fill(); g.stroke(); };
  const line = (...p: number[]): void => { g.beginPath(); g.moveTo(p[0]! * r, p[1]! * r); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i]! * r, p[i + 1]! * r); g.stroke(); };
  switch (kind) {
    case "register": // till: screen on a stalk, keyed body, cash drawer
      box(-0.25, -0.95, 0.5, 0.35); line(0, -0.6, 0, -0.35);
      box(-0.8, -0.35, 1.6, 0.75);
      g.fillStyle = ink;
      for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) g.fillRect((-0.5 + i * 0.35) * r, (-0.2 + j * 0.25) * r, 0.18 * r, 0.12 * r);
      box(-0.95, 0.4, 1.9, 0.45, ink);
      break;
    case "pick": // pickaxe: handle and curved head
      line(-0.6, 0.85, 0.45, -0.45);
      g.beginPath(); g.moveTo(-0.15 * r, -0.85 * r); g.quadraticCurveTo(0.55 * r, -0.75 * r, 0.9 * r, -0.05 * r); g.lineWidth = r * 0.26; g.stroke();
      break;
    case "basket": // crop basket with leaves
      for (const a of [-0.45, 0, 0.45]) { g.beginPath(); g.ellipse(a * r, -0.45 * r, 0.18 * r, 0.38 * r, a, 0, Math.PI * 2); g.fillStyle = light; g.fill(); g.stroke(); }
      g.fillStyle = light; g.beginPath(); g.moveTo(-0.85 * r, -0.1 * r); g.lineTo(0.85 * r, -0.1 * r); g.lineTo(0.6 * r, 0.8 * r); g.lineTo(-0.6 * r, 0.8 * r); g.closePath(); g.fill(); g.stroke();
      break;
    case "wrench": // a bold open-jaw wrench: the machine operator
      g.lineWidth = r * 0.3; line(-0.6, 0.65, 0.25, -0.2);
      g.beginPath(); g.arc(0.45 * r, -0.4 * r, 0.42 * r, Math.PI * 0.95, Math.PI * 2.55); g.lineWidth = r * 0.26; g.stroke();
      break;
    case "tray": // a stack of goods with speed lines: carried from machine to kiosk
      box(-0.25, -0.75, 0.7, 0.5); box(-0.25, -0.25, 0.7, 0.5); box(-0.25, 0.25, 0.7, 0.5);
      line(-0.95, -0.4, -0.5, -0.4); line(-0.85, 0.05, -0.5, 0.05); line(-0.95, 0.5, -0.5, 0.5);
      break;
    case "crate": // crate with a forward arrow: goods moved from the warehouse
      box(-0.85, -0.5, 1.1, 1.1); line(-0.85, -0.5, 0.25, 0.6); line(0.25, -0.5, -0.85, 0.6);
      g.lineWidth = r * 0.2; line(0.35, 0.05, 0.95, 0.05); line(0.7, -0.22, 0.95, 0.05, 0.7, 0.32);
      break;
    case "shield":
      g.beginPath(); g.moveTo(0, -0.9 * r); g.lineTo(0.75 * r, -0.6 * r); g.lineTo(0.65 * r, 0.25 * r);
      g.quadraticCurveTo(0.35 * r, 0.75 * r, 0, 0.95 * r); g.quadraticCurveTo(-0.35 * r, 0.75 * r, -0.65 * r, 0.25 * r); g.lineTo(-0.75 * r, -0.6 * r);
      g.closePath(); g.fillStyle = light; g.fill(); g.stroke();
      line(0, -0.6, 0, 0.6);
      break;
    case "scope": // crosshair
      g.beginPath(); g.arc(0, 0, 0.6 * r, 0, Math.PI * 2); g.stroke();
      line(0, -0.95, 0, -0.3); line(0, 0.3, 0, 0.95); line(-0.95, 0, -0.3, 0); line(0.3, 0, 0.95, 0);
      break;
    case "cross": {
      const k = 0.27, e = 0.8;
      g.beginPath();
      for (const [px, py] of [[-k, -e], [k, -e], [k, -k], [e, -k], [e, k], [k, k], [k, e], [-k, e], [-k, k], [-e, k], [-e, -k], [-k, -k]] as const) g.lineTo(px * r, py * r);
      g.closePath(); g.fillStyle = light; g.fill(); g.stroke();
      break;
    }
    case "turret": { // a solid side-on gun turret: chamfered gun body with its barrel, a small mount block, the domed base on its plinth
      g.fillStyle = ink;
      const poly = (...p: number[]): void => { g.beginPath(); g.moveTo(p[0]! * r, p[1]! * r); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i]! * r, p[i + 1]! * r); g.closePath(); g.fill(); };
      poly(-0.62, -0.72, 0.14, -0.72, 0.2, -0.66, 0.2, -0.05, 0.14, 0, -0.62, 0, -0.72, -0.1, -0.72, -0.62);
      g.fillRect(0.14 * r, -0.5 * r, 0.76 * r, 0.21 * r);
      g.fillRect(-0.39 * r, 0.06 * r, 0.35 * r, 0.28 * r);
      poly(-0.9, 0.73, -0.66, 0.66, -0.53, 0.57, -0.4, 0.47, -0.02, 0.47, 0.12, 0.57, 0.45, 0.67, 0.45, 0.73);
      break;
    }
    case "build": // hammer: a pad that places something new
      g.lineWidth = r * 0.26; line(-0.55, 0.85, 0.35, -0.2);
      box(-0.1, -0.85, 1.0, 0.55, light); g.save(); g.restore();
      break;
    case "up": // upgrade chevrons
      g.lineWidth = r * 0.26; line(-0.65, 0.05, 0, -0.6, 0.65, 0.05); line(-0.65, 0.7, 0, 0.05, 0.65, 0.7);
      break;
    case "unlock": // open padlock
      g.beginPath(); g.arc(-0.05 * r, -0.4 * r, 0.38 * r, Math.PI, Math.PI * 1.95); g.lineWidth = r * 0.2; g.stroke();
      g.lineWidth = r * 0.16; box(-0.6, -0.1, 1.2, 0.95);
      break;
    default: // person
      g.beginPath(); g.arc(0, -0.45 * r, 0.32 * r, 0, Math.PI * 2); g.fillStyle = light; g.fill(); g.stroke();
      g.beginPath(); g.moveTo(-0.7 * r, 0.9 * r); g.quadraticCurveTo(-0.7 * r, 0.05 * r, 0, 0.05 * r); g.quadraticCurveTo(0.7 * r, 0.05 * r, 0.7 * r, 0.9 * r); g.closePath(); g.fill(); g.stroke();
  }
  g.restore();
}

/** The work clip for gathering at each node type (rigged characters); both ore nodes are crystal rock, so the pickaxe. */
const GATHER_ACT: Readonly<Record<string, string>> = {
  "node.material_source": "mine", "node.food_source": "reap", "node.fuel_deposit": "pick", "node.fuel_scrap": "mine",
};

/** The gate an attacked side's wave heads for: of that side's gates the one nearest the core, as the sim picks it. */
function attackGatePoint(cp: Compiled, sd: string): [number, number] | null {
  const core = cp.manifest.entities.find((e) => e.type === "sink.core");
  if (!core) return null;
  const [cx, cz] = core.at;
  let best: [number, number] | null = null, bd = Infinity;
  for (const e of cp.manifest.entities) {
    if (e.type !== "barrier.line") continue;
    for (const s of e.sections) {
      if (!s.gate) continue;
      const mx = (s.a[0] + s.b[0]) / 2, mz = (s.a[1] + s.b[1]) / 2, dx = mx - cx, dz = mz - cz;
      const side = Math.abs(dz) >= Math.abs(dx) ? (dz < 0 ? "n" : "s") : dx < 0 ? "w" : "e";
      if (side !== sd) continue;
      const d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = [mx, mz]; }
    }
  }
  return best;
}

/**
 * Where attackers of a side appear (sim defense.ts stepApproach, without spawnPoint's random spread): out of
 * view, defense.spawnDistance beyond the edge (#83), down the lane in line with that side's gate, else `along` (the hero's place).
 */
function spawnPointOf(cp: Compiled, sd: string, along: { x: number; y: number }): { x: number; y: number } {
  const W = cp.manifest.map.w, H = cp.manifest.map.h, y = -cp.defense.spawnDist / FP;
  const g = attackGatePoint(cp, sd);
  switch (sd) {
    case "n": return { x: g ? g[0] : along.x, y };
    case "s": return { x: g ? g[0] : along.x, y: H - y };
    case "w": return { x: y, y: g ? g[1] : along.y };
    default: return { x: W - y, y: g ? g[1] : along.y };
  }
}

/**
 * The attack roads (Batch 3): from each attacked side's gate (of its gates the one nearest the core, as the
 * sim picks it) straight out past the map edge, as wide as the lane the waves come down.
 */
function attackRoads(cp: Compiled): Road[] {
  const sides = new Set(cp.waves.flatMap((w) => w.sides));
  const W = cp.manifest.map.w, H = cp.manifest.map.h, w = Math.max(30, (cp.defense.laneHalfWidth / FP) * 2 + 16);
  const out: Road[] = [];
  for (const sd of sides) {
    const best = attackGatePoint(cp, sd);
    if (!best) continue;
    const [ax, az] = best, far = Math.max(400, cp.defense.spawnDist / FP + 200); // past where attackers appear (#83)
    const [bx, bz] = sd === "n" ? [ax, -far] : sd === "s" ? [ax, H + far] : sd === "w" ? [-far, az] : [W + far, az];
    out.push({ ax, az, bx, bz, w });
  }
  return out;
}

/** The manifest's decor.road entities (a road the story names, e.g. past the kiosk): each polyline leg is one packed-dirt strip. */
function manifestRoads(m: { entities: readonly { type: string }[] }): Road[] {
  const out: Road[] = [];
  for (const e of m.entities as unknown as { type: string; points?: readonly (readonly [number, number])[]; width?: number }[]) {
    if (e.type !== "decor.road" || !e.points) continue;
    for (let i = 1; i < e.points.length; i++) out.push({ ax: e.points[i - 1]![0], az: e.points[i - 1]![1], bx: e.points[i]![0], bz: e.points[i]![1], w: e.width ?? 48 });
  }
  return out;
}

/** Commander hp at or below which the red "!" shows over their head. */
const LOW_HP_WARN = 3;

export class Renderer3D implements Renderer {
  private mount: HTMLElement | null = null;
  private gl: GLLike | null = null;
  private scene = new Scene();
  private camera = new PerspectiveCamera(FOV_DEG, 0.5, 10, 6000);
  private manifest!: Manifest;
  private skin!: Skin;
  private tokens!: Tokens;
  private cp: Compiled | null = null;
  private readonly content: Content;
  private bctx: BuildCtx | null = null;
  private env: Environment | null = null;
  private labels: Labels = new Labels(null, "#000");
  private fx: Fx | null = null;
  /** Captures with a manifest `drop`: when each started to fall (renderer clock), which have landed, and the specs. */
  private readonly dropAt = new Map<number, number>();
  private readonly dropLanded = new Set<number>();
  private readonly dropBurst = new Set<number>();
  private dropSpecs: Map<number, { h: number; r: number; from?: readonly [number, number] }> | null = null;
  private dropTick = 0;
  private crowd: Crowd | null = null;
  private rigged: Rigged | null = null;
  private readonly viewVolume = new Frustum();
  /** Wall segments as boxes in their own frame (rebuilt each frame), the see-through copies of the four wall batches, and the shared fade. */
  private wallCtx = { px: 0, pz: 0, ux: 0, uz: 1, slope: 1, half: 0, dt: 0 };
  /** Opacity of each wall piece by position, eased frame to frame (this frame's map is built as pieces are laid). */
  private wallAlpha = new Map<string, number>();
  private wallNext = new Map<string, number>();
  private wallFadeColor = new Color(1, 1, 1);
  private wallTwins = new Map<Batch, { twin: Batch; solid: Material; geo: BufferGeometry; see: Material }>();
  private blobs: Blobs | null = null;
  private items: Items | null = null;
  private itemIcons: ItemIcons | null = null;
  private padIcons: PadIcons | null = null;
  private walls: { wall: Batch; cracked: Batch; reinforced: Batch; crackedR: Batch; dash: Batch; rubble: Batch; crate: Batch; terrain: Batch } | null = null;
  /** The Rockslide GLB has landed: ridge and outcrop terrain draws as tiles of it (Doug, 2026-11-04). */
  private rockslide = false;
  /** Terrain pieces placed as code models, by placed key, with their kind (swapped out when the Rockslide lands). */
  private terrainKeys = new Map<string, string>();
  /** Meshy wall sections once loaded: tile length (art metres) and thickness scale. */
  private wallFit: Partial<Record<"wall" | "reinforced", { len: number; depth: number }>> = {};
  private tagSprites: Sprite[] = [];
  private tagUsed = 0;
  private raycaster = new Raycaster();
  private geos: BufferGeometry[] = [];
  private dynamic = new Group();
  /** Lv2 guard post troops drawn as drones: body and four rotors per drone. */
  private drones = new Map<string, { root: Group; body: Group; rotors: Group[]; seen: number }>();
  private placed = new Map<string, Placed>();
  /** Keys rebuilt because their GLB landed: they reappear without the pop. */
  private quiet = new Set<string>();
  private pads = new Map<string, PadInfo>();
  /** Ready-built models, one per kind ("s|level|id" solid, "g|level|id" blueprint), made in quiet frames and copied on placement (#23). */
  private kept = new Map<string, Model>();
  private keepQ: string[] = [];
  /** Kinds found rigged: built fresh every time, never kept. */
  private unkept = new Set<string>();
  private keepScan = 0;
  /** Something new went up since the last drawn frame (built, hired, unlocked, core upgrade): that frame is busy, so nothing is prepared on it. */
  private evSeen = false;
  /** Placed key (or r:<resident id>) of the last pick() hit, for inspect(). */
  private lastPick: string | null = null;
  private interp = new Interp();
  private world: State | null = null;
  private yaw = new Map<string, number>();
  private phase = new Map<string, number>();
  private cheerUntil = new Map<string, number>();
  /** What a rigged character is doing (a clip key: mine, reap, pick, dig, shoot), until when, and at what. */
  private acts = new Map<string, { act: string; until: number; at?: V }>();
  /** Guards shot down in the field (rigged fall and get-up): the spot and facing they fell with, held until they stand. */
  private fallen = new Map<string, FallSpot>();
  private corpses = new GuardCorpses<{ key: string; id: string; rig: MeshyEntry; x: number; y: number; yaw: number; scale: number }>();
  /** Stood up again: how far the drawn guard still trails where the sim has it (world units); it runs to close it. */
  private catchUp = new Map<string, V>();
  /** Operator spots of the converters running this frame (world), with the machine they face. */
  private workSpots: { op: V; at: V; working: boolean }[] = [];
  private quality: QualityTier;
  private cssW = 400;
  private cssH = 700;
  private frames = 0;
  private frameNo = 0;
  private lastDpr = 0;
  private readonly lookOn: boolean;
  private lookT: LookTest | null = null;
  private fpsT = 0;
  private fps = 0;
  private t0 = 0;
  private last = 0;
  private t = 0;
  private moving = 0;
  private camReady = false;
  private look = v3();
  private safeR = 0;
  private fuelK = 1;
  /** Last fuel fed to the core; its hopper pile shows this (N11). */
  private coreFed: string | null = null;
  private lifeK = 1;
  private synced = false;
  private stockMax = new Map<string, number>();
  private hintEl: HTMLElement | null = null;
  private bannerEl: HTMLElement | null = null;
  private vignetteEl: HTMLElement | null = null;
  private pointers: DomPointers | null = null;
  private coachDom: DomCoach | null = null;
  private coach: (CoachMark & { since: number }) | null = null;
  private guideMark: GuideMark | null = null;
  private alertMarks: readonly AlertMark[] = [];
  private marks: GroundMarks | null = null;
  /** Story world light, reactor spirit and the director's handle; built per level, never drawn until used. */
  private storyLights: StoryLights | null = null;
  private spirit: CoreSpirit | null = null;
  private storyP: StoryPresent | null = null;
  private coreSink = 0;
  private storyDecor = new Group();
  private storyDecorDone = new Set<string>();
  /** Half the view on the ground along screen right and up, for the ridge pulse. */
  private halfGround = { w: 300, h: 300 };
  private guideSprite: Sprite | null = null;
  private lowFuelSaid = false;
  private hintUntil = 0;
  private hintCls = "";
  private bannerText = "";
  private bannerKind = "";
  private bannerUntil = 0;
  private shownBanner = "";
  private shownKind = "";
  private lasso: { trail: Mesh; rope: Mesh; ropePts: Vector3[]; ropePrev: Vector3[] } | null = null;
  private scaffoldGeo: BufferGeometry | null = null;
  private padPlane: PlaneGeometry | null = null;
  /** The ring that fills over the rockslide square being dug (zones.digSeconds). */
  private digRing: Mesh | null = null;
  /** Warehouse drop-off pad (the player only drops there). */
  private depotPads: Mesh[] = [];
  /** Pad ground points of the last frame, and which of them something taller hides from the camera this frame (id -> that thing's top, world): the pin-and-pole of a hidden pad (#89). */
  private padPts: { id: string; x: number; z: number }[] = [];
  private padHidden = new Map<string, number>();
  private poleGeo: PlaneGeometry | null = null;
  private readonly nowFn: () => number;
  private readonly dprFn: () => number;
  private readonly createGL: (canvas: HTMLCanvasElement) => GLLike;
  /** Screen point (CSS px in the mount) the coins fly to; the client points it at the currency chip. */
  hudAnchor: (res?: string) => V = () => ({ x: 36, y: -14 });
  onContext: ((what: "lost" | "restored", n: number, sinceMs: number) => void) | null = null;
  private ctxWatch: ContextWatch | null = null;

  constructor(opts: Renderer3DOptions = {}) {
    this.nowFn = opts.now ?? (() => (globalThis.performance?.now?.() ?? Date.now()));
    this.dprFn = opts.dpr ?? (() => (globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1);
    this.content = opts.content ?? defaultContent;
    this.quality = opts.quality ?? "medium";
    this.lookOn = opts.look === true;
    this.createGL = opts.createGL ?? ((canvas) => new WebGLRenderer({ canvas, antialias: true, stencil: true, powerPreference: "high-performance" }) as unknown as GLLike);
  }

  get onCoinLanded(): ((res?: string) => void) | null {
    return this.coinCb;
  }

  set onCoinLanded(fn: ((res?: string) => void) | null) {
    if (this.fx) this.fx.onCoinLanded = fn;
    this.coinCb = fn;
  }
  private coinCb: ((res?: string) => void) | null = null;

  // ---------------------------------------------------------------- lifecycle

  init(manifest: Manifest, skin: Skin, mount: HTMLElement): void {
    this.dispose();
    this.manifest = manifest;
    this.skin = skin;
    this.mount = mount;
    try { this.cp = compile(manifest, this.content); } catch { this.cp = null; }
    ROCKS.smooth = this.lookOn;
    this.bctx = createBuildCtx(skin);
    this.tokens = this.bctx.t;
    // Meshy GLBs load in the background; whatever was placed with its code model is rebuilt as each lands
    const bctx = this.bctx;
    const onMeshy = (e: MeshyEntry): void => {
      if (this.bctx !== bctx) return;
      // manifest decor.* entities (the Halcyon wreck) are placed where the level puts them
      if (e.kind === "decor") { this.placeStoryDecor(e); if (e.unwired) return; }
      if (e.batch) { this.meshyWall(e); return; }
      if (e.kind === "prop") { for (const t of meshyTools(e)) this.crowd?.setPart(t.part, t.geo, markOccluder(t.mat)); return; }
      // a level with scrap heaps shows no scrap as mere decoration (Doug: all visible scrap is pickable)
      if (e.kind === "decor" && SCRAP_DECOR.has(e.id) && manifest.entities.some((x) => x.type === "node.salvage_pile")) return;
      if (e.kind === "item" || e.kind === "decor") {
        const g = meshyGeometry(e.file);
        if (!g) return;
        g.geo.computeVertexNormals();
        if (e.kind === "item") this.items?.setModel(e.ground ? `${e.id}@ground` : e.id, g.geo, g.mat);
        else { this.env?.addDecor(g.geo, g.mat, meshyEntries().indexOf(e), ART_M * (e.width ?? 1.4), meshyEntries().filter((d) => d.kind === "decor" && !d.unwired).length); this.geos.push(g.geo); }
        return;
      }
      if (e.kind === "character") return;
      // kept models of this kind are rebuilt with it now, so the next frame copies them instead of building them all at once (#28)
      const rekeep = new Set(this.keepQ.filter((k) => meshyBase(k.slice(k.indexOf("|", 2) + 1)) === e.id));
      for (const [k, t] of this.kept) if (meshyBase(k.slice(k.indexOf("|", 2) + 1)) === e.id) { this.dropKept(t); this.kept.delete(k); rekeep.add(k); }
      for (const [k, p] of this.placed) {
        if (meshyBase(String(p.data["id"])) !== e.id) continue;
        this.removePlaced(p);
        this.placed.delete(k);
        this.quiet.add(k);
      }
      for (const p of this.placed.values()) {
        const g = p.extra[3];
        if (!g || meshyBase(String(g.userData["what"])) !== e.id) continue;
        this.dynamic.remove(g);
        g.traverse((c) => { if ((c as Mesh).isMesh) disposeGeo(c as Mesh); });
        (g.userData["ghost"] as MeshLambertMaterial).dispose();
        delete p.extra[3];
      }
      for (const k of rekeep) {
        const a = k.indexOf("|"), b = k.indexOf("|", a + 1);
        this.keepOne(k.slice(b + 1), Number(k.slice(a + 1, b)), k[0] === "g");
      }
    };
    void loadMeshy(onMeshy, meshyIdsFor(manifest));
    // unwired decor and items load only when the manifest names them
    const mtext = JSON.stringify(manifest);
    const extra = new Set(meshyEntries().filter((e) => e.unwired && (e.kind === "decor" || e.kind === "item") && mtext.includes(`"${e.id}"`)).map((e) => e.id));
    if (extra.size) void loadMeshy(onMeshy, extra, undefined, true);
    this.buildPadInfo();

    const doc = mount.ownerDocument;
    const canvas = doc.createElement("canvas") as HTMLCanvasElement;
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none";
    mount.appendChild(canvas);
    this.gl = trackContext(this.createGL(canvas));
    glLog().opened++;
    this.ctxWatch = new ContextWatch(canvas, this.nowFn, (what, n, ms) => this.onContext?.(what, n, ms));
    this.gl.outputColorSpace = SRGBColorSpace;
    this.gl.toneMapping = ACESFilmicToneMapping;
    this.gl.toneMappingExposure = EXPOSURE;

    const make: CanvasMaker | null = typeof doc.createElement === "function"
      ? (w, h) => {
        try {
          const c = doc.createElement("canvas") as HTMLCanvasElement;
          c.width = w; c.height = h;
          return typeof c.getContext === "function" && c.getContext("2d") ? c : null;
        } catch { return null; }
      }
      : null;
    this.labels = new Labels(make, this.tokens.ink);

    this.scene = new Scene();
    this.scene.add(this.dynamic = new Group());
    this.storyDecor = new Group();
    this.storyDecorDone.clear();
    this.scene.add(this.storyDecor);
    this.buildDeckPlates();
    const mats = this.bctx.mats;
    // concrete aprons under everything built (or to be built), paved back to the core
    // the closed rings: turret sockets out on the attack roads stand on bare ground (Batch 3), never paved
    const rings = (this.cp?.manifest.entities ?? []).flatMap((e) => (e.type === "barrier.line" && e.closed ? [e.sections.map((x) => x.a)] : []));
    const inRings = (p: readonly [number, number]) => rings.every((poly) => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
        if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    });
    const sites = manifest.entities.flatMap((e): Site[] => {
      const at = (e as { at?: readonly [number, number] }).at;
      if (!at) return [];
      if (e.type === "pad.build" && (e as { build: string }).build.startsWith("struct.ranged_defense") && !inRings(at)) return [];
      if (e.type === "sink.core" && (e as { params?: { lit?: boolean } }).params?.lit === false) return [];
      const r = e.type === "sink.core" ? 78 : e.type.startsWith("sink.") || e.type.startsWith("conv.") ? 62 : e.type === "pad.build" || e.type.startsWith("struct.") || e.type === "node.food_source" ? 48 : 0;
      return r ? [{ x: at[0], z: at[1], r, core: e.type === "sink.core" }] : [];
    });
    const core = manifest.entities.find((e) => e.type === "sink.core") as { at?: readonly [number, number] } | undefined;
    const block = manifest.params["lots.block"] ?? 0, street = manifest.params["lots.street"] ?? 0;
    const lots = block > 0 && core?.at ? { x: core.at[0], z: core.at[1], block, street } : null;
    this.env = new Environment(this.scene, manifest.map.w, manifest.map.h, this.tokens, mats, manifest.seed ?? 1, sites, lots, [...(this.cp ? attackRoads(this.cp) : []), ...manifestRoads(manifest)]);
    this.env.night = manifest.lighting === "night";
    if (this.lookOn && this.gl instanceof WebGLRenderer) this.lookT = new LookTest(this.gl, this.scene, this.camera, this.dprFn() || 1, this.env.night);
    // a manifest night keeps the measured floor, so sand and ridge still read
    this.env.nightLift = this.env.night ? nightFloor(skin) : null;
    this.fx = new Fx(mats.particle, this.scene, this.labels);
    this.fx.onCoinLanded = this.coinCb;
    // HUD-bound items keep shrinking on screen from their size on the ground to the HUD icon's size
    this.fx.hudScale = (at, from, k, res) => {
      const tanF = Math.tan((this.camera.fov * Math.PI) / 360);
      const px = (p: Vector3): number => this.cssH / (2 * Math.max(1, p.distanceTo(this.camera.position)) * tanF);
      const w = this.items?.width(res) ?? 1;
      const start = w * px(from);
      const end = (this.hudAnchor(res) as { size?: number }).size ?? 26;
      const e = k * k * (3 - 2 * k);
      return (start + (end - start) * e) / (w * px(at));
    };
    if (this.lookOn) {
      this.fx.enableSoft(); this.env.enableSoftStorm();
      // console handles for tuning the look test (fire effects, hold a storm)
      Object.assign(globalThis, { __lookFx: this.fx, __lookEnv: this.env, __lookCam: this.camera });
    }
    this.crowd = new Crowd(this.bctx.parts, mats.crowd, this.scene);
    this.rigged = new Rigged(this.scene);
    this.blobs = new Blobs(mats.blob, this.scene);
    this.items = new Items(this.tokens, mats.std, this.scene);
    this.itemIcons = this.gl && typeof mount.ownerDocument?.createElement === "function" ? new ItemIcons(this.gl as unknown as WebGLRenderer, this.items, mount.ownerDocument) : null;
    this.padIcons = new PadIcons(typeof mount.ownerDocument?.createElement === "function" ? mount.ownerDocument : null);
    const geoOf = (m: Model): BufferGeometry => {
      let g: BufferGeometry | null = null;
      m.root.traverse((o) => { if (!g && (o as Mesh).isMesh) g = (o as Mesh).geometry; });
      return g ?? new PlaneGeometry(1, 1);
    };
    const wallG = geoOf(buildWallPanel(this.bctx)), crackG = geoOf(buildWallPanel(this.bctx, true)), reinfG = geoOf(buildWallPanel(this.bctx, false, true));
    const dashG = geoOf(buildBarrierDash(this.bctx)), rubbleG = geoOf(buildRubble(this.bctx));
    const crateG = buildCrateGeo(this.tokens);
    this.geos.push(wallG, crackG, reinfG, dashG, rubbleG, crateG);
    this.walls = {
      wall: new Batch(wallG, mats.panel, this.scene, 16, "walls"),
      cracked: new Batch(crackG, mats.panel, this.scene, 8, "wallsCracked"),
      reinforced: new Batch(reinfG, mats.panel, this.scene, 8, "wallsReinforced"),
      crackedR: new Batch(crackG, mats.panel, this.scene, 8, "wallsCrackedReinforced"),
      dash: new Batch(dashG, mats.std, this.scene, 64, "barrierDashes"),
      rubble: new Batch(rubbleG, mats.std, this.scene, 16, "rubble"),
      terrain: new Batch(rubbleG, mats.std, this.scene, 32, "terrainRock"),
      crate: new Batch(crateG, mats.std, this.scene, 4, "shelfCrates"),
    };
    this.scaffoldGeo = this.buildScaffold();
    this.padPlane = new PlaneGeometry(1, 1);
    this.padPlane.rotateX(-Math.PI / 2);
    this.poleGeo = new PlaneGeometry(1, 1);
    this.poleGeo.translate(0, 0.5, 0);
    this.buildLasso();
    this.marks = new GroundMarks(this.scene, { interactive: this.tokens.interactive, accent: this.tokens.accent, frost: this.tokens.frost, ink: this.tokens.ink, hero: this.tokens.ok, shadow: this.tokens.guideShadow, light: this.tokens.guideLight }, this.env.night, make);
    this.guideSprite = null;
    this.guideMark = null;
    this.lowFuelSaid = false;
    // story light and the reactor spirit: built idle, they show only once the director drives them
    this.storyLights = new StoryLights(this.scene, storyLightColors(this.tokens), make);
    const coreAt = (manifest.entities.find((e) => e.type === "sink.core") as { at?: readonly [number, number] } | undefined)?.at ?? [manifest.map.w / 2, manifest.map.h / 2];
    this.spirit = createCoreSpirit(this.scene, this.tokens, { at: { x: coreAt[0], y: 0, z: coreAt[1] }, height: ART_M * 2.3, size: ART_M * 8, patch: ART_M * 2.6 });
    this.storyP = new StoryPresent(this.storyLights, this.spirit, { x: coreAt[0], z: coreAt[1], h: ART_M * 2.3 }, this.interp);
    this.buildDom(doc, mount);

    this.interp.reset();
    this.dropAt.clear(); this.dropLanded.clear(); this.dropBurst.clear(); this.dropSpecs = null;
    this.camReady = false;
    this.synced = false;
    this.t0 = this.nowFn();
    this.last = this.t0;
    this.setQuality(this.quality);
    const r = mount.getBoundingClientRect?.();
    this.resize(r?.width || mount.clientWidth || 400, r?.height || mount.clientHeight || 700);
  }

  resize(w: number, h: number): void {
    this.cssW = Math.max(1, w);
    this.cssH = Math.max(1, h);
    this.camera.aspect = this.cssW / this.cssH;
    if (this.env) this.env.aspect = this.cssW / this.cssH;
    this.camera.updateProjectionMatrix();
    if (this.lookT) this.lookT.resize(this.cssW, this.cssH);
    else if (this.gl) {
      this.gl.setPixelRatio(Math.min(TIERS[this.quality].maxPixelRatio, Math.max(1, this.dprFn() || 1)));
      this.gl.setSize(this.cssW, this.cssH, false);
    }
  }

  setQuality(tier: QualityTier): void {
    this.quality = tier;
    const s = TIERS[tier];
    if (this.gl) {
      this.gl.shadowMap.enabled = s.shadows;
      this.gl.shadowMap.type = s.softShadows ? PCFSoftShadowMap : PCFShadowMap;
      if (!this.lookT) this.gl.setPixelRatio(Math.min(s.maxPixelRatio, Math.max(1, this.dprFn() || 1)));
    }
    this.env?.applyTier(s);
    if (this.fx) this.fx.particleScale = s.particleScale;
    for (const p of this.placed.values()) this.applyShadows(p.model.root);
    // shadow on/off changes shader variants
    this.scene.traverse((o) => {
      const m = (o as Mesh).material as { needsUpdate?: boolean } | { needsUpdate?: boolean }[] | undefined;
      if (Array.isArray(m)) m.forEach((x) => { x.needsUpdate = true; });
      else if (m) m.needsUpdate = true;
    });
  }

  getQuality(): QualityTier {
    return this.quality;
  }

  private applyShadows(root: Object3D): void {
    const on = TIERS[this.quality].shadows;
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const body = m.name === "body" || m.name === "frame" || m.name === "headBody";
      m.castShadow = on && body;
      m.receiveShadow = false;
    });
  }

  dispose(): void {
    for (const p of this.placed.values()) this.removePlaced(p);
    this.placed.clear();
    this.env?.dispose();
    this.fx?.dispose();
    this.crowd?.dispose();
    this.rigged?.dispose();
    this.lookT?.dispose();
    this.lookT = null;
    for (const w of this.wallTwins.values()) { w.twin.dispose(); w.see.dispose(); }
    this.wallTwins.clear();
    this.blobs?.dispose();
    this.items?.dispose();
    this.itemIcons?.dispose();
    this.itemIcons = null;
    this.padIcons = null;
    if (this.walls) for (const b of Object.values(this.walls)) b.dispose();
    for (const g of this.geos) g.dispose();
    this.geos = [];
    this.scaffoldGeo?.dispose();
    this.padPlane?.dispose();
    this.poleGeo?.dispose();
    if (this.lasso) {
      this.lasso.trail.geometry.dispose();
      (this.lasso.trail.material as MeshBasicMaterial).dispose();
      this.lasso.rope.geometry.dispose();
      (this.lasso.rope.material as MeshBasicMaterial).dispose();
    }
    for (const sp of this.tagSprites) this.dynamic.remove(sp);
    this.tagSprites = [];
    this.labels.dispose();
    for (const t of this.kept.values()) this.dropKept(t);
    this.kept.clear();
    this.unkept.clear();
    this.keepQ = [];
    this.keepScan = 0;
    if (this.bctx) disposeBuildCtx(this.bctx);
    if (this.gl) {
      const log = glLog();
      const info = this.gl.info;
      log.loads.push({ programs: info.programs?.length ?? 0, geometries: info.memory?.geometries ?? 0, textures: info.memory?.textures ?? 0 });
      this.ctxWatch?.stop();
      this.ctxWatch = null;
      dropContext(this.gl);
      this.gl.dispose();
      this.gl.forceContextLoss?.();
      this.gl.domElement.remove?.();
      log.closed++;
    }
    this.hintEl?.remove();
    this.bannerEl?.remove();
    this.vignetteEl?.remove();
    this.pointers?.dispose();
    this.coachDom?.dispose();
    this.marks?.dispose();
    this.marks = null;
    this.storyLights?.dispose();
    this.spirit?.dispose();
    this.storyLights = null; this.spirit = null; this.storyP = null;
    this.kneelStage?.helmet?.removeFromParent();
    this.kneelLight?.removeFromParent(); this.kneelLight = null;
    this.spotKey?.removeFromParent(); this.spotRim?.removeFromParent(); this.spotKey = this.spotRim = null;
    this.kneelStage = null; this.pickupModel = null; this.corpses.clear();
    this.guideSprite = null;
    this.guideMark = null;
    this.pointers = null;
    this.coachDom = null;
    this.coach = null;
    this.env = null; this.fx = null; this.crowd = null; this.rigged = null; this.blobs = null; this.items = null; this.walls = null;
    this.lasso = null; this.bctx = null; this.gl = null; this.mount = null; this.world = null;
    this.hintEl = null; this.bannerEl = null; this.vignetteEl = null;
    this.scene = new Scene();
  }

  private buildPadInfo(): void {
    this.pads.clear();
    const byId = new Map<string, { type: string }>();
    for (const e of this.manifest.entities) if (e.id !== undefined) byId.set(e.id, e);
    const name = (id: string): string => nameOf(this.skin, id);
    for (const e of this.manifest.entities) {
      if (e.type !== "pad.hire" && e.type !== "pad.build") continue;
      const kind = e.type === "pad.hire" ? "hire" : "build";
      const what = e.type === "pad.hire" ? e.role.role : e.build;
      const targetType = e.type === "pad.build" && e.target ? byId.get(e.target)?.type : undefined;
      let label = name(what);
      let worker: PadInfo["worker"];
      if (e.type === "pad.hire") {
        worker = this.workerOf(e.role.from, e.role.to);
        label = workerName(this.skin, what, worker.vars);
      }
      if (kind === "build" && what === "node.enable") label = uiText(this.skin, "unlock", { name: targetType ? name(targetType) : "" }).trim();
      else if (kind === "build" && what === "conv.level" && targetType) label = uiText(this.skin, "upgradeTo", { name: name(targetType) });
      else if (kind === "build" && what === "sink.core.level") label = uiText(this.skin, "coreLevel", { n: 2 });
      else if (kind === "build" && what === "zone.clear") label = uiText(this.skin, "clear", { name: name("zone.blocked") });
      const info: PadInfo = { id: e.id, kind, cost: { ...e.cost }, label, big: e.type === "pad.build" ? e.big : false, what };
      if (worker) info.worker = worker;
      if (e.type === "pad.build" && e.target) info.target = e.target;
      if (targetType) info.targetType = targetType;
      if (e.type === "pad.build" && e.site) info.site = { x: e.site[0], y: e.site[1] };
      if (this.manifest.goal.type === "build" && this.manifest.goal.target === e.id) info.goal = true;
      if (e.requires?.pad !== undefined) info.requiresPad = e.requires.pad;
      if (e.requires?.coreLevel !== undefined) info.requiresCoreLevel = e.requires.coreLevel;
      this.pads.set(e.id, info);
    }
  }

  /** A pad's price now, with the automation tax (docs/ECONOMY-PLAN.md); null when unknown. */
  private liveCost(s: State, padId: string): Record<string, number> | null {
    const e = this.cp?.entityById[padId];
    return this.cp && e && (e.type === "pad.hire" || e.type === "pad.build") ? padCost(s, this.cp, e) : null;
  }

  /** What a worker gathers or moves, and the machine, place or destination it serves, as display names. */
  private workerOf(from: string | null | undefined, to: string | null | undefined): { vars: WorkerVars; res?: string } {
    const c = this.content;
    const name = (id: string): string => nameOf(this.skin, id === "store.depot" ? "struct.depot" : id);
    const drops = from ? (c.animals[from] as { drops?: Record<string, number> } | undefined)?.drops : undefined;
    const res = from
      ? (c.nodes[from] as { yields?: string } | undefined)?.yields ?? (c.converters[from] as { output?: string } | undefined)?.output ?? (drops ? Object.keys(drops)[0] : undefined)
      : undefined;
    const vars: WorkerVars = {};
    if (res) vars.res = nameOf(this.skin, res);
    if (to?.startsWith("conv.")) vars.machine = name(to);
    if (to) { vars.dest = name(to); vars.place = name(to); } else vars.place = name("sink.sales_point");
    return res ? { vars, res } : { vars };
  }

  private buildDom(doc: Document, mount: HTMLElement): void {
    const t = this.tokens;
    const el = (cls: string, css: string): HTMLElement => {
      const e = doc.createElement("div");
      e.className = cls;
      e.style.cssText = css;
      mount.appendChild(e);
      return e;
    };
    injectStyle(doc);
    this.vignetteEl = el("fo-vignette", "position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity .4s;z-index:1");
    // same classes and CSS as the 2D renderer, so hints and banners look identical
    this.hintEl = el("fo-hint", "");
    this.hintCls = "fo-hint";
    this.bannerEl = el("fo-banner", "display:none");
    this.shownBanner = "";
    this.shownKind = "";
    void t;
    this.pointers = new DomPointers(doc, mount, this.skin.palette, 12);
    this.coachDom = new DomCoach(doc, mount, this.skin.palette, this.pointers);
  }

  /** Guide arrow target (world units) and its instruction, or null. Purely visual; never blocks input. */
  setGuide(g: GuideMark | null): void {
    if (g && this.guideMark && g.key === this.guideMark.key) { this.guideMark.at = g.at; this.guideMark.text = g.text; this.guideMark.path = g.path; return; }
    this.guideMark = g ? { ...g } : null;
  }

  /** Contextual coach mark (world units), or null to hide it. Purely visual; never blocks input. */
  setCoach(c: CoachMark | null): void {
    if (c && this.coach && c.key === this.coach.key) { this.coach.at = c.at; this.coach.text = c.text; return; }
    this.coach = c ? { ...c, since: this.t } : null;
  }

  /** The things the current urgent alert is about: a danger marker floats over each (backlog R5 #16). */
  setAlertMarks(marks: readonly AlertMark[]): void { this.alertMarks = marks; }

  /** Jump the camera onto the hero on the next sync (after a teleport or a scripted run). */
  snapCamera(): void { this.camReady = false; }

  /** The story director's handle (world light, reactor spirit, camera beat). Inert until called; safe before init (calls are dropped). */
  story(): StoryPresentation {
    return this.storyP ?? NO_STORY;
  }

  /** The ground and light right now, for a live scene to stand on the same sand (contract LiveLook). */
  liveLook(): LiveLook | null {
    return this.env?.liveLook(EXPOSURE * (this.lookT ? LOOK_TUNE.exposure : 1)) ?? null;
  }

  /** The reactor spirit's small copy on its own canvas, for the portrait beside its name. */
  spiritPortrait(canvas: HTMLCanvasElement): SpiritPortrait {
    return createSpiritPortrait(this.tokens, (c) => new WebGLRenderer({ canvas: c, alpha: true, antialias: false, powerPreference: "low-power" }) as unknown as GLLike, canvas, 144);
  }

  /** Blueprints the story director asked for, each with its price over it. */
  private syncStoryGhosts(): void {
    for (const g of this.storyP?.ghostList ?? []) {
      if (!g.build) continue;
      const what = g.build, p = this.place(`sg:${g.id}`, what, v3(g.x, 0, g.z), 1, (ctx) => this.ghostModel(what, ctx));
      const sp = this.sprite(p, 0);
      const label = nameOf(this.skin, what);
      sp.visible = this.labels.apply(sp, `sg|${label}|${g.price}`, () => this.padLabelArt(label, [{ res: "res.currency", left: g.price }], false, ""), PAD_LABEL_H);
      sp.position.set(g.x, ART_M * 2.2, g.z);
    }
  }

  /** Place the manifest's `decor.*` entities of this id from the loaded model, once. */
  private placeStoryDecor(e: MeshyEntry): void {
    if (this.storyDecorDone.has(e.id)) return;
    const at = this.manifest.entities.filter((d) => d.type === e.id) as unknown as { at?: readonly [number, number]; yaw?: number; lift?: number; roll?: number; scale?: number }[];
    if (!at.length) return;
    const g = meshyGeometry(e.file);
    if (!g) return;
    this.storyDecorDone.add(e.id);
    // keep a build's own smooth normals: its normal map was baked against them
    if (!g.geo.getAttribute("normal")) g.geo.computeVertexNormals();
    this.geos.push(g.geo);
    const box = g.geo.boundingBox ?? (g.geo.computeBoundingBox(), g.geo.boundingBox!);
    const k = ART_M * (e.width ?? 1.4) / Math.max(0.01, box.max.x - box.min.x, box.max.z - box.min.z);
    for (const d of at) {
      if (!d.at) continue;
      const m = new Mesh(g.geo, g.mat);
      m.position.set(d.at[0], d.lift ?? 0, d.at[1]);
      // turned about the vertical, then swung about its own sideways axis (a lid open on its hinge)
      m.rotation.order = "YXZ";
      m.rotation.set(((d.roll ?? 0) * Math.PI) / 180, ((d.yaw ?? 0) * Math.PI) / 180, 0);
      m.scale.setScalar(k * (d.scale ?? 1));
      m.receiveShadow = true;
      this.storyDecor.add(m);
    }
  }

  /**
   * The manifest's decor.deck_plate entities: slabs built in code (the torn deck plate the crash film ends on).
   * `size` is width, depth and thickness in world units, `lift` the height of the underside, `color` the steel.
   * `panels` is the film's plate grid: that many panels across the width and depth, seams through the centre.
   */
  private buildDeckPlates(): void {
    const plates = this.manifest.entities.filter((d) => d.type === "decor.deck_plate") as unknown as { at?: readonly [number, number]; yaw?: number; lift?: number; size?: readonly [number, number, number]; color?: string; panels?: readonly [number, number] }[];
    if (!plates.length) return;
    const cell = 12, px = new Uint8Array(cell * cell * 4);
    // one panel: a plate of steel with a dark seam along two edges, tiled over the slab
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
      const seam = x === 0 || y === 0, o = (y * cell + x) * 4, g = seam ? 215 : 238 + ((x * 7 + y * 13) % 5) * 4;
      px[o] = px[o + 1] = px[o + 2] = g; px[o + 3] = 255;
    }
    const base = new DataTexture(px, cell, cell, RGBAFormat);
    base.wrapS = base.wrapT = RepeatWrapping;
    base.needsUpdate = true;
    // the film's deck (crash.py panel_steel): big plates, a thin dark seam, a little tone between plates
    const big = 64, bpx = new Uint8Array(big * big * 4);
    for (let y = 0; y < big; y++) for (let x = 0; x < big; x++) {
      const o = (y * big + x) * 4, g = x === 0 || y === 0 ? 96 : 236 + ((x * 7 + y * 13) % 5) * 3;
      bpx[o] = bpx[o + 1] = bpx[o + 2] = g; bpx[o + 3] = 255;
    }
    const plateTex = new DataTexture(bpx, big, big, RGBAFormat);
    plateTex.wrapS = plateTex.wrapT = RepeatWrapping;
    plateTex.needsUpdate = true;
    const panel = ART_M * 1.25 * 1.35;
    for (const d of plates) {
      if (!d.at || !d.size) continue;
      const [w, dp, h] = d.size;
      const tex = (d.panels ? plateTex : base).clone();
      const centred = (n: number): number => (1 - ((n / 2) % 1)) % 1;
      if (d.panels) { tex.repeat.set(d.panels[0], d.panels[1]); tex.offset.set(centred(d.panels[0]), centred(d.panels[1])); }
      else tex.repeat.set(w / panel, dp / panel);
      tex.needsUpdate = true;
      const mat = new MeshStandardMaterial({ color: new Color(d.color ?? "#a9acb8"), map: d.color ? null : tex, metalness: 0.08, roughness: 0.8 });
      const geo = new BoxGeometry(w, h, dp);
      // the geometry list is disposed with the level; the texture and material ride along on its dispose event
      geo.addEventListener("dispose", () => { tex.dispose(); mat.dispose(); plateTex.dispose(); base.dispose(); });
      this.geos.push(geo);
      const m = new Mesh(geo, mat);
      m.position.set(d.at[0], (d.lift ?? 0) + h / 2, d.at[1]);
      m.rotation.set(0, ((d.yaw ?? 0) * Math.PI) / 180, 0);
      m.receiveShadow = true;
      this.storyDecor.add(m);
    }
  }

  /** World point (world units on the ground, optional height) to mount CSS px, last camera. */
  worldToScreen(p: V, height = 0): V {
    return this.toScreen(v3(p.x, height, p.y));
  }

  /** Where a rigged character's head is on screen now (a story caption sits above it), or null when it is not drawn. */
  characterHead(key: string): (V & { feetY: number }) | null {
    // "ride:N": customer N while a story vehicle carries her (her caption sits by her in the buggy, not at the kiosk)
    if (key.startsWith("ride:")) {
      const root = this.storyP?.riderRoot(Number(key.slice(5)));
      return root ? characterHeadScreen(this.camera, this.cssW, this.cssH, root) : null;
    }
    this.headWanted.add(key);
    return this.headNow.get(key) ?? null;
  }
  private readonly headWanted = new Set<string>();
  private readonly headNow = new Map<string, V & { feetY: number }>();

  /** Characters drawn from the crowd this frame, logged only once a review probe has asked (the first call turns it on). */
  private probeOn = false;
  private crowdLog: { key: string; id: string; x: number; z: number; y: number; height: number }[] = [];

  /** Dev review probes (client/src/dev/review.ts): a read-only measurement of what is drawn now. */
  debugScene(): DebugScene {
    this.probeOn = true;
    const placed = [...this.placed.values()]
      .filter((p) => !p.model.root.userData["ghost"])
      .map((p) => { const id = String(p.data["id"] ?? ""); return { key: p.key, id, root: p.model.root, age: this.t - p.born, ruleY: /^(sink|conv|struct)./.test(id) && id !== "struct.gate" ? SLAB_TOP : 0 }; });
    const characters = (this.rigged?.entries() ?? []).map((c) => ({ ...c, age: Infinity }));
    return collectDebugScene({ scene: this.scene, camera: this.camera, w: this.cssW, h: this.cssH, placed, characters, crowd: this.crowdLog, lighting: this.storyP?.lightingNow ?? null });
  }

  private buildScaffold(): BufferGeometry {
    const t = this.tokens;
    const b = new GeoBuilder();
    for (const x of [-0.75, 0.75]) for (const z of [-0.75, 0.75]) b.box(0.06, 1, 0.06, t.metal, { at: [x, 0.5, z] });
    for (const y of [0.33, 0.66, 0.98]) {
      b.box(1.56, 0.05, 0.05, t.accent, { at: [0, y, 0.75] }).box(1.56, 0.05, 0.05, t.metal, { at: [0, y, -0.75] })
        .box(0.05, 0.05, 1.56, t.metal, { at: [0.75, y, 0] }).box(0.05, 0.05, 1.56, t.metal, { at: [-0.75, y, 0] });
    }
    b.box(0.04, 1.3, 0.04, t.metal, { at: [0, 0.5, 0.76], rot: [0, 0, 0.85] });
    return b.build();
  }

  private buildLasso(): void {
    const t = this.tokens;
    const mk = (c: string, opacity: number): Mesh => {
      const m = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ color: new Color(c), transparent: true, opacity, depthWrite: false, toneMapped: false, side: 2 }));
      m.frustumCulled = false;
      m.visible = false;
      this.scene.add(m);
      return m;
    };
    this.lasso = { trail: mk(t.interactive, 0.75), rope: mk(mix(t.accent, t.ink, 0.25), 1), ropePts: [], ropePrev: [] };
  }

  // ---------------------------------------------------------------- frame

  sync(state: State, alphaIn: number, cam: Camera): void {
    if (!this.gl || !this.bctx || !this.env || !this.fx || !this.crowd || !this.items || !this.blobs) return;
    const now = this.nowFn();
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.t = (now - this.t0) / 1000;
    this.frames++;
    this.frameNo++;
    this.fpsT += dt;
    if (this.fpsT >= 0.5) { this.fps = this.frames / this.fpsT; this.frames = 0; this.fpsT = 0; }
    const a = clamp01(alphaIn);
    if (this.dprFn() !== this.lastDpr) { this.lastDpr = this.dprFn(); this.resize(this.cssW, this.cssH); }
    this.world = state;
    this.interp.update(state);
    this.fx.now = this.t;
    this.fx.update(dt);

    // derived values the visuals read
    this.safeR = 0;
    let fuelCap = 20;
    if (this.cp) {
      try { this.safeR = safeRadius(state, this.cp) / FP; } catch { this.safeR = 0; }
      const lv = this.cp.core.levels[Math.min(Math.max(1, state.core.level), this.cp.core.levels.length) - 1];
      if (lv) fuelCap = lv.fuelCap;
    }
    this.fuelK = clamp01(state.core.fuel / Math.max(1, fuelCap));
    this.lifeK = clamp01((state.meters?.lifeline ?? state.core.lifeline) / 1_000_000);

    const pl = this.interp.pos("player", state.player.pos, a);
    const pv = this.interp.vel("player");
    const sp = Math.min(1, Math.hypot(pv.x, pv.y) / 3);
    this.moving += (sp - this.moving) * Math.min(1, dt * 10);
    this.fallTick(state, dt);
    this.kneelTick(state, dt);
    // a commander the story walked out of a building is drawn there, but the camera stays with the sim: characters move, not the camera
    this.followCamera(cam, this.interp.isStaged("player") ? { x: state.player.pos.x / FP, y: state.player.pos.y / FP } : pl, dt);

    for (const p of this.placed.values()) p.seen = false;
    this.tagUsed = 0;
    this.crowdLog.length = 0;
    this.items.begin();
    this.crowd.begin();
    this.rigged?.begin();
    this.blobs.begin();
    for (const b of Object.values(this.walls!)) b.begin();
    this.setWallCtx(pl, dt);

    this.syncCore(state);
    this.syncSales(state, a);
    this.syncNodes(state);
    this.syncStructures(state);
    this.syncConverters(state);
    this.syncDepot(state);
    this.syncConveyors(state);
    this.syncPads(state);
    this.syncStoryGhosts();
    this.syncBarriers(state);
    this.syncZones(state);
    this.syncCaptures(state, a);
    this.syncDrops(state);
    this.syncCharacters(state, a, pl, dt);
    this.syncLasso(state, a, pl, dt);
    this.syncMarks(state, pl);
    this.drawAlertMarks(state, a);
    this.fadeOccluders(pl, dt);

    for (const [k, p] of this.placed) if (!p.seen) { this.removePlaced(p); this.placed.delete(k); }
    for (let i = this.tagUsed; i < this.tagSprites.length; i++) this.tagSprites[i]!.visible = false;

    this.fx.draw(this.items);
    this.items.end();
    this.crowd.end();
    this.rigged?.end(dt, viewFrustum(this.viewVolume, this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    // heads of the characters a story caption has asked about, measured once the poses are updated (a caption sits above them)
    if (this.headWanted.size) {
      this.headNow.clear();
      for (const e of this.rigged?.entries() ?? []) {
        if (!this.headWanted.has(e.key)) continue;
        const h = characterHeadScreen(this.camera, this.cssW, this.cssH, e.root);
        if (h) this.headNow.set(e.key, h);
      }
      for (const k of this.headWanted) {
        const p = this.placed.get(k);
        const h = p && !this.headNow.has(k) ? characterHeadScreen(this.camera, this.cssW, this.cssH, p.model.root) : null;
        if (h) this.headNow.set(k, h);
      }
    }
    this.markRigged();
    for (const [k, d] of this.drones) if (d.seen !== this.frameNo) { this.dynamic.remove(d.root); this.drones.delete(k); }
    this.blobs.end();
    for (const b of Object.values(this.walls!)) b.end();
    for (const t of this.wallTwins.values()) t.twin.end();

    const coreW = this.wv(state.core.pos);
    if (this.storyP && this.storyLights && this.spirit) {
      const sp = this.storyP;
      sp.frame(this.t, dt, this.look.x, this.look.z, this.halfGround.w, this.halfGround.h, { x: pl.x, z: pl.y });
      const sl = sp.lightingNow;
      this.env.story = sl === null ? null : storyLighting(this.skin, this.tokens, sl);
      this.spirit.update(this.t);
      this.talkerSpot(sp.spotAt, dt);
      if (sp.cloudSuppressed) this.spirit.group.visible = false;
    }
    this.env.update(dt, this.t, this.look, coreW, this.safeR * SAFE_RING_K, this.fuelK, state.hazard?.phase ?? "none", this.camera.position.distanceTo(this.look));
    this.updateDom(state);
    this.declutterOrders();
    this.clampEdgeLabels();
    this.synced = true;
    // a filmed fall shows no floating labels (names, prices, tags: sprites drawn over the world), this frame only
    const hid: Sprite[] = [];
    if (this.fallStage) for (const o of this.dynamic.children) if ((o as Sprite).isSprite && o.visible && o.renderOrder >= 10) { o.visible = false; hid.push(o as Sprite); }
    if (this.lookT) this.lookT.render(dt);
    else this.gl.render(this.scene, this.camera);
    for (const o of hid) o.visible = true;
    this.prepareKept(state);
  }

  /** Fixed point to a ground point in world units. */
  private wv(p: V, y = 0): Vector3 {
    return v3(p.x / FP, y, p.y / FP);
  }

  /** Dev-only camera override for framing experiments (degrees, world units); null in the game. */
  camOverride: { pitch: number; yaw: number; fov: number; viewW: number } | null = null;
  /** Building size multiplier: units.ts BUILD_K in the game, overridden by the layout sandbox. */
  devBuildScale = BUILD_K;
  /** Per-building size multipliers (look.json modelScale) on top of devBuildScale; the layout sandbox swaps in alignedScale. */
  devModelScale: Record<string, number> = LOOK.modelScale;
  /** Pad plate size multiplier: the plot layout's pad (content plot.json) over the 49-unit plate, else 1; the layout sandbox sets its own. */
  devPadScale = PLOT ? PLOT.render.pad / 49 : 1;
  /** Plot layout: machines' operator plates drawn this many world units across at their sim spot (null: built into the model). */
  devPlateSize: number | null = PLOT ? PLOT.render.plate : null;
  /** Character size multiplier: units.ts CHAR_K in the game, overridden by the layout sandbox. */
  devCharScale = CHAR_K;
  /** The camera's hero size factor this frame (Camera.heroK). */
  private heroK = 1;
  /** Multiplier on units.ts TEXT: look.json textScale in the game, overridden by the layout sandbox. */
  devTextScale = LOOK.textScale;

  private followCamera(cam: Camera, target: V, dt: number): void {
    const o = this.camOverride;
    const viewW = o?.viewW ?? viewWFor(this.manifest.family), yaw = o ? (o.yaw * Math.PI) / 180 : YAW;
    let pitch = o ? (o.pitch * Math.PI) / 180 : PITCH;
    const fov = o?.fov ?? FOV_DEG;
    if (this.camera.fov !== fov) this.camera.fov = fov;
    this.heroK = cam.heroK ?? 1;
    const W = this.manifest.map.w, H = this.manifest.map.h;
    const beat = this.storyP?.activeBeat(this.t) ?? null;
    // a filmed fall eases the camera in closer and lower on the fall spot, and back out (fallTick)
    const fs = this.fallStage, fk = this.fallCamK();
    const z = ((beat?.zoom ?? cam.zoom) || 1) * (1 - fk) + (fs?.o.zoom ?? FALL_ZOOM) * fk;
    if (fk > 0) pitch += (((fs?.o.pitch ?? FALL_PITCH) * Math.PI) / 180 - pitch) * fk;
    if (beat) target = { x: beat.at.x, y: beat.at.y };
    // the follow easing, lead and map clamp are shared with the headless story trace (camframe.ts)
    const fo: FrameOpts = { viewW, cssW: this.cssW, cssH: this.cssH, yaw, pitch, fov };
    const { vw, vh } = followStep(cam, target, dt, fo, z, { w: W, h: H }, cam.follow && !this.camReady);
    if (cam.follow) this.camReady = true;
    this.labels.screenK = vw / LABEL_VIEW_W;
    this.halfGround.w = vw / 2;
    this.halfGround.h = vh / 2 / Math.sin(pitch);
    this.labels.textK = this.devTextScale;

    const shake = this.fx?.shake ?? 0;
    // the body as it goes (its hips, followed with a little lag: the fall carries it back, the run carries it off),
    // a little toward where the runner heads so its first strides stay in frame
    if (fs) {
      const root = this.rigged?.rootOf(fs.key);
      if (root && !fs.hips) root.traverse((o) => { if (!fs.hips && /Hips$/.test(o.name)) fs.hips = o; });
      if (fs.hips?.parent) {
        const w = fs.hips.getWorldPosition(new Vector3()), e = 1 - Math.exp(-dt * FALL_FOLLOW);
        fs.aim.x += (w.x - fs.aim.x) * e; fs.aim.y += (w.z - fs.aim.y) * e;
      }
    }
    // and past it, away from the camera, so the body sits a little below the middle of the frame, not high in it
    const fx = fs ? fs.aim.x + (fs.dir.x * 0.4 - Math.sin(yaw) * FALL_PAST) * ART_M : 0, fy = fs ? fs.aim.y + (fs.dir.y * 0.4 - Math.cos(yaw) * FALL_PAST) * ART_M : 0;
    const lx = fs && fk > 0 ? cam.x + (fx - cam.x) * fk : cam.x;
    const ly = fs && fk > 0 ? cam.y + (fy - cam.y) * fk : cam.y;
    this.look.set(lx + (shake ? (Math.random() - 0.5) * shake : 0), 0, ly + (shake ? (Math.random() - 0.5) * shake : 0));
    const pose = cameraPose({ x: this.look.x, z: this.look.z }, fo, z), d = pose.d;
    this.camera.position.set(pose.x, pose.y, pose.z);
    this.camera.near = Math.max(10, d * 0.2);
    this.camera.far = d * 6;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(this.look);
    this.camera.updateMatrixWorld();
  }

  // ---------------------------------------------------------------- placement

  private place(key: string, id: string, at: Vector3, level = 1, build?: (ctx: BuildCtx) => Model): Placed {
    let p = this.placed.get(key);
    if (!p) {
      const ctx = { ...this.bctx!, level };
      const model = build ? build(ctx) : this.fresh(id, level, false);
      model.root.updateMatrixWorld(true);
      tmpBox.setFromObject(model.root);
      const h = tmpBox.isEmpty() ? 1 : Math.max(0.2, tmpBox.max.y);
      const occ = NO_FADE.test(id) || model.root.userData["ghost"] ? undefined : this.occluder(model.root, ART_M * this.buildK(id, level));
      model.root.scale.setScalar(ART_M);
      this.applyShadows(model.root);
      this.dynamic.add(model.root);
      p = { key, model, born: this.synced && !this.quiet.delete(key) ? this.t : -Infinity, seen: true, data: { id, h: h * ART_M, ...(occ ? { occ } : {}), ...(!occ && !model.root.userData["ghost"] && !/^(conv.|struct.conveyor|barrier.|capture.|res.)/.test(id) ? { pbox: this.hideBox(model.root, ART_M * this.buildK(id, level)) } : {}) }, sprites: [], extra: [] };
      this.placed.set(key, p);
    }
    p.seen = true;
    p.model.root.position.copy(at);
    const building = /^(sink|conv|struct)\./.test(id) && id !== "struct.gate";
    // buildings stand on the concrete slabs, not sunk into them (Doug, backlog R4 item 7)
    if (building) p.model.root.position.y += SLAB_TOP;
    this.popScale(p, ART_M * this.buildK(id, level));
    return p;
  }

  // ---------------------------------------------------------------- ready-built models (#23)
  //
  // Building a model in code is the costly part of the frame a building appears on (procedural geometry, then the
  // Meshy swap), so each kind is built once per level into a kept model and every placement copies it: the copy shares
  // the kept geometry (flagged `kept`, so removal leaves it) and gets its own copies of per-model materials (status
  // lights, lamps), as a fresh build would. Piles whose draw range shows their stock get their own geometry. Kinds the
  // level may need next are built in quiet frames after it loads; the kept models go with the level (dispose()).

  /**
   * A model for a placement: a copy of the kept one; when there is none yet, a fresh build as before (so a level's
   * first frame costs what it did) and the kind goes to the front of the list to keep.
   */
  private fresh(id: string, level: number, ghost: boolean): Model {
    const key = `${ghost ? "g" : "s"}|${level}|${id}`;
    const t = this.kept.get(key);
    if (t) return this.copyModel(t, !ghost);
    if (KEEPABLE.test(id) && !this.unkept.has(key) && !this.keepQ.includes(key)) this.keepQ.unshift(key);
    return buildModel(id, { ...this.bctx!, level, ...(ghost ? { ghost: true } : {}) });
  }

  /** Rigged characters drawn last frame: animation advanced vs skipped off screen (review probes). */
  animStats(): { mixed: number; culled: number } {
    return { mixed: this.rigged?.mixed ?? 0, culled: this.rigged?.culled ?? 0 };
  }

  /** The kept model for a kind, built now if missing; null for kinds that are never kept (characters, items, rigs). */
  private keepOne(id: string, level: number, ghost: boolean): Model | null {
    const key = `${ghost ? "g" : "s"}|${level}|${id}`;
    if (!KEEPABLE.test(id) || !this.bctx || this.unkept.has(key)) return null;
    let t = this.kept.get(key);
    if (!t) {
      t = buildModel(id, { ...this.bctx, level, ...(ghost ? { ghost: true } : {}) });
      let rigged = false;
      t.root.traverse((o) => { if ((o as SkinnedMesh).isSkinnedMesh) rigged = true; });
      if (rigged) { this.dropKept(t); this.unkept.add(key); return null; }
      this.kept.set(key, t);
    }
    return t;
  }

  /** A placement's copy of a kept model; `ownMats` gives it its own per-model materials (a blueprint swaps them all anyway). */
  private copyModel(t: Model, ownMats: boolean): Model {
    const root = t.root.clone(true);
    const src: Object3D[] = [], dst: Object3D[] = [];
    t.root.traverse((o) => { src.push(o); });
    root.traverse((o) => { dst.push(o); });
    const to = new Map<Object3D, Object3D>();
    src.forEach((o, i) => { to.set(o, dst[i]!); });
    const skinMats = this.bctx!.mats.all();
    const own = (m: Material): Material => (skinMats.includes(m) ? m : m.clone());
    for (const o of dst) {
      const m = o as Mesh;
      // loaded GLB meshes are shared already, as on a fresh build
      if (!m.isMesh || m.userData["shared"]) continue;
      if (m.userData["steps"]) m.geometry = m.geometry.clone();
      else m.userData["kept"] = true;
      if (ownMats) m.material = Array.isArray(m.material) ? m.material.map(own) : own(m.material);
    }
    const parts: Record<string, Object3D> = {};
    for (const [k, v] of Object.entries(t.parts)) parts[k] = to.get(v) ?? v;
    return { root, cls: t.cls, parts };
  }

  private dropKept(t: Model): void {
    const skinMats = this.bctx?.mats.all() ?? [];
    t.root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      disposeGeo(m);
      for (const x of Array.isArray(m.material) ? m.material : [m.material]) if (!skinMats.includes(x) && !(x as MeshBasicMaterial).map) x.dispose();
    });
  }

  /**
   * On a frame that put nothing new up, build kinds the level may show next, one at least and more while the frame's
   * budget lasts: whatever each open pad would put up (the next core level included), every kind the level places, at
   * level 1, the pads' blueprints, then the later core and converter levels.
   */
  private prepareKept(s: State): void {
    const busy = this.evSeen;
    this.evSeen = false;
    if (busy || !this.bctx || this.t < 0.5) return;
    // spare label canvases first: a pad's name, price and decal, for the few pads a core upgrade opens at once
    this.labels.stock(LABEL_SPARES, 2);
    // a story's named characters (Sela, Vale) load from the level's start, not on their first draw (#28)
    if (this.storyP) for (const id of [...this.storyP.customerModels.values(), ...this.storyP.fleeingModels.values()]) this.askNamed(id);
    if (!this.keepQ.length) {
      if (this.t < this.keepScan) return;
      this.keepScan = this.t + 0.5;
      const want = new Set<string>();
      const add = (id: string, level: number, ghost: boolean): void => {
        if (!KEEPABLE.test(id) || !hasModel(id) || this.unkept.has(`s|${level}|${id}`)) return;
        const k = `${ghost ? "g" : "s"}|${level}|${id}`;
        if (!this.kept.has(k)) want.add(k);
      };
      const specs = s.pads.flatMap((pad) => { if (pad.done) return []; const g = this.ghostSpecOf(this.pads.get(pad.id), s); return g ? [g] : []; });
      for (const g of specs) add(g.id, g.level, false);
      for (const e of this.manifest.entities) add(e.type, 1, false);
      for (const g of specs) add(g.id, g.level, true);
      // and every later level of the core and the converters, so an upgrade after next is ready too
      const cp = this.cp;
      for (const e of this.manifest.entities) {
        const top = e.type === "sink.core" ? cp?.core.levels.length ?? 1 : e.type.startsWith("conv.") ? cp?.converters[e.type]?.rateTicksByLevel.length ?? 1 : 1;
        for (let lv = 2; lv <= top; lv++) add(e.type, lv, false);
      }
      this.keepQ = [...want];
    }
    const t0 = this.nowFn();
    while (this.keepQ.length) {
      const k = this.keepQ.shift()!;
      if (this.kept.has(k)) continue;
      const a = k.indexOf("|"), b = k.indexOf("|", a + 1);
      this.keepOne(k.slice(b + 1), Number(k.slice(a + 1, b)), k[0] === "g");
      if (this.nowFn() - t0 >= KEEP_BUDGET_MS) break;
    }
  }

  /** Size multiplier for a placed id: the building scale times its own modelScale on buildings and the greenhouse dome (not belts or gates), else 1. */
  private buildK(id: string, level = 1): number {
    const sized = (/^(sink|conv|struct)\./.test(id) || id === "node.food_source") && id !== "struct.gate" && id !== "struct.conveyor";
    return sized ? this.devBuildScale * modelScaleFor(this.devModelScale, id, level) : 1;
  }

  /** Just the ground box and top of what stands taller than half the hero on a model that never fades (gates, depot, nodes): all a hidden pad needs. */
  private hideBox(root: Object3D, sc: number): { x0: number; x1: number; z0: number; z1: number; top: number } | undefined {
    const half = (0.5 * ART_M * this.devCharScale) / sc, box = new Box3();
    root.traverse((o) => { const m = o as Mesh; if (!m.isMesh) return; tmpBox.setFromObject(m); if (!tmpBox.isEmpty() && tmpBox.max.y > half) box.union(tmpBox); });
    return box.isEmpty() ? undefined : { x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z, top: box.max.y };
  }

  /** The hiding part of a freshly built model (root still at the origin, unscaled), or none when nothing on it stands taller than half the hero. */
  /**
   * Starts shader programs building ahead of use. Not compileAsync: its 10 ms poll reads
   * `currentProgram.isReady()` from a timer, and once a warm material is disposed or swapped before the
   * poll sees it done, that throws an uncaught TypeError outside any promise (the probe's "reading 'isReady'")
   * and keeps polling. compile() queues the same programs, the driver links them in parallel, and nothing polls.
   */
  private warmPrograms(obj: Object3D): void {
    try { this.gl?.compile?.(obj, this.camera, this.scene); } catch { /* a warm-up is never worth a frame */ }
  }

  private occluder(root: Object3D, sc: number): Occ | undefined {
    const half = (0.5 * ART_M * this.devCharScale) / sc;
    const box = new Box3();
    const meshes: Mesh[] = [];
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      meshes.push(m);
      tmpBox.setFromObject(m);
      if (!tmpBox.isEmpty() && tmpBox.max.y > half) box.union(tmpBox);
    });
    if (box.isEmpty()) return undefined;
    const occ: Occ = { x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z, top: box.max.y, fade: 1, on: false, swaps: [], see: [] };
    // own see-through copies, so a shared material never fades another building; made now with their
    // programs compiled in the background, because flipping `transparent` later recompiles on the spot
    const warm = new Group();
    const see = (m: Material): Material => { const c = m.clone(); c.transparent = true; c.depthWrite = false; occ.see.push({ m: c, a: m.opacity }); return c; };
    for (const m of meshes) {
      const f = Array.isArray(m.material) ? m.material.map(see) : see(m.material);
      occ.swaps.push([m, m.material, f]);
      warm.add(new Mesh(m.geometry, f));
    }
    this.warmPrograms(warm);
    return occ;
  }

  /** Note every pad whose ground point this box hides from the camera (the sight line up to the box's top crosses it). Walls and buildings both call it. */
  private padsBehind(bx: number, bz: number, ang: number, sx: number, sz: number, x0: number, x1: number, z0: number, z1: number, top: number, ux: number, uz: number, slope: number): void {
    if (!this.padPts.length) return;
    const co = Math.cos(ang), si = Math.sin(ang), reach = top / slope;
    for (const q of this.padPts) {
      const wx = q.x - bx, wz = q.z - bz;
      if (segHitsBox((wx * co - wz * si) / sx, (wx * si + wz * co) / sz, ((ux * co - uz * si) * reach) / sx, ((ux * si + uz * co) * reach) / sz, x0, x1, z0, z1)) this.padHidden.set(q.id, Math.max(this.padHidden.get(q.id) ?? 0, top));
    }
  }

  /**
   * Fade whatever stands between the hero and the camera (backlog R5 #4). The camera angle is fixed, so
   * an object hides the hero when the ground line from the hero's feet toward the camera crosses its
   * box before the sight line has climbed past its top less half the hero's height: one 2D test per
   * object, no raycasts. In front of a building or beside it never fades it; standing inside does.
   */
  private fadeOccluders(pl: V, dt: number): void {
    const cx = this.camera.position.x - this.look.x, cz = this.camera.position.z - this.look.z;
    const flat = Math.hypot(cx, cz) || 1;
    const ux = cx / flat, uz = cz / flat, slope = Math.max(0.05, (this.camera.position.y - this.look.y) / flat);
    const half = 0.5 * ART_M * this.devCharScale;
    for (const p of this.placed.values()) {
      const pb = p.data["pbox"] as { x0: number; x1: number; z0: number; z1: number; top: number } | undefined;
      if (pb && p.model.root.visible) { const r = p.model.root; this.padsBehind(r.position.x, r.position.z, r.rotation.y, r.scale.x || 1, r.scale.z || 1, pb.x0, pb.x1, pb.z0, pb.z1, r.position.y + pb.top * r.scale.y, ux, uz, slope); }
      const o = p.data["occ"] as Occ | undefined;
      if (!o) continue;
      const r = p.model.root;
      const reach = (r.position.y + o.top * r.scale.y - half) / slope;
      let hidden = false;
      if (r.visible && reach > 0) {
        // into the root's frame: undo its turn, then its per-axis scale
        const c = Math.cos(r.rotation.y), s = Math.sin(r.rotation.y);
        const wx = pl.x - r.position.x, wz = pl.y - r.position.z;
        const sx = r.scale.x || 1, sz = r.scale.z || 1;
        // grazing a corner is not hiding: shrink the box by a third of half the hero's height
        const ix = (0.3 * half) / sx, iz = (0.3 * half) / sz;
        hidden = segHitsBox((wx * c - wz * s) / sx, (wx * s + wz * c) / sz, ((ux * c - uz * s) * reach) / sx, ((ux * s + uz * c) * reach) / sz, o.x0 + ix, o.x1 - ix, o.z0 + iz, o.z1 - iz);
      }
      if (r.visible) this.padsBehind(r.position.x, r.position.z, r.rotation.y, r.scale.x || 1, r.scale.z || 1, o.x0, o.x1, o.z0, o.z1, r.position.y + o.top * r.scale.y, ux, uz, slope);
      const mul = o.mul ?? 1;
      if (o.fade === 1 && !hidden && mul === 1 && !o.on) continue;
      o.fade = hidden ? Math.max(FADE_TO, o.fade - dt * 6) : Math.min(1, o.fade + dt * 4);
      const on = o.fade < 1 || mul < 1;
      if (on !== o.on) { for (const [m, solid, see] of o.swaps) m.material = on ? see : solid; o.on = on; }
      if (on) for (const e of o.see) e.m.opacity = e.a * o.fade * mul;
    }
  }

  /** Per-frame facts the wall sections need to decide whether they hide the hero (set before the barriers are laid out). */
  private setWallCtx(pl: V, dt: number): void {
    const cx = this.camera.position.x - this.look.x, cz = this.camera.position.z - this.look.z;
    const flat = Math.hypot(cx, cz) || 1;
    this.wallCtx = { px: pl.x, pz: pl.y, ux: cx / flat, uz: cz / flat, slope: Math.max(0.05, (this.camera.position.y - this.look.y) / flat), half: 0.5 * ART_M * this.devCharScale, dt };
    this.wallAlpha = this.wallNext;
    this.wallNext = new Map();
    for (const t of this.wallTwins.values()) t.twin.begin();
  }

  /**
   * The see-through twin of a wall batch: same geometry, a copy of its material that reads each
   * instance's opacity from the instance colour's red channel (N9b: fade one section at a time).
   * Rebuilt when the batch's geometry or material changes (a Meshy wall landed).
   */
  private wallTwin(bt: Batch): Batch {
    let t = this.wallTwins.get(bt);
    const geo = bt.mesh.geometry, mat = bt.material;
    if (!t || t.geo !== geo || t.solid !== mat) {
      t?.see.dispose();
      const see = mat.clone();
      see.transparent = true; see.depthWrite = false;
      see.customProgramCacheKey = () => "wallfade";
      see.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace("#include <color_fragment>", "diffuseColor.a *= vColor.r;"); };
      if (t) t.twin.swap(geo, see);
      else t = { twin: new Batch(geo, see, this.scene, 16, "wallsFading"), solid: mat, geo, see };
      t.solid = mat; t.geo = geo; t.see = see;
      this.wallTwins.set(bt, t);
      t.twin.begin();
      const warm = new InstancedMesh(geo, see, 1);
      warm.setColorAt(0, new Color(1, 1, 1));
      this.warmPrograms(warm);
    }
    return t.twin;
  }

  /** Lay one wall piece: solid in its own batch, or in the fading twin while (and as it eases back from) hiding the hero. */
  private pushWall(batch: Batch, x: number, z: number, ang: number, sx: number, sy: number, sz: number, tint?: Color): void {
    const c = this.wallCtx;
    const geo = batch.mesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox!;
    this.padsBehind(x, z, ang, sx, sz, bb.min.x, bb.max.x, bb.min.z, bb.max.z, bb.max.y * sy, c.ux, c.uz, c.slope);
    let target = 1;
    const reach = (bb.max.y * sy - c.half) / c.slope;
    if (reach > 0) {
      const co = Math.cos(ang), si = Math.sin(ang), wx = c.px - x, wz = c.pz - z, i = 0.3 * c.half;
      if (segHitsBox(wx * co - wz * si, wx * si + wz * co, (c.ux * co - c.uz * si) * reach, (c.ux * si + c.uz * co) * reach, bb.min.x * sx + i, bb.max.x * sx - i, bb.min.z * sz + i, bb.max.z * sz - i)) target = FADE_TO;
    }
    const key = `${Math.round(x)},${Math.round(z)}`;
    const prev = this.wallAlpha.get(key) ?? 1;
    const now = target < prev ? Math.max(target, prev - c.dt * 6) : Math.min(target, prev + c.dt * 4);
    this.wallNext.set(key, now);
    if (now >= 1) { batch.push(tmpM, tint); return; }
    this.wallFadeColor.setRGB(now, now, now);
    this.wallTwin(batch).push(tmpM, this.wallFadeColor);
  }

  /** Squash-and-stretch pop for anything that appeared after the level loaded (0 -> 1.15 -> 1, 400 ms). */
  private popScale(p: Placed, base: number, sx = 1, sz = 1): void {
    const age = this.t - p.born;
    const r = p.model.root;
    if (age >= 0.45 || !Number.isFinite(age)) { r.scale.set(base * sx, base, base * sz); return; }
    const k = age / 0.45;
    const up = k < 0.55 ? (k / 0.55) * 1.15 : 1.15 - ((k - 0.55) / 0.45) * 0.15;
    const squash = Math.sin(k * Math.PI * 2) * 0.12 * (1 - k);
    r.scale.set(base * sx * up * (1 + squash), base * up * (1 - squash), base * sz * up * (1 + squash));
  }

  private sprite(p: Placed, i: number): Sprite {
    let s = p.sprites[i];
    if (!s) {
      s = new Sprite();
      s.renderOrder = 10;
      this.dynamic.add(s);
      p.sprites[i] = s;
    }
    return s;
  }

  /**
   * Wall drawn along a section from fraction f0 to f1 (whole sections, and the runs beside a gate).
   * Meshy tiles keep their proportions, laid end to end; the code panel stretches to the run.
   */
  private wallRun(a: Vector3, dx: number, dz: number, ang: number, len: number, f0: number, f1: number, reinforced: boolean, low: boolean, k: number): void {
    const W = this.walls!, run = len * (f1 - f0), h = ART_M * Math.max(0.05, k);
    const fit = this.wallFit[reinforced ? "reinforced" : "wall"];
    const batch = low ? (reinforced && fit ? W.crackedR : W.cracked) : reinforced ? W.reinforced : W.wall;
    if (!fit) {
      const f = (f0 + f1) / 2;
      tmpM.makeRotationY(ang).scale(tmpV.set(run, h, ART_M)).setPosition(a.x + dx * f, 0, a.z + dz * f);
      this.pushWall(batch, a.x + dx * f, a.z + dz * f, ang, run, h, ART_M);
      return;
    }
    const n = Math.max(1, Math.round(run / (fit.len * ART_M)));
    for (let j = 0; j < n; j++) {
      const f = f0 + ((j + 0.5) / n) * (f1 - f0);
      tmpM.makeRotationY(ang).scale(tmpV.set(run / n / fit.len, h, ART_M * fit.depth)).setPosition(a.x + dx * f, 0, a.z + dz * f);
      this.pushWall(batch, a.x + dx * f, a.z + dz * f, ang, run / n / fit.len, h, ART_M * fit.depth, low ? CRACKED : undefined);
    }
  }

  /** A Meshy wall section has landed: its batch (and the matching cracked one) draw it from now on. */
  private meshyWall(e: MeshyEntry): void {
    const g = meshyGeometry(e.file);
    if (!g || !this.walls || !e.batch) return;
    if (e.batch === "rubble") {
      // tiles are stretched over the zone rect, so the rockslide fills a 1 x 1 m footprint like the code rubble
      const b = g.geo.boundingBox!;
      g.geo.translate(-(b.min.x + b.max.x) / 2, 0, -(b.min.z + b.max.z) / 2).scale(1 / Math.max(0.01, b.max.x - b.min.x), 1, 1 / Math.max(0.01, b.max.z - b.min.z));
      this.geos.push(g.geo);
      this.walls.rubble.swap(g.geo, g.mat);
      // ridges and outcrops (the hopper bounds and the land beyond the gates) become Rockslide tiles too
      this.walls.terrain.swap(g.geo, g.mat);
      this.walls.terrain.mesh.castShadow = true;
      this.rockslide = true;
      for (const [k, kind] of this.terrainKeys) {
        if (kind === "chasm") continue;
        const pl = this.placed.get(k);
        if (pl) { this.removePlaced(pl); this.placed.delete(k); }
      }
      return;
    }
    const box = g.geo.boundingBox!;
    const cracked = crackGeo(g.geo);
    this.geos.push(g.geo, cracked);
    this.walls[e.batch].swap(g.geo, g.mat);
    this.walls[e.batch === "wall" ? "cracked" : "crackedR"].swap(cracked, g.mat);
    this.wallFit[e.batch] = { len: box.max.x - box.min.x, depth: e.depth ?? 1 };
  }

  /** A turret standing in a wall line (on its plinth), with its GLB base when loaded. */
  private wallTurret(ctx: BuildCtx): Model {
    const m = buildTurret(ctx, true);
    applyMeshy(m, "struct.ranged_defense", ctx.level, ctx.ghost);
    return m;
  }

  private removePlaced(p: Placed): void {
    this.dynamic.remove(p.model.root);
    const occ = p.data["occ"] as Occ | undefined;
    if (occ) {
      for (const [m, solid] of occ.swaps) m.material = solid;
      for (const e of occ.see) e.m.dispose();
    }
    p.model.root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      disposeGeo(m);
      const mat = m.material as MeshBasicMaterial;
      // shared skin materials stay; per-model clones (status lights, lamps) go
      if (mat && !this.bctx?.mats.all().includes(mat) && !mat.map) mat.dispose();
    });
    for (const s of p.sprites) this.dynamic.remove(s);
    for (const o of p.extra) {
      if (!o) continue;
      this.dynamic.remove(o);
      const ghost = o.userData["ghost"] as MeshLambertMaterial | undefined;
      if (ghost) {
        o.traverse((c) => { if ((c as Mesh).isMesh) disposeGeo(c as Mesh); });
        ghost.dispose();
        continue;
      }
      const m = o as Mesh;
      if (m.isMesh && m.geometry !== this.scaffoldGeo && m.geometry !== this.padPlane && m.geometry !== this.poleGeo) m.geometry.dispose();
    }
  }

  private anchorWorld(p: Placed, name: Parameters<typeof getAnchor>[1], out = v3()): Vector3 {
    const a = getAnchor(p.model.root, name);
    p.model.root.updateMatrixWorld();
    return a ? a.getWorldPosition(out) : out.copy(p.model.root.position);
  }

  // ---------------------------------------------------------------- entities

  private syncCore(s: State): void {
    const p = this.place(`core:${s.core.level}`, "sink.core", this.wv(s.core.pos), s.core.level);
    // a dark core lies half buried and heaves itself out when it lights
    this.coreSink = s.core.dormant ? 1 : Math.max(0, this.coreSink - 0.02);
    if (this.coreSink > 0) p.model.root.position.y -= ART_M * CORE_BURIED * this.coreSink;
    // the flame is the core's only light, shown only while it burns (outpost-ops#492)
    const { flame, spin } = p.model.parts;
    const k = this.fuelK;
    const out = s.core.fuel <= 0;
    const flicker = k < 0.25 ? 0.8 + 0.2 * Math.sin(this.t * 25) : 1;
    if (flame) {
      flame.visible = !out && TIERS[this.quality].halos;
      const pulse = 1 + Math.sin(this.t * 6) * 0.06;
      flame.scale.set((0.5 + 0.6 * k) * pulse, (0.5 + 0.8 * k) * pulse * flicker, (0.5 + 0.6 * k) * pulse);
    }
    if (spin) spin.rotation.y += (0.4 + 2 * k) * 0.016;
    // the core keeps fuel as a number, but the ore waits visibly in its hopper: a pile scaled from the
    // fuel level (capped), drawn the way a converter shows its input queue (renderer only, no sim state)
    const CORE_HOPPER_MAX = 9; // most ore drawn at full fuel
    const CORE_HOPPER_R = 1.35; // model units from the core's centre: just past its 1.2 radius
    if (this.cp && s.core.fuel > 0 && !s.core.dormant) {
      let ore: string | null = this.coreFed;
      if (ore === null) for (const [res, v] of Object.entries(this.cp.core.accepts)) if (ore === null || v < (this.cp.core.accepts[ore] ?? 0)) ore = res;
      if (ore) {
        const n = Math.min(CORE_HOPPER_MAX, Math.max(1, Math.ceil(k * CORE_HOPPER_MAX)));
        // the deposit anchor sits inside the round body, so the pile goes on the ground just outside
        // it, on the same bearing (the hatch side)
        const dep = this.anchorWorld(p, "deposit", tmpV), root = p.model.root.position;
        const dx = dep.x - root.x, dz = dep.z - root.z, d = Math.hypot(dx, dz) || 1;
        const r = p.model.root.scale.x * CORE_HOPPER_R;
        const cx = root.x + (dx / d) * r, cz = root.z + (dz / d) * r;
        for (let i = 0; i < n; i++) this.items!.add(ore, cx + ((i % 3) - 1) * 6, root.y + 2 + Math.floor(i / 3) * 2, cz + (Math.floor(i / 3) - 1) * 6, i);
      }
    }
  }

  /**
   * Story kiosk restore (cue `kioskRestore`): the ruined model cross-fades into the ordinary one by opacity over the cue's seconds,
   * then the ordinary one is the kiosk for the rest of the level. While it is lit and ruined, a warm light stands over it (it fades
   * out with the ruin). Returns the kiosk placement everything else (crates, chips, customers) hangs from.
   */
  private kioskRestore(sales: NonNullable<State["sales"]>, kiosk: Placed): Placed {
    if (this.kioskFadeDone) return kiosk;
    const secs = this.storyP?.kioskRestore ?? null;
    const at = this.wv(sales.pos);
    const lit = this.storyP?.kioskLit !== false;
    if (!this.kioskLight && lit) { this.kioskLight = new PointLight(new Color(this.tokens.lampWarm), 0, 0, KIOSK_LIGHT.decay); this.scene.add(this.kioskLight); }
    let k = 0;
    if (secs !== null) {
      this.kioskFadeAt ??= this.t;
      k = clamp01((this.t - this.kioskFadeAt) / Math.max(0.1, secs));
    }
    if (this.kioskLight) {
      this.kioskLight.position.set(at.x, KIOSK_LIGHT.up * ART_M, at.z + KIOSK_LIGHT.toward * ART_M);
      this.kioskLight.distance = KIOSK_LIGHT.reach * ART_M;
      this.kioskLight.intensity = lit ? KIOSK_LIGHT.power * (1 - k) : 0;
    }
    if (secs === null) return kiosk;
    const fresh = this.place("sales2", "sink.sales_point", at, 1);
    const occ = kiosk.data["occ"] as Occ | undefined, occ2 = fresh.data["occ"] as Occ | undefined;
    if (occ) occ.mul = 1 - k;
    if (occ2) occ2.mul = k;
    if (k < 1) return kiosk;
    // done: the ordinary kiosk takes over the "sales" key and the ruin goes
    this.placed.delete("sales2");
    this.removePlaced(kiosk);
    fresh.key = "sales";
    this.placed.set("sales", fresh);
    if (occ2) occ2.mul = 1;
    this.kioskFadeDone = true;
    return fresh;
  }

  private syncSales(s: State, a: number): void {
    const sales = s.sales;
    if (!sales) return;
    // a story level can name the ruined kiosk model with params "kiosk.aged" (outpost-ops#358)
    const aged = !!(this.manifest.params["kiosk.aged"] ?? 0);
    let kiosk = this.place("sales", "sink.sales_point", this.wv(sales.pos), aged ? 2 : 1);
    if (aged) kiosk = this.kioskRestore(sales, kiosk);
    // the clerk pad: whoever stands on it (hero or clerk) rings up the queue; no register object
    const reg = this.place("register", "sink.sales_point.register", this.wv(sales.register));
    // every standing plate (clerk, operator, pickup, drop-off) draws at the one plot plate size
    if (this.devPlateSize !== null) reg.model.root.scale.setScalar(this.devPlateSize);
    // the clerk pad is look D: the credit-coin icon itself, flat on the ground (one path for every level); the plate model stays
    // built for its anchors and scale but is never drawn
    reg.model.root.visible = false;
    let regDecal = reg.extra[0] as Mesh | undefined;
    if (!regDecal) {
      regDecal = new Mesh(this.padPlane!, new MeshBasicMaterial({ visible: false }));
      regDecal.renderOrder = 1;
      this.dynamic.add(regDecal);
      reg.extra[0] = regDecal;
    }
    // story: the kiosk stays dark (no coin decal, crates, chips or pile) until a cue lights it
    const lit = this.storyP?.kioskLit !== false;
    const regLight = this.padMarkLight();
    const rdm = this.labels.meshMaterial(`clerk|${regLight}|${!!this.padIcons?.ready("operate-clerk")}`, () => this.operatePadArt("operate-clerk", regLight));
    if (rdm && lit) { this.glowFinish(rdm); regDecal.material = rdm; regDecal.visible = true; this.hideUnderCharacters(rdm); } else regDecal.visible = false;
    const regAt = this.wv(sales.register);
    regDecal.position.set(regAt.x, 2.4, regAt.z);
    regDecal.scale.setScalar(0.75 * reg.model.root.scale.x);
    if (lit) this.shelfCrates(sales, kiosk);
    // the currency pile by the clerk pad
    const items = this.items!;
    const pile = this.wv(sales.pile);
    const coin = "res.currency";
    const pn = lit ? Math.min(30, sales.pileN) : 0;
    for (let i = 0; i < pn; i++) {
      const col = i % 3, row = Math.floor(i / 3);
      items.add(coin, pile.x + (col - 1) * 8 + (row % 2) * 2, DECAL_Y + 0.4 + row * items.height(coin), pile.z + ((col * 7) % 3) * 2, row * 0.7);
    }
    // customers: queue faces the kiosk, leaving ones walk off
    sales.queue.forEach((c, i) => this.customer(`q:${i}`, c, a, true, kiosk, sales.serving));
    sales.leaving.forEach((c, i) => this.customer(`l:${i}`, c, a, false, kiosk));
  }

  /**
   * One open crate per sellable good on the kiosk's counter ledge, with the units it holds
   * visible inside (up to two layers of four) and a count chip above it that reads at phone size.
   */
  private shelfCrates(sales: NonNullable<State["sales"]>, kiosk: Placed): void {
    const items = this.items!, crates = this.walls!.crate;
    const dep = this.anchorWorld(kiosk, "deposit", tmpV2).clone();
    const n = Math.max(1, sales.sells.length);
    const cap = (this.cp?.sales as { shelfCap?: number } | undefined)?.shelfCap ?? 10;
    const pitch = Math.min(0.85, 2.1 / n) * ART_M;
    // few goods get bigger crates (and bigger items) so a lone shelf still reads at phone size
    const ck = Math.min(1.45, pitch / (0.56 * ART_M));
    sales.sells.forEach((res, i) => {
      const x = dep.x + (i - (n - 1) / 2) * pitch;
      tmpM.makeScale(ART_M * ck, ART_M, ART_M * ck).setPosition(x, dep.y, dep.z);
      crates.push(tmpM);
      const have = sales.shelf[res] ?? 0;
      const shown = Math.min(8, have);
      const ih = items.height(res) * 0.75 * SHELF_K;
      for (let j = 0; j < shown; j++) {
        const layer = Math.floor(j / 4), c = j % 2, r = Math.floor((j % 4) / 2);
        items.add(res, x + (c - 0.5) * 0.2 * ART_M * ck, dep.y + 0.05 * ART_M + layer * ih, dep.z + (r - 0.5) * 0.15 * ART_M, 0.4 * c + r, 0.78 * ck * SHELF_K);
      }
      const chip = this.sprite(kiosk, i);
      const full = have >= cap;
      chip.visible = this.labels.apply(chip, `shelf|${res}|${have}|${full}`, () => this.shelfChipArt(res, have, full), textSprite(TEXT.main, 40, 64));
      chip.position.set(x, dep.y + 0.78 * ART_M, dep.z + 0.12 * ART_M);
    });
    for (let i = sales.sells.length; i < kiosk.sprites.length; i++) kiosk.sprites[i]!.visible = false;
  }

  /** Count chip: resource icon and number; green when a shelf is full (good), red "n!" when a stock is over (blocked). */
  private shelfChipArt(res: string, n: number, full: boolean, over = false): LabelArt {
    const t = this.tokens, ui = this.tokens.paper;
    const num = over ? `${n}!` : `${n}`;
    const w = this.labels.textWidth(num, 40) + 78;
    const bg = over ? t.danger : full ? t.ok : t.ink, fg = full && !over ? t.ink : ui.panel;
    return {
      w, h: 64,
      draw: (g, W) => {
        roundRect(g, 3, 3, W - 6, 58, 29);
        g.fillStyle = bg; g.globalAlpha = full || over ? 1 : 0.85; g.fill(); g.globalAlpha = 1;
        g.lineWidth = 4; g.strokeStyle = full && !over ? t.ink : ui.panel; g.stroke();
        drawIcon(g, 32, 32, 18, resToken(t, res), t.ink);
        g.font = `800 40px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillStyle = fg; g.fillText(num, 32 + (W - 32) / 2 - 2, 35);
      },
    };
  }

  private namedAsked = new Set<string>();

  /** Start loading a story's named character (and the props it holds); the level asks ahead, the first draw asks again. */
  private askNamed(id: string): void {
    if (this.namedAsked.has(id)) return;
    this.namedAsked.add(id);
    const props = (meshyEntries().find((e) => e.id === id)?.held?.["*"] ?? []).map((x) => x.prop);
    void loadMeshy(undefined, new Set([id, ...props]), undefined, true);
  }
  /** Where and when a swapped fleeing hostile (story fleeingModels) started its run, for the ease-in. */
  private fleeFrom = new Map<string, { x: number; y: number; tick: number; ease: boolean }>();
  /**
   * A hostile's fall filmed in the level (story `fall`, fallTick): the fleeing hostile stands where it was hit and
   * plays its `fall` clip once while play is paused; the camera eases in closer and lower and back out; the helmet it
   * wears (a copy of its dropped capture) comes off when its head meets the ground and tumbles to where play draws it.
   */
  private fallStage: FallStage | null = null;
  /** After a filmed fall: where the clip left the runner against the sim spot (world units); its run starts there. */
  private fleeOff = new Map<string, { x: number; y: number; t0: number }>();
  /**
   * The commander's kneel-and-lift (story `kneel`, kneelTick): play paused, the commander steps up to where the picked-up
   * helmet lay, plays the `kneel` clip once (outpost-ops#258) and holds its last pose, helmet in both hands, to the
   * level's end. The helmet follows the clip's own path (tools/cinematics/s258/kneel_lift.py anchor_state).
   */
  private kneelStage: KneelStage | null = null;
  /** The warm fill over the kneeling commander (outpost-ops#277): the helmet beat is the story's end and the night floor left it dark. */
  private kneelLight: PointLight | null = null;
  private spotKey: PointLight | null = null;
  private spotRim: PointLight | null = null;
  private spotK = 0;
  private spotPos: { x: number; z: number } = { x: 0, z: 0 };

  /** The line's speaker lit in the night: a pale key from the camera's side and a cold rim from behind, eased in and out. */
  private talkerSpot(at: { x: number; z: number } | null, dt: number): void {
    if (at) this.spotPos = at;
    this.spotK = clamp01(this.spotK + (at ? 1 : -1) * dt * 4);
    if (this.spotK <= 0) { if (this.spotKey) { this.spotKey.intensity = 0; this.spotRim!.intensity = 0; } return; }
    if (!this.spotKey) {
      this.spotKey = new PointLight(new Color("#fff1d8"), 0, 0, SPOT_LIGHT.decay);
      this.spotRim = new PointLight(new Color("#8fb4ff"), 0, 0, SPOT_LIGHT.decay);
      this.scene.add(this.spotKey, this.spotRim);
    }
    const H = ART_M * 2, { x, z } = this.spotPos;
    const cdx = this.camera.position.x - x, cdz = this.camera.position.z - z, cl = Math.hypot(cdx, cdz) || 1;
    this.spotKey.position.set(x + (cdx / cl) * H * SPOT_LIGHT.toward, H * SPOT_LIGHT.up, z + (cdz / cl) * H * SPOT_LIGHT.toward);
    this.spotRim!.position.set(x - (cdx / cl) * H * SPOT_LIGHT.toward, H * SPOT_LIGHT.up, z - (cdz / cl) * H * SPOT_LIGHT.toward);
    for (const l of [this.spotKey, this.spotRim!]) l.distance = H * SPOT_LIGHT.reach;
    this.spotKey.intensity = SPOT_LIGHT.key * this.spotK;
    this.spotRim!.intensity = SPOT_LIGHT.rim * this.spotK;
  }
  /** Story kiosk: the warm light over the lit ruin, when its restore fade began, whether it has finished. */
  private kioskLight: PointLight | null = null;
  private kioskFadeAt: number | null = null;
  private kioskFadeDone = false;
  /** The last drawn model of a pickup capture (manifest pickup): the lift starts from its size. */
  private pickupModel: Object3D | null = null;
  /** Captures seen carried by a boss (heldBy): once dropped, story showDropped draws them before they are revealed. */
  private bossHeld = new Set<number>();
  private customer(key: string, c: CustomerState, a: number, queued: boolean, kiosk: Placed, serving?: { customer: number; ticks: number; of: number }): void {
    const pos = this.interp.pos(key, c.pos, a);
    const look = lookFor(c.kind, this.tokens, this.skin.models);
    const vel = this.interp.vel(key);
    const moving = Math.hypot(vel.x, vel.y) > 0.05;
    const yaw0 = moving ? Math.atan2(vel.x, vel.y) : queued ? Math.atan2(kiosk.model.root.position.x - pos.x, kiosk.model.root.position.z - pos.y) : this.yaw.get(key) ?? 0;
    // a trader talking to the commander turns to him, not the kiosk, and stays turned until she walks
    const tk = `ride:${c.id}`;
    let yaw = yaw0;
    if (moving) this.yaw.delete(tk);
    else if (this.storyP?.faceFor(tk) || this.yaw.has(tk)) yaw = this.talkYaw(tk, pos, this.yaw.get(tk) ?? yaw0, moving);
    this.yaw.set(key, yaw);
    const anim = this.anim(key, moving ? 0.8 : 0, false);
    if (c.angry) anim.hit = 0.25 + 0.25 * Math.sin(this.t * 12);
    // a rigged Meshy trader once loaded (keyed by customer, so queue moves keep its clip); else the crowd figure
    // a named trader (Sela) has her own model, loaded on first use; until it lands the shared trader stands in
    const named = this.storyP?.customerModels.get(c.id);
    if (named) this.askNamed(named);
    const rig = (named ? this.rigged?.entryFor(named) : undefined) ?? this.rigged?.entryFor(c.kind);
    // still in Sela's buggy, or climbing out of it: StoryProps draws her there and hands over at the spot she will stand on
    if (this.storyP?.riding(c.id, named, ART_M * look.scale * this.devCharScale / 0.9 * (rig?.height ?? 1.1), { x: pos.x, z: pos.y, faceX: kiosk.model.root.position.x, faceZ: kiosk.model.root.position.z }, key.startsWith("l:"))) return;
    if (rig) {
      const cheer = (this.cheerUntil.get(`c:${c.id}`) ?? 0) > this.t;
      // a named trader's walk is paced to her ground speed so her feet plant instead of sliding (Doug 2026-11-28)
      const stride = moving && named ? this.rigged!.strideSpeed(`c:${c.id}`, "walk") : 0;
      const pace = stride > 0 ? Math.min(1.8, Math.max(0.4, (Math.hypot(vel.x, vel.y) * TPS) / stride)) : undefined;
      this.rigged!.add(`c:${c.id}`, named && rig.id === named ? named : c.kind, rig, { moving, hurried: c.kind.endsWith("impatient"), cheer, ...(pace !== undefined ? { pace } : {}) }, pos.x, pos.y, yaw, ART_M * look.scale * this.devCharScale / 0.9);
      this.blobs!.add(pos.x, pos.y, 10 * look.scale * this.devCharScale);
    } else this.addCharacter(look, anim, pos, yaw, null);
    // a bulk trader wheels its order away on the cart (angry ones leave empty-handed)
    if (look.push && !queued && !c.angry) this.cartLoad(c, pos, yaw, look.scale * this.devCharScale);
    if (queued) {
      // order bubble with the patience arc
      const pk = Math.round(clamp01(c.patience / Math.max(1, c.patienceMax)) * 10);
      const sp = this.bubbleSprite(key);
      const sv = serving && serving.customer === c.id ? Math.round(clamp01(serving.ticks / Math.max(1, serving.of)) * 8) : -1;
      const ok = this.labels.apply(sp, `ord|${c.res}|${this.itemIcons?.version(c.res) ?? "-"}|${c.want}|${pk}|${sv}`, () => this.orderArt(c.res, c.want, pk / 10, sv < 0 ? null : sv / 8), ORDER_H);
      sp.visible = ok;
      // the tail tip keeps its height over the trader's head: the taller bubble grows upward
      sp.position.set(pos.x, ART_M * look.scale * this.devCharScale * 1.55 + (ORDER_H - ORDER_H_OLD) / 2, pos.y);
    }
  }

  /** The bought goods stacked on a leaving bulk trader's cart deck, three by two per layer. */
  private cartLoad(c: CustomerState, pos: V, yaw: number, k: number): void {
    const items = this.items!, fwd = 0.68 * ART_M * k, deck = 0.36 * ART_M * k, pitch = 0.17 * ART_M * k;
    const sin = Math.sin(yaw), cos = Math.cos(yaw), ih = items.height(c.res) * 0.8;
    for (let j = 0; j < Math.min(c.want, 12); j++) {
      const layer = Math.floor(j / 6), col = (j % 3) - 1, row = Math.floor((j % 6) / 3) - 0.5;
      const lx = col * pitch, lz = fwd + row * pitch;
      items.add(c.res, pos.x + lx * cos + lz * sin, deck + layer * ih, pos.y - lx * sin + lz * cos, yaw + 0.3 * col, 0.8);
    }
  }

  private bubbles = new Map<string, { s: Sprite; seen: number }>();
  private healCrosses = new Map<string, Mesh>();
  private healSeen = new Set<string>();
  private healGeo: ExtrudeGeometry | null = null;
  private healMat: MeshStandardMaterial | null = null;
  /** Screen box (CSS px) of a label sprite: its world size laid along the camera's right and up. */
  private spriteBox(s: Sprite, right: Vector3, up: Vector3): { x0: number; y0: number; x1: number; y1: number } {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const c = new Vector3();
    for (const [fx, fy] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
      c.copy(s.position).addScaledVector(right, (fx - s.center.x) * s.scale.x).addScaledVector(up, (fy - s.center.y) * s.scale.y);
      const q = this.toScreen(c);
      x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y);
    }
    return { x0, y0, x1, y1 };
  }

  /** A trader's order bubble is lifted off the shelf chip or guide line it would cover (a crowd at the kiosk stacks them). */
  private declutterOrders(): void {
    const ords: Sprite[] = [], fixed: Sprite[] = [];
    for (const o of this.dynamic.children) {
      const sp = o as Sprite;
      if (!sp.isSprite || !sp.visible) continue;
      const k = sp.userData["label"] as string | undefined;
      if (k?.startsWith("ord|")) ords.push(sp);
      else if (k?.startsWith("shelf|") || k?.startsWith("guide|")) fixed.push(sp);
    }
    if (!ords.length || !fixed.length) return;
    this.camera.updateMatrixWorld();
    const right = new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0), up = new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    const area = (b: { x0: number; y0: number; x1: number; y1: number }): number => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
    const fb = fixed.map((f) => this.spriteBox(f, right, up));
    for (const sp of ords) {
      const home = sp.position.y;
      for (let n = 0; n < 6; n++) {
        const b = this.spriteBox(sp, right, up);
        const hit = fb.some((f) => {
          const w = Math.min(b.x1, f.x1) - Math.max(b.x0, f.x0), h = Math.min(b.y1, f.y1) - Math.max(b.y0, f.y0);
          return w > 0 && h > 0 && w * h > 0.1 * Math.min(area(b), area(f));
        });
        if (!hit) break;
        sp.position.y += sp.scale.y * 0.5;
      }
      if (sp.position.y > home + sp.scale.y * 3) sp.position.y = home;
    }
  }

  /** A trader's order bubble or a pad's price label that straddles the screen's side edge slides in along the camera's right until the whole label shows. */
  private clampEdgeLabels(): void {
    const EDGE_HUD_BOTTOM = 90, EDGE_HUD_TOP = 110;
    const m = 4, w = this.cssW;
    let right: Vector3 | null = null;
    for (const o of this.dynamic.children) {
      const sp = o as Sprite;
      if (!sp.isSprite || !sp.visible) continue;
      const k = sp.userData["label"] as string | undefined;
      if (!k || !(k.startsWith("ord|") || k.startsWith("pl|"))) continue;
      if (!right) { this.camera.updateMatrixWorld(); right = new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0); }
      const up = new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
      const b = this.spriteBox(sp, right, up), bw = b.x1 - b.x0;
      if (bw <= 0 || bw > w - 2 * m || b.x1 <= 0 || b.x0 >= w) continue; // wholly off screen (not ours to pull in) or wider than the screen
      if (b.y1 > this.cssH - EDGE_HUD_BOTTOM || b.y0 < EDGE_HUD_TOP) continue; // under the buttons or the top bar: sliding it in would put it over them
      const dx = b.x0 < m ? m - b.x0 : b.x1 > w - m ? w - m - b.x1 : 0;
      if (dx) sp.position.addScaledVector(right, dx * (sp.scale.x / bw));
    }
  }

  private bubbleSprite(key: string): Sprite {
    let b = this.bubbles.get(key);
    if (!b) {
      const s = new Sprite();
      s.renderOrder = 12;
      this.dynamic.add(s);
      b = { s, seen: 0 };
      this.bubbles.set(key, b);
    }
    b.seen = this.frameNo;
    return b.s;
  }

  private syncNodes(s: State): void {
    const nodeEnts = this.manifest.entities.filter((x) => x.type.startsWith("node."));
    s.nodes.forEach((n, i) => {
      const key = `n:${i}`;
      // scrap heaps take the scrap models in turn (ship scrap, scrap field, wreck), or the one the level names with params "scrap.look" (outpost-ops#305): every scrap on such a level is pickable
      const p = this.place(key, n.type, this.wv(n.pos), n.type === "node.salvage_pile" ? ((nodeEnts[i] as { look?: number } | undefined)?.look ?? ((this.manifest.params["scrap.look"] ?? 0) || 1 + (i % 3))) : 1);
      // a locked grow dome is an unbuilt thing like any other: the blue blueprint, with its unlock pad
      const ghosted = !n.enabled && n.type === "node.food_source";
      // a buried node (hiddenUntil) is not on the map yet: no model, no ghost, no lock label
      const buried = n.hiddenUntil !== undefined;
      p.model.root.visible = !ghosted && !buried;
      if (buried) this.hideGhost(p);
      else if (ghosted) {
        this.syncGhost(p, { id: n.type, level: 1, at: "site" }, this.wv(n.pos), 0);
      } else this.hideGhost(p);
      const body = p.model.parts["body"] as Mesh | undefined;
      const steps = body?.userData["steps"] as number[] | undefined;
      // a Meshy pile has no draw-range steps, so it settles lower as its stock runs down
      const glb = !steps && p.model.root.userData["meshy"] ? p.model.root.getObjectByName("body") : undefined;
      if ((body && steps) || glb) {
        const def = this.content.nodes[n.type] as { stock?: number | null } | undefined;
        const max = Math.max(this.stockMax.get(key) ?? 0, def?.stock ?? 0, n.stock ?? 0);
        this.stockMax.set(key, max);
        const frac = n.stock === null || max === 0 ? 1 : n.stock / max;
        if (glb) glb.scale.set(0.8 + 0.2 * frac, 0.35 + 0.65 * frac, 0.8 + 0.2 * frac);
        else {
          const idx = Math.ceil(frac * (steps!.length - 1));
          body!.geometry.setDrawRange(0, steps![Math.max(0, Math.min(steps!.length - 1, idx))]!);
        }
      }
      const glass = p.model.parts["glass"];
      if (glass) glass.visible = true;
      // a locked node shows a padlock-style label until its unlock pad completes
      const sp = this.sprite(p, 0);
      if (!n.enabled && !ghosted && !buried) {
        const txt = uiText(this.skin, "locked");
        sp.visible = this.labels.apply(sp, `lock|${txt}`, () => this.labels.text(txt, this.tokens.paper.panel, 34), textSprite(TEXT.sub, 34, 34 * 1.45));
        sp.position.set(p.model.root.position.x, ART_M * 2.2, p.model.root.position.z); // above the unlock pad's label
      } else sp.visible = false;
    });
  }

  /** A tower site on a wall post (R3 wall towers) stands on a plinth; a gate socket (Batch 3) stands on the ground. */
  private onWallAt(site: { x: number; y: number }, s: State): boolean {
    const px = site.x * FP, py = site.y * FP, r = 8 * FP;
    return s.barriers.some((b) => b.sections.some((sec) => {
      const ax = sec.a.x, ay = sec.a.y, dx = sec.b.x - ax, dy = sec.b.y - ay, L2 = dx * dx + dy * dy;
      const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
      return Math.hypot(px - ax - t * dx, py - ay - t * dy) < r;
    }));
  }

  private syncStructures(s: State): void {
    for (const st of s.structures) {
      // an arrivals gate placed on a wall gate section is that section's gate: the wall draws it, so a second model is not stacked on it
      if (st.type === "struct.gate" && s.barriers.some((b) => b.sections.some((sec) => sec.gate && Math.hypot((sec.a.x + sec.b.x) / 2 - st.pos.x, (sec.a.y + sec.b.y) / 2 - st.pos.y) < 20 * FP))) continue;
      const key = `s:${st.id}:${st.type}:${st.level}`;
      const site = this.pads.get(st.id)?.site;
      const onWall = st.type === "struct.ranged_defense" && !!site && this.onWallAt(site, s);
      const p = this.place(key, st.type, this.wv(st.pos), st.level, onWall ? (ctx) => this.wallTurret(ctx) : undefined);
      // a wall turret stays solid with its wall
      if (onWall) delete p.data["occ"];
      if (st.type === "struct.ranged_defense") this.aimTurret(p, st, s);
      if (st.type === "struct.gate") this.gateDoors(p, this.wv(st.pos));
    }
  }

  private aimTurret(p: Placed, st: State["structures"][number], s: State): void {
    const head = p.model.parts["head"];
    if (!head) return;
    const tiers = (this.content.structures["struct.ranged_defense"] as { tiers?: { range: number }[] } | undefined)?.tiers ?? [];
    const range = tiers[Math.min(tiers.length - 1, Math.max(0, st.level - 1))]?.range ?? 115;
    let best: V | null = null, bd = range * range;
    for (const h of s.hostiles) {
      const hp = this.interp.pos(`h:${h.id}`, h.pos, 1);
      const d = (hp.x - st.pos.x / FP) ** 2 + (hp.y - st.pos.y / FP) ** 2;
      if (d < bd) { bd = d; best = hp; }
    }
    const want = best ? Math.atan2(best.x - st.pos.x / FP, best.y - st.pos.y / FP) : head.rotation.y + 0.004;
    let dy = want - head.rotation.y;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    head.rotation.y += dy * 0.2;
    const muzzle = p.model.parts["muzzle"];
    const fk = this.fx!.flashK(`s:${st.id}`);
    if (muzzle) {
      muzzle.visible = fk > 0;
      muzzle.scale.setScalar(0.7 + fk);
    }
    head.position.z = -fk * 0.08;
  }

  private gateDoors(p: Placed, at: Vector3): void {
    const doors = p.model.parts["doors"];
    if (!doors) return;
    const w = this.world!;
    let near = Math.hypot(w.player.pos.x / FP - at.x, w.player.pos.y / FP - at.z) < 46;
    if (!near) for (const r of w.residents) if (Math.hypot(r.pos.x / FP - at.x, r.pos.y / FP - at.z) < 40) { near = true; break; }
    // traders walk their route through the gate
    if (!near && w.sales) for (const q of [...w.sales.queue, ...w.sales.leaving]) if (Math.hypot(q.pos.x / FP - at.x, q.pos.y / FP - at.z) < 40) { near = true; break; }
    const open = (p.data["open"] as number | undefined) ?? 0;
    const k = open + ((near ? 1 : 0) - open) * 0.15;
    p.data["open"] = k;
    // the door sinks into the ground to open (the ground hides what is below it)
    // the Meshy door leaf is sized to fill the frame's whole opening (measured, see gateDoorFit); the code-built
    // leaves keep their own sink
    const fit = p.model.root.userData["meshy"] ? gateDoorFit(meshyBounds("struct.gate.door")) : null;
    if (fit) doors.children.forEach((d) => { d.scale.set(fit.sx, fit.sy, 1); d.position.y = fit.y0 - k * fit.sink; });
    else doors.children.forEach((d) => { d.position.y = -k * 1.62; });
  }

  /**
   * Plot layout: the machine's built-in operator plate and pickup tray scale with the building and sit at
   * the content offsets it was built with; instead draw them at the sim's operator and pickup spots, a fixed
   * size (devPlateSize world units across the operator plate).
   */
  private fixedPlates(p: Placed, op: V, pick: V): void {
    const builtIn = p.model.root.getObjectByName("plates");
    if (builtIn) builtIn.visible = false;
    const d = this.devPlateSize!;
    let tray = p.extra[7] as Mesh | undefined;
    if (!tray) {
      // the pickup tray is the converter's 0.7 m plate (the operator spot is a flat icon, see operatorSpot)
      tray = mesh(new GeoBuilder().rbox(0.7, 0.14, 0.7, 0.05, this.tokens.structureDark, { at: [0, 0.08, 0] }, 1).build(), this.bctx!.mats.panel, "tray");
      this.dynamic.add(tray);
      p.extra[7] = tray;
    }
    void op;
    tray.position.copy(this.wv(pick)); tray.scale.setScalar(d);
  }

  /** Look D: a machine's operator spot is the gear-machine icon flat on the ground, no raised plate. */
  private operatorSpot(p: Placed, op: V): void {
    let m = p.extra[6] as Mesh | undefined;
    if (!m) {
      m = new Mesh(this.padPlane!, new MeshBasicMaterial({ visible: false }));
      m.renderOrder = 1;
      this.dynamic.add(m);
      p.extra[6] = m;
    }
    const light = this.padMarkLight();
    const mat = this.labels.meshMaterial(`opm|${light}|${!!this.padIcons?.ready("operate-machine")}`, () => this.operatePadArt("operate-machine", light));
    if (mat) { this.glowFinish(mat); m.material = mat; m.visible = true; this.hideUnderCharacters(mat); } else m.visible = false;
    const w = this.wv(op);
    m.position.set(w.x, 2.4, w.z);
    m.scale.setScalar(0.75 * (this.devPlateSize ?? ART_M));
  }

  /** Converters whose input tray is full this frame; their upgrade pads pulse. */
  private backedUp = new Set<string>();

  private syncConverters(s: State): void {
    this.backedUp.clear();
    const items = this.items!;
    this.workSpots.length = 0;
    for (const cv of s.converters) {
      const p = this.place(`cv:${cv.id}:${cv.level}`, cv.type, this.wv(cv.pos), cv.level);
      const popAge = this.fx!.popAge(`cv:${cv.id}`);
      p.model.root.scale.setScalar(ART_M * this.buildK(cv.type, cv.level) * (popAge < 0.5 ? 1 + 0.25 * Math.sin((popAge / 0.5) * Math.PI) : 1));
      // each finished unit thumps the machine: a short squash down and out
      const thump = this.fx!.popAge(`cvw:${cv.id}`);
      if (thump < 0.3) {
        const q = Math.sin((thump / 0.3) * Math.PI);
        p.model.root.scale.y *= 1 - 0.07 * q;
        p.model.root.scale.x *= 1 + 0.035 * q;
        p.model.root.scale.z *= 1 + 0.035 * q;
      }
      if (this.devPlateSize !== null) this.fixedPlates(p, cv.operatorPos, cv.pickupPos);
      this.operatorSpot(p, cv.operatorPos);
      const def = this.content.converters[cv.type] as { outCap?: number; inCap?: number; range?: number; role?: string; output?: string; rate?: number; upgradeRates?: number[] } | undefined;
      const manned = this.converterManned(s, cv, def);
      const cue = converterCue({ out: cv.out, outCap: def?.outCap ?? 99, inQ: cv.inQ.length, inCap: def?.inCap ?? 99, manned });
      const blocked = cue.outputFull;
      const working = manned && cv.inQ.length > 0 && !blocked;
      if (cue.inputFull) this.backedUp.add(cv.id);
      // the unit going in next, for the conversion animation (the sim has already taken it when it reports)
      if (cv.inQ[0]) p.data["front"] = cv.inQ[0];
      // every machine has a spot: its operator faces it whether or not it runs
      this.workSpots.push({ op: { x: cv.operatorPos.x / FP, y: cv.operatorPos.y / FP }, at: { x: cv.pos.x / FP, y: cv.pos.y / FP }, working });
      if (working) {
        // progress toward the next unit over the machine
        const sec = (cv.level > 1 ? def?.upgradeRates?.[cv.level - 2] : undefined) ?? def?.rate ?? 1;
        const r = p.model.root.position;
        // just over the machine top (measured once per model; the GLB swaps in later, so re-measure when it does)
        const key = String(p.model.root.userData["meshy"] ?? "code");
        if (p.data["topOf"] !== key) { p.data["topOf"] = key; p.data["top"] = new Box3().setFromObject(p.model.root).max.y; }
        this.barTag(r.x, (p.data["top"] as number) + 8, r.z, cv.acc / Math.max(1, sec * TPS), this.tokens.accent, 7);
      }
      const spin = p.model.parts["spin"];
      if (spin) spin.rotation.z += working ? 0.18 : 0.004;
      const melt = p.model.parts["melt"];
      if (melt) melt.visible = working || Math.sin(this.t * 2) > 0.3;
      if (working && Math.random() < 0.12) {
        const r = p.model.root;
        this.fx!.puff(v3(r.position.x + 0.55 * ART_M, 2.0 * ART_M, r.position.z - 0.4 * ART_M), mix(this.tokens.structure, this.tokens.sky, 0.5));
      }
      // input queue on the hopper, output stacked on the pickup tray
      const dep = this.anchorWorld(p, "deposit", tmpV);
      cv.inQ.slice(0, 6).forEach((res, i) => items.add(res, dep.x + ((i % 3) - 1) * 6, dep.y - 4 + Math.floor(i / 3) * 6, dep.z + ((i * 5) % 3) - 1, i));
      const pick = this.anchorWorld(p, "pickup", tmpV2);
      // plot layout: the tray stands at the sim's pickup spot (fixedPlates), so the output stack sits on it, not on the model's own anchor
      if (this.devPlateSize !== null) { const w = this.wv(cv.pickupPos); pick.set(w.x, 0.15 * this.devPlateSize, w.z); }
      const outRes = def?.output ?? "res.food_prepared";
      for (let i = 0; i < Math.min(12, cv.out); i++) {
        const col = i % 2, row = Math.floor(i / 2);
        items.add(outRes, pick.x + (col - 0.5) * 11, pick.y + row * items.height(outRes), pick.z, 0.2 * col, 1, 0);
      }
      // output count on the tray; red with "!" once it is full and the machine has stopped
      const chip = this.sprite(p, 1);
      if (cv.out > 0) {
        chip.visible = this.labels.apply(chip, `shelf|${outRes}|${cv.out}|over:${blocked}`, () => this.shelfChipArt(outRes, cv.out, false, blocked), textSprite(TEXT.main, 40, 64));
        chip.position.set(pick.x, pick.y + Math.ceil(Math.min(12, cv.out) / 2) * items.height(outRes) + 10, pick.z);
      } else chip.visible = false;
      const warn = this.sprite(p, 0);
      if (cue.warn) {
        const txt = cue.warn;
        warn.visible = this.labels.apply(warn, `warn|${txt}`, () => this.warnArt(txt, txt === "!" ? this.tokens.danger : this.tokens.interactive), 12);
        warn.position.set(p.model.root.position.x, ART_M * 2.5 + Math.sin(this.t * 4) * 1.5, p.model.root.position.z);
      } else warn.visible = false;
    }
  }

  private converterManned(s: State, cv: State["converters"][number], def: { range?: number; role?: string } | undefined): boolean {
    const op = cv.operatorPos;
    const r = (def?.range ?? 30) * FP;
    const near = (p: V, rr: number): boolean => (p.x - op.x) ** 2 + (p.y - op.y) ** 2 < rr * rr;
    if (near(s.player.pos, r)) return true;
    return s.residents.some((x) => x.role === def?.role && x.status === "ok" && near(x.pos, 12 * FP));
  }

  /**
   * Conveyor belts (R3 item 16): one stretched belt model per run with its items riding on top;
   * an unbuilt belt pad shows the run as a translucent blueprint so the player sees what it links.
   */
  private syncConveyors(s: State): void {
    const items = this.items!;
    const lay = (key: string, ends: { a: V; b: V }, ghost: boolean): { ax: number; az: number; ux: number; uz: number; len: number } => {
      const ax = ends.a.x / FP, az = ends.a.y / FP, bx = ends.b.x / FP, bz = ends.b.y / FP;
      const len = Math.max(1, Math.hypot(bx - ax, bz - az));
      // the Meshy belt kit is laid to the run's length (drive ends, tiled segments); the code belt stretches
      const p = this.place(key, "struct.conveyor", v3((ax + bx) / 2, 0, (az + bz) / 2), 1, ghost ? (ctx) => this.ghostModel("struct.conveyor", ctx) : (ctx) => {
        const kit = meshyBelt(len / ART_M);
        if (!kit) return buildModel("struct.conveyor", ctx);
        const m = model("prop");
        m.root.add(kit);
        m.root.userData["kit"] = true;
        return m;
      });
      this.popScale(p, ART_M, p.model.root.userData["kit"] ? 1 : len / ART_M, 1);
      p.model.root.rotation.y = -Math.atan2(bz - az, bx - ax);
      if (ghost) (p.model.root.userData["ghost"] as MeshLambertMaterial).opacity = 0.45 + 0.08 * Math.sin(this.t * 3);
      return { ax, az, ux: (bx - ax) / len, uz: (bz - az) / len, len };
    };
    for (const belt of s.conveyors ?? []) {
      const ends = beltEnds(s, belt);
      if (!ends) continue;
      const L = lay(`cb:${belt.id}`, ends, false);
      for (const it of belt.items) {
        const d = Math.min(L.len, it.d / FP);
        items.add(it.res, L.ax + L.ux * d, (meshyBeltTop() ?? BELT_TOP) * ART_M + SLAB_TOP, L.az + L.uz * d, Math.atan2(L.ux, L.uz));
      }
    }
    for (const pad of s.pads) {
      const info = this.pads.get(pad.id);
      if (pad.done || !pad.visible || info?.what !== "struct.conveyor") continue;
      const e = this.manifest.entities.find((x) => x.id === pad.id);
      const link = e?.type === "pad.build" ? e.link : undefined;
      const ends = link ? beltEnds(s, link) : null;
      if (ends) lay(`cbg:${pad.id}`, ends, true);
    }
  }

  private syncDepot(s: State): void {
    const d = s.depot;
    if (!d) return;
    // the depot is also a structure (struct.depot), drawn cut away: its stock stands inside in
    // one column per resource with a count chip, so the inventory reads without tapping
    const st = s.structures.find((x) => x.type === "struct.depot");
    const p = st ? this.placed.get(`s:${st.id}:${st.type}:${st.level}`) : undefined;
    const at = this.wv(d.pos);
    const items = this.items!;
    const stock = Object.entries(d.stock).filter(([, n]) => n > 0);
    const cols = Math.max(1, stock.length), pitch = Math.min(0.5, 2.0 / cols) * ART_M;
    stock.forEach(([res, n], i) => {
      const x = at.x + (i - (cols - 1) / 2) * pitch, z = at.z - 0.15 * ART_M;
      for (let j = 0; j < Math.min(12, n); j++) items.add(res, x, 0.2 * ART_M + j * items.height(res), z, 0.3 * (j % 2));
      if (!p) return;
      const chip = this.sprite(p, i);
      chip.visible = this.labels.apply(chip, `shelf|${res}|${n}|false`, () => this.shelfChipArt(res, n, false), textSprite(TEXT.main, 40, 64));
      chip.position.set(x, 0.2 * ART_M + Math.min(12, n) * items.height(res) + 9, z);
    });
    if (p) for (let i = stock.length; i < p.sprites.length; i++) p.sprites[i]!.visible = false;
    // its one pad: drop-off (anything carried goes in); the player never picks up here (plot plan Q1)
    const def = this.content.structures["struct.depot"];
    const offs = [def?.dropOffset ?? [0, 0]];
    offs.forEach((o, i) => {
      let m = this.depotPads[i];
      if (!m) { m = new Mesh(this.padPlane!, new MeshBasicMaterial({ visible: false })); m.renderOrder = 1; this.dynamic.add(m); this.depotPads[i] = m; }
      const res = i === 0 ? undefined : d.stores[i - 1];
      const lightMark = this.padMarkLight();
      const dIcon = res ? resourceIcon(res) : "operate-dropoff";
      const mat = this.labels.meshMaterial(`dp|${res ?? ""}|${lightMark}|${dIcon ? !!this.padIcons?.ready(dIcon) : "-"}`, () => this.depotPadArt(res, lightMark));
      if (mat) { this.glowFinish(mat); m.material = mat; }
      m.visible = !!mat;
      const w = this.wv({ x: d.pos.x + o[0] * FP, y: d.pos.y + o[1] * FP });
      m.position.set(w.x, 2.4, w.z);
      m.scale.setScalar(0.5 * (this.devPlateSize ?? 2 * (def?.padRange ?? 20) * 1.1));
      // the drop-off arrow points inward: from the pad toward the depot, whatever side its offset is on
      if (i === 0) m.rotation.y = o[0] === 0 && o[1] === 0 ? 0 : Math.atan2(o[0], o[1]);
      if (mat) this.hideUnderCharacters(mat);
    });
    for (let i = offs.length; i < this.depotPads.length; i++) { this.depotPads[i]!.visible = false }
  }

  /** A warehouse pad: solid outline, an inward arrow on the drop-off, the resource's icon on a pickup. */
  private depotPadArt(res: string | undefined, light: boolean): LabelArt {
    const ic = res ? resourceIcon(res) : "operate-dropoff";
    if (ic) return this.operatePadArt(ic, light);
    const t = this.tokens;
    const mark = light ? t.guideLight : t.guideShadow;
    return {
      w: 256, h: 256,
      draw: (g, w, h) => {
        g.clearRect(0, 0, w, h);
        roundRect(g, 14, 14, w - 28, h - 28, 44);
        g.fillStyle = light ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.16)"; g.fill();
        g.lineJoin = "round";
        this.markStroke(g, light, 10, mark);
        if (res) { drawIcon(g, w / 2, h / 2, 62, resToken(t, res), t.ink); return; }
        // tip up the canvas = world -z; syncDepot yaws the pad so the tip points at the building
        g.beginPath(); g.moveTo(w / 2, h / 2 - 56); g.lineTo(w / 2 - 50, h / 2); g.lineTo(w / 2 - 20, h / 2); g.lineTo(w / 2 - 20, h / 2 + 56);
        g.lineTo(w / 2 + 20, h / 2 + 56); g.lineTo(w / 2 + 20, h / 2); g.lineTo(w / 2 + 50, h / 2); g.closePath();
        g.fillStyle = mark; g.fill(); g.lineWidth = 7; g.strokeStyle = light ? t.ink : t.guideLight; g.stroke();
      },
    };
  }

  private syncPads(s: State): void {
    const done = new Set<string>(s.built);
    for (const p of s.pads) if (p.done) done.add(p.id);
    const pl = s.player.pos;
    const ghosts = new Set(s.pads
      // an upgrade previews only while the player stands on its pad paying in (#96); new builds always show
      .filter((pad) => { const g = !pad.done && pad.visible && this.ghostSpecOf(this.pads.get(pad.id), s); return !!g && (!g.fromState || s.player.padId === pad.id); })
      .sort((a, b) => ((a.pos.x - pl.x) ** 2 + (a.pos.y - pl.y) ** 2) - ((b.pos.x - pl.x) ** 2 + (b.pos.y - pl.y) ** 2) || (a.id < b.id ? -1 : 1))
      .slice(0, TIERS[this.quality].ghosts)
      .map((pad) => pad.id));
    const pts: { id: string; x: number; z: number }[] = [];
    for (const pad of s.pads) {
      // a manual-first hire is hidden by the sim; it still shows, locked, so the player sees what it will unlock
      const holdJob = !pad.done && !pad.visible && this.cp ? heldJob(s, this.cp, pad) : null;
      const hold = holdJob !== null;
      if (pad.done || (!pad.visible && !hold)) continue;
      const locked = pad.locked || hold;
      const info = this.pads.get(pad.id);
      const big = info?.big ?? false;
      const at = this.wv(pad.pos);
      const p = this.place(`pad:${pad.id}`, pad.type, at, 1);
      if (big && p.data["big"] === undefined) { p.data["big"] = true; }
      // the pad is the flat ground decal alone (#10); the plate model stays built (anchors, scale) but is never drawn
      p.model.root.visible = false;
      const sc = (big ? 1.4 : 1) * this.devPadScale;
      this.popScale(p, ART_M, sc, sc);
      const cost = this.liveCost(s, pad.id) ?? info?.cost ?? {};
      const total = Object.values(cost).reduce((x, y) => x + y, 0) || 1;
      const paid = Object.entries(cost).reduce((x, [r, c]) => x + Math.min(c, pad.paid[r] ?? 0), 0);
      const fill = paid / total;
      const fb = padFillStep(fill);
      // ground decal: dashed outline, fill ring
      let decal = p.extra[0] as Mesh | undefined;
      if (!decal) {
        decal = new Mesh(this.padPlane!, new MeshBasicMaterial({ visible: false }));
        decal.renderOrder = 1;
        this.dynamic.add(decal);
        p.extra[0] = decal;
      }
      const lightMark = this.padMarkLight();
      const icon = this.padIconOf(info);
      const color = this.padColor(info, lightMark);
      const iconOk = icon !== null && !!this.padIcons?.ready(icon);
      const dm = this.labels.meshMaterial(`pd|${fb}|${locked}|${color}|${icon}|${iconOk}|${lightMark}|glow`, () => this.padDecalArt(fb / 24, locked, lightMark, color, icon, true));
      if (dm) { dm.opacity = 1; dm.blending = AdditiveBlending; decal.material = dm; decal.visible = true; } else decal.visible = false;
      decal.position.set(at.x, 2.4, at.z);
      decal.scale.setScalar(2.1 * ART_M * sc * Math.min(1, p.model.root.scale.y / ART_M) * padPulse(info?.what === "conv.level" && !!info.target && this.backedUp.has(info.target), this.t));
      if (dm) this.hideUnderCharacters(dm);
      pts.push({ id: pad.id, x: at.x, z: at.z });
      this.padPin(p, pad.id, at, icon, color, lightMark, locked, fb);
      // floating name plus every cost resource with what is still owed (icon + number each)
      const sp = this.sprite(p, 0);
      const owed = Object.entries(cost).map(([res, n]) => ({ res, left: Math.max(0, n - (pad.paid[res] ?? 0)) }));
      if (!owed.length) owed.push({ res: "res.currency", left: 0 });
      const lockTxt = padLockReason(this.skin, info, locked, s.core.level, s.residents.filter((r) => r.status === "injured" || r.status === "healing").length, holdJob ?? false);
      const rows = owed.length > PAD_PER_ROW ? 2 : 1;
      const artH = padArtH(false, rows, !!lockTxt);
      sp.visible = this.labels.apply(sp, `pl|${owed.map((o) => `${o.res}:${o.left}`).join(",")}|${locked}|${lockTxt}`, () => this.padLabelArt("", owed, locked, lockTxt), PAD_LABEL_H * (artH / PAD_ART_H));
      // a pad that places a new model shows its blueprint at full size, so a name never floats over nothing
      const gs = ghosts.has(pad.id) ? this.ghostSpecOf(info, s) : null;
      const gAt = gs ? (gs.at === "site" ? (info!.site ? v3(info!.site.x, 0, info!.site.y) : at) : this.wv(gs.at)) : at;
      // a turret on a wall keeps its wall mount in the blueprint too (an upgrade reads the site off the pad it upgrades)
      const gSite = gs ? (gs.at === "site" ? info!.site : info!.target ? this.pads.get(info!.target)?.site : undefined) : undefined;
      const ghostH = gs ? this.syncGhost(p, gs, gAt, fill, !!gSite && this.onWallAt(gSite, s)) : this.hideGhost(p);
      // the belt's pad sits on the belt itself (generator: mid-run), so its name and price lie on the belt blueprint, not above it
      const onBelt = info?.what === "struct.conveyor";
      // a big landmark's blueprint is taller than the view: its price stays low enough to be on screen
      const lift = onBelt ? BELT_TOP + 0.12 : Math.max(1.25, big ? Math.min(ghostH + 0.3, BIG_LABEL_LIFT) : ghostH + 0.3);
      // the price sits small just under the pad's ring (toward the camera); over a blueprint it stays above the shape
      if (!ghostH && !onBelt) {
        const dn = 1.45 * ART_M * sc * 0.7071;
        // lifted by half its own height, so the whole price sits above the ground instead of half sunk in it
        sp.position.set(at.x + dn, ART_M * 0.05 + PAD_LABEL_H * (artH / PAD_ART_H) * 0.25, at.z + dn);
      } else sp.position.set(at.x, ART_M * (lift + (onBelt ? 0 : (rows - 1) * 0.35 + Math.sin(this.t * 2.2 + at.x) * 0.04)), at.z);
      // scaffold rises with the payment for upgrades that have no blueprint of their own
      let scaf = p.extra[1] as Mesh | undefined;
      const builds = info?.kind === "build" && (info.what.startsWith("struct.") || info.what.startsWith("conv.") || info.what === "sink.core.level");
      if (builds && paid > 0 && !ghostH) {
        if (!scaf) {
          scaf = new Mesh(this.scaffoldGeo!, this.bctx!.mats.std);
          this.dynamic.add(scaf);
          p.extra[1] = scaf;
        }
        scaf.visible = true;
        scaf.position.set(at.x, 0, at.z);
        scaf.scale.set(ART_M * sc, ART_M * (0.25 + fill * 1.6), ART_M * sc);
      } else if (scaf) scaf.visible = false;
      if (hold) { const ring = p.extra[2]; if (ring) ring.visible = false; } else this.padRing(p, s, pad, big, at);
    }
    this.padPts = pts;
    this.padHidden.clear();
  }

  /**
   * Translucent blueprint of what a build pad places (structures and converters; upgrades have
   * none), firming up as it is paid. Returns its height in art metres, 0 when there is none.
   */
  private ghostSpecOf(info: PadInfo | undefined, s: State): GhostSpec | null {
    if (info?.kind !== "build" || info.what === "struct.conveyor") return null;
    const cp = this.cp;
    const spec = ghostSpec(info, this.content.upgrades, s, cp?.core.levels.length ?? 1, (t) => cp?.converters[t]?.rateTicksByLevel.length ?? 1);
    return spec && hasModel(spec.id) ? spec : null;
  }

  private hideGhost(p: Placed): number {
    const g = p.extra[3];
    if (g) g.visible = false;
    return 0;
  }

  /** A model drawn as a translucent blueprint; its material rides in root.userData.ghost (removePlaced disposes it). */
  private ghostModel(what: string, base: BuildCtx, onWall = false): Model {
    const ctx = { ...base, ghost: true };
    const mat = new MeshLambertMaterial({ color: new Color(this.tokens.interactive), emissive: new Color(this.tokens.interactive), emissiveIntensity: 0.55, transparent: true, depthWrite: false });
    const m = onWall && what === "struct.ranged_defense" ? this.wallTurret(ctx) : buildModel(what, ctx);
    const drop: Object3D[] = [];
    m.root.traverse((o) => {
      const me = o as Mesh;
      if (me.isMesh) { me.material = mat; me.castShadow = false; me.receiveShadow = false; me.renderOrder = 3; }
      else if ((o as Light).isLight || (o as Sprite).isSprite) drop.push(o);
    });
    for (const o of drop) o.removeFromParent();
    m.root.userData["ghost"] = mat;
    return m;
  }

  private syncGhost(p: Placed, spec: GhostSpec, at: Vector3, fill: number, onWall = false): number {
    const what = spec.id, level = spec.level;
    let g = p.extra[3] as Group | undefined;
    // an upgrade pad's blueprint follows its target's level, so it is rebuilt when that moves
    if (g && (g.userData["what"] !== what || g.userData["level"] !== level)) {
      g.removeFromParent();
      g.traverse((c) => { if ((c as Mesh).isMesh) disposeGeo(c as Mesh); });
      (g.userData["ghost"] as MeshLambertMaterial).dispose();
      g = undefined;
      delete p.extra[3];
    }
    if (!g) {
      const mat = new MeshLambertMaterial({ color: new Color(this.tokens.interactive), emissive: new Color(this.tokens.interactive), emissiveIntensity: 0.55, transparent: true, depthWrite: false });
      const ctx = { ...this.bctx!, level, ghost: true };
      const m = onWall && what === "struct.ranged_defense" ? this.wallTurret(ctx) : this.fresh(what, level, true);
      const drop: Object3D[] = [];
      m.root.traverse((o) => {
        const me = o as Mesh;
        if (me.isMesh) { me.material = mat; me.castShadow = false; me.receiveShadow = false; me.renderOrder = 3; }
        else if ((o as Light).isLight || (o as Sprite).isSprite) drop.push(o);
      });
      for (const o of drop) o.removeFromParent();
      m.root.updateMatrixWorld(true);
      tmpBox.setFromObject(m.root);
      g = m.root;
      g.userData["ghost"] = mat;
      g.userData["what"] = what;
      g.userData["level"] = level;
      g.userData["h"] = tmpBox.isEmpty() ? 1 : Math.max(0.3, tmpBox.max.y);
      this.dynamic.add(g);
      p.extra[3] = g;
    }
    g.visible = true;
    // the same size chain as the built model (look buildScale, modelScale, aligned sizes) and the same slab lift
    g.scale.setScalar(ART_M * this.buildK(what, level));
    g.position.set(at.x, /^(sink|conv|struct)./.test(what) && what !== "struct.gate" ? SLAB_TOP : 0, at.z);
    (g.userData["ghost"] as MeshLambertMaterial).opacity = 0.5 + 0.3 * fill + 0.06 * Math.sin(this.t * 3 + at.x);
    // an upgrade's blueprint stands on the building it upgrades: its price stays at the pad, not above the taller shape
    return spec.fromState ? 0.01 : (g.userData["h"] as number) * this.buildK(what, level);
  }

  /**
   * The payment ring: where standing starts spending. It appears as the hero approaches
   * (dashed, fading in over the last 40 units); inside, a white arc winds up over the sim's
   * pad dwell, then the ring spins while paying.
   */
  private padRing(p: Placed, s: State, pad: State["pads"][number], big: boolean, at: Vector3): void {
    const rFp = big ? this.cp?.pads.bigRange : this.cp?.pads.range;
    let ring = p.extra[2] as Mesh | undefined;
    if (!rFp || pad.locked) { if (ring) ring.visible = false; return; }
    const r = rFp / FP;
    const d = Math.hypot(s.player.pos.x / FP - at.x, s.player.pos.y / FP - at.z);
    const near = 40;
    if (d > r + near) { if (ring) ring.visible = false; return; }
    if (!ring) {
      ring = new Mesh(this.padPlane!, new MeshBasicMaterial({ visible: false }));
      ring.renderOrder = 2;
      this.dynamic.add(ring);
      p.extra[2] = ring;
    }
    const inside = d <= r;
    const k = inside ? 4 : Math.max(1, Math.min(3, Math.round((1 - (d - r) / near) * 3)));
    const wind = inside ? this.dwellK(s, pad.id) : null;
    const wq = wind === null || wind >= 1 ? -1 : Math.round(wind * 16);
    const m = this.labels.meshMaterial(`pr|${inside}|${k}|${big}|${wq}`, () => this.padRingArt(inside, k / 4, big, wq < 0 ? null : wq / 16));
    if (!m) { ring.visible = false; return; }
    ring.material = m;
    ring.visible = true;
    ring.position.set(at.x, 2.8, at.z);
    ring.scale.setScalar(r * 2 * (256 / 236));
    ring.rotation.y = inside && wq < 0 ? -this.t * 2.4 : 0;
  }

  /**
   * Wind-up toward payment, 0..1, from the sim's pad dwell (state.player.padDwell ticks on the
   * pad named in player state, over the compiled pads.dwellTicks); null before the sim has it.
   */
  private dwellK(s: State, padId: string): number | null {
    const pl = s.player as unknown as Record<string, unknown>;
    const ticks = pl["padDwell"];
    const need = (this.cp?.pads as unknown as Record<string, unknown> | undefined)?.["dwellTicks"];
    if (typeof ticks !== "number" || typeof need !== "number") return null;
    const on = pl["padId"] ?? pl["dwellPad"] ?? pl["pad"];
    if (on !== undefined && on !== null && on !== padId) return 0;
    return need <= 0 ? 1 : Math.max(0, Math.min(1, ticks / need));
  }

  private padRingArt(inside: boolean, a: number, big: boolean, wind: number | null = null): LabelArt {
    const t = this.tokens;
    const col = big ? t.accent : t.interactive;
    return {
      w: 256, h: 256,
      draw: (g, w, h) => {
        g.clearRect(0, 0, w, h);
        g.globalAlpha = a;
        g.beginPath(); g.arc(w / 2, h / 2, 118, 0, Math.PI * 2);
        g.lineWidth = 7; g.strokeStyle = col;
        if (!inside) g.setLineDash([16, 12]);
        g.stroke();
        g.setLineDash([]);
        if (inside && wind !== null) {
          // winding up: a white arc fills clockwise; payment starts when it closes
          g.lineWidth = 14; g.lineCap = "round"; g.strokeStyle = "#ffffff";
          g.beginPath(); g.arc(w / 2, h / 2, 118, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * wind); g.stroke();
        } else if (inside) {
          g.lineWidth = 12; g.lineCap = "round"; g.strokeStyle = "#ffffff";
          for (let i = 0; i < 3; i++) { g.beginPath(); g.arc(w / 2, h / 2, 118, (i * 2 * Math.PI) / 3, (i * 2 * Math.PI) / 3 + 0.6); g.stroke(); }
        }
        g.globalAlpha = 1;
      },
    };
  }

  private syncBarriers(s: State): void {
    const W = this.walls!;
    const reinforced = (s.params["barrier.hpMax"] ?? 0) > ((this.content.structures["struct.barrier"] as { hp?: number } | undefined)?.hp ?? 14);
    for (const b of s.barriers) {
      b.sections.forEach((sec, i) => {
        const a = this.wv(sec.a), c = this.wv(sec.b);
        const mid = v3((a.x + c.x) / 2, 0, (a.z + c.z) / 2);
        const dx = c.x - a.x, dz = c.z - a.z, len = Math.hypot(dx, dz);
        const ang = Math.atan2(-dz, dx);
        if (sec.gate) {
          const p = this.place(`gate:${b.id}:${i}`, "struct.gate", mid);
          p.model.root.rotation.y = ang;
          // the Meshy gate keeps its own width and wall runs fill the section either side; the code
          // gate (authored for a 2 m opening) still stretches to the section
          const gw = p.model.root.userData["meshy"] ? (meshyBounds("struct.gate")?.[3] ?? 0) * 2 * ART_M : 0;
          // Batch 3: a broken gate stays as a slumped wreck (it can never be rebuilt); the walls beside it stand
          const up = sec.built || sec.broken === true;
          this.popScale(p, ART_M, up ? (gw > 0 && gw < len ? 1 : len / (2.6 * ART_M)) : 0.0001, 1);
          if (sec.broken) { p.model.root.scale.y *= 0.35; p.model.root.rotation.z = 0.12; } else p.model.root.rotation.z = 0;
          if (up && gw > 0 && gw < len) {
            const side = (1 - gw / len) / 2;
            this.wallRun(a, dx, dz, ang, len, 0, side, reinforced, false, 1);
            this.wallRun(a, dx, dz, ang, len, 1 - side, 1, reinforced, false, 1);
          }
          p.model.root.visible = up;
          if (sec.built) this.gateDoors(p, mid);
        }
        // only gates take damage (Batch 3), so only a gate carries hp pips
        if (sec.built && sec.gate) this.wallHp(b.id, i, sec, mid, s);
        else this.hideWallHp(b.id, i);
        if (sec.built && !sec.gate) {
          const pop = this.fx!.popAge(`bar:${b.id}:${i}`);
          const k = pop < 0.45 ? Math.min(1.12, (pop / 0.3) * 1.12) - Math.max(0, pop - 0.3) * 0.8 : 1;
          this.wallRun(a, dx, dz, ang, len, 0, 1, reinforced, false, k);
        } else if (!sec.built && !sec.broken && this.storyP?.marksOn !== false) {
          // dashed marker plus a floating cost
          const nd = Math.max(1, Math.floor(len / 14));
          for (let j = 0; j < nd; j++) {
            const f = (j + 0.5) / nd;
            tmpM.makeRotationY(ang).scale(tmpV.setScalar(ART_M)).setPosition(a.x + dx * f, 0, a.z + dz * f);
            W.dash.push(tmpM);
          }
          const key = `barl:${b.id}:${i}`;
          const holder = this.place(key, "barrier.line", mid, 1, () => ({ root: new Group(), cls: "decal", parts: {} }));
          const left = Math.max(0, b.costPerSection - sec.paid);
          const sp = this.sprite(holder, 0);
          sp.visible = this.labels.apply(sp, `bl|${b.res}|${left}`, () => this.costArt(b.res, left), textSprite(TEXT.main, 40, 70));
          sp.position.set(mid.x, ART_M * (0.7 + Math.sin(this.t * 2 + i) * 0.04), mid.z);
        }
      });
    }
  }

  /** HP pips over a wall section when it is damaged or the hero is close (readable at a glance). */
  private wallHp(line: string | number, i: number, sec: State["barriers"][number]["sections"][number], mid: Vector3, s: State): void {
    const near = Math.hypot(s.player.pos.x / FP - mid.x, s.player.pos.y / FP - mid.z) < 70;
    const key = `hp:${line}:${i}`;
    if (!(sec.hp < sec.hpMax || near) || sec.hpMax <= 0) { this.hideWallHp(line, i); return; }
    const holder = this.place(key, "barrier.hp", mid, 1, () => ({ root: new Group(), cls: "decal", parts: {} }));
    const sp = this.sprite(holder, 0);
    const pips = Math.min(8, sec.hpMax);
    const on = Math.max(0, Math.ceil((sec.hp / sec.hpMax) * pips));
    sp.visible = this.labels.apply(sp, `hp|${on}|${pips}`, () => this.hpArt(on, pips), 7);
    sp.position.set(mid.x, ART_M * 1.25, mid.z);
  }

  private hideWallHp(line: string | number, i: number): void {
    const p = this.placed.get(`hp:${line}:${i}`);
    if (p) p.seen = false;
  }

  private hpArt(on: number, pips: number): LabelArt {
    const t = this.tokens;
    const pw = 22, gap = 5, w = pips * (pw + gap) + gap + 8, h = 30;
    const col = on / pips > 0.5 ? t.ok : on / pips > 0.25 ? t.accent : t.danger;
    return {
      w, h,
      draw: (g) => {
        roundRect(g, 2, 2, w - 4, h - 4, 10);
        g.fillStyle = t.ink; g.globalAlpha = 0.8; g.fill(); g.globalAlpha = 1;
        for (let k = 0; k < pips; k++) {
          roundRect(g, 4 + gap + k * (pw + gap), 8, pw, h - 16, 4);
          g.fillStyle = k < on ? col : "rgba(255,255,255,0.18)";
          g.fill();
        }
      },
    };
  }

  /** A rockslide being dug: the shovel swings and a ring fills over the square at the commander's edge. */
  private syncDig(z: State["zones"][number]): void {
    const need = this.cp?.zones.digTicks ?? 0, sq = this.cp?.zones.digSquare ?? 0;
    const ring = this.digRing;
    if (need <= 0 || z.cleared || !z.dig || !z.digEdge) { if (ring && this.digRingFor === z.id) ring.visible = false; return; }
    const r = z.rect, e = z.digEdge;
    const cut = Math.min(sq, e === "w" || e === "e" ? r.w : r.h);
    const cx = e === "w" ? r.x + cut / 2 : e === "e" ? r.x + r.w - cut / 2 : r.x + r.w / 2;
    const cy = e === "n" ? r.y + cut / 2 : e === "s" ? r.y + r.h - cut / 2 : r.y + r.h / 2;
    const at = v3(cx / FP, 2.8, cy / FP);
    this.acts.set("player", { act: "dig", until: this.t + 0.25, at: { x: at.x, y: at.z } });
    let m = this.digRing;
    if (!m) {
      m = new Mesh(this.padPlane!, new MeshBasicMaterial({ visible: false }));
      m.renderOrder = 2;
      this.dynamic.add(m);
      this.digRing = m;
    }
    this.digRingFor = z.id;
    const q = Math.round(Math.min(1, z.dig / need) * 24);
    const mat = this.labels.meshMaterial(`dr|${q}`, () => this.padRingArt(true, 1, false, q / 24));
    if (!mat) { m.visible = false; return; }
    m.material = mat;
    m.visible = true;
    m.position.copy(at);
    m.scale.setScalar(Math.max(sq / FP, 20) * 1.5 * (256 / 236));
  }

  private digRingFor = "";

  private syncZones(s: State): void {
    const W = this.walls!;
    for (const z of s.zones) {
      const x = z.rect.x / FP, y = z.rect.y / FP, w = z.rect.w / FP, h = z.rect.h / FP;
      if (z.type === "zone.blocked") {
        this.syncDig(z);
        const age = this.fx!.popAge(`zone:${z.id}`);
        if (z.cleared && age > 0.6) continue;
        const k = z.cleared ? Math.max(0, 1 - age / 0.6) : 1;
        // tile rubble across the rect, instanced
        const tile = ART_M * 1.3;
        const nx = Math.max(1, Math.round(w / tile)), ny = Math.max(1, Math.round(h / tile));
        for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
          tmpM.makeRotationY((i * 7 + j * 3) % 6).scale(tmpV.set((w / nx) * 1.15, ART_M * 1.25 * k, (h / ny) * 1.15)).setPosition(x + (i + 0.5) * (w / nx), 0, y + (j + 0.5) * (h / ny));
          W.rubble.push(tmpM);
        }
      } else if (z.type === "zone.terrain") {
        // one model per piece, built to the rect (the footprint in metres) and cached under its key
        const kind = z.kind ?? "ridge", seed = 3 + z.id.length * 5 + Math.round(x + y);
        if (this.rockslide && kind !== "chasm") {
          // tiles of the Rockslide along the long axis, overlapping, each turned and sized a little differently
          const alongX = w >= h, long = Math.max(w, h), short = Math.min(w, h);
          const n = Math.max(1, Math.round(long / (ART_M * 1.2))), seg = long / n;
          for (let i = 0; i < n; i++) {
            const r = hash01(seed + i * 7.3), q = hash01(seed * 3 + i * 1.9);
            const yaw = (alongX ? 0 : Math.PI / 2) + (i % 2 ? Math.PI : 0) + (r - 0.5) * 0.3;
            const a = -long / 2 + (i + 0.5) * seg + (q - 0.5) * seg * 0.2;
            tmpM.makeRotationY(yaw).scale(tmpV.set(seg * (1.2 + r * 0.25), ART_M * 1.8 * (0.85 + q * 0.35), short * (1.05 + q * 0.2)))
              .setPosition(x + w / 2 + (alongX ? a : 0), -ART_M * 0.04, y + h / 2 + (alongX ? 0 : a));
            W.terrain.push(tmpM);
          }
          continue;
        }
        this.terrainKeys.set(`z:${z.id}`, kind);
        this.place(`z:${z.id}`, "zone.terrain", v3(x + w / 2, 0, y + h / 2), 1, (ctx) => buildTerrain(ctx, kind, w / ART_M, h / ART_M, seed));
      } else if (z.type === "zone.waiting") {
        const p = this.place(`z:${z.id}`, "zone.waiting", v3(x + w / 2, 0, y + h / 2));
        p.model.root.scale.set(w, ART_M, h);
      }
    }
    // prey zones have no outline: a few burrows mark the patch the critters roam
    for (const pz of s.preyZones) {
      const x = pz.rect.x / FP, y = pz.rect.y / FP, w = pz.rect.w / FP, h = pz.rect.h / FP;
      const n = Math.max(2, Math.min(3, Math.round((w * h) / (ART_M * ART_M * 40))));
      for (let k = 0; k < n; k++) {
        const fx = 0.2 + 0.6 * (((k + 1) * 0.618 + pz.id.length * 0.13) % 1), fz = 0.25 + 0.5 * ((k * 0.382 + 0.31) % 1);
        // levels 1 and 2 pick the two hopper-flats models in turn, kept inside the zone (it can
        // border a wall); the code burrow is about 1.3 art metres across
        const lv = 1 + (k % 2), b = meshyBounds(`zone.prey.l${lv}`);
        const hx = Math.min(w / 2, (b?.[3] ?? 0.65) * ART_M), hz = Math.min(h / 2, (b?.[5] ?? 0.65) * ART_M);
        const cx = Math.min(x + w - hx, Math.max(x + hx, x + w * fx)), cz = Math.min(y + h - hz, Math.max(y + hz, y + h * fz));
        this.place(`pz:${pz.id}:${k}`, "zone.prey", v3(cx, 0, cz), lv);
      }
    }
  }

  private syncCaptures(s: State, a: number): void {
    for (const c of s.captures) {
      if (c.heldBy) this.bossHeld.add(c.id);
      // hidden stays off the map, unless a story level shows what a boss dropped where it lies (level 5: the helmet)
      const darkOnly = c.state === "hidden" && !!this.storyP?.darkShown && !c.heldBy && c.hiddenUntil !== undefined;
      if (c.state === "hidden" && !darkOnly && !(this.storyP?.droppedShown && this.bossHeld.has(c.id) && !c.heldBy)) continue;
      const key = `c:${c.id}`;
      const pos = this.interp.pos(key, c.pos, a);
      // an empty decoy pod has its own tinted model
      const p = this.place(`cap:${c.id}`, c.decoy ? `${c.type}.decoy` : c.type, v3(pos.x, 0, pos.y));
      if (this.fallStage?.cap === c.id) p.model.root.visible = false; // its copy is worn, then tumbling (fallHelmet)
      if (c.pickup) this.pickupModel = p.model.root;
      const lodged = this.captureDrop(c, p, pos, s);
      // a flight recorder's locator beacon blinks
      const bc = p.model.parts["beacon"];
      if (bc) bc.visible = c.state !== "idle" || (this.t * 1.6 + c.id * 0.37) % 1 < 0.4;
      // the old escape pod's model is a burnt hull with no glass; the lid only moves on the code-built fallback
      const lid = p.model.parts["lid"];
      const rt = (this.content.lassoables[c.type] as { releaseTime?: number } | undefined)?.releaseTime ?? 1.6;
      if (c.state === "releasing") {
        const k = clamp01(1 - c.timer / Math.max(1, rt * TPS));
        if (lid) lid.rotation.x = -(c.decoy ? DECOY_LID + k * (1.9 - DECOY_LID) : k * 1.9);
        p.model.root.position.y = Math.sin(this.t * 30) * 0.6 * (1 - k);
      } else if (lid) lid.rotation.x = c.decoy ? -DECOY_LID : 0; // the old pod's hatch hangs open on its hinge (S31)
      if (c.state === "towed") {
        const v = this.interp.vel(key);
        p.model.root.rotation.y = Math.atan2(v.x, v.y) || p.model.root.rotation.y;
        p.model.root.rotation.z = Math.sin(this.t * 6 + c.id) * 0.08;
        p.model.root.position.y = 2 + Math.abs(Math.sin(this.t * 8 + c.id)) * 2;
      }
      this.blobs!.add(pos.x, pos.y, 18);
      // idle pods beckon with a pulsing ring of light
      if (c.state === "idle" && !lodged) {
        const sp = this.sprite(p, 0);
        sp.visible = this.labels.apply(sp, `cap|${c.type}`, () => this.warnArt("+", this.tokens.interactive), 10);
        sp.position.set(pos.x, ART_M * (1.15 + Math.sin(this.t * 3 + c.id) * 0.06), pos.y);
      } else if (p.sprites[0]) p.sprites[0].visible = false;
      // a pickup by hand (level 5 helmet) glints so it reads in the night light: a soft warm halo, a ring and a four-point star that swell and fade
      if (c.pickup) {
        const gl = this.sprite(p, 1);
        gl.visible = this.labels.apply(gl, "cap|glint", () => this.glintArt(), 60);
        const pulse = 0.82 + 0.18 * Math.sin(this.t * 3.2);
        gl.scale.multiplyScalar(pulse);
        gl.position.set(pos.x, ART_M * 0.45, pos.y);
      }
    }
  }

  /**
   * A capture with a manifest `drop` (story level 4's recorder) is drawn lodged in the hull until the hero comes near,
   * then rattles, bursts out of the crack and arcs to its spot on the sand, landing in a puff of dust. Drawn only: the sim has it on the
   * ground all along. True while it is not yet down.
   */
  private captureDrop(c: State["captures"][number], p: Placed, pos: V, s: State): boolean {
    // a restart (the tick went back) puts it back in the hull
    if (s.tick < this.dropTick) { this.dropAt.clear(); this.dropLanded.clear(); this.dropBurst.clear(); }
    this.dropTick = s.tick;
    const spec = this.dropSpec(c.id);
    if (!spec || c.state !== "idle") return false;
    const RATTLE = 0.9;
    const fx0 = spec.from?.[0] ?? 0, fz0 = spec.from?.[1] ?? 0;
    const crack = v3(pos.x + fx0, ART_M * spec.h, pos.y + fz0);
    // a longer way out flies longer and higher
    const FLY = 0.5 + Math.hypot(fx0, fz0) / 500, ARC = Math.hypot(fx0, fz0) / 90;
    let t0 = this.dropAt.get(c.id);
    if (t0 === undefined) {
      const hx = s.player.pos.x / FP - pos.x, hy = s.player.pos.y / FP - pos.y;
      if (hx * hx + hy * hy <= spec.r * spec.r) {
        t0 = this.t;
        this.dropAt.set(c.id, t0);
        this.fx?.burst(crack, [this.tokens.accent, this.tokens.paper.panel], 8, 50, 120, 3, 0.4);
      }
    }
    const e = t0 === undefined ? 0 : this.t - t0;
    const fly = clamp01((e - RATTLE) / FLY);
    // the crack bursts open as it comes loose
    if (fly > 0 && !this.dropBurst.has(c.id)) {
      this.dropBurst.add(c.id);
      this.fx?.burst(crack, [this.tokens.danger, this.tokens.accent, this.tokens.paper.panel, this.tokens.structure], 22, 120, 240, 5, 0.6);
      this.fx?.dustRing(crack, this.tokens.structure, 16, 90, 6);
    }
    const root = p.model.root;
    root.position.x = pos.x + fx0 * (1 - fly);
    root.position.z = pos.y + fz0 * (1 - fly);
    root.position.y = ART_M * (spec.h * (1 - fly) * (1 - fly) + ARC * 4 * fly * (1 - fly));
    // a rattle in the crack, then a tumble through the air
    const shake = t0 !== undefined && e < RATTLE ? Math.sin(e * 55) * 0.12 * (0.4 + e / RATTLE) : 0;
    root.rotation.z = shake + fly * (1 - fly) * 5;
    if (fly >= 1 && !this.dropLanded.has(c.id)) {
      this.dropLanded.add(c.id);
      this.fx?.dustRing(v3(pos.x, 0, pos.y), this.tokens.groundAlt, 20, 100, 7);
    }
    if (fly >= 1) { root.rotation.z = 0; root.position.y = 0; }
    const fall = fly;
    return fall < 1;
  }

  /** The manifest `drop` for a capture id (ids follow the manifest's capture order). */
  private dropSpec(id: number): { h: number; r: number; from?: readonly [number, number] } | undefined {
    if (!this.dropSpecs) {
      const caps = this.manifest.entities.filter((e) => e.type.startsWith("capture.")) as unknown as { drop?: { h: number; r: number; from?: [number, number] } }[];
      this.dropSpecs = new Map(caps.flatMap((e, i) => (e.drop ? [[i, e.drop] as const] : [])));
    }
    return this.dropSpecs.get(id);
  }

  private syncDrops(s: State): void {
    for (const d of s.drops) {
      const at = this.wv(d.pos);
      const bounce = DECAL_Y + 0.4 + Math.abs(Math.sin(this.t * 5 + d.id)) * 7; // never below the flat pad decals
      this.items!.addDrop(d.res, at.x, bounce, at.z, this.t * 2 + d.id);
      this.blobs!.add(at.x, at.z, 6);
    }
  }

  // ---------------------------------------------------------------- characters

  private anim(key: string, speed: number, carry: boolean): Anim {
    const ph = (this.phase.get(key) ?? (key.length * 1.7)) + speed * 0.22;
    this.phase.set(key, ph);
    return { t: this.t, phase: ph, speed, carry, hit: 0, knock: 0, cheer: (this.cheerUntil.get(key) ?? 0) > this.t ? 1 : 0, distress: 0, down: 0 };
  }

  private addCharacter(look: Look, anim: Anim, pos: V, yaw: number, frost: string | null, lift = 0): Matrix4 {
    const s = ART_M * look.scale * this.devCharScale;
    tmpM.makeRotationY(yaw).scale(tmpV.setScalar(s)).setPosition(pos.x, lift, pos.y);
    if (this.probeOn) this.crowdLog.push({ key: `crowd:${look.kind}:${this.crowdLog.length}`, id: look.kind, x: pos.x, z: pos.y, y: lift, height: ART_M * look.scale * this.devCharScale });
    this.crowd!.add(look, anim, tmpM, frost);
    this.blobs!.add(pos.x, pos.y, look.kind === "creature" ? 16 : 10 * look.scale);
    return tmpM;
  }

  /** A filmed fall (story `fall`): take the request, wait for the models, run the clip's length, then hand back. */
  private fallTick(s: State, dt: number): void {
    const req = this.storyP?.fallReq;
    if (req && !this.fallStage) {
      this.storyP!.fallReq = null;
      const h = (s.fleeing ?? []).find((x) => x.type === req.o.kind);
      const swap = h ? this.storyP!.fleeingModels.get(h.type) : undefined;
      if (!h || !swap) { req.done(false); return; }
      const props = (meshyEntries().find((e) => e.id === swap)?.held?.["*"] ?? []).map((x) => x.prop);
      void loadMeshy(undefined, new Set([swap, ...props]), undefined, true);
      // it runs straight back out past its attack edge (sim stepFleeing); the clip runs off along its +x
      const dir = fleeDir(h.side);
      const cap = s.captures.find((c) => this.bossHeld.has(c.id) && !c.heldBy && Math.hypot(c.pos.x - h.pos.x, c.pos.y - h.pos.y) < 4 * ART_M * FP);
      this.fallStage = {
        o: req.o, done: req.done, key: "h:" + h.id, swap, at: { x: h.pos.x / FP, y: h.pos.y / FP }, dir, yaw: Math.atan2(-dir.y, dir.x),
        aim: { x: h.pos.x / FP, y: h.pos.y / FP }, hips: null, clock: 0, start: -1, dur: 0, cap: cap?.id ?? null, helmet: null, mid: null, head0: 0, headPrev: 0, off: null, from: null,
      };
    }
    const st = this.fallStage;
    if (!st) return;
    // the stage runs on the frame clock the clips run on (capped steps), so a slow frame never cuts the fall short
    st.clock += dt;
    if (st.start < 0) {
      const e = this.rigged?.entryFor(st.swap);
      const name = e?.clips?.["fall"];
      const clip = e && name ? meshyRig(e.file)?.clips.find((c) => c.name === name) : undefined;
      if (clip) { st.start = Math.max(st.clock, FALL_LEAD); st.dur = clip.duration; }
      else if (st.clock > 5) this.fallEnd(false);
      return;
    }
    if (st.clock >= st.start + st.dur) this.fallEnd(true);
  }

  /** A kneel-and-lift (story `kneel`): take the request, wait for the clip, run its length, answer, then hold the pose. */
  private kneelTick(s: State, dt: number): void {
    const req = this.storyP?.kneelReq;
    if (req && !this.kneelStage) {
      this.storyP!.kneelReq = null;
      const pl = { x: s.player.pos.x / FP, y: s.player.pos.y / FP }, at = req.o.at, src = this.pickupModel;
      this.kneelStage = {
        done: req.done, at, from: pl, yaw: Math.atan2(at.x - pl.x, at.y - pl.y), clock: 0, dur: 0, ended: false,
        helmet: null, mid: null, hh: 1, s0: src ? src.getWorldScale(new Vector3()).x : 0,
      };
    }
    const st = this.kneelStage;
    if (!st || st.ended) return;
    // the frame clock the clips run on (capped steps), as the filmed fall
    st.clock += dt;
    if (!st.dur) {
      const e = this.rigged?.entryFor("unit.player"), name = e?.clips?.["kneel"];
      const clip = e && name ? meshyRig(e.file)?.clips.find((c) => c.name === name) : undefined;
      if (clip) { st.dur = clip.duration; st.clock = 0; }
      else if (st.clock > 3) { this.kneelStage = null; st.done(false); }
      return;
    }
    if (st.clock >= st.dur) { st.ended = true; st.done(true); }
  }

  /** The kneeling commander (height `H`, world units) and the helmet on the clip's path, frame by frame. */
  private kneelDraw(st: KneelStage, H: number): void {
    const f = Math.min(KNEEL_F1, 1 + st.clock * 30), k = H / KNEEL_H;
    const sn = Math.sin(st.yaw), cs = Math.cos(st.yaw);
    // the clip reaches KNEEL_REACH ahead of its feet: it stands there, stepping in from where play left the commander
    const sx = st.at.x - sn * KNEEL_REACH * k, sz = st.at.y - cs * KNEEL_REACH * k;
    const sm = (x: number): number => { const c = clamp01(x); return c * c * (3 - 2 * c); };
    const e = sm(st.clock / 0.7);
    const x = st.from.x + (sx - st.from.x) * e, z = st.from.y + (sz - st.from.y) * e;
    this.rigged!.add("player", "unit.player", this.rigged!.entryFor("unit.player")!, { moving: false, hurried: false, cheer: false, once: "kneel" }, x, z, st.yaw, H / 0.9);
    this.blobs!.add(x, z, 10 * k * KNEEL_H / ART_M);
    // story light: a lamp-warm point above and toward the camera, fading in with the kneel and out as dawn rises (no daylighting)
    if (!this.kneelLight) { this.kneelLight = new PointLight(new Color(this.tokens.lampWarm), 0, 0, KNEEL_LIGHT.decay); this.scene.add(this.kneelLight); }
    const nightK = 1 - (this.env?.story?.sun ?? 0.5);
    const cdx = this.camera.position.x - x, cdz = this.camera.position.z - z, cl = Math.hypot(cdx, cdz) || 1;
    this.kneelLight.position.set(x + (cdx / cl) * H * KNEEL_LIGHT.toward, H * KNEEL_LIGHT.up, z + (cdz / cl) * H * KNEEL_LIGHT.toward);
    this.kneelLight.distance = H * KNEEL_LIGHT.reach;
    this.kneelLight.intensity = KNEEL_LIGHT.power * sm(st.clock / 0.8) * nightK;
    if (!st.helmet) {
      const src = meshyScene("item.lieutenant_helmet");
      if (!src) return;
      const h = src.clone();
      h.position.set(0, 0, 0); h.quaternion.identity(); h.scale.setScalar(1);
      const b = new Box3().setFromObject(h);
      st.mid = b.getCenter(new Vector3()); st.hh = Math.max(1e-6, b.max.y - b.min.y);
      st.helmet = h;
      this.dynamic.add(h);
    }
    // anchor_state(f) in the clip's frame (Blender: x right, -y forward, z up), turned into the commander's
    const t = f <= 64 ? 0 : sm((f - 64) / 28);
    const bx = KNEEL_GROUND[0]! + (KNEEL_END[0]! - KNEEL_GROUND[0]!) * t;
    const by = KNEEL_GROUND[1]! + (KNEEL_END[1]! - KNEEL_GROUND[1]!) * t;
    const bz = KNEEL_GROUND[2]! + (KNEEL_END[2]! - KNEEL_GROUND[2]!) * t + 0.12 * Math.sin(Math.PI * t);
    const lx = bx * k, ly = bz * k, lz = -by * k;
    const w = new Vector3(sx + lx * cs + lz * sn, ly, sz - lx * sn + lz * cs);
    const ex = (KNEEL_TIP * t * Math.PI) / 180;
    const q = new Quaternion().setFromAxisAngle(Y_UP, st.yaw + (KNEEL_YAW * Math.PI) / 180).multiply(new Quaternion().setFromAxisAngle(X_AX, ex));
    // from the size play drew it at to the clip's, before the hands reach it
    const want = (KNEEL_HELM_H * k) / st.hh, s0 = st.s0 || want;
    const s = s0 + (want - s0) * sm((f - 1) / 40);
    const h = st.helmet;
    h.scale.setScalar(s);
    h.quaternion.copy(q);
    h.position.copy(w).sub(st.mid!.clone().multiplyScalar(s).applyQuaternion(q));
  }

  /** 0..1: how far the camera has moved to the filmed fall (in over FALL_CAM_IN, out over the clip's last FALL_CAM_OUT). */
  private fallCamK(): number {
    const st = this.fallStage;
    if (!st) return 0;
    const sm = (x: number): number => { const c = clamp01(x); return c * c * (3 - 2 * c); };
    const kin = sm(st.clock / FALL_CAM_IN);
    return st.start < 0 ? kin : Math.min(kin, 1 - sm((st.clock - (st.start + st.dur - FALL_CAM_OUT)) / FALL_CAM_OUT));
  }

  private fallEnd(ok: boolean): void {
    const st = this.fallStage!;
    this.fallStage = null;
    const root = this.rigged?.rootOf(st.key);
    if (ok && root) {
      // where the clip left the runner (its hips), against the sim spot it is still on
      let hips: Object3D | undefined;
      root.traverse((o) => { if (!hips && /Hips$/.test(o.name)) hips = o; });
      if (hips) { const w = hips.getWorldPosition(new Vector3()); this.fleeOff.set(st.key, { x: w.x - st.at.x, y: w.z - st.at.y, t0: this.t }); }
    }
    st.helmet?.removeFromParent();
    if (st.cap !== null) { const p = this.placed.get("cap:" + st.cap); if (p) p.model.root.visible = true; }
    st.done(ok);
  }

  /** The filmed fall's helmet: put on the head prop at the start, off when the head meets the ground, then tumbling to rest. */
  private fallHelmet(st: FallStage, key: string): void {
    const root = this.rigged?.rootOf(key);
    const cap = st.cap !== null ? this.placed.get("cap:" + st.cap)?.model.root : undefined;
    if (!root || !cap) return;
    let headBone: Object3D | undefined;
    root.traverse((o) => { if (!headBone && (o as { isBone?: boolean }).isBone && /Head$/.test(o.name)) headBone = o; });
    const head = headBone?.children.find((c) => c.userData["prop"]);
    if (!headBone || !head) return;
    const restCopy = (o: Object3D): Object3D => { const c = o.clone(); c.position.set(0, 0, 0); c.quaternion.identity(); c.scale.setScalar(1); c.visible = true; return c; };
    if (!st.helmet) {
      const helmSrc = restCopy(cap);
      st.helmet = restCopy(cap);
      st.mid = helmetMiddle(helmSrc);
      wearHelmet(head, st.helmet, meshyScene(head.userData["prop"] as string) ?? restCopy(head), helmSrc);
    }
    const y = headBone.getWorldPosition(new Vector3()).y;
    if (!st.head0) st.head0 = y;
    if (st.off === null) {
      // the head has dropped below 40% of its standing height and stopped falling: the helmet comes off
      if (st.clock > st.start + 0.2 && y < st.head0 * 0.4 && y >= st.headPrev - 0.002 * ART_M) {
        st.off = st.clock;
        const h = st.helmet;
        h.updateMatrixWorld(true);
        st.from = { at: h.localToWorld(st.mid!.clone()), q: h.getWorldQuaternion(new Quaternion()), s: h.getWorldScale(new Vector3()).x };
        h.removeFromParent();
        this.dynamic.add(h);
      }
      st.headPrev = y;
      return;
    }
    cap.updateMatrixWorld(true);
    const to: Pose = { at: cap.localToWorld(st.mid!.clone()), q: cap.getWorldQuaternion(new Quaternion()), s: cap.getWorldScale(new Vector3()).x };
    rollPose(st.from!, to, Math.min(st.clock - st.off, ROLL_S), 0.12 * ART_M, st.mid!, st.helmet);
  }

  private faceFrom(key: string, v: V, fallback?: number): number {
    const prev = this.yaw.get(key) ?? fallback ?? 0;
    if (Math.hypot(v.x, v.y) < 0.05) return prev;
    const want = Math.atan2(v.x, v.y);
    let d = want - prev;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const y = prev + d * 0.35;
    this.yaw.set(key, y);
    return y;
  }

  private distressFor(p: V): number {
    if (this.safeR <= 0) return 0;
    const w = this.world!;
    const out = Math.hypot(p.x - w.core.pos.x / FP, p.y - w.core.pos.y / FP) > this.safeR;
    const low = this.lifeK < 0.4 ? (0.4 - this.lifeK) / 0.4 : 0;
    return Math.max(out && this.lifeK < 0.85 ? 0.6 : 0, low, w.core.fuel <= 0 ? 0.8 : 0);
  }

  /** Seconds of the frame being drawn (for the smooth turns). */
  private fdt = 1 / 60;

  private syncCharacters(s: State, a: number, pl: V, dt: number): void {
    this.fdt = dt;
    const t = this.tokens;
    const items = this.items!;
    // player with the back stack
    const look = lookFor("unit.player", t, this.skin.models);
    const v = this.interp.vel("player");
    const yaw = this.faceFrom("player", v, 0);
    const anim = this.anim("player", this.moving, s.player.stack.length > 0);
    anim.distress = this.distressFor(pl);
    anim.hit = this.fx!.flashK("player") * 0.6;
    const prig = this.rigged?.entryFor("unit.player");
    const pmove = this.moving > 0.15;
    const pyaw = this.talkYaw("player", pl, this.faceAct("player", pl, yaw, pmove), pmove);
    const ks = prig && this.kneelStage?.dur ? this.kneelStage : null;
    if (ks) this.kneelDraw(ks, ART_M * look.scale * this.devCharScale * this.heroK);
    else if (prig) {
      // knocked down: the guards' fall, lie and get-up on the spot where he fell (every level; commanderFall)
      let px = pl.x, py = pl.y, pyw = pyaw;
      const fall = commanderFall(s.player, TPS);
      const isDownNow = fall.down;
      if (prig.clips?.["fall"] && prig.clips["getup"]) {
        const was = this.fallen.get("player");
        if (isDownNow && !was) this.fallen.set("player", { x: pl.x, y: pl.y, yaw: pyaw, simX: s.player.pos.x, simY: s.player.pos.y });
        const f = this.fallen.get("player");
        if (f && leftFallSpot(f, s.player)) this.rigged!.cutGetUp("player");
        if (f && (isDownNow || this.rigged!.downed("player"))) { px = f.x; py = f.y; pyw = f.yaw; this.yaw.set("player", f.yaw); }
        else if (f) { this.fallen.delete("player"); this.yaw.set("player", f.yaw + this.rigged!.takeTurn("player")); }
      }
      this.rigged!.add("player", "unit.player", prig, { moving: pmove && !isDownNow, hurried: false, run: true, cheer: anim.cheer > 0, act: isDownNow ? undefined : this.actOf("player")?.act, speed: isDownNow ? 0 : this.moving, down: isDownNow, fallRate: fall.fallRate, getupRate: fall.getupRate }, px, py, pyw, ART_M * look.scale * this.devCharScale * this.heroK / 0.9);
      this.blobs!.add(pl.x, pl.y, 10 * look.scale * this.devCharScale * this.heroK);
    } else this.addCharacter(look, anim, pl, yaw, t.frost);
    this.backStack(s.player.stack, pl, pyaw, look.scale * this.devCharScale, this.moving, v, true);
    // the hero's health shows over their head only while hurt (animal bites)
    const hpMax = this.cp?.player.hp ?? 0;
    if (hpMax > 0 && s.player.hp < hpMax) {
      const k = s.player.hp / hpMax;
      this.barTag(pl.x, ART_M * look.scale * this.devCharScale * 1.6, pl.y, k, k > 0.5 ? t.ok : t.danger, 8);
      // at 3 hp or less a red "!" bobs above the bar so the player can step out of the fight; it clears when hp rises above 3
      if (s.player.hp <= LOW_HP_WARN) {
        const sp = this.nextTag();
        sp.visible = this.labels.apply(sp, "hurt|!", () => this.warnArt("!", t.danger), 34);
        sp.position.set(pl.x, ART_M * look.scale * this.devCharScale * 1.6 + 22 + Math.abs(Math.sin(this.t * 5)) * 5, pl.y);
      }
    }

    // knocked down: seconds left over him in the downed guards' pill (green, red in the last third); at 0 the level is lost
    const pleft = this.cp ? commanderDownLeft(s, this.cp) : null;
    if (pleft !== null && this.cp) this.downTag(pl.x, ART_M * look.scale * this.devCharScale * 1.5, pl.y, Math.ceil(pleft / TPS), pleft / this.cp.player.knockTicks);

    // a medic is healing the commander (knocked down or standing beside her): the same green cross a guard gets
    const cmdHealed = commanderBeingHealed(s);
    if (cmdHealed) {
      const hc = this.healCrossOf("heal:player");
      const bob = (1 - Math.cos(this.t * 3.4)) / 2;
      hc.position.set(pl.x, ART_M * look.scale * this.devCharScale * 1.3 + bob * ART_M * 0.35, pl.y);
      hc.rotation.y = Math.atan2(this.camera.position.x - this.look.x, this.camera.position.z - this.look.z);
      this.healCrossMat().opacity = 1 - bob;
    }

    for (const r of s.residents) {
      if (r.status === "towed" || r.status === "releasing") continue;
      const key = `r:${r.id}`;
      const pos = this.interp.pos(key, r.pos, a);
      const rv = this.interp.vel(key);
      const sp = Math.min(1, Math.hypot(rv.x, rv.y) / 2.4);
      const id = r.role === "idle" ? "role.idle" : r.role;
      const rl = lookFor(id, t, this.skin.models);
      const ry = this.faceFrom(key, rv);
      const an = this.anim(key, sp, !!r.carry);
      const dead = (r.status as string) === "dead" || r.status === "frozen";
      an.distress = dead ? 1 : this.distressFor(pos);
      if (dead) { an.ice = 1; an.speed = 0; }
      // a guard down with a medic to wait for lies where it fell (sim lyingDown); only those walking to the bay limp
      const lying = this.cp ? lyingDown(s, this.cp, r) : r.status === "healing";
      if (r.status === "injured" && !lying) { an.speed *= 0.6; an.hit = 0.2 + 0.2 * Math.sin(this.t * 6); }
      if (lying) an.down = 1;
      // a medic is healing this guard: a 3D green cross bobs up and back down over them while the heal runs,
      // fainter at the top of each bounce (backlog R6 G10, docs/mockups/heal-cross-bounce.png)
      if (r.status === "healing" && (r.timer ?? 0) > 0) {
        const hc = this.healCrossOf(`heal:${r.id}`);
        const bob = (1 - Math.cos(this.t * 3.4 + r.id)) / 2;
        hc.position.set(pos.x, ART_M * rl.scale * this.devCharScale * 1.3 + bob * ART_M * 0.35, pos.y);
        hc.rotation.y = Math.atan2(this.camera.position.x - this.look.x, this.camera.position.z - this.look.z);
        this.healCrossMat().opacity = 1 - bob;
      }
      // the medic beside a patient kneels over them while the heal runs (its `care` clip)
      if (rl && r.target !== null && r.target !== undefined && sp < 0.05) {
        const pt = s.residents.find((g) => String(g.id) === r.target && g.status === "healing");
        if (pt) this.acts.set(key, { act: "care", until: this.t + 0.3, at: { x: pt.pos.x / FP, y: pt.pos.y / FP } });
      }
      // ...and the same over the commander, knocked down (she is his target) or standing beside her (healBy)
      if (rl && cmdHealed && sp < 0.05 && (r.target === "player" || s.player.healBy === r.id)) this.acts.set(key, { act: "care", until: this.t + 0.3, at: { x: pl.x, y: pl.y } });
      // rigged once loaded; the frozen turn to ice and the med bay patients lie on their backs (rigged.ts)
      const rrig = this.rigged?.entryFor(id);
      const moving = sp > 0.05;
      // an operator standing at a machine faces it; at a running one it works it (its `work` clips, if the rig has them)
      if (!moving && r.status === "ok") {
        const w = this.workSpots.find((ws) => (ws.op.x - pos.x) ** 2 + (ws.op.y - pos.y) ** 2 < (ART_M * 0.6) ** 2);
        if (w) this.acts.set(key, { act: w.working && rrig?.clips?.["work"] ? "work" : "face", until: this.t + 0.3, at: w.at });
      }
      // a story speaker staged beside the commander stands turned to him (Doug 2026-11-24: they faced away while talking)
      if (!moving && this.interp.facesPlayer(key)) this.acts.set(key, { act: "face", until: this.t + 0.3, at: { x: pl.x, y: pl.y } });
      let ryaw = this.talkYaw(key, pos, this.faceAct(key, pos, ry, moving), moving);
      const carrying = !!r.carry && r.n > 0;
      // shot down in the field (a guard left lying where it fell, with fall and get-up clips): it falls and lies on
      // the spot it was hit, gets up there once healed, then runs to where the sim already has it walking
      let at: V = pos, down = false, walk = moving, run = false;
      if (rrig?.clips?.["fall"] && rrig.clips["getup"] && !dead) {
        const was = this.fallen.get(key);
        if (lying && (was || r.status === "injured")) {
          if (!was) this.fallen.set(key, { x: pos.x, y: pos.y, yaw: ryaw, simX: r.pos.x, simY: r.pos.y });
          down = true;
        }
        const f = this.fallen.get(key);
        if (f && (down || this.rigged!.downed(key))) { at = { x: f.x, y: f.y }; ryaw = f.yaw; walk = false; this.yaw.set(key, f.yaw); }
        else if (f) {
          // standing again, turned the way the get-up turned: that is the facing from here
          this.fallen.delete(key);
          this.yaw.set(key, f.yaw + this.rigged!.takeTurn(key));
          this.catchUp.set(key, { x: f.x - pos.x, y: f.y - pos.y });
        }
        const c = this.catchUp.get(key);
        if (c && !this.fallen.has(key)) {
          const d = Math.hypot(c.x, c.y), step = CATCH_UP * ART_M * dt;
          if (d <= step) this.catchUp.delete(key);
          else {
            c.x *= (d - step) / d; c.y *= (d - step) / d;
            at = { x: pos.x + c.x, y: pos.y + c.y };
            ryaw = this.faceFrom(key, { x: -c.x, y: -c.y });
            walk = true; run = true;
          }
        }
      } else { this.fallen.delete(key); this.catchUp.delete(key); }
      if (rrig) {
        this.rigged!.add(key, id, rrig, { moving: walk && !dead, hurried: false, run, cheer: an.cheer > 0, act: down ? undefined : this.actOf(key)?.act, carry: carrying, speed: sp, frozen: dead, lying: lying && !down && !this.fallen.has(key), down }, at.x, at.y, ryaw, ART_M * rl.scale * this.devCharScale / 0.9);
        this.blobs!.add(at.x, at.y, 10 * rl.scale);
        if (rrig.clips?.["fall"]) this.corpses.note(r.id, { key, id, rig: rrig, x: at.x, y: at.y, yaw: ryaw, scale: ART_M * rl.scale * this.devCharScale / 0.9 });
      } else this.addCharacter(rl, an, pos, ry, t.frost);
      // a carry clip holds the goods in front of the chest; everyone else wears them on the back
      if (carrying) this.backStack(new Array<string>(Math.min(6, r.n)).fill(r.carry!), pos, ryaw, rl.scale * this.devCharScale, sp, rv, false, !!rrig?.clips?.["carry"] && moving);
      // frost meter over a colonist while the reactor is out (resident.frost, 0..1000)
      const frost = r.frost;
      if (typeof frost === "number" && frost > 0 && !dead) this.barTag(pos.x, ART_M * rl.scale * this.devCharScale * 1.45, pos.y, frost / 1000, t.frost, 7);
      // #92: a guard shot down has guards.downSeconds to be healed: seconds left over it, red in the last third
      const left = this.cp ? downLeft(this.cp, r) : null;
      if (left !== null && this.cp) this.downTag(pos.x, ART_M * rl.scale * this.devCharScale * 1.5, pos.y, Math.ceil(left / TPS), left / this.cp.guards.downTicks);
    }

    // guards who just died fall where they stood (the legacy path already has them lying, so it is left alone)
    for (const g of this.corpses.lying(this.t)) {
      if (this.rigged!.downed(g.key)) continue;
      this.rigged!.add(g.key, g.id, g.rig, { moving: false, hurried: false, cheer: false, once: "fall" }, g.x, g.y, g.yaw, g.scale);
    }

    // soldiers from a Lv2 guard post (Batch 3): drawn as guards, with a health bar once hit
    for (const tr of s.troops ?? []) {
      const key = `tr:${tr.id}`;
      const pos = this.interp.pos(key, tr.pos, a);
      const tv = this.interp.vel(key);
      const sp = Math.min(1, Math.hypot(tv.x, tv.y) / 2.4);
      const tl = lookFor("role.defender", t, this.skin.models);
      const ty = this.faceFrom(key, tv);
      const trig = this.rigged?.entryFor("role.defender");
      const fighting = s.hostiles.some((h) => (h.pos.x - tr.pos.x) ** 2 + (h.pos.y - tr.pos.y) ** 2 < (30 * FP) ** 2);
      // the post makes drones (hired guards are the humans): the guard shows only until the drone models land
      const lift = this.placeDrone(key, pos.x, pos.y, ty, fighting);
      if (lift !== null) {
        this.blobs!.add(pos.x, pos.y, 9);
        if (tr.hp < tr.hpMax) this.barTag(pos.x, lift + ART_M * 0.5, pos.y, tr.hp / tr.hpMax, t.ok, 6);
        continue;
      }
      if (trig) {
        this.rigged!.add(key, "role.defender", trig, { moving: sp > 0.05, hurried: false, cheer: false, speed: sp, act: fighting ? "shoot" : undefined }, pos.x, pos.y, ty, ART_M * tl.scale * this.devCharScale / 0.9);
        this.blobs!.add(pos.x, pos.y, 10 * tl.scale);
      } else this.addCharacter(tl, this.anim(key, sp, false), pos, ty, null);
      if (tr.hp < tr.hpMax) this.barTag(pos.x, ART_M * tl.scale * this.devCharScale * 1.5, pos.y, tr.hp / tr.hpMax, t.ok, 6);
    }

    for (const h of [...s.hostiles, ...(s.fleeing ?? []), ...(s.approaching ?? [])]) { // a boss breaking off (bossRetreat) stays drawn until it leaves; attackers walking in from out of view (#83) are drawn too
      const key = `h:${h.id}`;
      const pos = this.interp.pos(key, h.pos, a);
      const hv = this.interp.vel(key);
      const hl = lookFor(h.type, t, this.skin.models);
      const hy = this.talkYaw(key, pos, this.faceFrom(key, hv, 0), Math.hypot(hv.x, hv.y) > 0.05);
      const an = this.anim(key, Math.min(1, Math.hypot(hv.x, hv.y) / 1.2 + (h.target !== "core" ? 0.5 : 0)), false);
      const fk = this.fx!.flashK(key);
      an.hit = fk;
      an.knock = fk * 0.5;
      // knockback: shoved away from where it faces
      const kb = fk * 7;
      const flees = !!s.fleeing?.includes(h);
      // a story level can draw it as someone else once it breaks off (level 5: Vale, helmet off); loaded on first use
      const swap = flees ? this.storyP?.fleeingModels.get(h.type) : undefined;
      if (swap) this.askNamed(swap);
      const swapRig = swap ? this.rigged?.entryFor(swap) : undefined;
      const hrig = swapRig ?? this.rigged?.entryFor(h.type);
      let at = { x: pos.x - Math.sin(hy) * kb, y: pos.y - Math.cos(hy) * kb }, pace: number | undefined;
      const fall = this.fallStage?.key === key ? this.fallStage : null;
      const off = this.fleeOff.get(key);
      if (fall) {
        // filmed: standing where it was hit, then the fall clip (its own travel), turned so its run heads off its way
        at = { ...fall.at };
        this.fleeFrom.delete(key);
      } else if (swapRig) {
        // the run goes at the pace its feet set (Doug, 2026-11-08: the body matches the legs, no treadmill), straight
        // out its way (sim stepFleeing) from where it got up: where the filmed fall's clip left it, already running,
        // else from a stand, three-quarter pace up to full over its first second (Doug). Far quicker than the sim's
        // walk-out, which only says when it is gone; drawn no further than just past the map's edge.
        let f0 = this.fleeFrom.get(key);
        if (!f0) {
          f0 = off ? { x: at.x + off.x, y: at.y + off.y, tick: s.tick, ease: false } : { x: at.x, y: at.y, tick: s.tick, ease: true };
          this.fleeOff.delete(key);
          this.fleeFrom.set(key, f0);
        }
        const v = this.rigged!.strideSpeed(key, "run");
        if (v > 0) {
          const ft = Math.max(0, (s.tick + a - f0.tick) / TPS);
          const d = v * (f0.ease ? (ft < 1 ? 0.75 * ft + 0.125 * ft * ft : ft - 0.125) : ft);
          const dir = fleeDir(h.side);
          at = { x: f0.x + dir.x * d, y: f0.y + dir.y * d };
          pace = f0.ease && ft < 1 ? 0.75 + 0.25 * ft : 1;
          const W = (this.cp?.map.w ?? 0) / FP, H = (this.cp?.map.h ?? 0) / FP, m = ART_M * 4;
          if (W > 0 && (at.x < -m || at.y < -m || at.x > W + m || at.y > H + m)) continue;
        }
      }
      if (hrig && fall) {
        const playing = fall.start >= 0 && fall.clock >= fall.start;
        this.rigged!.add(key, swapRig ? swap! : h.type, hrig, { moving: false, hurried: false, cheer: false, ...(playing ? { once: "fall" } : {}) }, at.x, at.y, fall.yaw, ART_M * hl.scale * this.devCharScale / 0.9);
        this.blobs!.add(at.x, at.y, 10 * hl.scale);
        if (playing) this.fallHelmet(fall, key);
      } else if (hrig) {
        const moving = Math.hypot(hv.x, hv.y) > 0.05;
        this.rigged!.add(key, swapRig ? swap! : h.type, hrig, { moving: moving || flees, hurried: false, cheer: false, run: flees, speed: an.speed, act: h.target !== "core" && !swapRig ? "shoot" : undefined, ...(pace !== undefined ? { pace } : {}) }, at.x, at.y, hy, ART_M * hl.scale * this.devCharScale / 0.9);
        this.blobs!.add(at.x, at.y, hl.kind === "creature" ? 16 * hl.scale : 10 * hl.scale);
      } else this.addCharacter(hl, an, at, hy, null);
      // health bar over bosses (content `boss` flag) and wounded attackers
      const hpMax = h.hpMax;
      const boss = !!this.cp?.hostiles[h.type]?.boss;
      if (hpMax > 0 && (boss || h.hp < hpMax)) this.barTag(at.x, ART_M * hl.scale * this.devCharScale * (boss ? 1.9 : 1.5), at.y, h.hp / hpMax, t.danger, boss ? 12 : 6);
    }

    for (const p of s.prey) {
      if (!p.alive) continue;
      const key = `p:${p.id}`;
      const pos = this.interp.pos(key, p.pos, a);
      const pv = this.interp.vel(key);
      const beast = (this.cp?.animals[s.preyZones[p.zone]?.animal ?? ""]?.aggroRange ?? 0) > 0;
      const preyId = beast ? "unit.prey_dangerous" : "unit.prey";
      const look2 = lookFor(preyId, t, this.skin.models);
      const py = this.faceFrom(key, pv, 0);
      const an = this.anim(key, Math.min(1, Math.hypot(pv.x, pv.y) / 0.8), false);
      an.hit = this.fx!.flashK(key);
      an.knock = an.hit * 0.6;
      if (beast) an.alert = p.charging ? 1 : 0;
      // rigged by the zone's animal id once its file lands (the hop clip moving, an idle made from it standing)
      const prig = this.rigged?.entryFor(s.preyZones[p.zone]?.animal ?? (beast ? "node.prey_dangerous" : "node.prey"));
      if (prig) {
        this.rigged!.add(key, prig.id, prig, { moving: Math.hypot(pv.x, pv.y) > 0.05, hurried: false, cheer: false, speed: an.speed }, pos.x, pos.y, py, ART_M * look2.scale * this.devCharScale / 0.9);
        this.blobs!.add(pos.x, pos.y, 10 * look2.scale);
      } else this.addCharacter(look2, an, pos, py, null);
    }
    // order bubbles of customers that left the queue
    for (const [k, b] of this.bubbles) if (b.seen !== this.frameNo) { this.dynamic.remove(b.s); this.bubbles.delete(k); }
    for (const [k, m] of this.healCrosses) if (!this.healSeen.has(k)) { this.dynamic.remove(m); this.healCrosses.delete(k); }
    this.healSeen.clear();
    void items; void dt;
  }

  /** A drone hovering at (x, z): drawn from the loaded drone and rotor models, rotors spinning. Returns its top height, or null while they are not loaded. */
  private placeDrone(key: string, x: number, z: number, yaw: number, fighting: boolean): number | null {
    let d = this.drones.get(key);
    if (!d) {
      const body = meshyScene("unit.drone");
      if (!body || !meshyScene("unit.drone.rotor")) return null;
      const root = new Group(), holder = new Group();
      holder.rotation.y = DRONE_FRONT_YAW;
      holder.add(body);
      root.add(holder);
      const rotors = DRONE_ROTORS.map(([rx, rz]) => {
        const r = new Group();
        r.add(meshyScene("unit.drone.rotor")!);
        r.position.set(rx, DRONE_ROTOR_Y, rz);
        holder.add(r);
        return r;
      });
      root.scale.setScalar(ART_M * this.devCharScale * DRONE_K);
      this.dynamic.add(root);
      d = { root, body: holder, rotors, seen: 0 };
      this.drones.set(key, d);
    }
    d.seen = this.frameNo;
    d.root.visible = true;
    d.root.position.set(x, 0, z);
    d.root.rotation.y = yaw;
    const bob = Math.sin(this.t * (fighting ? 7 : 3) + x * 0.1) * (fighting ? 0.06 : 0.1);
    d.body.position.y = DRONE_HOVER + bob;
    d.rotors.forEach((r, i) => { r.rotation.y = this.t * 38 * (i % 2 ? 1 : -1); });
    return ART_M * this.devCharScale * DRONE_K * (DRONE_HOVER + 0.6);
  }

  /**
   * Items on a character's back. The hero's pack is one column per resource, side by side in a
   * fixed (content) order, each up to its carry cap, with a MAX tag over any full column; a worker
   * carries one column. Columns wobble with speed; items still flying in are held back.
   */
  private backStack(stack: readonly string[], pos: V, yaw: number, scale: number, moving: number, vel: V, player: boolean, front = false): void {
    const items = this.items!;
    const counts = new Map<string, number>();
    for (const r of stack) counts.set(r, (counts.get(r) ?? 0) + 1);
    const order = Object.keys(this.content.resources);
    // the commander's scrap is a balance at the top of the screen, not a load on their back (it still sits in the sim's carried stack)
    const cols = [...counts.keys()].filter((r) => !(player && r === "res.salvage")).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const s = ART_M * scale;
    const k = scale > 1 ? 1 : 0.9;
    const lean = Math.min(1, Math.hypot(vel.x, vel.y) / 3);
    const colW = 0.42 * ART_M * k * (ITEM_K / 1.05);
    cols.forEach((res, ci) => {
      const row = Math.floor(ci / BACK_PER_ROW), inRow = Math.min(BACK_PER_ROW, cols.length - row * BACK_PER_ROW);
      const across = ((ci % BACK_PER_ROW) - (inRow - 1) / 2) * colW;
      const back = front ? -0.3 * s : 0.27 * s * (ITEM_K / 1.05) + row * 0.34 * ART_M * (ITEM_K / 1.05);
      const bx = pos.x - fx * back + rx * across, bz = pos.y - fz * back + rz * across;
      const total = counts.get(res)!;
      // a tall stack is drawn to BACK_MAX_DRAWN items (Batch 3 scrap runs to hundreds)
      const n = Math.min(BACK_MAX_DRAWN, Math.max(0, total - (player ? this.fx!.inFlightToPlayer(res) : 0)));
      const h = items.height(res) * k;
      let y = (front ? 0.55 : 0.72) * s, wx = 0, wz = 0;
      for (let i = 0; i < n; i++) {
        // a carry clip's hold is rigid: the goods ride with the rig, no wobble or lean
        const w = front ? 0 : Math.sin(this.t * 9 - i * 0.55 - ci * 0.7) * i * 0.3 * (0.3 + moving);
        const lb = front ? 0 : -lean * i * 0.5;
        wx = rx * w + fx * lb; wz = rz * w + fz * lb;
        items.add(res, bx + wx, y, bz + wz, yaw + i * 0.2, k);
        y += h;
      }
      const cap = this.cp?.resources[res]?.cap;
      // neighbouring tags stagger up so two full columns never print over each other
      if (player && typeof cap === "number" && total >= cap) this.maxTag(bx + wx, y + 6 + (ci % 2) * 16, bz + wz);
    });
  }

  // ---------------------------------------------------------------- guide arrow and frost ring

  private syncMarks(s: State, pl: V): void {
    const m = this.marks;
    if (!m) return;
    const g = this.guideMark && !s.over ? this.guideMark : null;
    m.setNight(this.padMarkLight());
    m.guide(pl.x, pl.y, g?.at.x ?? 0, g?.at.y ?? 0, this.t, !!g, g?.path);
    m.hero(pl.x, pl.y, this.t, !s.over);
    if (g) {
      let sp = this.guideSprite;
      if (!sp) { sp = new Sprite(); sp.renderOrder = 15; this.dynamic.add(sp); this.guideSprite = sp; }
      const hh = textSprite(TEXT.main, 34, 64);
      // no line to say: no pill (the ground arrow and chevrons still show the way)
      sp.visible = !!g.text && this.labels.apply(sp, `guide|${g!.text}`, () => this.guideArt(g!.text), hh);
      // the line rides the marker; with the target off screen it rides the ground arrow instead
      const scr = this.toScreen(v3(g.at.x, ART_M * 2.2, g.at.y));
      const off = scr.x < 70 || scr.x > this.cssW - 70 || scr.y < 40 || scr.y > this.cssH - 40;
      const dx = g.at.x - pl.x, dz = g.at.y - pl.y, d = Math.hypot(dx, dz) || 1;
      if (off && d > 46) sp.position.set(pl.x + (dx / d) * 34, ART_M * 1.5 + Math.abs(Math.sin(this.t * 4.2)) * 4, pl.y + (dz / d) * 34);
      else sp.position.set(g.at.x, ART_M * 1.9 + 38 + Math.abs(Math.sin(this.t * 4.2)) * 9, g.at.y);
    } else if (this.guideSprite) this.guideSprite.visible = false;
    // the frost ring drains with the reactor-out countdown, around the reactor
    const fz = s.freeze;
    const on = !!fz?.active && fz.ticksTotal > 0 && !s.over;
    const r = Math.max(30, Math.min(54, (this.safeR || 120) * 0.34));
    const c = this.wv(s.core.pos);
    m.frost(c.x, c.z, r, on ? fz.ticksLeft / fz.ticksTotal : 0, this.t, on);
    // one soft warning as the reactor runs low (re-armed once it is refuelled)
    if (this.fuelK < 0.2 && s.core.fuel > 0 && !this.lowFuelSaid) {
      this.lowFuelSaid = true;
      this.fx?.floater(floaterText(this.skin, "reactor_low"), this.tokens.danger, c.clone().setY(ART_M * 2.6), 44);
    } else if (this.fuelK > 0.4) this.lowFuelSaid = false;
  }

  private guideArt(text: string): LabelArt {
    const t = this.tokens, ui = this.tokens.paper;
    const np = 34;
    const w = this.labels.textWidth(text, np) + 56;
    return {
      w, h: 64,
      draw: (g, W) => {
        roundRect(g, 3, 6, W - 6, 52, 26);
        g.fillStyle = ui.panel; g.globalAlpha = 0.96; g.fill(); g.globalAlpha = 1;
        g.lineWidth = 5; g.strokeStyle = t.interactive; g.stroke();
        g.font = `800 ${np}px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillStyle = ui.ink; g.fillText(text, W / 2, 33);
      },
    };
  }

  // ---------------------------------------------------------------- lasso

  private syncLasso(s: State, a: number, pl: V, dt: number): void {
    const L = this.lasso!;
    // trail ribbon on the ground
    const trail = s.lasso?.trail ?? [];
    if (s.lasso?.engaged && trail.length > 1) {
      const pts = trail.map((p) => v3(p.x / FP, 2.5, p.y / FP));
      pts.push(v3(pl.x, 2.5, pl.y));
      this.ribbon(L.trail, pts, 3.2, false);
      L.trail.visible = true;
    } else L.trail.visible = false;
    // tow rope: verlet rope from the player's hand through each towed pod, sagging
    const tow = s.player.tow;
    if (tow.length > 0) {
      const anchors: Vector3[] = [v3(pl.x, ART_M * 0.45, pl.y)];
      for (const id of tow) {
        const c = s.captures.find((x) => x.id === id);
        if (c) { const p = this.interp.pos(`c:${c.id}`, c.pos, a); anchors.push(v3(p.x, ART_M * 0.5, p.y)); }
      }
      const SEG = 8;
      const n = (anchors.length - 1) * SEG + 1;
      if (L.ropePts.length !== n) {
        L.ropePts = [];
        for (let i = 0; i < n; i++) {
          const seg = Math.min(anchors.length - 2, Math.floor(i / SEG)), f = (i - seg * SEG) / SEG;
          L.ropePts.push(anchors[seg]!.clone().lerp(anchors[seg + 1]!, f));
        }
        L.ropePrev = L.ropePts.map((p) => p.clone());
      }
      const g = -420 * dt * dt;
      for (let i = 0; i < n; i++) {
        const p = L.ropePts[i]!, q = L.ropePrev[i]!;
        const vx = (p.x - q.x) * 0.92, vy = (p.y - q.y) * 0.92, vz = (p.z - q.z) * 0.92;
        q.copy(p);
        p.x += vx; p.y += vy + g; p.z += vz;
        if (p.y < 1) p.y = 1;
      }
      for (let it = 0; it < 6; it++) {
        for (let k = 0; k < anchors.length; k++) L.ropePts[k * SEG]!.copy(anchors[k]!);
        for (let i = 0; i < n - 1; i++) {
          const seg = Math.floor(i / SEG);
          const rest = (anchors[seg]!.distanceTo(anchors[seg + 1]!) * 1.12) / SEG;
          const p = L.ropePts[i]!, q = L.ropePts[i + 1]!;
          tmpV.subVectors(q, p);
          const d = tmpV.length() || 1e-6;
          const diff = (d - rest) / d * 0.5;
          if (i % SEG !== 0) p.addScaledVector(tmpV, diff);
          if ((i + 1) % SEG !== 0) q.addScaledVector(tmpV, -diff);
        }
      }
      this.ribbon(L.rope, L.ropePts, 2.2, true);
      L.rope.visible = true;
    } else { L.rope.visible = false; L.ropePts = []; }
  }

  /** Rebuild a strip mesh along points; `upright` faces the camera (rope), else lies flat (trail). */
  private ribbon(mesh: Mesh, pts: Vector3[], width: number, upright: boolean): void {
    const n = pts.length;
    const pos = new Float32Array(n * 2 * 3);
    const idx: number[] = [];
    const view = tmpV2.subVectors(this.camera.position, this.look).normalize();
    for (let i = 0; i < n; i++) {
      const p = pts[i]!, q = pts[Math.min(n - 1, i + 1)]!, o = pts[Math.max(0, i - 1)]!;
      tmpV.subVectors(q, o);
      if (upright) tmpV.cross(view); else tmpV.set(-tmpV.z, 0, tmpV.x);
      tmpV.normalize().multiplyScalar(width / 2);
      pos.set([p.x + tmpV.x, p.y + tmpV.y, p.z + tmpV.z, p.x - tmpV.x, p.y - tmpV.y, p.z - tmpV.z], i * 6);
      if (i < n - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const g = mesh.geometry;
    g.setAttribute("position", new BufferAttribute(pos, 3));
    g.deleteAttribute("normal");
    g.deleteAttribute("uv");
    g.setIndex(idx);
    g.computeBoundingSphere();
  }

  // ---------------------------------------------------------------- label art

  /** The shared see-through green of the heal crosses (one opacity for all, set per frame). */
  private healCrossMat(): MeshStandardMaterial {
    this.healMat ??= new MeshStandardMaterial({ color: new Color(this.tokens.ok), roughness: 0.45, metalness: 0.05, emissive: new Color(this.tokens.ok), emissiveIntensity: 0.35, transparent: true, depthWrite: false });
    return this.healMat;
  }

  /** A bevelled 3D medical cross for a patient, kept while seen. */
  private healCrossOf(key: string): Mesh {
    let m = this.healCrosses.get(key);
    if (!m) {
      if (!this.healGeo) {
        const a = 0.17, l = 0.5, r = 0.07, sh = new Shape();
        // a plus outline with rounded outer corners
        sh.moveTo(-a + r, -l); sh.lineTo(a - r, -l); sh.quadraticCurveTo(a, -l, a, -l + r); sh.lineTo(a, -a); sh.lineTo(l - r, -a); sh.quadraticCurveTo(l, -a, l, -a + r);
        sh.lineTo(l, a - r); sh.quadraticCurveTo(l, a, l - r, a); sh.lineTo(a, a); sh.lineTo(a, l - r); sh.quadraticCurveTo(a, l, a - r, l);
        sh.lineTo(-a + r, l); sh.quadraticCurveTo(-a, l, -a, l - r); sh.lineTo(-a, a); sh.lineTo(-l + r, a); sh.quadraticCurveTo(-l, a, -l, a - r);
        sh.lineTo(-l, -a + r); sh.quadraticCurveTo(-l, -a, -l + r, -a); sh.lineTo(-a, -a); sh.lineTo(-a, -l + r); sh.quadraticCurveTo(-a, -l, -a + r, -l);
        this.healGeo = new ExtrudeGeometry(sh, { depth: 0.14, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.045, bevelSegments: 3, curveSegments: 5 });
        this.healGeo.translate(0, 0, -0.07);
      }
      m = new Mesh(this.healGeo, this.healCrossMat());
      m.scale.setScalar(ART_M * 0.5);
      m.renderOrder = 11;
      this.dynamic.add(m);
      this.healCrosses.set(key, m);
    }
    this.healSeen.add(key);
    return m;
  }

  /** The trader's order bubble: the item picture at twice its first size (#90), the count beside it, the patience arc round the picture. */
  private orderArt(res: string, want: number, k: number, serve: number | null = null): LabelArt {
    const t = this.tokens, ui = this.tokens.paper;
    const PIC = 120, PH = 144, PW = 232, cy = 8 + PH / 2, px = 8 + 16 + PIC / 2;
    return {
      w: PW + 16, h: PH + 36,
      draw: (g) => {
        roundRect(g, 8, 8, PW, PH, 64);
        g.fillStyle = ui.panel; g.fill();
        g.lineWidth = 7; g.strokeStyle = t.ink; g.stroke();
        const tx = 8 + PW / 2;
        g.beginPath(); g.moveTo(tx - 10, 8 + PH - 2); g.lineTo(tx, 8 + PH + 24); g.lineTo(tx + 12, 8 + PH - 2); g.closePath();
        g.fillStyle = ui.panel; g.fill();
        const pic = this.itemIcons?.get(res);
        if (pic) g.drawImage(pic, px - PIC / 2, cy - PIC / 2, PIC, PIC); else drawIcon(g, px, cy, PIC * 0.37, resToken(t, res), t.ink);
        g.font = `800 56px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillStyle = t.ink; g.fillText(`${want}`, px + PIC / 2 + 44, cy + 3);
        // patience arc
        g.beginPath(); g.arc(px, cy, PIC / 2 + 2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * k);
        g.lineWidth = 8; g.strokeStyle = k > 0.35 ? t.ok : t.danger; g.stroke();
        // serve progress: a bar along the bubble's lower edge while the customer is being served
        if (serve !== null) {
          const bx = 36, bw = PW - 56, by = 8 + PH - 30;
          roundRect(g, bx, by, bw, 16, 8); g.fillStyle = ui.panel; g.fill(); g.lineWidth = 3; g.strokeStyle = t.ink; g.stroke();
          if (serve > 0) { roundRect(g, bx, by, Math.max(16, bw * serve), 16, 8); g.fillStyle = t.ok; g.fill(); }
        }
      },
    };
  }

  private readonly stencilled = new WeakSet<Material>();

  /** Every rig's materials write stencil, so the see-through pad copy skips the pixels a character covers. */
  private markRigged(): void {
    for (const e of this.rigged?.entries() ?? []) {
      e.root.traverse((o) => {
        const m = (o as Mesh).material as Material | Material[] | undefined;
        if (!m) return;
        for (const x of Array.isArray(m) ? m : [m]) if (!this.stencilled.has(x)) { this.stencilled.add(x); markOccluder(x); }
      });
    }
  }

  /** A flat pad mark never draws over a character: it skips every pixel a character covers (stencil, markOccluder). */
  private hideUnderCharacters(m: MeshBasicMaterial): void {
    if (m.stencilWrite) return;
    m.stencilWrite = true; m.stencilRef = 1; m.stencilFunc = NotEqualStencilFunc;
    m.stencilFail = KeepStencilOp; m.stencilZFail = KeepStencilOp; m.stencilZPass = KeepStencilOp;
  }

  /**
   * A hidden pad also shows a pin on a pole (#89): the pad's own icon on a disc, held up in the air above whatever hides it
   * by a thin pole of light, both see-through and drawn over everything, so it reads as a digital overlay, not an object.
   * Shown only while a wall or building covers the pad's ground point from the camera.
   */
  private padPin(p: Placed, id: string, at: Vector3, icon: string | null, color: string, light: boolean, locked: boolean, fb: number): void {
    const top = this.padHidden.get(id);
    if (top !== undefined) p.data["pinT"] = this.t;
    const on = this.t - ((p.data["pinT"] as number | undefined) ?? -9) < 0.2;
    let pole = p.extra[5] as Mesh | undefined;
    const sp = this.sprite(p, 7);
    const fs = this.sprite(p, 8);
    if (!on) { if (pole) pole.visible = false; sp.visible = false; fs.visible = false; return; }
    if (top !== undefined) p.data["pinH"] = Math.max(top + 0.7 * ART_M, 2.3 * ART_M);
    const h = (p.data["pinH"] as number | undefined) ?? 2.3 * ART_M;
    if (!pole) {
      pole = new Mesh(this.poleGeo!, new MeshBasicMaterial({ color: new Color(this.tokens.guideLight), transparent: true, opacity: 0.3, blending: AdditiveBlending, depthTest: true, depthWrite: false, side: DoubleSide, toneMapped: false }));
      pole.renderOrder = 9;
      this.dynamic.add(pole);
      p.extra[5] = pole;
    }
    const flick = 0.85 + 0.15 * Math.sin(this.t * 7 + at.x);
    pole.visible = true;
    (pole.material as MeshBasicMaterial).opacity = 0.3 * flick;
    pole.position.set(at.x, 2.4, at.z);
    pole.rotation.y = YAW;
    const iconOk = icon !== null && !!this.padIcons?.ready(icon);
    sp.visible = this.labels.apply(sp, `pin|${icon}|${iconOk}|${color}|${light}|${locked}`, () => this.padPinArt(icon, color, light, locked), PAD_LABEL_H * PIN_SIZE);
    // the pin grew about its lower edge, so the pole keeps its length
    sp.position.set(at.x, h + 2.4 + sp.scale.y / 2 * (1 - 1.25 / 5), at.z);
    // the pole ends at the pin's lower edge, not its centre
    pole.scale.set(0.09 * ART_M, Math.max(0.1, sp.position.y - 2.4 - sp.scale.y / 2), 1);
    sp.material.opacity = 0.9 * flick;
    // payment fill: a separate arc sprite on the pin, stepped like the ground ring, so the pin art's own cache key never carries it
    fs.renderOrder = sp.renderOrder + 1;
    fs.visible = fb > 0 && this.labels.apply(fs, padPinFillKey(fb, color, locked), () => this.padPinFillArt(fb, color, locked), PAD_LABEL_H * PIN_SIZE);
    if (fs.visible) { fs.position.copy(sp.position); fs.scale.copy(sp.scale); fs.material.opacity = sp.material.opacity; }
  }

  /** The pin's payment arc: the inset ring's radius, clockwise from the top, the ground ring's fb/24 steps. */
  private padPinFillArt(fb: number, color: string, locked: boolean): LabelArt {
    return {
      w: 256, h: 256, premult: true,
      draw: (g, w, h) => {
        g.clearRect(0, 0, w, h);
        g.globalAlpha = locked ? 0.6 : 1;
        g.shadowColor = color; g.shadowBlur = 18;
        g.lineWidth = 12; g.lineCap = "butt"; g.strokeStyle = color;
        g.beginPath(); g.arc(w / 2, h / 2, 86, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (fb / PAD_FILL_STEPS)); g.stroke();
        g.shadowBlur = 0; g.globalAlpha = 1;
      },
    };
  }

  /** The pin: a dark smoked-glass coin with a clear thick rim, a glowing white inset ring and a solid glowing white icon. */
  private padPinArt(icon: string | null, _color: string, light: boolean, locked: boolean): LabelArt {
    void light;
    const k = locked ? 0.6 : 1;
    return {
      w: 256, h: 256, premult: true,
      draw: (g, w, h) => {
        g.clearRect(0, 0, w, h);
        const c = w / 2;
        g.globalAlpha = k;
        // no filled body: the icon sits straight on the scene, ring only
        // the clear glass rim: thin, with thickness (an outer and inner edge, one side catching the light)
        g.lineWidth = 4; g.strokeStyle = "rgba(255,255,255,0.4)"; g.beginPath(); g.arc(c, c, 104, 0, Math.PI * 2); g.stroke();
        g.lineWidth = 2; g.strokeStyle = "rgba(255,255,255,0.22)"; g.beginPath(); g.arc(c, c, 97, 0, Math.PI * 2); g.stroke();
        g.lineWidth = 5; g.strokeStyle = "rgba(255,255,255,0.75)"; g.beginPath(); g.arc(c, c, 101, Math.PI * 0.85, Math.PI * 1.6); g.stroke();
        // the inset ring: bright white, glowing, just inside the rim
        g.shadowColor = "rgba(255,255,255,0.95)"; g.shadowBlur = 22;
        g.lineWidth = 8; g.strokeStyle = "#ffffff"; g.beginPath(); g.arc(c, c, 86, 0, Math.PI * 2); g.stroke();
        g.shadowBlur = 0;
        // the icon: solid bright white with a soft glow
        const pic = icon ? this.padIcons?.get(icon, "#ffffff") : null;
        if (pic) {
          const s = 124, x = c - s / 2, y = c - s / 2;
          g.shadowColor = "rgba(255,255,255,0.9)"; g.shadowBlur = 18;
          g.drawImage(pic, x, y, s, s);
          g.shadowBlur = 0;
        }
        g.globalAlpha = 1;
      },
    };
  }

  /** True when the scene is dark enough that the pad marks go light (night, a dim story sky, a storm); else dark, like the guide arrows. */
  private padMarkLight(): boolean {
    const e = this.env;
    if (!e) return false;
    return e.night || (!!e.story && e.story.sun < 0.55) || e.storminess > 0.5;
  }

  /**
   * Stroke the current path as a flat pad mark: the guide-arrow shade (light in dim light, dark by day)
   * over a wide halo of the opposite shade, so it reads on any ground in any light (#10).
   */
  private markStroke(g: CanvasRenderingContext2D, light: boolean, width: number, color?: string): void {
    const t = this.tokens;
    g.lineWidth = width + 10; g.strokeStyle = light ? t.ink : t.guideLight; g.globalAlpha = 0.85; g.stroke();
    g.lineWidth = width; g.strokeStyle = color ?? (light ? t.guideLight : t.guideShadow); g.globalAlpha = 1; g.stroke();
  }

  /** The pad's icon file; null when none fits. */
  private padIconOf(info: PadInfo | undefined): string | null {
    if (!info) return null;
    return info.kind === "hire" ? hireIcon(info.what, info.worker?.res ?? "") : buildIcon(info.what, info.targetType);
  }

  /** Every pad takes the guide arrows' colour: near-black by day, light blue in dim light. */
  private padColor(info: PadInfo | undefined, light: boolean): string {
    const t = this.tokens;
    void info;
    return light ? t.guideLight : t.guideShadow;
  }

  /** Operate spots read as light shining on the ground: added to it, see-through, never opaque. */
  private glowFinish(m: MeshBasicMaterial): void {
    m.opacity = 1;
    m.blending = AdditiveBlending;
  }

  /** Same finish as the guide arrows' material: opacity 0.55 by day, 0.9 in dim light (added to the ground then). */
  private markFinish(m: MeshBasicMaterial, light: boolean): void {
    m.opacity = light ? 0.9 : 0.55;
    m.blending = light ? AdditiveBlending : NormalBlending;
  }

  /** Look C: the icon inside one ring that fills with the payment (buy, hire, upgrade and unlock pads). No plate, dashes, disc or name. */
  private padDecalArt(fill: number, locked: boolean, light: boolean, color: string, icon: string | null, hire = false): LabelArt {
    const t = this.tokens;
    const col = locked ? mix(color, light ? t.ink : t.guideLight, 0.45) : color;
    if (hire) {
      // a hire pad glows: the paid part of the ring bright white, the unpaid part faint, the icon at half that brightness
      return {
        w: 256, h: 256, premult: true,
        draw: (g, w, h) => {
          g.clearRect(0, 0, w, h);
          const k = locked ? 0.55 : 1;
          g.lineWidth = 14; g.strokeStyle = `rgba(255,255,255,${0.22 * k})`;
          g.beginPath(); g.arc(w / 2, h / 2, 104, 0, Math.PI * 2); g.stroke();
          if (fill > 0) {
            g.lineCap = "round"; g.shadowColor = "#ffffff"; g.shadowBlur = 26; g.lineWidth = 14; g.strokeStyle = `rgba(255,255,255,${k})`;
            g.beginPath(); g.arc(w / 2, h / 2, 104, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fill); g.stroke();
            g.shadowBlur = 0;
          }
          const pic = icon ? this.padIcons?.get(icon, "#ffffff") : null;
          if (pic) { g.shadowColor = "#ffffff"; g.shadowBlur = 16; g.globalAlpha = 0.5 * k; g.drawImage(pic, w / 2 - 78, h / 2 - 78, 156, 156); g.shadowBlur = 0; g.globalAlpha = 1; }
        },
      };
    }
    return {
      w: 256, h: 256, premult: true,
      draw: (g, w, h) => {
        g.clearRect(0, 0, w, h);
        g.lineJoin = "round";
        g.beginPath(); g.arc(w / 2, h / 2, 104, 0, Math.PI * 2);
        g.lineWidth = 16; g.strokeStyle = col; g.globalAlpha = 0.4; g.stroke(); g.globalAlpha = 1;
        if (fill > 0) {
          g.lineCap = "round";
          g.beginPath(); g.arc(w / 2, h / 2, 104, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fill);
          g.stroke();
        }
        const pic = icon ? this.padIcons?.get(icon, col) : null;
        if (pic) { g.globalAlpha = locked ? 0.7 : 1; g.drawImage(pic, w / 2 - 78, h / 2 - 78, 156, 156); g.globalAlpha = 1; }
      },
    };
  }

  /** Look D: the icon itself is the pad, drawn large and flat on the ground (the Clerk's pad, the warehouse pads). */
  private operatePadArt(icon: string, light: boolean): LabelArt {
    const t = this.tokens;
    void t;
    return {
      w: 256, h: 256, premult: true,
      draw: (g, w, h) => {
        g.clearRect(0, 0, w, h);
        const pic = this.padIcons?.get(icon, "#ffffff");
        if (pic) {
          // light through a stencil: only the soft shadow of the icon is drawn (the icon itself sits off the canvas), so no part is a crisp
          // or opaque fill: a feathered shape at low strength plus a faint wider glow. A touch stronger at night.
          const k = light ? 0.38 : 0.3;
          g.shadowOffsetX = w * 2;
          g.shadowColor = `rgba(255,255,255,${k})`; g.shadowBlur = 5; g.drawImage(pic, 8 - w * 2, 8, w - 16, h - 16);
          g.shadowColor = `rgba(255,255,255,${k * 0.5})`; g.shadowBlur = 22; g.drawImage(pic, 8 - w * 2, 8, w - 16, h - 16);
          g.shadowOffsetX = 0; g.shadowBlur = 0; g.shadowColor = "rgba(0,0,0,0)";
        }
      },
    };
  }

  /**
   * Pad label: the name on top, then one pill per cost resource (icon + what is left), up to
   * PAD_PER_ROW per row and a second row beyond that. A paid-up resource shows a dimmed 0.
   */
  private padLabelArt(label: string, owed: readonly { res: string; left: number }[], locked: boolean, lockTxt: string): LabelArt {
    const t = this.tokens, ui = this.tokens.paper;
    const big = 44, small = 38, gap = 10;
    // A locked pad keeps its own name as the title; the reason sits under it, smaller.
    const top = label, lockPx = 42, extra = lockTxt ? PAD_LOCK_H : 0;
    const named = top !== "";
    const topH = named ? 48 + extra : lockTxt ? 58 : 4;
    const wTop = Math.max(named ? this.labels.textWidth(top, small) : 0, lockTxt ? this.labels.textWidth(lockTxt, lockPx) : 0) + 30;
    const cell = owed.map((o) => this.labels.textWidth(`${o.left}`, big) + 64);
    const rowsOf = owed.length > PAD_PER_ROW ? [owed.slice(0, Math.ceil(owed.length / 2)), owed.slice(Math.ceil(owed.length / 2))] : [owed.slice()];
    let k = 0;
    const rowCells = rowsOf.map((r) => r.map(() => cell[k++]!));
    const rowW = rowCells.map((r) => r.reduce((a, b) => a + b, 0) + gap * (r.length - 1) + 24);
    const w = Math.max(wTop, ...rowW) + 20;
    const h = padArtH(named, rowsOf.length, !!lockTxt);
    return {
      w, h,
      draw: (g, W) => {
        g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round";
        if (named) {
          g.font = `800 ${small}px ${FONT}`;
          g.lineWidth = 8; g.strokeStyle = t.ink; g.strokeText(top, W / 2, 24);
          g.fillStyle = locked ? ui.muted : ui.panel; g.fillText(top, W / 2, 24);
        }
        if (lockTxt) {
          const ly = named ? 48 + PAD_LOCK_H / 2 : 29;
          g.font = `800 ${lockPx}px ${FONT}`;
          g.lineWidth = 7; g.strokeStyle = t.ink; g.strokeText(lockTxt, W / 2, ly);
          g.fillStyle = ui.panel; g.fillText(lockTxt, W / 2, ly);
        }
        rowsOf.forEach((row, ri) => {
          const y = topH + ri * 76;
          const x0 = (W - rowW[ri]!) / 2;
          roundRect(g, x0, y, rowW[ri]!, 68, 34);
          g.fillStyle = locked ? mix(t.structureDark, t.ink, 0.4) : t.ink; g.globalAlpha = 0.85; g.fill(); g.globalAlpha = 1;
          let x = x0 + 12;
          row.forEach((o, i) => {
            const cw = rowCells[ri]![i]!;
            g.globalAlpha = o.left === 0 && owed.length > 1 ? 0.45 : 1;
            drawResIcon(g, x + 24, y + 34, 20, resToken(t, o.res), t.ink, o.res);
            g.font = `800 ${big}px ${FONT}`;
            g.fillStyle = ui.panel; g.fillText(`${o.left}`, x + 48 + (cw - 48) / 2 - 4, y + 37);
            g.globalAlpha = 1;
            x += cw + gap;
          });
        });
      },
    };
  }

  private costArt(res: string, left: number): LabelArt {
    const t = this.tokens, ui = this.tokens.paper;
    const num = `${left}`;
    const w = this.labels.textWidth(num, 40) + 86;
    return {
      w, h: 70,
      draw: (g, W) => {
        roundRect(g, 3, 3, W - 6, 64, 32);
        g.fillStyle = t.ink; g.globalAlpha = 0.8; g.fill(); g.globalAlpha = 1;
        drawResIcon(g, 36, 35, 20, resToken(t, res), t.ink, res);
        g.font = `800 40px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillStyle = ui.panel; g.fillText(num, 36 + (W - 36) / 2, 38);
      },
    };
  }

  /** The glint on a pickup capture: warm halo, thin ring, bright four-point star (readable at phone size over dark ground). */
  private glintArt(): LabelArt {
    return {
      w: 128, h: 128,
      draw: (g) => {
        const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
        grad.addColorStop(0, "rgba(255,244,190,1)"); grad.addColorStop(0.3, "rgba(255,206,110,0.75)"); grad.addColorStop(0.7, "rgba(255,170,70,0.25)"); grad.addColorStop(1, "rgba(255,170,70,0)");
        g.fillStyle = grad; g.beginPath(); g.arc(64, 64, 62, 0, Math.PI * 2); g.fill();
        g.lineWidth = 6; g.strokeStyle = "rgba(255,230,160,1)"; g.beginPath(); g.arc(64, 64, 44, 0, Math.PI * 2); g.stroke();
        g.fillStyle = "rgba(255,250,225,0.98)"; g.beginPath();
        for (let i = 0; i < 8; i++) { const r = i % 2 === 0 ? 38 : 7, an = (i * Math.PI) / 4 - Math.PI / 2; g.lineTo(64 + Math.cos(an) * r, 64 + Math.sin(an) * r); }
        g.closePath(); g.fill();
      },
    };
  }

  private warnArt(txt: string, color: string): LabelArt {
    const t = this.tokens, ui = this.tokens.paper;
    return {
      w: 72, h: 72,
      draw: (g) => {
        g.beginPath(); g.arc(36, 36, 30, 0, Math.PI * 2);
        g.fillStyle = color; g.fill();
        g.lineWidth = 6; g.strokeStyle = t.ink; g.stroke();
        g.font = `800 44px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillStyle = ui.panel; g.fillText(txt, 36, 39);
      },
    };
  }

  // ---------------------------------------------------------------- DOM overlays

  private nextWave(w: State): { n: number; s: number } | null {
    const cp = this.cp;
    if (!cp || !w.waves) return null;
    const wave = cp.waves[w.waves.idx];
    if (!wave) return null;
    return { n: w.waves.idx + 1, s: Math.max(0, (wave.tick - w.tick) / TPS) };
  }

  private updateDom(w: State): void {
    const pl = this.interp.pos("player", w.player.pos, 1);
    const hero = this.toScreen(v3(pl.x, ART_M * 0.5, pl.y));
    if (this.hintEl) {
      // hints never cover the hero: flip to the top when the hero walks low on screen (the hint rests above the Help button, so "low" starts higher)
      const cls = `fo-hint${hero.y > this.cssH - 160 ? " top" : ""}${this.t < this.hintUntil ? " on" : ""}`;
      if (cls !== this.hintCls) { this.hintCls = cls; this.hintEl.className = cls; }
    }
    if (this.vignetteEl) {
      const k = w.core.fuel <= 0 || this.lifeK < 0.6 ? Math.min(1, (1 - this.lifeK) * 1.4) * (0.6 + 0.25 * Math.sin(this.t * 4)) : 0;
      this.vignetteEl.style.opacity = k.toFixed(2);
      if (k > 0 && !this.vignetteEl.style.background) this.vignetteEl.style.background = `radial-gradient(ellipse at center, transparent 45%, ${this.tokens.frost} 130%)`;
    }
    this.updatePointers(w);
    this.updateCoach(w, hero);
    if (!this.bannerEl) return;
    let text = "", kind = "";
    const hz = w.hazard;
    const name = this.skin.hazardName;
    const nw = this.nextWave(w);
    if (hz && hz.phase === "warning") { text = floaterText(this.skin, "hazard_warning", { name, s: Math.max(0, Math.ceil(((hz.until ?? w.tick) - w.tick) / TPS)) }); kind = "hazard"; }
    else if (hz && hz.phase === "active") { text = floaterText(this.skin, "hazard_active", { name, s: Math.max(0, Math.ceil(((hz.until ?? w.tick) - w.tick) / TPS)) }); kind = "hazard"; }
    else if (this.t < this.bannerUntil) { text = this.bannerText; kind = this.bannerKind; }
    else if (nw && nw.s <= 10 && !w.over) { text = floaterText(this.skin, "wave_soon", { n: nw.n, s: Math.ceil(nw.s) }); kind = "danger"; }
    if (text !== this.shownBanner) {
      this.shownBanner = text;
      this.bannerEl.textContent = text;
      this.bannerEl.style.display = text ? "block" : "none";
    }
    if (text && kind !== this.shownKind) {
      this.shownKind = kind;
      const pal = this.skin.palette;
      this.bannerEl.style.background = kind === "ok" ? pal.ok : kind === "hazard" ? mix(this.tokens.storm, this.tokens.accent, 0.3) : kind === "danger" ? pal.danger : pal.accent;
      this.bannerEl.style.color = kind === "ok" ? pal.ink : "#ffffff";
    }
  }

  private updateCoach(w: State, hero: V): void {
    const dom = this.coachDom;
    if (!dom) return;
    const c = this.coach && !w.over ? this.coach : null;
    if (!c) { dom.update(null, this.cssW, this.cssH, this.t, () => 0); return; }
    const ground = this.toScreen(v3(c.at.x, 0, c.at.y));
    const side = this.toScreen(v3(c.at.x + 18, 0, c.at.y));
    const above = this.toScreen(v3(c.at.x, ART_M * 1.5, c.at.y));
    dom.update({ text: c.text, age: this.t - c.since, ground, above, hero, ringScale: Math.max(0.4, Math.hypot(side.x - ground.x, side.y - ground.y) / 22) },
      this.cssW, this.cssH, this.t, (txt) => this.labels.textWidth(txt, 14));
  }

  /** Off-screen pointers, the same set as the 2D renderer: hostiles, pods, arrivals, core, credits, goal. */
  private updatePointers(w: State): void {
    if (!this.pointers) return;
    const t = this.tokens, pal = this.skin.palette;
    const targets: PointerTarget[] = [];
    const at = (p: V, h = 10): V => this.toScreen(this.wv(p, h));
    // one big threat pointer per direction (eight sectors around the screen centre), with a count,
    // aimed at the nearest off-screen attacker that way
    const cx = this.cssW / 2, cy = this.cssH / 2;
    const toSector = (map: Map<number, { p: V; d2: number; n: number }>, sp: V): void => {
      if (sp.x > 0 && sp.x < this.cssW && sp.y > 0 && sp.y < this.cssH) return;
      const k = ((Math.round(Math.atan2(sp.y - cy, sp.x - cx) / (Math.PI / 4)) % 8) + 8) % 8;
      const d2 = (sp.x - cx) ** 2 + (sp.y - cy) ** 2;
      const sec = map.get(k);
      if (!sec) map.set(k, { p: sp, d2, n: 1 });
      else { sec.n++; if (d2 < sec.d2) { sec.p = sp; sec.d2 = d2; } }
    };
    const sectors = new Map<number, { p: V; d2: number; n: number }>();
    for (const h of w.hostiles) {
      const q = this.interp.pos(`h:${h.id}`, h.pos, 1);
      toSector(sectors, this.toScreen(v3(q.x, 10, q.y)));
    }
    for (const sec of sectors.values()) targets.push({ p: sec.p, color: t.danger, icon: "hostile", big: true, n: sec.n });
    // a wave about to land: point at each side it comes from
    const nw = this.nextWave(w);
    const wave = this.cp?.waves[w.waves?.idx ?? -1];
    // random sides: only the drawn side (known from the warning) is pointed at, never the manifest's pool
    const drawn = this.cp?.defense.sideRandom ? w.waves.nextSide?.side : undefined;
    if (nw && wave && nw.s <= 6 && sectors.size === 0 && (drawn || !this.cp?.defense.sideRandom)) {
      const pl = { x: w.player.pos.x / FP, y: w.player.pos.y / FP };
      const counts = new Map<string, number>();
      wave.types.forEach((_, i) => { const sd = drawn ?? wave.sides[i % wave.sides.length]!; counts.set(sd, (counts.get(sd) ?? 0) + 1); });
      for (const [sd, n] of counts) {
        const e = spawnPointOf(this.cp!, sd, pl);
        targets.push({ p: this.toScreen(v3(e.x, 10, e.y)), color: t.danger, icon: "hostile", big: true, n });
      }
    }
    // whatever is at risk off screen (backlog R5 #16), ahead of the routine pointers so the pool never drops one;
    // one per direction with a count, like the attackers, so nearby dangers don't stack
    const risks = new Map<number, { p: V; d2: number; n: number }>();
    for (const m of this.alertMarks) {
      const top = this.alertMarkTop(m, w, 1);
      if (top) toSector(risks, this.toScreen(top));
    }
    for (const sec of risks.values()) targets.push({ p: sec.p, color: t.danger, icon: "alert", n: sec.n });
    let pods = 0;
    for (const c of w.captures) if (c.state === "idle" && pods < 3) { targets.push({ p: at(c.pos), color: t.interactive, icon: "pod" }); pods++; }
    if (w.residents.some((r) => r.status === "arriving") && this.cp?.gate) targets.push({ p: at(this.cp.gate.pos), color: t.ok, icon: "person" });
    // a dark core is found by the light in the world, not a pointer
    if (w.core.fuel <= 3 && !w.core.dormant && !this.alertMarks.some((m) => m.kind === "core")) targets.push({ p: at(w.core.pos, 20), color: t.accent, icon: "core" });
    if ((w.sales?.pileN ?? 0) >= 10) targets.push({ p: at(w.sales!.pile), color: pal.res["res.currency"] ?? t.accent, icon: "coin" });
    for (const p of w.pads) {
      if (!this.pads.get(p.id)?.goal || p.done || !p.visible) continue;
      targets.push({ p: at(p.pos), color: t.accent, icon: "goal" });
    }
    this.pointers.update(targets, this.cssW, this.cssH, this.t);
  }

  /** World point to mount CSS px. */
  toScreen(p: Vector3): V {
    tmpV.copy(p).project(this.camera);
    const behind = tmpV.z > 1;
    return { x: (tmpV.x * 0.5 + 0.5) * this.cssW * (behind ? -1 : 1), y: (-tmpV.y * 0.5 + 0.5) * this.cssH };
  }

  /** Mount CSS px to a world point a fraction of the way from the camera (HUD fly targets). */
  private fromScreen(x: number, y: number, depth = 0.3): Vector3 {
    const ndc = v3((x / this.cssW) * 2 - 1, -(y / this.cssH) * 2 + 1, 0.5).unproject(this.camera);
    return ndc.sub(this.camera.position).normalize().multiplyScalar(this.camera.position.distanceTo(this.look) * depth).add(this.camera.position);
  }

  private showHint(text: string): void {
    if (!this.hintEl) return;
    if (this.hintEl.textContent !== text) this.hintEl.textContent = text;
    this.hintUntil = this.t + 1.8;
  }

  private banner(text: string, kind: string, sec = 2.5): void {
    this.bannerText = text;
    this.bannerKind = kind;
    this.bannerUntil = this.t + sec;
  }

  // ---------------------------------------------------------------- events

  private posOf(e: Record<string, unknown>): Vector3 {
    const at = e["at"] as V | undefined;
    if (at && typeof at.x === "number") return this.wv(at);
    const w = this.world;
    if (!w) return v3();
    const find = <T extends { id: unknown; pos: V }>(list: readonly T[] | undefined, id: unknown): Vector3 | null => {
      const hit = id === undefined ? undefined : list?.find((x) => x.id === id);
      return hit ? this.wv(hit.pos) : null;
    };
    const hit = find(w.pads, e["pad"]) ?? find(w.captures, e["capture"]) ?? find(w.residents, e["resident"]) ?? find(w.converters, e["conv"]);
    if (hit) return hit;
    if (e["line"] !== undefined && e["section"] !== undefined) {
      const s = w.barriers.find((b) => b.id === e["line"])?.sections[Number(e["section"])];
      if (s) return v3((s.a.x + s.b.x) / 2 / FP, 0, (s.a.y + s.b.y) / 2 / FP);
    }
    if (e["zone"] !== undefined) {
      const z = w.zones.find((x) => x.id === e["zone"]);
      if (z) return v3((z.rect.x + z.rect.w / 2) / FP, 0, (z.rect.y + z.rect.h / 2) / FP);
    }
    if (String(e["t"]).startsWith("core_")) return this.wv(w.core.pos);
    return this.wv(w.player.pos);
  }

  private playerBack(): Vector3 {
    const w = this.world;
    if (!w) return v3();
    const p = this.interp.pos("player", w.player.pos, 1);
    const yaw = this.yaw.get("player") ?? 0;
    const top = w.player.stack.reduce((h, r) => h + (this.items?.height(r) ?? 8), ART_M * 0.75);
    return v3(p.x - Math.sin(yaw) * 8, top, p.y - Math.cos(yaw) * 8);
  }

  /** A hit by the hero or a resident: the shooter (nearest guard or hunter) aims at it for a moment. */
  private shooterAt(by: unknown, at: Vector3): void {
    const aim = { act: "shoot", until: this.t + 0.8, at: { x: at.x, y: at.z } };
    if (by === "player") { this.acts.set("player", aim); return; }
    if (by !== "resident" || !this.world) return;
    let best: number | null = null, bd = Infinity;
    for (const r of this.world.residents) {
      if (r.role !== "role.defender" && r.role !== "role.hunter") continue;
      const d = (r.pos.x / FP - at.x) ** 2 + (r.pos.y / FP - at.z) ** 2;
      if (d < bd) { bd = d; best = r.id; }
    }
    if (best !== null) this.acts.set(`r:${best}`, aim);
  }

  private actOf(key: string): { act: string; at?: V } | undefined {
    const a = this.acts.get(key);
    return a && a.until > this.t ? a : undefined;
  }

  /** Faces a standing character toward what it works on or shoots at. */
  /**
   * While a story line is up its two speakers turn in place toward each other (Doug 2026-11-25), smoothly; a walker keeps
   * facing its way. `yaw` is the facing this frame without the conversation; the result is kept as the character's facing.
   */
  private talkYaw(key: string, pos: V, yaw: number, moving: boolean): number {
    const to = this.storyP?.faceFor(key);
    if (!to || moving) return yaw;
    const y = turnToward(yaw, yawTo(pos, { x: to.x, y: to.z }), this.fdt);
    this.yaw.set(key, y);
    return y;
  }

  private faceAct(key: string, pos: V, yaw: number, moving: boolean): number {
    const a = this.actOf(key);
    if (moving || !a?.at) return yaw;
    const y = Math.atan2(a.at.x - pos.x, a.at.y - pos.y);
    this.yaw.set(key, y);
    return y;
  }

  private workerBack(e: Record<string, unknown>): Vector3 | null {
    const by = e["by"];
    if (typeof by !== "number" || !this.world) return null;
    const r = this.world.residents.find((x) => x.id === by);
    if (!r) return null;
    const p = this.interp.pos(`r:${r.id}`, r.pos, 1);
    return v3(p.x, ART_M * 0.8, p.y);
  }

  private cheerNear(at: Vector3, r: number): void {
    const w = this.world;
    if (!w) return;
    const until = this.t + 1.1;
    for (const res of w.residents) if (Math.hypot(res.pos.x / FP - at.x, res.pos.y / FP - at.z) < r) this.cheerUntil.set(`r:${res.id}`, until);
    if (Math.hypot(w.player.pos.x / FP - at.x, w.player.pos.y / FP - at.z) < r) this.cheerUntil.set("player", until);
  }

  /**
   * A bolt for a `hit` event (the sim emits no shot event for these): the shooter is the nearest unit of
   * the `by` kind to the target. Friendly bolts are blue, hostile ones red; a hostile standing on its
   * target is a melee hit and draws none. Drone shots have no event yet (note for Release 2).
   */
  private hitBolt(by: unknown, at: Vector3): void {
    const w = this.world, fx = this.fx;
    if (!w || !fx) return;
    let from: Vector3 | null = null, bd = Infinity;
    const scan = (list: readonly { pos: V }[]): void => {
      for (const u of list) {
        const d = Math.hypot(u.pos.x / FP - at.x, u.pos.y / FP - at.z);
        if (d < bd) { bd = d; from = v3(u.pos.x / FP, 0, u.pos.y / FP); }
      }
    };
    if (by === "hostile") {
      scan(w.hostiles);
      if (!from || bd < ART_M * 1.2 || bd > ART_M * 14) return;
    } else {
      if (by === "resident") scan(w.residents.filter((r) => r.role === "role.defender" || r.role === "role.hunter"));
      else if (by === "structure") scan(w.structures.filter((s) => s.type === "struct.ranged_defense"));
      else if (by === "troop") scan(w.troops ?? []);
      else return;
      if (!from || bd < ART_M * 0.6) return;
    }
    const a = from as Vector3;
    fx.bolt(up3(a, this.chestAt(a.x, a.z, 14)), up3(at, this.chestAt(at.x, at.z, 10)), by === "hostile");
  }

  /**
   * How high a bolt leaves or meets whoever stands at world x/z (Doug, 2026-11-08: shots strike the chest, not the
   * feet): the chest bone as drawn for a rigged character, else most of the way up its look; `fb` if nobody is there
   * (a turret, a gate).
   */
  private chestAt(x: number, z: number, fb: number): number {
    const w = this.world;
    if (!w) return fb;
    let best = ART_M * 1.2, key = "", id = "";
    const take = (q: V, k: string, i: string): void => {
      const d = Math.hypot(q.x / FP - x, q.y / FP - z);
      if (d < best) { best = d; key = k; id = i; }
    };
    take(w.player.pos, "player", "unit.player");
    for (const r of w.residents) take(r.pos, `r:${r.id}`, r.role === "idle" ? "role.idle" : r.role);
    for (const h of w.hostiles) take(h.pos, `h:${h.id}`, h.type);
    if (!key) return fb;
    let chest: Object3D | undefined;
    this.rigged?.rootOf(key)?.traverse((o) => { if (!chest && /Spine2$/.test(o.name)) chest = o; });
    if (chest) return (chest as Object3D).getWorldPosition(new Vector3()).y;
    const l = lookFor(id, this.tokens, this.skin.models);
    return ART_M * l.scale * this.devCharScale * (l.kind === "humanoid" ? 0.7 : 0.45);
  }

  private flashNearestTurret(at: Vector3): void {
    let best: string | null = null, bd = Infinity;
    for (const s of this.world?.structures ?? []) {
      if (s.type !== "struct.ranged_defense") continue;
      const d = (s.pos.x / FP - at.x) ** 2 + (s.pos.y / FP - at.z) ** 2;
      if (d < bd) { bd = d; best = s.id; }
    }
    if (best !== null) this.fx?.flash(`s:${best}`, 0.12);
  }

  onEvent(ev: SimEvent): void {
    if (BUSY_EVENTS.has(ev.t)) this.evSeen = true;
    const fx = this.fx;
    if (!fx || !this.gl) return;
    const e = ev as unknown as Record<string, unknown> & { t: string };
    const skin = this.skin, t = this.tokens;
    const gold = resToken(t, "res.currency");
    const at = this.posOf(e);
    const ft = (key: string, vars?: Record<string, string | number>): string => floaterText(skin, key, vars);
    const white = this.tokens.paper.panel;
    const up = (p: Vector3, h: number): Vector3 => p.clone().setY(p.y + h);
    switch (e.t) {
      case "gathered":
      case "picked": {
        if (e.t === "gathered") {
          const node = this.world?.nodes[Number(e["node"])];
          const act = GATHER_ACT[node?.type ?? ""] ?? "mine";
          this.acts.set(typeof e["by"] === "number" ? `r:${e["by"]}` : "player", { act, until: this.t + 0.9, ...(node ? { at: { x: node.pos.x / FP, y: node.pos.y / FP } } : {}) });
        }
        const wb = this.workerBack(e);
        const res = String(e["res"]);
        const from = up(at, ART_M * 0.6);
        // the commander's scrap is a balance on the HUD (not a load on the back): each piece arcs up to its chip
        if (!wb && res === "res.salvage" && e["by"] === undefined) fx.coins(from, () => { const h = this.hudAnchor(res); return this.fromScreen(h.x, h.y); }, 1, res, true);
        else if (wb) fx.arc(res, from, wb, 0.4);
        else fx.arc(res, from, () => this.playerBack(), 0.34, true);
        if (e.t === "gathered") fx.dustRing(at, t.groundAlt, 6, 40, 4);
        break;
      }
      case "deposited": {
        const from = this.workerBack(e) ?? this.playerBack();
        const target = this.depositTarget(String(e["to"]), at);
        fx.arc(String(e["res"]), from, target, 0.28);
        if (e["to"] === "sink.core") this.coreFed = String(e["res"]);
        break;
      }
      case "pad_paid":
      case "barrier_progress": {
        const res = e.t === "barrier_progress" ? this.world?.barriers.find((b) => b.id === e["line"])?.res ?? "res.currency" : String(e["res"] ?? "res.currency");
        fx.arc(res, this.playerBack(), up(at, 4), 0.22);
        // paying to clear a blocked zone: the hero digs with the shovel (backlog R6 G2)
        if (e.t === "pad_paid" && this.pads.get(String(e["pad"]))?.what === "zone.clear") this.acts.set("player", { act: "dig", until: this.t + 0.6, at: { x: at.x, y: at.z } });
        break;
      }
      case "drop":
        // #169: each piece tumbles off the pack to where it lands (the sim emits them one by one as the commander falls)
        fx.arc(String(e["res"] ?? "res.currency"), up(this.playerBack(), 10), up(at, 4), 0.45);
        fx.burst(up(at, 6), [white, resToken(t, String(e["res"]))], 6, 60, 160, 3, 0.4);
        break;
      case "sold": {
        const pay = Number(e["pay"] ?? 0);
        this.cheerUntil.set(`c:${String(e["customer"])}`, this.t + 1.9);
        fx.floater(ft("sold"), white, up(at, ART_M * this.devCharScale * 1.6), 40);
        fx.floater(`+${pay}`, gold, up(at, ART_M * 1.1), 48);
        fx.burst(up(at, ART_M), [gold, mix(gold, t.structure, 0.5)], e["premium"] ? 14 : 7, 70, 200, 4);
        const pile = this.world?.sales ? this.wv(this.world.sales.pile) : at;
        fx.coins(up(at, ART_M), () => pile, Math.min(5, Math.max(1, pay)), "res.currency");
        break;
      }
      case "customer_left":
        if (e["angry"]) fx.floater(ft("too_slow"), t.danger, up(at, ART_M * 1.5), 40);
        break;
      case "collected": {
        const n = Number(e["n"] ?? 1);
        fx.floater(ft("collected", { n }), gold, up(this.playerBack(), 20), 46);
        fx.coins(up(at, 6), () => { const h = this.hudAnchor(); return this.fromScreen(h.x, h.y); }, Math.min(12, Math.max(3, n)), "res.currency", true);
        break;
      }
      case "core_fuel_out":
        fx.floater(ft("fuel_out"), t.danger, up(at, ART_M * 2.2), 44);
        fx.shake = Math.max(fx.shake, 4);
        break;
      case "core_fuel_restored":
        fx.dustRing(at, t.accent, 18, 90, 6);
        break;
      case "hint":
        this.showHint(e["key"] === "need_resource" ? this.needText() ?? hintText(skin, "need_resource") : hintText(skin, String(e["key"])));
        break;
      case "level_end":
        if (e["won"]) {
          const p = this.playerBack();
          fx.fireworks(up(p, 10), [gold, white, t.accent, t.interactive, t.ok], 7);
          fx.floater(ft("win"), white, up(p, 40), 56, TEXT.big);
          this.cheerNear(p, 9999);
        }
        break;
      case "built":
      case "hired":
      case "unlocked": {
        const padId = typeof e["pad"] === "string" ? (e["pad"] as string) : "";
        fx.pop(`pad:${padId}`);
        fx.dustRing(at, mix(t.structure, t.groundAlt, 0.3), 22, 110, 8);
        fx.burst(up(at, 20), [t.accent, gold, white], 18, 140, 260, 5);
        const label = this.pads.get(padId)?.label ?? nameOf(skin, String(e["build"] ?? e["role"] ?? ""));
        const key = e.t === "hired" ? "hired" : e.t === "unlocked" ? "unlocked" : "built";
        fx.floater(ft(key, { name: label }), white, up(at, ART_M * 2.3), 42);
        this.cheerNear(at, 140);
        break;
      }
      case "captured":
        fx.floater(ft("captured"), t.interactive, up(this.playerBack(), 22), 44);
        break;
      case "released":
        fx.floater(ft("released"), t.accent, up(at, ART_M * 1.6), 42);
        fx.burst(up(at, 12), [t.glass, white], 14, 80, 160, 4);
        this.cheerUntil.set(`r:${String(e["resident"])}`, this.t + 1.4);
        break;
      case "recruit_arrived":
        fx.floater(ft("recruit_arrived"), t.ok, up(at, ART_M * 1.5), 40);
        break;
      case "moved_in":
        fx.floater(ft("moved_in"), t.ok, up(at, ART_M * 1.5), 40);
        break;
      case "injured":
        fx.floater(ft("injured"), t.danger, up(at, ART_M * 1.5), 40);
        break;
      case "animal_charge":
        // Warning cue: a red ring on the ground and a shout over the animal as it picks a target.
        fx.floater(ft("animal_charge"), t.danger, up(at, ART_M * 2.1), 36);
        fx.dustRing(at, t.danger, 14, 90, 8);
        break;
      case "healed":
        fx.floater(ft("healed"), t.ok, up(at, ART_M * 1.5), 40);
        break;
      case "hit": {
        const target = String(e["target"]);
        if (target === "hostile" && e["clink"] === true) fx.clink(up(at, 10));
        else if (target === "hostile") fx.flash(`h:${String(e["id"])}`);
        else if (target === "prey") fx.flash(`p:${String(e["id"])}`);
        else if (target === "base") { fx.shake = Math.max(fx.shake, 5); fx.flash("player", 0.12); }
        else if (target === "player" && e["by"] === "animal") {
          fx.shake = Math.max(fx.shake, 4); fx.flash("player", 0.2);
          fx.floater(ft("animal_hit"), t.danger, up(at, ART_M * 1.8), 38);
        }
        if (e["by"] === "structure") this.flashNearestTurret(at);
        if (target !== "barrier" && e["by"] !== "player" && e["by"] !== "animal") this.hitBolt(e["by"], at);
        if (target === "hostile" || target === "prey") this.shooterAt(e["by"], at);
        if (!(target === "hostile" && e["clink"] === true)) fx.burst(up(at, 10), [white, mix(t.accent, t.structure, 0.5)], 6, 90, 120, 3, 0.25);
        break;
      }
      case "shot": {
        const aim = e["to"] as V;
        // no `by` = the commander; other shooters (#30, #31) get a bolt only, hostile ones in the danger colour
        const by = e["by"] as string | undefined;
        if (!by) this.acts.set("player", { act: "shoot", until: this.t + 0.8, at: { x: aim.x / FP, y: aim.y / FP } });
        const f0 = this.wv(e["from"] as V), t0 = this.wv(e["to"] as V);
        const from = up(f0, this.chestAt(f0.x, f0.z, 14)), to = up(t0, this.chestAt(t0.x, t0.z, 10));
        fx.tracer(from, to, by === "hostile" ? mix(t.danger, white, 0.35) : mix(t.accent, white, 0.5));
        break;
      }
      case "guard_died":
        this.corpses.died(Number(e["resident"]), this.t);
        break;
      case "died":
        fx.dustRing(at, mix(t.groundAlt, t.structure, 0.3), 12, 70, 6);
        fx.burst(up(at, 8), [t.danger, white], 8, 100, 200, 4, 0.5);
        break;
      case "wave_started": {
        const n = Number(e["idx"] ?? 0) + 1;
        this.banner(ft("wave_started", { n }), "danger");
        fx.shake = Math.max(fx.shake, 6);
        break;
      }
      case "wave_warning": {
        this.banner(ft("wave_warning", { s: Math.ceil(Number(e["inTicks"] ?? 0) / TPS) }), "danger", Number(e["inTicks"] ?? 0) / TPS);
        break;
      }
      case "wave_cleared":
        this.banner(ft("wave_cleared"), "ok", 2);
        this.cheerNear(this.playerBack(), 9999);
        break;
      case "barrier_built": {
        fx.pop(`bar:${String(e["line"])}:${String(e["section"])}`);
        fx.dustRing(at, mix(t.structure, t.groundAlt, 0.3), 12, 80, 6);
        break;
      }
      case "barrier_broken":
        fx.shake = Math.max(fx.shake, 7);
        fx.burst(up(at, 12), [t.structure, t.structureDark], 18, 140, 260, 6);
        fx.floater(ft("barrier_broken"), t.danger, up(at, ART_M * 1.4), 42);
        break;
      case "hazard_warning":
      case "hazard_start":
        fx.shake = Math.max(fx.shake, 3);
        break;
      case "core_upgraded": {
        const c = this.world ? this.wv(this.world.core.pos) : at;
        fx.dustRing(c, t.accent, 30, 160, 8);
        fx.burst(up(c, ART_M * 1.2), [t.accent, mix(t.accent, t.structure, 0.6)], 26, 160, 260, 5);
        fx.floater(ft("core_upgraded", { n: Number(e["level"] ?? this.world?.core.level ?? 2) }), white, up(c, ART_M * 2.6), 46);
        break;
      }
      case "zone_dug": {
        // one square sinks: a burst of dust where it was
        const sq = e["at"] as { x: number; y: number };
        fx.dustRing(this.wv(sq), mix(t.groundAlt, t.structure, 0.3), 22, 120, 8);
        break;
      }
      case "zone_cleared":
        fx.pop(`zone:${String(e["zone"])}`);
        // a gate rockfall's band fades out with it
        for (const id of (e["also"] as string[] | undefined) ?? []) fx.pop(`zone:${id}`);
        fx.dustRing(at, mix(t.groundAlt, t.structure, 0.3), 28, 140, 9);
        fx.floater(ft("zone_cleared"), white, up(at, ART_M * 1.2), 44);
        break;
      case "converted": {
        // the input unit drops from the hopper into the machine, the machine thumps, the product
        // arcs out onto the tray (the tray count already includes it, so it lands on its own stack)
        const cv = this.world?.converters.find((c) => c.id === e["conv"]);
        const p = cv && this.placed.get(`cv:${cv.id}:${cv.level}`);
        if (cv && p) {
          const dep = this.anchorWorld(p, "deposit", new Vector3()).clone(), pick = this.anchorWorld(p, "pickup", new Vector3()).clone();
          const core = p.model.root.position.clone().setY(ART_M * 1.1);
          const inRes = (p.data["front"] as string | undefined) ?? (this.content.converters[cv.type] as { inputs?: string[] } | undefined)?.inputs?.[0];
          if (inRes) fx.arc(inRes, dep, core, 0.25);
          fx.pop(`cvw:${cv.id}`);
          fx.arc(String(e["res"]), core, pick, 0.35);
        }
        fx.burst(up(at, ART_M * 1.2), [t.accent, white], 5, 50, 120, 3, 0.5);
        break;
      }
      case "froze": {
        // a colonist is lost to the cold: frost burst and a shudder
        fx.burst(up(at, ART_M * 0.9), [t.frost, white, t.glass], 26, 120, 220, 4, 0.8);
        fx.dustRing(at, t.frost, 20, 90, 6);
        fx.floater(ft("froze"), t.frost, up(at, ART_M * 1.9), 44);
        fx.shake = Math.max(fx.shake, 4);
        this.banner(ft("froze"), "hazard", 2.2);
        break;
      }
      case "pod_lost":
        fx.burst(up(at, ART_M * 0.8), [t.frost, white], 18, 110, 200, 4, 0.7);
        fx.floater(ft("pod_lost"), t.danger, up(at, ART_M * 1.8), 44);
        break;
      case "tow_dropped": {
        // the line snaps: sparks at the pod and a short message at the hero
        fx.burst(up(at, ART_M * 0.6), [t.accent, white, mix(t.accent, t.ink, 0.4)], 14, 150, 160, 3, 0.4);
        fx.dustRing(at, mix(t.groundAlt, t.structure, 0.3), 10, 70, 5);
        fx.floater(ft("tow_dropped"), t.danger, up(this.playerBack(), 26), 44);
        fx.shake = Math.max(fx.shake, 3);
        break;
      }
      case "crate_delivered": {
        const bundle = (e["bundle"] ?? {}) as Record<string, number>;
        const keys = Object.keys(bundle);
        fx.burst(up(at, ART_M), [gold, t.accent, white, ...keys.map((k) => resToken(t, k))], 24, 140, 260, 5);
        fx.dustRing(at, t.accent, 18, 110, 7);
        fx.floater(ft(e["item"] ? "item_delivered" : "crate_delivered"), white, up(at, ART_M * 2), 44);
        for (const k of keys.slice(0, 3)) fx.arc(k, up(at, ART_M), () => this.playerBack(), 0.5, true);
        break;
      }
      case "converter_upgraded": {
        const cv = this.world?.converters.find((c) => c.id === e["conv"]);
        const p = cv ? this.wv(cv.pos) : at;
        if (cv) fx.pop(`cv:${cv.id}`);
        fx.dustRing(p, t.accent, 22, 120, 7);
        fx.burst(up(p, ART_M * 1.1), [t.accent, white, gold], 20, 120, 240, 4, 0.7);
        fx.floater(ft("converter_upgraded"), white, up(p, ART_M * 2.2), 44);
        break;
      }
      case "boss_spawned":
        // a banner, plus the off-screen pointer in updatePointers keeps it findable
        this.banner(ft("boss_spawned"), "danger", 3.4);
        fx.shake = Math.max(fx.shake, 8);
        fx.burst(up(at, ART_M), [t.danger, white], 16, 120, 220, 5, 0.6);
        break;
      default:
        break;
    }
  }

  private depositTarget(to: string, at: Vector3): Vector3 {
    const w = this.world;
    if (to === "sink.core" && w) {
      const p = this.placed.get(`core:${w.core.level}`);
      if (p) return this.anchorWorld(p, "deposit");
    }
    if (to === "sink.sales_point") {
      const p = this.placed.get("sales");
      if (p) return this.anchorWorld(p, "deposit");
    }
    if (to.startsWith("conv.") && w) {
      let best: Placed | null = null, bd = Infinity;
      for (const cv of w.converters) {
        if (cv.type !== to) continue;
        const d = (cv.pos.x / FP - at.x) ** 2 + (cv.pos.y / FP - at.z) ** 2;
        const p = this.placed.get(`cv:${cv.id}:${cv.level}`);
        if (p && d < bd) { bd = d; best = p; }
      }
      if (best) return this.anchorWorld(best, "deposit");
    }
    return at.clone().setY(ART_M * 0.6);
  }

  // ---------------------------------------------------------------- discovery, inspect, tags

  /**
   * Canonical id of what is under a mount CSS px point: characters by screen distance first
   * (they stand in front of buildings), then the first placed model a ray from the camera hits,
   * then the nearest small model on screen. Null when nothing is there.
   */
  pick(x: number, y: number): string | null {
    const w = this.world;
    if (!w || !this.gl) return null;
    const hit = { id: null as string | null, key: null as string | null, d: PICK_PX * PICK_PX };
    const test = (id: string, px: number, pz: number, h: number, key: string | null = null): void => {
      const sp = this.toScreen(v3(px, h, pz));
      const d = (sp.x - x) ** 2 + (sp.y - y) ** 2;
      if (d < hit.d) { hit.d = d; hit.id = id; hit.key = key; }
    };
    this.lastPick = null;
    const mid = ART_M * 0.5;
    const pl = this.interp.pos("player", w.player.pos, 1);
    test("unit.player", pl.x, pl.y, mid);
    for (const r of w.residents) {
      if (r.status === "towed" || r.status === "releasing") continue;
      const p = this.interp.pos(`r:${r.id}`, r.pos, 1);
      test(r.role === "idle" ? "role.idle" : r.role, p.x, p.y, mid, `r:${r.id}`);
    }
    for (const h of w.hostiles) { const p = this.interp.pos(`h:${h.id}`, h.pos, 1); test(h.type, p.x, p.y, mid); }
    for (const p of w.prey) if (p.alive) { const q = this.interp.pos(`p:${p.id}`, p.pos, 1); test("unit.prey", q.x, q.y, mid * 0.6); }
    w.sales?.queue.forEach((c, i) => { const q = this.interp.pos(`q:${i}`, c.pos, 1); test(c.kind, q.x, q.y, mid); });
    if (hit.id) { this.lastPick = hit.key; return hit.id; }
    const roots = new Map<Object3D, string>();
    const keys = new Map<Object3D, string>();
    for (const p of this.placed.values()) {
      const id = p.data["id"];
      if (typeof id === "string" && this.skin.names[id] && p.model.root.visible) { roots.set(p.model.root, id); keys.set(p.model.root, p.key); }
    }
    this.raycaster.setFromCamera(new Vector2((x / this.cssW) * 2 - 1, -(y / this.cssH) * 2 + 1), this.camera);
    for (const h of this.raycaster.intersectObjects([...roots.keys()], true)) {
      for (let o: Object3D | null = h.object; o; o = o.parent) { const id = roots.get(o); if (id) { this.lastPick = keys.get(o) ?? null; return id; } }
    }
    hit.d = (PICK_PX * 1.4) ** 2;
    for (const [root, id] of roots) test(id, root.position.x, root.position.z, 4, keys.get(root) ?? null);
    this.lastPick = hit.key;
    return hit.id;
  }

  /**
   * pick() plus the display text for an inspect card: hire pads and hired colonists are named
   * for what they work ("Ore collector", "Galley operator"); everything else by its type.
   */
  inspect(x: number, y: number): { id: string; name: string; purpose: string } | null {
    const id = this.pick(x, y);
    if (!id) return null;
    const key = this.lastPick ?? "";
    const plain = { id, name: nameOf(this.skin, id), purpose: purposeOf(this.skin, id) };
    if (key.startsWith("pad:")) {
      const info = this.pads.get(key.slice(4));
      if (info?.kind === "hire" && info.worker) return { id, name: info.label, purpose: workerPurpose(this.skin, info.what, info.worker.vars) };
      if (info) return { id, name: info.label, purpose: plain.purpose };
    }
    if (key.startsWith("r:")) {
      const r = this.world?.residents.find((x) => `r:${x.id}` === key);
      if (r && r.role !== "idle") {
        const w = this.workerOf(r.assign.from, r.assign.to);
        return { id, name: workerName(this.skin, r.role, w.vars), purpose: workerPurpose(this.skin, r.role, w.vars) };
      }
    }
    return plain;
  }

  /** "Bring 3 Ore, 2 Alloy": what the pad under the hero still lacks that the hero isn't carrying. */
  private needText(): string | null {
    const w = this.world;
    const padId = w?.player.padId;
    if (!w || !padId) return null;
    const pad = w.pads.find((p) => p.id === padId), info = this.pads.get(padId);
    if (!pad || !info) return null;
    const owed = Object.entries(this.liveCost(w, padId) ?? info.cost)
      .map(([res, n]) => [res, n - (pad.paid[res] ?? 0)] as const)
      .filter(([res, left]) => left > 0 && this.cp?.resources[res]?.cap !== null);
    const missing = owed.filter(([res]) => !w.player.stack.includes(res));
    const list = (missing.length ? missing : owed).map(([res, left]) => `${left} ${nameOf(this.skin, res)}`).join(", ");
    return list ? uiText(this.skin, "needResource", { list }) : null;
  }

  private nextTag(): Sprite {
    let sp = this.tagSprites[this.tagUsed];
    if (!sp) { sp = new Sprite(); sp.renderOrder = 14; this.dynamic.add(sp); this.tagSprites.push(sp); }
    this.tagUsed++;
    return sp;
  }

  /** World point above an alert mark's model or head; null while it is not in the scene. */
  private alertMarkTop(m: AlertMark, s: State, a: number): Vector3 | null {
    const top = (key: string): Vector3 | null => {
      const p = this.placed.get(key);
      if (!p) return null;
      const r = p.model.root;
      return v3(r.position.x, r.position.y + ((p.data["h"] as number) / ART_M) * r.scale.y, r.position.z);
    };
    const head = (key: string, pos: V): Vector3 => { const q = this.interp.pos(key, pos, a); return v3(q.x, ART_M * this.devCharScale, q.y); };
    if (m.kind === "core") return top(`core:${s.core.level}`);
    if (m.kind === "gate") return top(`gate:${m.barrier}:${m.section}`);
    if (m.kind === "converter") { const cv = s.converters.find((c) => c.id === m.id); return cv ? top(`cv:${cv.id}:${cv.level}`) : null; }
    if (m.kind === "resident") { const r = s.residents.find((x) => x.id === m.id); return r ? head(`r:${r.id}`, r.pos) : null; }
    const i = s.sales?.queue.findIndex((c) => c.id === m.id) ?? -1;
    return i >= 0 ? head(`q:${i}`, s.sales!.queue[i]!.pos) : null;
  }

  /** A bobbing red "!" over each thing an alert is about, above its model or head. */
  private drawAlertMarks(s: State, a: number): void {
    for (const m of this.alertMarks) {
      // a machine shows one "!": once its tray is full, only its own warning (it keeps the off-screen arrow)
      if (m.kind === "converter") {
        const cv = s.converters.find((c) => c.id === m.id);
        if (cv && cv.out >= ((this.content.converters[cv.type] as { outCap?: number } | undefined)?.outCap ?? 99)) continue;
      }
      const at = this.alertMarkTop(m, s, a);
      if (!at) continue;
      const sp = this.nextTag();
      // as big as a top-of-screen goal icon, so the two read as the same alert
      sp.visible = this.labels.apply(sp, "alert|!", () => this.warnArt("!", this.tokens.danger), 34);
      sp.position.set(at.x, at.y + 12 + Math.abs(Math.sin(this.t * 5)) * 5, at.z);
    }
  }

  /** "MAX" over a full column of the hero's pack. */
  private maxTag(x: number, y: number, z: number): void {
    const sp = this.nextTag();
    const txt = uiText(this.skin, "max");
    sp.visible = this.labels.apply(sp, `max|${txt}`, () => this.maxArt(txt), textSprite(TEXT.main, 34, 52));
    sp.position.set(x, y + 4.5, z);
  }

  private maxArt(txt: string): LabelArt {
    const t = this.tokens;
    const w = this.labels.textWidth(txt, 34) + 34;
    return {
      w, h: 52,
      draw: (g, W) => {
        roundRect(g, 3, 3, W - 6, 46, 16);
        g.fillStyle = t.danger; g.fill();
        g.lineWidth = 5; g.strokeStyle = t.ink; g.stroke();
        g.font = `800 34px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillStyle = "#ffffff"; g.fillText(txt, W / 2, 28);
      },
    };
  }

  /** Seconds left over a downed guard (#92): a pill with the number, green while there is time, red in the last third. */
  private downTag(x: number, y: number, z: number, secs: number, k: number): void {
    const sp = this.nextTag(), t = this.tokens, txt = String(secs), col = k > 0.34 ? t.ok : t.danger;
    sp.visible = this.labels.apply(sp, `down|${txt}|${col}`, () => {
      const w = this.labels.textWidth(txt, 30) + 40;
      return {
        w, h: 46,
        draw: (g, W) => {
          roundRect(g, 3, 3, W - 6, 40, 16);
          g.fillStyle = t.ink; g.globalAlpha = 0.88; g.fill(); g.globalAlpha = 1;
          g.lineWidth = 4; g.strokeStyle = col; g.stroke();
          g.font = `800 30px ${FONT}`; g.textAlign = "center"; g.textBaseline = "middle";
          g.fillStyle = "#ffffff"; g.fillText(txt, W / 2, 25);
        },
      };
    }, textSprite(TEXT.main, 30, 46));
    sp.position.set(x, y + 4.5, z);
  }

  /** A small meter over a character (frost on colonists, health on attackers and bosses). */
  private barTag(x: number, y: number, z: number, k: number, color: string, height: number): void {
    const sp = this.nextTag();
    const q = Math.round(clamp01(k) * 20);
    sp.visible = this.labels.apply(sp, `bar|${color}|${q}`, () => this.barArt(q / 20, color), height);
    sp.position.set(x, y + height / 2, z);
  }

  private barArt(k: number, color: string): LabelArt {
    const t = this.tokens;
    return {
      w: 150, h: 30,
      draw: (g, W, H) => {
        roundRect(g, 2, 2, W - 4, H - 4, 12);
        g.fillStyle = t.ink; g.globalAlpha = 0.85; g.fill(); g.globalAlpha = 1;
        if (k > 0) { roundRect(g, 6, 6, Math.max(12, (W - 12) * k), H - 12, 8); g.fillStyle = color; g.fill(); }
      },
    };
  }

  // ---------------------------------------------------------------- stats

  /** Draw calls, triangles and fps for the debug overlay and the perf tests. */
  stats(): RenderStats {
    const est = this.estimate();
    const info = this.gl?.info.render;
    return {
      drawCalls: info && info.calls > 0 ? info.calls : est.calls,
      triangles: info && info.triangles > 0 ? info.triangles : est.triangles,
      fps: Math.round(this.fps),
      estDrawCalls: est.calls,
      estTriangles: est.triangles,
      quality: this.quality,
    };
  }

  gpuFacts(): GpuFacts | null {
    return this.gl && gpuFacts(this.gl, this.scene, this.camera, this.lookT?.pixelRatio ?? null, this.ctxWatch?.lost ?? 0, this.gpuBytes()?.total ?? 0);
  }

  gpuBytes(): GpuBytes | null {
    const c = this.gl?.domElement;
    // the canvas asks for antialiasing, which phones and desktops give as 4 samples
    return this.gl && c ? gpuBytes(this.gl.properties, this.scene, { width: c.width ?? 0, height: c.height ?? 0, samples: 4 }, this.lookT?.targets ?? []) : null;
  }

  liveContexts(): number { return liveContexts(); }

  shown(key: string): ShownModel | null {
    if (key.startsWith("vehicle:")) return this.storyP?.vehicleShown(key.slice(8)) ?? null;
    const drawn = this.rigged?.entries().find((e) => e.key === key);
    if (drawn) return { model: drawn.id, loaded: true, drawn: true, at: { x: drawn.root.position.x, z: drawn.root.position.z } };
    const cust = key.startsWith("c:") ? Number(key.slice(2)) : null;
    const model = key === "player" ? "unit.player" : cust === null ? null : this.storyP?.customerModels.get(cust) ?? null;
    // a trader still in her vehicle is that vehicle's figure
    const root = cust === null ? null : this.storyP?.riderFigure(cust) ?? null;
    return { model, loaded: !!root || (!!model && !!this.rigged?.entryFor(model)), drawn: !!root, at: root ? { x: root.position.x, z: root.position.z } : null };
  }

  /** Visible draw calls and triangles from the scene graph (frustum-tested, no shadow pass). */
  estimate(): { calls: number; triangles: number } {
    const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    let calls = 0, triangles = 0;
    const sphere = new Sphere();
    const walk = (o: Object3D): void => {
      if (!o.visible) return;
      const m = o as Mesh & { isInstancedMesh?: boolean; count?: number; isSprite?: boolean };
      if (m.isSprite) {
        if ((m.material as { map?: unknown }).map) { calls++; triangles += 2; }
      } else if (m.isMesh && m.geometry) {
        const mat = m.material as { visible?: boolean };
        if (mat.visible !== false) {
          const g = m.geometry;
          let tri = g.index ? g.index.count / 3 : (g.getAttribute("position")?.count ?? 0) / 3;
          if (g.drawRange.count !== Infinity) tri = Math.min(tri, g.drawRange.count / 3);
          if (m.isInstancedMesh) {
            if ((m.count ?? 0) > 0) { calls++; triangles += tri * (m.count ?? 0); }
          } else {
            if (!g.boundingSphere) g.computeBoundingSphere();
            sphere.copy(g.boundingSphere!).applyMatrix4(m.matrixWorld);
            if (!m.frustumCulled || frustum.intersectsSphere(sphere)) { calls++; triangles += tri; }
          }
        }
      }
      for (const c of o.children) walk(c);
    };
    this.scene.updateMatrixWorld();
    walk(this.scene);
    return { calls, triangles: Math.round(triangles) };
  }

  /** The three scene and camera, for the dev harness and asset lab. */
  get three(): { scene: Scene; camera: PerspectiveCamera } {
    return { scene: this.scene, camera: this.camera };
  }
}

export const createRenderer3D = (opts?: Renderer3DOptions): Renderer3D => new Renderer3D(opts);

export { renderThumbnails } from "./thumbs.js";
export { meshyBounds, meshyFor, setMeshyBrightness } from "./assets/meshy.js";
export { SUN, SUN_OFS, HEMI } from "./scene/environment.js";
export { deriveTokens } from "./tokens.js";
/** Tone-mapping exposure of the game camera. */
export const EXPOSURE = 1.35;
/** After a filmed fall, the drawn runner closes on the sim over this many seconds. */
/** The way a fleeing hostile runs out: straight past its attack edge (sim stepFleeing). */
const fleeDir = (side: "n" | "e" | "s" | "w"): { x: number; y: number } =>
  side === "n" ? { x: 0, y: -1 } : side === "s" ? { x: 0, y: 1 } : side === "w" ? { x: -1, y: 0 } : { x: 1, y: 0 };
/** The filmed fall's camera follows the body at this rate (1/s). */
const FALL_FOLLOW = 2.5;
/** The filmed fall aims this far (art metres) past the body, away from the camera. */
const FALL_PAST = 2.5;
/** A filmed fall in progress (Renderer3D.fallStage). */
interface FallStage {
  o: FallScene; done: (ok: boolean) => void; key: string; swap: string; at: V; dir: V; yaw: number;
  /** Seconds since it began, on the clips' frame clock; start and off are on it too. */
  clock: number; start: number; dur: number; cap: number | null;
  /** Where the camera aims (world units, eased after the hips), and the hips once found. */
  aim: V; hips: Object3D | null;
  helmet: Object3D | null; mid: Vector3 | null; head0: number; headPrev: number; off: number | null; from: Pose | null;
}
/** The commander's kneel-and-lift (Renderer3D.kneelStage). Times on the clips' frame clock. */
interface KneelStage {
  done: (ok: boolean) => void; at: V; from: V; yaw: number; clock: number; dur: number; ended: boolean;
  helmet: Object3D | null; mid: Vector3 | null; hh: number; s0: number;
}
/** The kneel-and-lift clip's own measures (tools/cinematics/s258/kneel_lift.py, metres on a 1.8 m commander): last
 *  frame, how far ahead of the feet the helmet lies, its height, its centre on the sand and held (x, y, z: -y forward),
 *  its turn (degrees about up) and how far it tips back as it is lifted (degrees about x). */
const KNEEL_H = 1.8, KNEEL_F1 = 96, KNEEL_REACH = 0.42, KNEEL_HELM_H = 0.413 * (0.42 / 0.447);
const KNEEL_GROUND = [0, -0.42, KNEEL_HELM_H / 2], KNEEL_END = [0.02, -0.26, 0.72], KNEEL_YAW = 18, KNEEL_TIP = -35;
/** The kneel's night fill: height and pull toward the camera (x commander height), reach, decay, power (core light is 70). */
const KIOSK_LIGHT = { up: 1.3, toward: 0.9, reach: 4.5, decay: 1.1, power: 40 };
const KNEEL_LIGHT = { up: 1.15, toward: 0.6, reach: 3.2, decay: 1.1, power: 45 };
/** The talker's spotlight (story levels with spotTalkers), in character heights: lamp-light scale, like the kneel light. */
const SPOT_LIGHT = { up: 0.9, toward: 0.8, reach: 3, decay: 1.1, key: 70, rim: 60 };
const Y_UP = new Vector3(0, 1, 0), X_AX = new Vector3(1, 0, 0);
/** A guard back on its feet runs to where the sim has it at this speed (art metres per second). */
const CATCH_UP = 3.2;
