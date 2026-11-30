import { lyricsKind, type Lyrics } from '@/features/lyrics/model';
import { readProjectOleaje, writeProjectOleaje } from '@/features/kinetic/store';
import { isRecord, type JsonObject } from '@/shared/json';
import type { LyricsDelivery } from '@/shared/lyricsAttribution';
import { crc32Utf8 } from '@/shared/pycompat';
import { clampVerseRange, DEFAULT_VERSES } from './editorLook';
import { DEFAULT_BACKGROUND, DEFAULT_CINEMATIC, type ClipProject } from './project';
import { restoreVisualization, serializeVisualization } from './visualization';

export const REFERENCE_SCHEMA = 'marea.web-reference';
export const REFERENCE_VERSION = 1;

export interface ReferenceProject extends Omit<ClipProject, 'lyrics' | 'extra' | 'reference'> {
  kind: 'reference';
  reference: LyricsDelivery;
  timingSignature: string;
  lineCount: number;
  lyricsKind: 'line' | 'syllable';
}

export type StoredProject = ClipProject | ReferenceProject;

export function isReferenceProject(project: StoredProject): project is ReferenceProject {
  return 'kind' in project;
}

export function isSpicyLyrics(lyrics: Pick<Lyrics, 'source' | 'delivery'>): boolean {
  return (
    lyrics.delivery?.provider === 'spicy' ||
    ['apple_music', 'spicy_lyrics', 'spotify'].includes(lyrics.source.trim().toLowerCase())
  );
}

export type LyricsProviderLabel = 'Spicy Lyrics' | 'LRCLIB';

export function lyricsProviderLabel(
  lyrics: Pick<Lyrics, 'source' | 'delivery'>,
): LyricsProviderLabel | undefined {
  if (isSpicyLyrics(lyrics)) return 'Spicy Lyrics';
  return lyrics.source === 'lrclib' ? 'LRCLIB' : undefined;
}

export function isReferenceOnly(project: StoredProject): boolean {
  return (
    isReferenceProject(project) ||
    project.reference?.provider === 'spicy' ||
    isSpicyLyrics(project.lyrics)
  );
}

/** No text or provider payload participates in the saved selection signature. */
export function timingSignature(lyrics: Lyrics): string {
  const timing = lyrics.lines.map((line) => [
    line.start,
    line.end,
    line.approx,
    line.syllables.map((s) => [s.begin, s.end]),
    line.bg.map((bg) => [bg.start, bg.end, bg.syllables.map((s) => [s.begin, s.end])]),
  ]);
  return crc32Utf8(JSON.stringify(timing)).toString(16);
}

function scalarFields(raw: unknown, template: JsonObject): JsonObject {
  if (!isRecord(raw)) return {};
  const result: JsonObject = {};
  for (const [key, example] of Object.entries(template)) {
    const value = raw[key];
    if (
      typeof value === typeof example &&
      (typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)))
    )
      result[key] = value;
  }
  return result;
}

const STYLE_FIELDS: JsonObject = {
  font_frac: 0,
  bloom: false,
  title: '',
  artist: '',
  font_family: '',
  wm_text: '',
  wm_side: '',
  wm_glyph: false,
  credit: false,
  glow_gain: 0,
  bloom_gain: 0,
  dim_alpha: 0,
  wm_alpha: 0,
  bg_blur: 0,
  bg_veil: 0,
  bg_sat: 0,
  bg_speed: 0,
};
const PARAM_FIELDS: JsonObject = {
  align: 0,
  stagger: 0,
  blurm: 0,
  float: false,
  emph: false,
  scale: false,
  vib: false,
  wob: 0,
  motion: '',
  motion_amt: 0,
  reduce: false,
};

