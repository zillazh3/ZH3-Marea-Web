import type { CanvasKit, Image, Surface } from 'canvaskit-wasm';
import type { Params } from '@/engine/params';
import type { FxPlanData, Rgb } from '@/engine/wordfx/fxtypes';
import { isCoverSizeAllowed } from '@/shared/imageSize';
import type { ChromaRenderer } from './chroma';
import { loadAnton } from './chromaFont';
import { createDemoCover } from './cover';
import { dominantColors } from './palette';
import { Scene, type LyricsWithCredit } from './scene';
import type { Style } from './style';
import type { Fonts } from './text';
import type { Visualization } from './visualization';

export interface SceneSpec {
  readonly lyrics: LyricsWithCredit;
  readonly coverBytes: Uint8Array | null;
  readonly demoCoverLabel: boolean;
  readonly width: number;
  readonly height: number;
  readonly params: Params;
  readonly style: Style;
  readonly clipStartMs: number | null;
  readonly fxPlan?: FxPlanData | null;
  readonly fxDebug?: boolean;
  readonly visualization?: Visualization;
}

export interface FrameRenderer {
  configure(spec: SceneSpec): void;
  seek(tMs: number): void;
  step(dt: number, running?: boolean): void;
  drawFrame(surface: Surface): void;
  isSettled(): boolean;
  currentTimeMs(): number;
  dispose(): void;
}

function decodeCover(ck: CanvasKit, coverBytes: Uint8Array | null): Image | null {
  if (coverBytes && coverBytes.byteLength > 0 && isCoverSizeAllowed(coverBytes)) {
    return ck.MakeImageFromEncoded(coverBytes);
  }
  return null;
}

