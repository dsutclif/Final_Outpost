import { FloatType, HalfFloatType, type BufferGeometry, type Light, type Material, type Mesh, type Object3D, type Scene, type Texture, type WebGLRenderTarget } from "three";
import type { GpuBytes } from "./contract.js";

// An estimate of what the live renderer holds on the GPU, from sizes and formats (outpost-ops#566). No browser reports this, and a
// driver may pad, compress or share memory, so it is good for comparing settings and for the per-level budget, not as a measurement.

type Props = { get(o: unknown): unknown } | undefined;
const known = (p: Props, o: unknown, key: string): boolean => !p || (p.get(o) as Record<string, unknown> | undefined)?.[key] !== undefined;

/** Bytes a pixel of an uncompressed RGBA texture takes. */
export const pixelBytes = (type: number): number => (type === FloatType ? 16 : type === HalfFloatType ? 8 : 4);
/** Depth (and stencil) buffers: 24 + 8 bits. */
const DEPTH = 4;

/** One render target by part: its texture, the multisampled colour buffer drawn to first, and depth. */
export function targetBytes(t: { width: number; height: number; samples: number; depthBuffer: boolean; texture: { type: number; generateMipmaps?: boolean } }): { texture: number; msaa: number; depth: number } {
  const px = t.width * t.height, bpp = pixelBytes(t.texture.type), n = Math.max(1, t.samples);
  return { texture: px * bpp * (t.texture.generateMipmaps ? 4 / 3 : 1), msaa: t.samples > 0 ? px * bpp * t.samples : 0, depth: t.depthBuffer ? px * DEPTH * n : 0 };
}

export function textureBytes(t: Texture): number {
  const mips = (t as Texture & { mipmaps?: { data?: ArrayBufferView }[] }).mipmaps;
  if ((t as Texture & { isCompressedTexture?: boolean }).isCompressedTexture && mips) return mips.reduce((n, m) => n + (m.data?.byteLength ?? 0), 0);
  const im = t.image as { width?: number; height?: number } | null | undefined;
  return (im?.width ?? 0) * (im?.height ?? 0) * pixelBytes(t.type) * (t.generateMipmaps ? 4 / 3 : 1);
}

export function geometryBytes(g: BufferGeometry): number {
  // interleaved attributes share one array: count each array once
  const arrays = new Set<ArrayBufferView>();
  for (const a of [...Object.values(g.attributes), ...Object.values(g.morphAttributes).flat(), ...(g.index ? [g.index] : [])]) {
    const v = (a as { data?: { array: ArrayBufferView } }).data?.array ?? (a as { array: ArrayBufferView }).array;
    if (v) arrays.add(v);
  }
  let n = 0;
  for (const v of arrays) n += v.byteLength;
  return n;
}

/** Everything the scene draws with that has reached the GPU, plus the canvas and the given targets that were allocated. */
export function gpuBytes(props: Props, scene: Scene, canvas: { width: number; height: number; samples: number }, targets: readonly WebGLRenderTarget[]): GpuBytes {
  // the page's own buffer: multisampled colour and depth, then the two resolved copies the browser shows and draws
  const px = canvas.width * canvas.height;
  let target = px * (canvas.samples > 1 ? canvas.samples * (4 + DEPTH) : DEPTH) + px * 4 * 2;
  const rts = new Set(targets), texs = new Set<Texture>(), geos = new Set<BufferGeometry>();
  const own = new Set<Texture>(targets.map((t) => t.texture));
  const tex = (v: unknown): void => { if ((v as Texture | null)?.isTexture && !own.has(v as Texture)) texs.add(v as Texture); };
  tex(scene.environment); tex(scene.background);
  scene.traverse((o: Object3D) => {
    const shadow = (o as Light).isLight ? (o as Light & { shadow?: { map?: WebGLRenderTarget | null } }).shadow?.map : null;
    if (shadow) { rts.add(shadow); own.add(shadow.texture); }
    const m = o as Mesh;
    if (m.geometry) geos.add(m.geometry);
    for (const mat of (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) as Material[]) {
      for (const v of Object.values(mat)) tex(v);
      const u = (mat as Material & { uniforms?: Record<string, { value: unknown }> }).uniforms;
      if (u) for (const v of Object.values(u)) tex(v.value);
    }
    tex((o as Object3D & { skeleton?: { boneTexture?: Texture | null } }).skeleton?.boneTexture);
  });
  for (const t of rts) {
    if (!known(props, t, "__webglFramebuffer")) continue; // made, but never drawn to: no memory yet
    const b = targetBytes(t);
    target += b.texture + b.msaa + b.depth;
  }
  let texture = 0, geometry = 0;
  for (const t of texs) if (!own.has(t) && known(props, t, "__webglTexture")) texture += textureBytes(t);
  for (const g of geos) geometry += geometryBytes(g);
  return { target: Math.round(target), texture: Math.round(texture), geometry, total: Math.round(target + texture) + geometry };
}

/** WebGL contexts open now: the level, a film, a portrait, thumbnails (the debug overlay and the review probes read it). */
const open = new Set<object>();
export function trackContext<T extends object>(gl: T): T { open.add(gl); return gl; }
export function dropContext(gl: object): void { open.delete(gl); }
export const liveContexts = (): number => open.size;
