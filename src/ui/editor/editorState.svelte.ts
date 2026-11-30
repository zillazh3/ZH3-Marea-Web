import { defaultParams, type Params } from '@/engine/params';
import { contrastRatio } from '@/engine/wordfx/contrast';
import type { FxPlanData, Rgb } from '@/engine/wordfx/fxtypes';
import { applyAudioFadeOut } from '@/export/audio';
import {
  clipFilename,
  EXPORT_AUDIO_RATE,
  EXPORT_PRESETS,
  type ExportFormatId,
  type ExportMarker,
  type ExportMode,
  type ExportOutroMs,
} from '@/export/presets';
import { AudioMasterClock } from '@/features/audio/clock';
import { decodeAudioBytes, slicePaddedSegment, type DecodedAudio } from '@/features/audio/local';
import { ExportError } from '@/features/exports/errors';
import { suggestHooks, type HookSuggestion } from '@/features/hooks/analyze';
import { readOleajeStore, readProjectOleaje, writeProjectOleaje } from '@/features/kinetic/store';
import { demoLyrics } from '@/features/lyrics/demo';
import { lyricsSyncQuality, type SyncQuality } from '@/features/lyrics/model';
import type { PresetEntry } from '@/features/presets/builtins';
import {
  applyPreset,
  capturePreset,
  defaultBackgroundFields,
  defaultFxSettings,
  presetSignature,
  type LookState,
  type PresetSection,
} from '@/features/presets/schema';
import {
  clampVerseRange,
  clipRangeMs,
  loadLastLook,
  restoreEditorState,
  saveLastLook,
  serializeEditorState,
  type AudioSourceMode,
} from '@/features/projects/editorLook';
import type { ClipProject } from '@/features/projects/project';
import {
  restoreVisualization,
  serializeVisualization,
  type VisualizationSettings,
} from '@/features/projects/visualization';
import { toneFor } from '@/features/storage/meta';
import { opfsAvailable, readFile, writeFile } from '@/features/storage/opfs';
import { presetStore } from '@/features/storage/presets';
import { projectStore } from '@/features/storage/projects';
import { buildKineticPlan } from '@/features/wordfx/kineticPlan';
import { PreviewClient, type PreviewPosition } from '@/render/previewClient';
import { parseAtmosphereOptions, type AtmosphereOptions } from '@/render/chroma/atmosphere-options';
import { buildIntensity } from '@/render/chroma/intensity';
import { readMood } from '@/render/chroma/mood';
import type { LyricsWithCredit } from '@/render/scene';
import { defaultStyle } from '@/render/style';
import type { Visualization, VisualizationMode } from '@/render/visualization';
import { decodeCoverPng, isCoverSizeAllowed } from '@/shared/imageSize';
import { describeError } from '../errors';
import { i18n } from '../i18n.svelte';
import { exportQueue } from '../state/exportQueue.svelte';
import { library } from '../state/library.svelte';
import { player } from '../state/player.svelte';
import { preferences } from '../state/preferences.svelte';
import { session } from '../state/session.svelte';
import { notifications } from '../state/toasts.svelte';
import { WordfxBridge } from './wordfxBridge';

export const DEFAULT_EXPORT_OPTIONS: EditorExportOptions = {
  mode: 'lyrics',
  format: 'tiktok',
  marker: 'none',
  outroMs: 500,
};

export interface EditorExportOptions {
  readonly mode: ExportMode;
  readonly format: ExportFormatId;
  readonly marker: ExportMarker;
  readonly outroMs: ExportOutroMs;
}

export const PREVIEW_W = 540;
export const PREVIEW_H = 960;
const THUMB_W = 216;
const THUMB_H = 384;
const THUMB_T_MS = 12_500;
const SCRUB_THROTTLE_MS = 32;
const SAVE_DEBOUNCE_MS = 400;

