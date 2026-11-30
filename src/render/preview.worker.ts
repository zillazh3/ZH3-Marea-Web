import CanvasKitInit from 'canvaskit-wasm';
import type { CanvasKit, Surface } from 'canvaskit-wasm';
import wasmUrl from 'canvaskit-wasm/bin/canvaskit.wasm?url';
import type { Params } from '@/engine/params';
import type { FxPlanData, Rgb } from '@/engine/wordfx/fxtypes';
import boldFontUrl from './fonts/InterTight-Bold.ttf?url';
import regularFontUrl from './fonts/InterTight-Regular.ttf?url';
import { CanvasSurface } from './canvasSurface';
import { CanvasKitRenderer, renderSnapshotPng, type SceneSpec } from './renderer';
import type { LyricsWithCredit } from './scene';
import type { Style } from './style';
import { Fonts } from './text';
import type { Visualization, VisualizationMode } from './visualization';
import { keepIfSame } from '@/shared/sameValue';

const DT = 1 / 60;
const MAX_STEPS = 6;
const SETTLE_MS = 1500;
const P95_WINDOW = 60;
const P95_BUDGET_MS = 16.6;
const HALF_RATE_FLOOR_MS = 30;
const AUDIO_RESYNC_MS = 120;
const AUDIO_EXTRAPOLATE_MAX_MS = 80;

export type ClockMode = 'solo' | 'audio';

export type WorkerRequest =
  | { type: 'init'; canvas: OffscreenCanvas; width: number; height: number }
  | {
      type: 'configure';
      projectRevision: number;
      coverRevision: number;
      width: number;
      height: number;
      lyrics?: LyricsWithCredit;
      coverBytes: ArrayBuffer | null;
      demoCoverLabel: boolean;
      params: Params;
      style: Style;
      rangeStartMs: number;
      rangeEndMs: number;
      fxPlan: FxPlanData | null;
      fxDebug: boolean;
      visualization?: Visualization;
    }
  | { type: 'range'; rangeStartMs: number; rangeEndMs: number; seekToStart: boolean }
  | { type: 'seek'; offsetMs: number }
  | { type: 'play'; playing: boolean; clockMode: ClockMode; offsetMs: number }
  | { type: 'audioClock'; offsetMs: number }
  | { type: 'visibility'; visible: boolean; offsetMs: number }
  | {
      type: 'renderThumb';
      id: string;
      lyrics: LyricsWithCredit;
      params: Params;
      style: Style;
      width: number;
      height: number;
      tMs: number;
    }
  | { type: 'dispose' };

