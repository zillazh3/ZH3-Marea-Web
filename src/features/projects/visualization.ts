import type { Rgb } from '@/engine/wordfx/fxtypes';
import { EXPORT_PRESETS, type ExportFormatId } from '@/export/presets';
import { parseAtmosphereOptions, type AtmosphereOptions } from '@/render/chroma/atmosphere-options';
import type { ChromaColors, VisualizationMode } from '@/render/visualization';
import { isRecord, type JsonObject } from '@/shared/json';

export interface VisualizationSettings {
  readonly mode: VisualizationMode;
  readonly chromaFormat: ExportFormatId;
  readonly chromaColors: ChromaColors;
  readonly atmosphere: AtmosphereOptions;
}

function readFormat(value: unknown, fallback: ExportFormatId): ExportFormatId {
  if (typeof value === 'string' && Object.hasOwn(EXPORT_PRESETS, value)) {
    return value as ExportFormatId;
  }
  return fallback;
}

function readRgb(raw: unknown): Rgb | undefined {
  if (!Array.isArray(raw) || raw.length !== 3) return undefined;
  const channels: unknown[] = raw;
  const [r, g, b] = channels;
  if (!channels.every((c) => typeof c === 'number' && Number.isInteger(c) && c >= 0 && c <= 255)) {
    return undefined;
  }
  return [r as number, g as number, b as number];
}

export function restoreVisualization(editor: JsonObject): VisualizationSettings {
  const raw = isRecord(editor.lyrics_visualization) ? editor.lyrics_visualization : {};
  const colors = isRecord(editor.chroma_colors) ? editor.chroma_colors : {};
  const background = readRgb(colors.background);
  const lyrics = readRgb(colors.lyrics);
  const accent = colors.accent === null ? null : readRgb(colors.accent);
  return {
    mode: raw.mode === 'chroma' ? 'chroma' : 'standard',
    chromaFormat: readFormat(raw.chroma_format, 'square'),
    atmosphere: parseAtmosphereOptions(editor.chroma_atmosphere),
    chromaColors: {
      ...(background && { background }),
      ...(lyrics && { lyrics }),
      ...(accent !== undefined && { accent }),
      ...(typeof colors.invert === 'boolean' && { invert: colors.invert }),
    },
  };
}

export function serializeVisualization(settings: VisualizationSettings): JsonObject {
  const { mode, chromaFormat, chromaColors, atmosphere } = settings;
  return {
    lyrics_visualization: {
      mode,
      chroma_format: chromaFormat,
    },
    chroma_atmosphere: atmosphere,
    chroma_colors: {
      ...(chromaColors.background && { background: [...chromaColors.background] }),
      ...(chromaColors.lyrics && { lyrics: [...chromaColors.lyrics] }),
      ...(chromaColors.accent !== undefined && {
        accent: chromaColors.accent && [...chromaColors.accent],
      }),
      ...(chromaColors.invert !== undefined && { invert: chromaColors.invert }),
    },
  };
}