/** Reading `localStorage` itself can throw when site data is blocked; the look then just isn't remembered. */
function browserStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function systemReducesMotion(): boolean {
  if (typeof window === 'undefined' || !('matchMedia' in window)) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function formatTimecode(ms: number): string {
  const safe = Math.max(0, ms);
  const totalSec = safe / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  return `${String(mins)}:${secs.toFixed(1).padStart(4, '0')}`;
}

export class EditorController {
  first = $state(0);
  last = $state(0);
  anchor = $state(0);
  look = $state.raw<LookState>({
    style: defaultStyle(),
    params: defaultParams(),
    background: defaultBackgroundFields(),
    fx: defaultFxSettings(),
  });
  audioSource = $state<AudioSourceMode>('solo');
  appliedPreset = $state('');

  playing = $state(false);
  offsetMs = $state(0);
  durationMs = $state(1000);
  private configureRaf: number | null = null;
  previewReady = $state(false);
  previewError = $state('');
  private presented = $state.raw<Pick<PreviewPosition, 'mode' | 'width' | 'height'> | null>(null);
  halfRate = $state(false);

  audio = $state.raw<DecodedAudio | null>(null);
  audioLoading = $state(false);
  audioMissing = $state(false);

  presets = $state.raw<PresetEntry[]>([]);
  thumbUrls = $state.raw<Record<string, string>>({});
  hoverRange = $state.raw<readonly [number, number] | null>(null);
  fxDebug = $state(false);
  syncQuality = $state<SyncQuality>('syllable');
  exportOptions = $state.raw<EditorExportOptions>(DEFAULT_EXPORT_OPTIONS);
  visualization = $state.raw<VisualizationSettings>(restoreVisualization({}));

  private project: ClipProject | null = null;
  private projectId: string | null = null;
  private lyricsSpec = $state.raw<LyricsWithCredit | null>(null);
  private coverBytes: Uint8Array | null = null;
  private coverPalette: Rgb[] = [];
  private readonly wordfx = new WordfxBridge();
  private readonly oleajeStore = readOleajeStore();
  private chromaFxPlan = $state.raw<FxPlanData | null>(null);
  private intensityCache: {
    lyrics: LyricsWithCredit | null;
    audio: DecodedAudio | null;
    rmsLen: number;
    rmsRate: number;
    audioOffsetMs: number;
    result: { values: Float32Array; hasAudio: boolean };
  } | null = null;
  private client: PreviewClient | null = null;
  private readonly audioClock = new AudioMasterClock();
  private audioRafId: number | null = null;
  private scrubTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingScrubMs: number | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private thumbTimer: ReturnType<typeof setTimeout> | null = null;
  private thumbToken = 0;
  private loadToken = 0;
  private coverToken = 0;
  private projectRevision = 0;

  openProject(project: ClipProject, id: string | null): void {
    this.coverToken += 1;
    this.projectRevision += 1;
    this.presented = null;
    this.stopAudioPlayback();
    this.playing = false;
    this.project = project;
    this.projectId = id;
    this.syncQuality = lyricsSyncQuality(project.lyrics);
    this.lyricsSpec = {
      lines: project.lyrics.lines,
      credit: project.lyrics.credit,
      writers: project.lyrics.writers,
      ...(project.lyrics.attribution ? { attribution: project.lyrics.attribution } : {}),
      ...(project.lyrics.delivery ? { delivery: project.lyrics.delivery } : {}),
    };
    this.coverBytes = decodeCoverPng(project.coverPngB64);
    this.coverPalette = [];
    this.wordfx.reset();
    this.chromaFxPlan = null;
    this.intensityCache = null;
    this.hoverRange = null;
    this.audio = null;
    this.audioMissing = false;
    this.audioLoading = false;

    const storage = browserStorage();
    if (storage && Object.keys(project.editor).length === 0) {
      project.editor = loadLastLook(storage);
    }
    const restored = restoreEditorState(project, systemReducesMotion());
    this.first = restored.first;
    this.last = restored.last;
    this.anchor = restored.first;
    this.look = restored.look;
    this.audioSource = restored.audioSource;
    this.appliedPreset = restored.preset;
    this.visualization = restoreVisualization(project.editor);
    this.offsetMs = 0;
    const [r0, r1] = clipRangeMs(project, this.first, this.last);
    this.durationMs = Math.max(1, r1 - r0);

    player.load(
      {
        title: project.title || i18n.m.editor.untitled,
        artist: project.artist,
        tone: toneFor(project.title, project.artist),
        coverPngB64: this.coverBytes ? project.coverPngB64 : '',
        coverUrl: project.track?.coverUrl ?? null,
      },
      { playing: false, progress: 0, onToggle: () => void this.togglePlaying() },
    );

    this.configureWorker();
    void this.refreshPresets();

    const token = ++this.loadToken;
    if (project.audioPath && id && opfsAvailable()) {
      this.audioLoading = true;
      void this.loadSavedAudio(id, project.audioPath, token);
    } else if (project.audioPath) {
      this.audioMissing = true;
    }
  }

  private async loadSavedAudio(id: string, pathName: string, token: number): Promise<void> {
    try {
      const file = await readFile(['audio'], id);
      if (token !== this.loadToken) return;
      if (!file) {
        this.audioLoading = false;
        this.audioMissing = true;
        return;
      }
      const decoded = await decodeAudioBytes(await file.arrayBuffer(), pathName);
      if (token !== this.loadToken) return;
      this.audio = decoded;
      this.audioMissing = false;
      this.audioClock.setAudio(decoded);
      if (this.usesWordfx()) this.configureWorker();
      void this.joinAudioIfPlaying();
    } catch {
      if (token === this.loadToken) this.audioMissing = true;
    } finally {
      if (token === this.loadToken) this.audioLoading = false;
    }
  }

  attachCanvas(canvas: HTMLCanvasElement): void {
    this.client?.dispose();
    this.previewReady = false;
    this.previewError = '';
    this.presented = null;
    try {
      this.client = new PreviewClient(canvas, PREVIEW_W, PREVIEW_H, {
        onReady: () => {
          this.previewReady = true;
          this.configureWorker();
          this.scheduleMissingThumbs(800);
        },
        onError: (msg) => {
          this.previewError = msg;
        },
        onPosition: (pos) => {
          const { mode, width, height } = pos;
          if (
            this.presented?.mode !== mode ||
            this.presented.width !== width ||
            this.presented.height !== height
          ) {
            this.presented = { mode, width, height };
          }
          this.halfRate = pos.halfRate;
          if (!(this.playing && this.audioSource === 'local' && this.audio)) {
            this.offsetMs = pos.offsetMs;
            this.durationMs = pos.durationMs;
            player.setProgress(pos.offsetMs / Math.max(1, pos.durationMs));
          }
        },
        onCoverPalette: (palette) => {
          this.coverPalette = palette;
          if (this.usesWordfx()) this.configureWorker();
        },
      });
    } catch (err) {
      this.previewError = err instanceof Error ? err.message : 'Preview unavailable';
    }
  }

  detachCanvas(): void {
    this.client?.dispose();
    this.client = null;
    this.previewReady = false;
  }

  private buildActiveFxPlan(look: LookState): FxPlanData | null {
    if (!preferences.value.wordfxExperimental || !this.project || this.syncQuality !== 'syllable') {
      return null;
    }
    return this.wordfx.buildPlan({
      lyrics: this.project.lyrics,
      title: this.project.title,
      artist: this.project.artist,
      palette: this.coverPalette,
      fx: look.fx,
      audio: this.audio,
      audioOffsetMs: this.project.audioOffsetMs,
    });
  }

  private usesWordfx(): boolean {
    return (
      preferences.value.wordfxExperimental ||
      this.oleajeStore.enabled ||
      this.visualization.mode !== 'standard'
    );
  }

  private renderOptions(look: LookState): {
    visualization: Visualization;
    fxPlan: FxPlanData | null;
  } {
    const { mode, chromaColors, atmosphere } = this.visualization;
    const fxPlan = mode === 'chroma' ? null : this.buildActiveFxPlan(look);
    const project = this.project;
    if (!project) return { visualization: { mode }, fxPlan };
    const overrides = readProjectOleaje(project.editor);
    // Standard needs only the Oleaje switch; the WordFX visuals still follow the experimental setting.
    if (mode === 'standard' && (!this.oleajeStore.enabled || this.syncQuality === 'static')) {
      return { visualization: { mode }, fxPlan };
    }
    // Without an active WordFX plan the semantic plan only matches word categories, at full strength like Chroma.
    const semantic =
      fxPlan ??
      this.wordfx.buildPlan({
        lyrics: project.lyrics,
        title: project.title,
        artist: project.artist,
        palette: this.coverPalette,
        fx: { fxIntensity: 1, adaptBg: false },
        audio: this.audio,
        audioOffsetMs: project.audioOffsetMs,
      });
    const kinetic =
      this.syncQuality === 'static'
        ? {}
        : buildKineticPlan(
            project.lyrics,
            semantic,
            'lyric-semantics',
            project.track?.id ?? `${project.title}|${project.artist}`,
            { store: this.oleajeStore, overrides },
          );
    return mode === 'chroma'
      ? { visualization: { mode, colors: chromaColors, kinetic, atmosphere }, fxPlan: semantic }
      : { visualization: { mode, kinetic }, fxPlan };
  }

  private effectiveParams(params: Params): Params {
    if (
      (this.visualization.mode === 'chroma' || this.oleajeStore.enabled) &&
      systemReducesMotion()
    ) {
      params = { ...params, reduce: true };
    }
    if (this.syncQuality === 'static') {
      return { ...params, float: false, vib: false, emph: false, motion: 'clasico' };
    }
    if (this.syncQuality === 'line') {
      return { ...params, vib: false, emph: false };
    }
    return params;
  }

  /** Slider drags fire many inputs per frame; plans are rebuilt and cloned to the worker once per frame. */
  private scheduleConfigure(): void {
    if (this.configureRaf !== null) return;
    this.configureRaf = requestAnimationFrame(() => {
      this.configureRaf = null;
      this.configureWorker();
    });
  }

  private configureWorker(): void {
    if (this.configureRaf !== null) {
      cancelAnimationFrame(this.configureRaf);
      this.configureRaf = null;
    }
    if (!this.project || !this.lyricsSpec) return;
    if (!this.client || !this.previewReady) {
      this.chromaFxPlan =
        this.visualization.mode === 'chroma' ? this.renderOptions(this.look).fxPlan : null;
      return;
    }
    const [rangeStartMs, rangeEndMs] = clipRangeMs(this.project, this.first, this.last);
    this.durationMs = Math.max(1, rangeEndMs - rangeStartMs);
    const activeFx = preferences.value.wordfxExperimental && this.syncQuality === 'syllable';
    const { width, height } = this.previewDimensions;
    const render = this.renderOptions(this.look);
    this.chromaFxPlan = render.visualization.mode === 'chroma' ? render.fxPlan : null;
    this.client.configure({
      projectRevision: this.projectRevision,
      width,
      height,
      lyrics: this.lyricsSpec,
      coverBytes: this.coverBytes,
      demoCoverLabel:
        this.project.title === 'Marea de luz' && this.project.artist === 'Demo · letra original',
      params: this.effectiveParams(this.look.params),
      style: this.look.style,
      rangeStartMs,
      rangeEndMs,
      ...render,
      fxDebug: activeFx && this.fxDebug && this.visualization.mode !== 'chroma',
    });
  }

  private isAudioMaster(): boolean {
    return this.audioSource === 'local' && this.audio !== null;
  }

  async togglePlaying(): Promise<void> {
    if (!this.project || !this.previewReady) return;
    if (this.playing) {
      this.pausePlayback();
      return;
    }
    const [rangeStartMs, rangeEndMs] = clipRangeMs(this.project, this.first, this.last);
    this.cancelScheduledThumbs();
    this.playing = true;
    player.setPlaying(true);

    if (this.isAudioMaster() && this.audio) {
      await this.audioClock.play(
        this.audio,
        rangeStartMs,
        rangeEndMs,
        this.offsetMs,
        this.project.audioOffsetMs,
      );
      if (!this.stillPlaying()) return;
      this.client?.setPlaying(true, 'audio', this.offsetMs);
      this.startAudioLoop();
    } else {
      this.client?.setPlaying(true, 'solo', this.offsetMs);
    }
  }

  /**
   * Play can start in solo mode while the audio is still decoding. When the audio becomes available
   * mid-playback, `isAudioMaster()` flips without anyone starting the clock or the loop: the bar
   * freezes (worker positions are ignored from then on) and the sound never starts. Join it here.
   */
  private async joinAudioIfPlaying(): Promise<void> {
    if (!this.playing || !this.isAudioMaster() || !this.project || !this.audio) return;
    const [rangeStartMs, rangeEndMs] = clipRangeMs(this.project, this.first, this.last);
    await this.audioClock.play(
      this.audio,
      rangeStartMs,
      rangeEndMs,
      this.offsetMs,
      this.project.audioOffsetMs,
    );
    if (!this.stillPlaying()) return;
    this.client?.setPlaying(true, 'audio', this.offsetMs);
    this.startAudioLoop();
  }

  /** `playing` can change across an await (a pause), which control-flow narrowing cannot see. */
  private stillPlaying(): boolean {
    return this.playing;
  }

  pausePlayback(): void {
    if (!this.playing) return;
    this.playing = false;
    player.setPlaying(false);
    if (this.isAudioMaster()) {
      this.offsetMs = Math.min(this.durationMs, this.audioClock.pause());
    }
    this.stopAudioLoop();
    this.client?.setPlaying(false, this.isAudioMaster() ? 'audio' : 'solo', this.offsetMs);
    this.scheduleMissingThumbs(200);
  }

  private startAudioLoop(): void {
    this.stopAudioLoop();
    const tick = (): void => {
      if (!this.playing || !this.isAudioMaster() || !this.project || !this.audio) return;
      const pos = this.audioClock.currentClipOffsetMs();
      if (pos >= this.durationMs) {
        this.offsetMs = 0;
        const [r0, r1] = clipRangeMs(this.project, this.first, this.last);
        void this.audioClock.play(this.audio, r0, r1, 0, this.project.audioOffsetMs);
        this.client?.seek(0);
        player.setProgress(0);
      } else {
        this.offsetMs = pos;
        this.client?.sendAudioClock(pos);
        player.setProgress(pos / Math.max(1, this.durationMs));
      }
      this.audioRafId = requestAnimationFrame(tick);
    };
    this.audioRafId = requestAnimationFrame(tick);
  }

  private stopAudioLoop(): void {
    if (this.audioRafId !== null) {
      cancelAnimationFrame(this.audioRafId);
      this.audioRafId = null;
    }
  }

  private stopAudioPlayback(): void {
    this.stopAudioLoop();
    this.audioClock.pause();
  }

  scrubTo(nextOffsetMs: number): void {
    const clamped = Math.max(0, Math.min(this.durationMs, nextOffsetMs));
    this.offsetMs = clamped;
    player.setProgress(clamped / Math.max(1, this.durationMs));
    this.pendingScrubMs = clamped;
    this.scrubTimer ??= setTimeout(() => {
      this.scrubTimer = null;
      if (this.pendingScrubMs !== null) {
        this.client?.seek(this.pendingScrubMs);
        this.pendingScrubMs = null;
      }
    }, SCRUB_THROTTLE_MS);
  }

  flushScrub(nextOffsetMs: number): void {
    if (this.scrubTimer !== null) {
      clearTimeout(this.scrubTimer);
      this.scrubTimer = null;
    }
    this.pendingScrubMs = null;
    const clamped = Math.max(0, Math.min(this.durationMs, nextOffsetMs));
    this.offsetMs = clamped;
    player.setProgress(clamped / Math.max(1, this.durationMs));
    this.client?.seek(clamped);
    if (this.playing && this.isAudioMaster() && this.project && this.audio) {
      const [r0, r1] = clipRangeMs(this.project, this.first, this.last);
      void this.audioClock.play(this.audio, r0, r1, clamped, this.project.audioOffsetMs);
    }
  }

  selectVerse(row: number, shiftKey: boolean): void {
    if (!this.project) return;
    const n = this.project.lyrics.lines.length;
    if (row < 0 || row >= n) return;
    if (shiftKey) {
      this.first = Math.min(this.anchor, row);
      this.last = Math.max(this.anchor, row);
    } else {
      this.anchor = row;
      this.first = row;
      this.last = row;
    }
    this.onRangeChanged(true);
  }

  setVerseRange(first: number, last: number): void {
    if (!this.project) return;
    const n = this.project.lyrics.lines.length;
    if (n <= 0) return;
    const lo = Math.max(0, Math.min(n - 1, Math.trunc(Math.min(first, last))));
    const hi = Math.max(lo, Math.min(n - 1, Math.trunc(Math.max(first, last))));
    if (lo === this.first && hi === this.last) return;
    this.first = lo;
    this.last = hi;
    this.onRangeChanged(true);
  }

  extendVerseRange(deltaStart: number, deltaEnd: number): void {
    if (!this.project) return;
    const n = this.project.lyrics.lines.length;
    const nextFirst = Math.max(0, Math.min(this.last, this.first + deltaStart));
    const nextLast = Math.max(nextFirst, Math.min(n - 1, this.last + deltaEnd));
    if (nextFirst === this.first && nextLast === this.last) return;
    this.first = nextFirst;
    this.last = nextLast;
    this.onRangeChanged(true);
  }

  playFromVerse(row: number): void {
    if (!this.project) return;
    if (row < this.first || row > this.last) return;
    const line = this.project.lyrics.lines[row];
    if (!line) return;
    const [r0] = clipRangeMs(this.project, this.first, this.last);
    this.flushScrub(Math.max(0, line.start - r0));
    if (!this.playing) void this.togglePlaying();
  }

  private onRangeChanged(seekToStart: boolean): void {
    if (!this.project) return;
    const [r0, r1] = clipRangeMs(this.project, this.first, this.last);
    this.durationMs = Math.max(1, r1 - r0);
    if (seekToStart) this.offsetMs = 0;
    this.client?.setRange(r0, r1, seekToStart);
    if (this.playing && this.isAudioMaster() && this.audio) {
      void this.audioClock.play(this.audio, r0, r1, this.offsetMs, this.project.audioOffsetMs);
    }
    this.markDirty();
  }

  setHoverRange(range: readonly [number, number] | null): void {
    this.hoverRange = range;
  }

  setFxDebug(on: boolean): void {
    if (this.fxDebug === on) return;
    this.fxDebug = on;
    this.configureWorker();
  }

  refreshWordfx(enabled: boolean): void {
    if (!enabled) this.fxDebug = false;
    this.configureWorker();
  }

  setExportOptions(opts: EditorExportOptions): void {
    this.exportOptions = opts;
  }

  get visualizationFormat(): ExportFormatId {
    return this.visualization.chromaFormat;
  }

  get previewDimensions(): { width: number; height: number } {
    if (this.visualization.mode === 'standard') return { width: PREVIEW_W, height: PREVIEW_H };
    const { width, height } = EXPORT_PRESETS[this.visualizationFormat];
    return { width: width / 2, height: height / 2 };
  }

  get previewPending(): boolean {
    const { width, height } = this.previewDimensions;
    return (
      this.presented?.mode !== this.visualization.mode ||
      this.presented.width !== width ||
      this.presented.height !== height
    );
  }

  setVisualization(mode: VisualizationMode): void {
    if (mode === this.visualization.mode) return;
    this.previewError = '';
    this.updateVisualization({ mode });
  }

  setPreviewVisible(visible: boolean): void {
    const offset =
      this.playing && this.isAudioMaster() ? this.audioClock.currentClipOffsetMs() : this.offsetMs;
    this.client?.setVisible(visible, Math.min(this.durationMs, offset));
  }

  setVisualizationFormat(format: ExportFormatId): void {
    if (this.visualization.mode === 'standard' || format === this.visualizationFormat) return;
    this.updateVisualization({ chromaFormat: format });
  }

  get detectedAtmosphereMood(): ReturnType<typeof readMood> {
    return readMood(this.chromaFxPlan);
  }

  get songTimeSeconds(): number {
    if (!this.project) return 0;
    return (clipRangeMs(this.project, this.first, this.last)[0] + this.offsetMs) / 1000;
  }

  seekSongSeconds(time: number): void {
    if (this.project)
      this.flushScrub(time * 1000 - clipRangeMs(this.project, this.first, this.last)[0]);
  }

  get atmosphereIntensity(): { values: Float32Array; hasAudio: boolean } {
    const plan = this.chromaFxPlan;
    const lyrics = this.lyricsSpec;
    const rmsLen = plan?.rms.length ?? 0;
    const rmsRate = plan?.rmsRate ?? 0;
    const audioOffsetMs = plan?.audioOffsetMs ?? 0;
    const cached = this.intensityCache;
    if (
      cached?.lyrics === lyrics &&
      cached.audio === this.audio &&
      cached.rmsLen === rmsLen &&
      cached.rmsRate === rmsRate &&
      cached.audioOffsetMs === audioOffsetMs
    ) {
      return cached.result;
    }
    const result = {
      values: buildIntensity(lyrics ?? { lines: [] }, plan),
      hasAudio: rmsLen > 0,
    };
    this.intensityCache = {
      lyrics,
      audio: this.audio,
      rmsLen,
      rmsRate,
      audioOffsetMs,
      result,
    };
    return result;
  }

  setAtmosphere(patch: Partial<AtmosphereOptions>): void {
    this.updateVisualization({
      atmosphere: parseAtmosphereOptions({ ...this.visualization.atmosphere, ...patch }),
    });
  }

  useChromaArtworkColors(): void {
    const background: Rgb = (this.coverBytes ? this.coverPalette[0] : undefined) ?? [255, 185, 143];
    const white: Rgb = [255, 255, 255];
    const black: Rgb = [0, 0, 0];
    const lyrics = contrastRatio(white, background) >= 4.5 ? white : black;
    this.updateVisualization({
      chromaColors: { ...this.visualization.chromaColors, background, lyrics, accent: null },
    });
  }

  resetChromaColors(): void {
    this.updateVisualization({ chromaColors: {} });
  }

  private updateVisualization(patch: Partial<VisualizationSettings>): void {
    this.visualization = { ...this.visualization, ...patch };
    this.scheduleConfigure();
    this.markDirty();
  }

  suggestHooksFor(targetsS: readonly number[]): {
    results: Record<number, readonly HookSuggestion[]>;
    usedAudio: boolean;
  } {
    if (!this.project) return { results: {}, usedAudio: false };
    const { analysis } = this.wordfx.getAudioFeatures(this.audio);
    const fxCounts =
      preferences.value.wordfxExperimental && this.syncQuality === 'syllable'
        ? this.wordfx.fxCounts(this.project.lyrics)
        : null;
    const map = suggestHooks(this.project.lyrics, {
      title: this.project.title,
      targetsS,
      analysis,
      audioOffsetMs: this.project.audioOffsetMs,
      fxCounts,
      outroMs: this.exportOptions.outroMs,
    });
    const results: Record<number, readonly HookSuggestion[]> = {};
    for (const [k, list] of map.entries()) results[k] = list;
    return { results, usedAudio: analysis !== null };
  }

  updateLook(patch: Partial<LookState>): void {
    this.look = { ...this.look, ...patch };
    this.scheduleConfigure();
    this.markDirty();
  }

  updateMetadata(title: string, artist: string): void {
    if (!this.project) return;
    this.project.title = title;
    this.project.artist = artist;
    this.look = {
      ...this.look,
      style: { ...this.look.style, title, artist },
    };
    this.updatePlayerTrack();
    this.configureWorker();
    this.markDirty();
  }

  private updatePlayerTrack(): void {
    if (!this.project) return;
    player.updateTrack({
      title: this.project.title || i18n.m.editor.untitled,
      artist: this.project.artist,
      tone: toneFor(this.project.title, this.project.artist),
      coverPngB64: this.coverBytes ? this.project.coverPngB64 : '',
      coverUrl: this.project.track?.coverUrl ?? null,
    });
  }

  async setCoverFile(file: File): Promise<void> {
    if (!this.project) return;
    const project = this.project;
    const token = ++this.coverToken;
    const isCurrent = () =>
      token === this.coverToken && this.project === project && session.project === project;
    let bmp: ImageBitmap;
    try {
      bmp = await createImageBitmap(file);
    } catch {
      if (isCurrent()) notifications.show(i18n.m.editor.background.badCover, 'error');
      return;
    }
    if (!isCurrent()) {
      bmp.close();
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bmp.close();
      notifications.show(i18n.m.editor.background.badCover, 'error');
      return;
    }
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/png');
    });
    if (!isCurrent()) return;
    if (!pngBlob) {
      notifications.show(i18n.m.editor.background.badCover, 'error');
      return;
    }
    const bytes = new Uint8Array(await pngBlob.arrayBuffer());
    if (!isCurrent()) return;
    if (!isCoverSizeAllowed(bytes)) {
      notifications.show(i18n.m.editor.background.badCover, 'error');
      return;
    }
    let bin = '';
    for (const byte of bytes) bin += String.fromCharCode(byte);
    this.project.coverPngB64 = btoa(bin);
    this.coverBytes = bytes;
    this.coverPalette = [];
    this.updatePlayerTrack();
    this.configureWorker();
    this.markDirty();
  }

  setAudioSource(mode: AudioSourceMode): void {
    if (this.audioSource === mode) return;
    const wasPlaying = this.playing;
    if (wasPlaying) this.pausePlayback();
    this.audioSource = mode;
    this.markDirty();
    if (wasPlaying) void this.togglePlaying();
  }

  async setAudioFile(file: File): Promise<void> {
    if (!this.project) return;
    const wasPlaying = this.playing;
    if (wasPlaying) this.pausePlayback();
    this.audioLoading = true;
    this.audioMissing = false;
    try {
      const buf = await file.arrayBuffer();
      const decoded = await decodeAudioBytes(buf, file.name);
      if (this.projectId && opfsAvailable()) {
        await writeFile(['audio'], this.projectId, file);
      }
      this.project.audioPath = file.name;
      this.project.audioOffsetMs = 0;
      this.audio = decoded;
      this.audioSource = 'local';
      this.audioClock.setAudio(decoded);
      if (this.usesWordfx()) this.configureWorker();
      void this.joinAudioIfPlaying();
      this.markDirty();
    } catch (error) {
      notifications.show(describeError(i18n.m, error), 'error');
    } finally {
      this.audioLoading = false;
    }
  }

  setAudioOffset(offsetMs: number): void {
    if (!this.project) return;
    this.project.audioOffsetMs = offsetMs;
    this.audioClock.updateOffset(offsetMs);
    if (this.usesWordfx()) this.configureWorker();
    this.markDirty();
  }

  applyCorriente(entry: PresetEntry, sections: readonly PresetSection[]): void {
    this.setLook(applyPreset(entry.preset, this.look, sections), entry.name);
    if (entry.missingFont) {
      notifications.show(i18n.m.editor.style.missingFont(entry.missingFont), 'info');
    }
  }

  private setLook(look: LookState, preset: string): void {
    this.appliedPreset = preset;
    this.look = look;
    this.configureWorker();
    this.markDirty();
  }

  /** Back to the default look for this song; verse range, audio and title/artist are kept. Undo is offered. */
  resetLook(): void {
    if (!this.project) return;
    const { look } = restoreEditorState({ ...this.project, editor: {} }, systemReducesMotion());
    const previous = { look: this.look, preset: this.appliedPreset };
    this.setLook(look, '');
    notifications.show(i18n.m.editor.resetDone, 'ok', {
      action: {
        label: i18n.m.editor.undo,
        onClick: () => {
          this.setLook(previous.look, previous.preset);
        },
      },
    });
  }

  captureCurrentPreset(name: string, description = '') {
    return capturePreset(this.look, name, description);
  }

  async refreshPresets(): Promise<void> {
    this.presets = await presetStore.list();
    this.scheduleMissingThumbs(100);
  }

  enqueueHook(
    suggestion: HookSuggestion,
    override?: { readonly look: LookState; readonly presetName: string },
  ): boolean {
    const mode = this.exportOptions.mode === 'lyrics' ? 'lyrics' : 'song';
    return this.enqueueClipRange(
      { ...this.exportOptions, mode },
      suggestion.first,
      suggestion.last,
      suggestion.startMs,
      suggestion.endMs,
      override?.look ?? this.look,
      override?.presetName ?? this.appliedPreset,
    );
  }

  enqueueExport(options: EditorExportOptions): boolean {
    if (!this.project) return false;
    const isFull = options.mode === 'full';
    let startMs: number;
    let endMs: number;
    if (isFull) {
      startMs = 0;
      endMs = this.audio
        ? Math.max(
            1000,
            (this.audio.left.length / this.audio.sampleRate) * 1000 - this.project.audioOffsetMs,
          )
        : clipRangeMs(this.project, 0, Math.max(0, this.project.lyrics.lines.length - 1))[1];
      return this.enqueueClipRange(
        options,
        null,
        null,
        startMs,
        endMs,
        this.look,
        this.appliedPreset,
      );
    }
    const lines = this.project.lyrics.lines;
    const [lo, hi] = clampVerseRange(this.first, this.last, lines.length);
    const slice = lines.slice(lo, hi + 1);
    const head = slice[0];
    if (head) {
      const maxEnd = slice.reduce((acc, line) => Math.max(acc, line.end), head.end);
      startMs = head.start;
      endMs = Math.max(head.start + 1, maxEnd + options.outroMs);
    } else {
      startMs = 0;
      endMs = options.outroMs;
    }
    return this.enqueueClipRange(options, lo, hi, startMs, endMs, this.look, this.appliedPreset);
  }

  private enqueueClipRange(
    options: EditorExportOptions,
    first: number | null,
    last: number | null,
    startMs: number,
    endMs: number,
    look: LookState,
    presetLabel: string,
  ): boolean {
    if (!this.project || !this.lyricsSpec) return false;
    const isFull = options.mode === 'full';
    const needsAudio = options.mode !== 'lyrics';
    if (needsAudio && !this.audio) {
      notifications.show(describeError(i18n.m, new ExportError('noAudioLoaded')), 'error');
      return false;
    }

    let audioSamples: { left: Float32Array; right: Float32Array } | null = null;
    if (needsAudio && this.audio) {
      audioSamples = slicePaddedSegment(
        this.audio,
        startMs,
        endMs,
        this.project.audioOffsetMs,
        150,
      );
      if (!isFull) {
        applyAudioFadeOut(
          audioSamples.left,
          audioSamples.right,
          options.outroMs,
          this.audio.sampleRate,
        );
      }
    }

    this.pausePlayback();
    const spec = EXPORT_PRESETS[options.format];
    const m = i18n.m.editor.exportBar;
    const label = m.summary(
      m.modes[options.mode],
      first === null ? null : first + 1,
      last === null ? null : last + 1,
      m.resolutions[options.format],
    );
    const fileName = clipFilename(
      this.project.artist,
      this.project.title,
      first,
      last,
      presetLabel,
    );
    const demoCoverLabel =
      this.project.title === 'Marea de luz' && this.project.artist === 'Demo · letra original';
    exportQueue.enqueue({
      title: this.project.title,
      artist: this.project.artist,
      label,
      fileName,
      lyrics: this.lyricsSpec,
      coverBytes: this.coverBytes,
      demoCoverLabel,
      params: this.effectiveParams(look.params),
      style: look.style,
      startMs,
      endMs,
      width: spec.width,
      height: spec.height,
      marker: options.marker,
      audioSamples,
      audioSampleRate: this.audio ? this.audio.sampleRate : EXPORT_AUDIO_RATE,
      ...this.renderOptions(look),
    });
    return true;
  }

  private cancelScheduledThumbs(): void {
    this.thumbToken += 1;
    if (this.thumbTimer !== null) {
      clearTimeout(this.thumbTimer);
      this.thumbTimer = null;
    }
  }

  private scheduleMissingThumbs(delayMs: number): void {
    if (this.playing || !this.client || !this.previewReady) return;
    if (this.thumbTimer !== null) clearTimeout(this.thumbTimer);
    this.thumbTimer = setTimeout(() => {
      this.thumbTimer = null;
      if (!this.playing) void this.renderMissingThumbs();
    }, delayMs);
  }

  private shouldStopThumbs(token: number): boolean {
    return token !== this.thumbToken || this.playing;
  }

  private async renderMissingThumbs(): Promise<void> {
    if (!this.client || !this.previewReady || this.presets.length === 0 || this.playing) return;
    const token = ++this.thumbToken;
    const lyrics = demoLyrics();
    const urls: Record<string, string> = { ...this.thumbUrls };

    for (const entry of this.presets) {
      if (this.shouldStopThumbs(token)) return;
      if (urls[entry.name]) continue;
      const sig = await presetSignature(entry.preset);
      let png = await presetStore.getThumb(sig);
      if (!png) {
        if (this.shouldStopThumbs(token)) return;
        const applied = applyPreset(entry.preset, {
          style: { ...defaultStyle(), title: 'Marea de luz', artist: 'Demo', wmText: '' },
          params: defaultParams(),
          background: defaultBackgroundFields(),
          fx: defaultFxSettings(),
        });
        try {
          png = await this.client.renderThumb({
            id: `${entry.name}-${sig}`,
            lyrics,
            params: applied.params,
            style: applied.style,
            width: THUMB_W,
            height: THUMB_H,
            tMs: THUMB_T_MS,
          });
          await presetStore.putThumb(sig, png);
        } catch {
          continue;
        }
        // Yield briefly between uncached thumbnails so playback/scrub interactions win the worker.
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (this.shouldStopThumbs(token)) return;
      urls[entry.name] = URL.createObjectURL(new Blob([png.slice().buffer], { type: 'image/png' }));
      this.thumbUrls = { ...urls };
    }
  }

  private markDirty(): void {
    if (!this.project) return;
    const oleaje = readProjectOleaje(this.project.editor);
    if (oleaje.defaultPreset) this.project.editor = writeProjectOleaje(this.project.editor, oleaje);
    this.project.editor = serializeEditorState(this.project.editor, {
      first: this.first,
      last: this.last,
      look: this.look,
      audioSource: this.audioSource,
      preset: this.appliedPreset,
    });
    Object.assign(this.project.editor, serializeVisualization(this.visualization));
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.flushSave();
    }, SAVE_DEBOUNCE_MS);
  }

  /** Persists the pending edit (project + last-used look) now; also used on dispose so quick exits lose nothing. */
  private flushSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const proj = this.project;
    if (!proj || session.project !== proj) return;
    const storage = browserStorage();
    if (storage) saveLastLook(storage, proj.editor);
    if (this.projectId) void projectStore.save(proj, this.projectId).then(() => library.refresh());
  }

  closeProject(): void {
    this.coverToken += 1;
    this.loadToken += 1;
    this.stopAudioPlayback();
    this.playing = false;
    this.client?.setPlaying(false, 'solo', this.offsetMs);
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.project = null;
    this.projectId = null;
    this.lyricsSpec = null;
    this.chromaFxPlan = null;
    this.intensityCache = null;
  }

  dispose(): void {
    this.coverToken += 1;
    this.loadToken += 1;
    this.cancelScheduledThumbs();
    this.stopAudioPlayback();
    if (this.scrubTimer !== null) {
      clearTimeout(this.scrubTimer);
      this.scrubTimer = null;
    }
    if (this.saveTimer !== null) this.flushSave();
    if (this.configureRaf !== null) cancelAnimationFrame(this.configureRaf);
    this.configureRaf = null;
    this.client?.dispose();
    this.client = null;
    this.audioClock.dispose();
    for (const url of Object.values(this.thumbUrls)) URL.revokeObjectURL(url);
    this.thumbUrls = {};
    player.clearHandler();
    if (session.id === this.projectId && this.playing) {
      player.setPlaying(false);
    }
  }
}