function sameBytes(a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameLyrics(a: LyricsWithCredit, b: LyricsWithCredit): boolean {
  return (
    a === b ||
    (a.lines === b.lines &&
      a.credit === b.credit &&
      a.writers === b.writers &&
      a.attribution === b.attribution &&
      a.delivery === b.delivery)
  );
}

/**
 * Stateful CanvasKit renderer behind a narrow `drawFrame` interface.
 * Shared by the live preview worker and future offline export.
 */
export class CanvasKitRenderer implements FrameRenderer {
  private readonly ck: CanvasKit;
  private readonly fonts: Fonts;
  private scene: Scene | null = null;
  private chroma: ChromaRenderer | null = null;
  private chromaTimeMs = 0;
  private chromaAssets: { create: typeof ChromaRenderer; antonData: ArrayBuffer | null } | null =
    null;
  private chromaLoading: Promise<void> | null = null;
  private coverImage: Image | null = null;
  private realCover = false;
  private palette: Rgb[] | null = null;
  private lastSpec: SceneSpec | null = null;
  private disposed = false;

  constructor(ck: CanvasKit, fonts: Fonts) {
    this.ck = ck;
    this.fonts = fonts;
  }

  get chromaReady(): boolean {
    return this.chromaAssets !== null;
  }

  prepareChroma(): Promise<void> {
    if (this.chromaReady) return Promise.resolve();
    this.chromaLoading ??= Promise.all([import('./chroma'), loadAnton()])
      .then(([{ ChromaRenderer }, antonData]) => {
        if (!this.disposed) this.chromaAssets = { create: ChromaRenderer, antonData };
      })
      .finally(() => {
        this.chromaLoading = null;
      });
    return this.chromaLoading;
  }

  configure(spec: SceneSpec): void {
    const prev = this.lastSpec;
    const mode = spec.visualization?.mode ?? 'standard';
    const modeChanged = (prev?.visualization?.mode ?? 'standard') !== mode;
    const needsCover =
      !prev ||
      !sameBytes(prev.coverBytes, spec.coverBytes) ||
      prev.demoCoverLabel !== spec.demoCoverLabel;
    const needsLayout =
      !prev ||
      modeChanged ||
      needsCover ||
      !sameLyrics(prev.lyrics, spec.lyrics) ||
      prev.width !== spec.width ||
      prev.height !== spec.height ||
      prev.style.fontFrac !== spec.style.fontFrac ||
      prev.style.credit !== spec.style.credit;

    if (needsCover || !this.coverImage) {
      const decoded = decodeCover(this.ck, spec.coverBytes);
      const replacement = decoded ?? createDemoCover(this.ck, this.fonts, 600, spec.demoCoverLabel);
      this.coverImage?.delete();
      this.coverImage = replacement;
      this.realCover = decoded !== null;
      this.palette = null;
    }

    if (mode === 'chroma') {
      if (!this.chromaAssets) throw new Error('Chroma renderer is not ready.');
      if (
        !this.chroma ||
        needsLayout ||
        prev.visualization !== spec.visualization ||
        prev.fxPlan !== spec.fxPlan ||
        prev.params.reduce !== spec.params.reduce ||
        prev.style !== spec.style ||
        prev.clipStartMs !== spec.clipStartMs
      ) {
        const { create, antonData } = this.chromaAssets;
        const replacement = new create(
          this.ck,
          this.fonts,
          antonData,
          spec,
          this.realCover ? this.coverPalette(3) : [],
        );
        this.chromaTimeMs = this.currentTimeMs();
        this.scene?.dispose();
        this.scene = null;
        this.chroma?.dispose();
        this.chroma = replacement;
      }
      this.lastSpec = spec;
      return;
    }

    if (!this.scene || needsLayout) {
      const offsetMs = this.scene || this.chroma ? this.currentTimeMs() : null;
      this.scene?.dispose();
      this.scene = null;
      this.chroma?.dispose();
      this.chroma = null;
      this.scene = new Scene(
        this.ck,
        this.fonts,
        spec.lyrics,
        this.coverImage,
        spec.width,
        spec.height,
        spec.params,
        spec.style,
        spec.fxPlan ?? null,
        spec.fxDebug ?? false,
      );
      this.scene.clipStartMs = spec.clipStartMs;
      this.scene.setKinetic(spec.visualization?.kinetic ?? null);
      if (offsetMs !== null) this.scene.engine.warmup(offsetMs);
    } else {
      this.scene.updateStyle(spec.style);
      Object.assign(this.scene.engine.params, spec.params);
      this.scene.engine.reconfigure();
      this.scene.setWordfx(spec.fxPlan ?? null, spec.fxDebug ?? false);
      this.scene.setKinetic(spec.visualization?.kinetic ?? null);
      this.scene.clipStartMs = spec.clipStartMs;
    }

    this.lastSpec = spec;
  }

  /** Extracts up to `k` dominant colors from the currently active cover image. */
  coverPalette(k = 5): Rgb[] {
    if (!this.coverImage) return [];
    this.palette ??= dominantColors(this.ck, this.coverImage, 5);
    return this.palette.slice(0, k);
  }

  seek(tMs: number): void {
    if (this.chroma) this.chromaTimeMs = tMs;
    else this.scene?.engine.warmup(tMs);
  }

  step(dt: number, running = true): void {
    if (this.chroma) {
      if (running) this.chromaTimeMs += dt * 1000;
    } else this.scene?.engine.advance(dt, running);
  }

  drawFrame(surface: Surface): void {
    if (this.chroma) this.chroma.render(surface.getCanvas(), this.chromaTimeMs);
    else if (this.scene) this.scene.render(surface.getCanvas());
    else return;
    surface.flush();
  }

  isSettled(): boolean {
    return this.scene ? this.scene.engine.isSettled() : true;
  }

  currentTimeMs(): number {
    return this.chroma ? this.chromaTimeMs : this.scene ? this.scene.engine.t * 1000 : 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene?.dispose();
    this.scene = null;
    this.chroma?.dispose();
    this.chroma = null;
    this.chromaAssets = null;
    this.coverImage?.delete();
    this.coverImage = null;
  }
}

/** Renders a single settled frame to PNG bytes on an offscreen CanvasKit surface. */
export function renderSnapshotPng(
  ck: CanvasKit,
  fonts: Fonts,
  spec: SceneSpec,
  tMs: number,
): Uint8Array {
  const surface = ck.MakeSurface(spec.width, spec.height);
  if (!surface) throw new Error('CanvasKit failed to create snapshot surface.');
  const renderer = new CanvasKitRenderer(ck, fonts);
  try {
    renderer.configure(spec);
    renderer.seek(tMs);
    renderer.drawFrame(surface);
    const snapshot = surface.makeImageSnapshot();
    try {
      const encoded = snapshot.encodeToBytes();
      if (!encoded) throw new Error('CanvasKit failed to encode snapshot PNG.');
      return encoded;
    } finally {
      snapshot.delete();
    }
  } finally {
    renderer.dispose();
    surface.dispose();
  }
}
