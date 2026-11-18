import { lineText, type Line } from '@/engine/lyrics';
import { lyricsKind } from '@/features/lyrics/model';
import { restoreEditorState, restoreProjectLook } from '@/features/projects/editorLook';
import {
  isReferenceOnly,
  isReferenceProject,
  type StoredProject,
} from '@/features/projects/reference';
import type { Rgb } from '@/render/style';
import { crc32Utf8 } from '@/shared/pycompat';

/** Number of placeholder cover palettes in the design tokens. */
export const COVER_TONES = 6;
/** Lyric lines shown on a library thumbnail (the one before, the one sung, the one after). */
const PREVIEW_LINES = 3;
const PREVIEW_LINE_LIMIT = 160;

export interface ProjectPreviewLook {
  align: number;
  fontFrac: number;
  textRgb: Rgb;
  blur: number;
  veil: number;
  saturation: number;
  hasArtwork: boolean;
}

/** What the library shows about a saved project; small, so listing it is cheap. */
export interface ProjectMeta {
  id: string;
  title: string;
  artist: string;
  /** ms since the epoch */
  updatedAt: number;
  kind: 'syllable' | 'line';
  lineCount: number;
  /** Index into the placeholder cover palettes, until real artwork is drawn. */
  tone: number;
  /** A few consecutive lines of the lyrics, for the thumbnail. */
  preview: string[];
  /** Older records derive these fields from the saved project when viewed. */
  previewLook?: ProjectPreviewLook;
}

function previewLines(lines: readonly Line[], first: number, last: number): string[] {
  const texts: string[] = [];
  for (let index = first; index <= last && texts.length < PREVIEW_LINES + 2; index += 1) {
    const line = lines[index];
    if (!line) break;
    const text = lineText(line);
    if (!text) continue;
    texts.push(
      text.length > PREVIEW_LINE_LIMIT ? `${text.slice(0, PREVIEW_LINE_LIMIT).trimEnd()}…` : text,
    );
  }
  return texts.slice(-PREVIEW_LINES);
}

/** The same song always gets the same palette. */
export function toneFor(title: string, artist: string): number {
  return crc32Utf8(`${title}|${artist}`) % COVER_TONES;
}

export function projectMeta(project: StoredProject, id: string, updatedAt: number): ProjectMeta {
  const reference = isReferenceProject(project);
  const editor = reference ? null : restoreEditorState(project, false);
  const { style, params } = editor?.look ?? restoreProjectLook(project, false);
  let preview: string[] = [];
  if (editor && !reference && !isReferenceOnly(project)) {
    const lines = project.lyrics.lines;
    preview = previewLines(lines, editor.first, editor.last);
    if (!preview.length) preview = previewLines(lines, 0, lines.length - 1);
  }
  return {
    id,
    title: project.title,
    artist: project.artist,
    updatedAt,
    kind: reference ? project.lyricsKind : lyricsKind(project.lyrics),
    lineCount: reference ? project.lineCount : project.lyrics.lines.length,
    tone: toneFor(project.title, project.artist),
    preview,
    previewLook: {
      align: params.align,
      fontFrac: style.fontFrac,
      textRgb: style.textRgb,
      blur: style.bgBlur,
      veil: style.bgVeil,
      saturation: style.bgSat,
      hasArtwork: project.coverPngB64.length > 0,
    },
  };
}