export type WorkerResponse =
  | { type: 'ready'; gpu: boolean }
  | { type: 'disposed' }
  | { type: 'error'; message: string }
  | { type: 'palette'; palette: Rgb[]; coverRevision: number }
  | {
      type: 'position';
      offsetMs: number;
      durationMs: number;
      p95DrawMs: number;
      halfRate: boolean;
      projectRevision: number;
      mode: VisualizationMode;
      width: number;
      height: number;
    }
  | { type: 'ended' }
  | { type: 'thumb'; id: string; pngBytes: ArrayBuffer }
  | { type: 'thumbError'; id: string; message: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  requestAnimationFrame(cb: (ts: number) => void): number;
  cancelAnimationFrame(id: number): void;
  setTimeout(cb: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

const workerSelf = self as unknown as WorkerScope;

let ck: CanvasKit | null = null;
let fonts: Fonts | null = null;
let surface: Surface | null = null;
let target: CanvasSurface | null = null;
let renderer: CanvasKitRenderer | null = null;
let width = 540;
let height = 960;

let rangeStartMs = 0;
let rangeEndMs = 1000;
let playing = false;
let clockMode: ClockMode = 'solo';
let lastAudioSyncOffsetMs = 0;
let lastAudioSyncPerfMs = 0;
let settleRemainingMs = 0;
let rafId: number | null = null;
let lastTickPerfMs = 0;
let lastDrawPerfMs = 0;
let accS = 0;
let needsDraw = false;
let visible = true;
let disposed = false;

let currentLyrics: LyricsWithCredit | null = null;
let currentCoverBytes: Uint8Array | null = null;
let currentDemoLabel = false;
let currentParams: Params | null = null;
let currentStyle: Style | null = null;
let currentFxPlan: FxPlanData | null = null;
let currentFxDebug = false;
let currentVisualization: Visualization | undefined;
let projectRevision = -1;
let drawnProjectRevision = -1;
let drawnMode: VisualizationMode = 'standard';
let coverRevision = -1;
let lastPaletteRevision = -1;
let configureRevision = 0;
let pendingSeekMs: number | null = null;

const drawSamples: number[] = [];
let halfRate = false;
let skipDraw = false;

function durationMs(): number {
  return Math.max(1, rangeEndMs - rangeStartMs);
}

function currentP95(): number {
  if (drawSamples.length === 0) return 0;
  const sorted = [...drawSamples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return sorted[idx] ?? 0;
}

function recordDrawMs(ms: number): number {
  drawSamples.push(ms);
  if (drawSamples.length > P95_WINDOW) drawSamples.shift();
  const p95 = currentP95();
  halfRate = drawSamples.length >= 15 && p95 > P95_BUDGET_MS;
  return p95;
}

function drawAndReport(tickNow: number): void {
  if (!renderer || !surface) return;
  const t0 = performance.now();
  renderer.drawFrame(surface);
  const drawMs = performance.now() - t0;
  lastDrawPerfMs = tickNow;
  const p95 = playing ? recordDrawMs(drawMs) : currentP95();
  const offsetMs = Math.max(0, Math.min(durationMs(), renderer.currentTimeMs() - rangeStartMs));
  workerSelf.postMessage({
    type: 'position',
    projectRevision: drawnProjectRevision,
    mode: drawnMode,
    width: surface.width(),
    height: surface.height(),
    offsetMs,
    durationMs: durationMs(),
    p95DrawMs: p95,
    halfRate,
  });
}

function startLoop(): void {
  if (rafId !== null || !visible || disposed) return;
  // Seed the clock only when starting from idle so render time inside onTick is never discarded.
  lastTickPerfMs = performance.now();
  continueLoop();
}

function tick(): void {
  try {
    onTick();
  } catch (error) {
    reportError(error);
  }
}

function continueLoop(): void {
  if (rafId !== null || !visible || disposed) return;
  rafId =
    typeof workerSelf.requestAnimationFrame === 'function'
      ? workerSelf.requestAnimationFrame(tick)
      : workerSelf.setTimeout(tick, 1000 * DT);
}

function stopTick(): void {
  if (rafId !== null) {
    if (typeof workerSelf.cancelAnimationFrame === 'function')
      workerSelf.cancelAnimationFrame(rafId);
    else workerSelf.clearTimeout(rafId);
    rafId = null;
  }
}

function wake(): void {
  settleRemainingMs = SETTLE_MS;
  startLoop();
}

function onTick(): void {
  rafId = null;
  if (!renderer || !surface || !visible || disposed) return;

  const tickNow = performance.now();
  const elapsedS = Math.min(0.25, Math.max(0, (tickNow - lastTickPerfMs) / 1000));
  lastTickPerfMs = tickNow;
  let steps = 0;

  if (playing && clockMode === 'audio') {
    const sinceSyncMs = Math.min(
      AUDIO_EXTRAPOLATE_MAX_MS,
      Math.max(0, tickNow - lastAudioSyncPerfMs),
    );
    const targetMs = rangeStartMs + Math.min(durationMs(), lastAudioSyncOffsetMs + sinceSyncMs);
    const currentMs = renderer.currentTimeMs();
    if (Math.abs(targetMs - currentMs) > AUDIO_RESYNC_MS) {
      renderer.seek(targetMs);
      drawAndReport(tickNow);
      continueLoop();
      return;
    }
    const targetS = targetMs / 1000;
    while (renderer.currentTimeMs() / 1000 + DT * 0.5 < targetS && steps < MAX_STEPS) {
      renderer.step(DT, true);
      steps += 1;
    }
  } else {
    accS += elapsedS;
    while (accS >= DT && steps < MAX_STEPS) {
      renderer.step(DT, playing);
      accS -= DT;
      steps += 1;
    }
    accS = Math.min(accS, DT);
  }

  if (steps > 0 || needsDraw) {
    needsDraw = false;
    if (playing && clockMode === 'solo' && renderer.currentTimeMs() >= rangeEndMs) {
      renderer.seek(rangeStartMs);
      drawAndReport(tickNow);
      continueLoop();
      return;
    }

    if (!playing) settleRemainingMs -= steps * DT * 1000;

    let shouldDraw = true;
    // Only drop every other frame when callbacks arrive near 60 Hz; never throttle a 30 Hz device down to 15 FPS.
    if (playing && halfRate && tickNow - lastDrawPerfMs < HALF_RATE_FLOOR_MS) {
      skipDraw = !skipDraw;
      shouldDraw = !skipDraw;
    } else {
      skipDraw = false;
    }
    if (shouldDraw) drawAndReport(tickNow);
  }

  if (playing || (settleRemainingMs > 0 && !renderer.isSettled())) {
    continueLoop();
  } else {
    stopTick();
  }
}

async function fetchBuffer(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch font ${url}: ${String(res.status)}`);
  return res.arrayBuffer();
}

async function handleInit(canvas: OffscreenCanvas, w: number, h: number): Promise<void> {
  width = w;
  height = h;
  const [instance, boldBuf, regularBuf] = await Promise.all([
    CanvasKitInit({ locateFile: () => wasmUrl }),
    fetchBuffer(boldFontUrl),
    fetchBuffer(regularFontUrl),
  ]);
  if (disposed) return;
  ck = instance;
  fonts = new Fonts(ck, boldBuf, regularBuf);
  target = new CanvasSurface(ck, canvas);
  surface = target.resize(width, height);
  renderer = new CanvasKitRenderer(ck, fonts);
  workerSelf.postMessage({ type: 'ready', gpu: target.gpu });
}

function sameVisualization(
  prev: Visualization | undefined,
  next: Visualization | undefined,
): Visualization | undefined {
  if (!prev || !next) return next;
  const kept = keepIfSame(prev, next);
  if (kept === prev) return prev;
  // The kinetic plan is the expensive part: keep its identity when only colors or atmosphere changed.
  return next.kinetic && prev.kinetic
    ? { ...next, kinetic: keepIfSame(prev.kinetic, next.kinetic) }
    : next;
}

function applyConfigure(seekToMs: number | null): void {
  if (!renderer || !target || !currentLyrics || !currentParams || !currentStyle) return;
  if (seekToMs !== null) pendingSeekMs = seekToMs;
  const revision = ++configureRevision;
  if (currentVisualization?.mode === 'chroma' && !renderer.chromaReady) {
    void renderer
      .prepareChroma()
      .then(() => {
        if (revision === configureRevision && !disposed) applyConfigure(null);
      })
      .catch((error: unknown) => {
        if (revision === configureRevision && !disposed) reportError(error);
      });
    return;
  }
  const spec: SceneSpec = {
    lyrics: currentLyrics,
    coverBytes: currentCoverBytes,
    demoCoverLabel: currentDemoLabel,
    width,
    height,
    params: currentParams,
    style: currentStyle,
    clipStartMs: rangeStartMs,
    fxPlan: currentFxPlan,
    fxDebug: currentFxDebug,
    ...(currentVisualization && { visualization: currentVisualization }),
  };
  surface = null;
  surface = target.resize(width, height);
  renderer.configure(spec);
  if (lastPaletteRevision !== coverRevision) {
    lastPaletteRevision = coverRevision;
    workerSelf.postMessage({ type: 'palette', palette: renderer.coverPalette(5), coverRevision });
  }
  if (pendingSeekMs !== null) {
    renderer.seek(pendingSeekMs);
    pendingSeekMs = null;
  }
  drawnProjectRevision = projectRevision;
  drawnMode = currentVisualization?.mode ?? 'standard';
  needsDraw = true;
  wake();
}

function reportError(error: unknown): void {
  stopTick();
  workerSelf.postMessage({
    type: 'error',
    message: error instanceof Error ? error.message : String(error),
  });
}

function handleMessage(msg: WorkerRequest): void {
  switch (msg.type) {
    case 'init': {
      void handleInit(msg.canvas, msg.width, msg.height).catch(reportError);
      return;
    }
    case 'configure': {
      const firstInit = projectRevision !== msg.projectRevision;
      if (firstInit) {
        if (!msg.lyrics) throw new Error('Preview could not load the project lyrics.');
        currentLyrics = msg.lyrics;
        projectRevision = msg.projectRevision;
        playing = false;
        accS = 0;
      }
      if (coverRevision !== msg.coverRevision) {
        currentCoverBytes = msg.coverBytes ? new Uint8Array(msg.coverBytes) : null;
        coverRevision = msg.coverRevision;
      }
      const modeChanged = currentVisualization?.mode !== msg.visualization?.mode;
      const sizeChanged = width !== msg.width || height !== msg.height;
      width = msg.width;
      height = msg.height;
      currentDemoLabel = msg.demoCoverLabel;
      currentParams = msg.params;
      // postMessage clones every object; keep the old references when nothing changed so the renderer
      // does not rebuild Chroma or reset kinetic simulations on an unrelated edit.
      currentStyle = keepIfSame(currentStyle, msg.style);
      currentFxPlan = keepIfSame(currentFxPlan, msg.fxPlan);
      currentFxDebug = msg.fxDebug;
      currentVisualization = sameVisualization(currentVisualization, msg.visualization);
      rangeStartMs = msg.rangeStartMs;
      rangeEndMs = Math.max(msg.rangeStartMs + 1, msg.rangeEndMs);
      if (firstInit || modeChanged || sizeChanged) {
        drawSamples.length = 0;
        halfRate = false;
        skipDraw = false;
      }
      applyConfigure(firstInit ? rangeStartMs : null);
      return;
    }
    case 'range': {
      rangeStartMs = msg.rangeStartMs;
      rangeEndMs = Math.max(msg.rangeStartMs + 1, msg.rangeEndMs);
      applyConfigure(msg.seekToStart ? rangeStartMs : null);
      return;
    }
    case 'seek': {
      if (!renderer) return;
      const clamped = Math.max(0, Math.min(durationMs(), msg.offsetMs));
      const now = performance.now();
      lastAudioSyncOffsetMs = clamped;
      lastAudioSyncPerfMs = now;
      lastTickPerfMs = now;
      accS = 0;
      renderer.seek(rangeStartMs + clamped);
      if (projectRevision !== drawnProjectRevision || pendingSeekMs !== null) {
        pendingSeekMs = rangeStartMs + clamped;
      }
      needsDraw = true;
      wake();
      return;
    }
    case 'play': {
      playing = msg.playing;
      clockMode = msg.clockMode;
      const now = performance.now();
      lastAudioSyncOffsetMs = msg.offsetMs;
      lastAudioSyncPerfMs = now;
      lastTickPerfMs = now;
      accS = 0;
      skipDraw = false;
      if (playing) startLoop();
      else wake();
      return;
    }
    case 'audioClock': {
      lastAudioSyncOffsetMs = msg.offsetMs;
      lastAudioSyncPerfMs = performance.now();
      return;
    }
    case 'visibility': {
      visible = msg.visible;
      if (!visible) stopTick();
      else {
        if (playing && clockMode === 'audio' && renderer) {
          lastAudioSyncOffsetMs = msg.offsetMs;
          lastAudioSyncPerfMs = performance.now();
          renderer.seek(rangeStartMs + msg.offsetMs);
          needsDraw = true;
        }
        wake();
      }
      return;
    }
    case 'renderThumb': {
      if (!ck || !fonts) {
        workerSelf.postMessage({ type: 'thumbError', id: msg.id, message: 'Renderer not ready' });
        return;
      }
      try {
        const png = renderSnapshotPng(
          ck,
          fonts,
          {
            lyrics: msg.lyrics,
            coverBytes: null,
            demoCoverLabel: true,
            width: msg.width,
            height: msg.height,
            params: msg.params,
            style: msg.style,
            clipStartMs: null,
          },
          msg.tMs,
        );
        const copy = png.slice().buffer;
        workerSelf.postMessage({ type: 'thumb', id: msg.id, pngBytes: copy }, [copy]);
      } catch (err) {
        workerSelf.postMessage({
          type: 'thumbError',
          id: msg.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    case 'dispose': {
      disposed = true;
      stopTick();
      renderer?.dispose();
      renderer = null;
      target?.dispose();
      target = null;
      surface = null;
      fonts?.dispose();
      fonts = null;
      ck = null;
      workerSelf.postMessage({ type: 'disposed' });
    }
  }
}

workerSelf.onmessage = (event: MessageEvent<WorkerRequest>) => {
  try {
    handleMessage(event.data);
  } catch (error) {
    reportError(error);
  }
};