/** Reference files have an allowlist; desktop files retain their opaque round-trip fields. */
export function safeReferenceEditor(raw: unknown): JsonObject {
  const result = scalarFields(raw, { first: 0, last: 0, audio_source: '', preset: '' });
  if (!isRecord(raw)) return result;
  if (typeof raw.style === 'string' && raw.style.length <= 80) result.style = raw.style;
  if (isRecord(raw.style)) {
    const style = scalarFields(raw.style, STYLE_FIELDS);
    for (const key of ['text_rgb', 'glow_rgb']) {
      const rgb = raw.style[key];
      if (
        rgb === null ||
        (Array.isArray(rgb) &&
          rgb.length === 3 &&
          rgb.every((v) => typeof v === 'number' && Number.isFinite(v)))
      )
        style[key] = rgb;
    }
    result.style = style;
  }
  if (isRecord(raw.params)) result.params = scalarFields(raw.params, PARAM_FIELDS);
  if (isRecord(raw.fx))
    result.fx = scalarFields(raw.fx, { enabled: false, fx_intensity: 0, adapt_bg: false });
  const visualization = serializeVisualization(restoreVisualization(raw));
  if (isRecord(raw.lyrics_visualization))
    result.lyrics_visualization = visualization.lyrics_visualization;
  if (isRecord(raw.chroma_colors)) result.chroma_colors = visualization.chroma_colors;
  if (isRecord(raw.chroma_atmosphere)) result.chroma_atmosphere = visualization.chroma_atmosphere;
  const oleaje = readProjectOleaje(raw);
  if (isRecord(raw.oleaje) || oleaje.defaultPreset) return writeProjectOleaje(result, oleaje);
  return result;
}

export function safeReferenceBackground(raw: unknown): JsonObject {
  return scalarFields(raw, DEFAULT_BACKGROUND);
}

export function safeReferenceCinematic(raw: unknown): JsonObject {
  const result = scalarFields(raw, DEFAULT_CINEMATIC);
  if (isRecord(raw) && isRecord(raw.default_treatment)) {
    result.default_treatment = scalarFields(
      raw.default_treatment,
      DEFAULT_CINEMATIC.default_treatment as JsonObject,
    );
  }
  return result;
}

export function toReferenceProject(project: ClipProject): ReferenceProject {
  const reference = project.reference ??
    project.lyrics.delivery ?? { provider: 'spicy' as const, trackId: project.track?.id ?? '' };
  return {
    kind: 'reference',
    title: project.title,
    artist: project.artist,
    coverPngB64: project.coverPngB64,
    source: '',
    track: project.track
      ? {
          id: project.track.id,
          title: project.track.title,
          artists: [...project.track.artists],
          album: project.track.album,
          durationMs: project.track.durationMs,
          coverUrl: project.track.coverUrl,
          uri: project.track.uri,
        }
      : null,
    audioPath: project.audioPath,
    audioOffsetMs: project.audioOffsetMs,
    reference: {
      provider: 'spicy',
      trackId: reference.trackId.length > 0 ? reference.trackId : (project.track?.id ?? ''),
    },
    timingSignature: timingSignature(project.lyrics),
    lineCount: project.lyrics.lines.length,
    lyricsKind: lyricsKind(project.lyrics),
    cinematic: safeReferenceCinematic(project.cinematic),
    background: safeReferenceBackground(project.background),
    editor: safeReferenceEditor(project.editor),
  };
}

export function hydrateReference(
  reference: ReferenceProject,
  lyrics: Lyrics,
): { project: ClipProject; selectionReset: boolean } {
  const selectionReset = reference.timingSignature !== timingSignature(lyrics);
  const editor = safeReferenceEditor(reference.editor);
  const first = selectionReset ? 0 : typeof editor.first === 'number' ? editor.first : 0;
  const last = selectionReset
    ? DEFAULT_VERSES - 1
    : typeof editor.last === 'number'
      ? editor.last
      : DEFAULT_VERSES - 1;
  [editor.first, editor.last] = clampVerseRange(first, last, lyrics.lines.length);
  return {
    selectionReset,
    project: {
      title: reference.title,
      artist: reference.artist,
      coverPngB64: reference.coverPngB64,
      source: '',
      track: reference.track,
      audioPath: reference.audioPath,
      audioOffsetMs: reference.audioOffsetMs,
      lyrics,
      reference: reference.reference,
      cinematic: reference.cinematic,
      background: reference.background,
      editor,
      extra: {},
    },
  };
}
