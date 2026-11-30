import { DEFAULT_ASSIGNMENTS } from '@/engine/kinetic/presets';
import { clampParams } from '@/engine/kinetic/params';
import { lineText, wordGroups, type Lyrics } from '@/engine/lyrics';
import type { FxPlanData } from '@/engine/wordfx/fxtypes';
import type { KineticAssignment, KineticPlanData } from '@/render/visualization';
import {
  defaultOleajeStore,
  getOleajePreset,
  type OleajeStore,
  type OleajeOverrides,
} from '@/features/kinetic/store';
import { seedFor } from './composer';
import { lineKey, trackKey } from './plan';

export interface KineticPlanOptions {
  store?: OleajeStore;
  overrides?: OleajeOverrides | undefined;
}
export function kineticWordKey(line: number, word: number): string {
  return `${String(line)}:${String(word)}`;
}
export function buildKineticPlan(
  lyrics: Lyrics,
  fx: FxPlanData | null,
  presetId: string,
  track: string,
  options: KineticPlanOptions = {},
): KineticPlanData {
  const store = options.store ?? defaultOleajeStore();
  const overrides = options.overrides;
  const seedTrack = trackKey(lyrics, track);
  const assignments: Record<string, KineticAssignment> = {};
  lyrics.lines.forEach((line, i) => {
    const seed = seedFor(seedTrack, lineKey(lineText(line)), 0);
    wordGroups(line.syllables).forEach((group, j) => {
      if (!group.some((syllable) => syllable.end > syllable.begin && syllable.text.trim())) return;
      const key = kineticWordKey(i, j);
      const explicit =
        overrides?.words[key] ?? overrides?.lines[String(i)] ?? overrides?.defaultPreset;
      const selectedId = explicit ?? presetId;
      if (selectedId === 'none') return;
      let preset = getOleajePreset(store, selectedId);
      if (preset?.params.behavior === 'semantic') {
        preset = undefined;
        for (const category of fx?.words[key]?.match.categories ?? []) {
          const id = store.assignments[category] ?? DEFAULT_ASSIGNMENTS[category];
          if (id === 'none') continue;
          const candidate = id ? getOleajePreset(store, id) : undefined;
          const fallbackId = DEFAULT_ASSIGNMENTS[category];
          const resolved =
            candidate ?? (fallbackId ? getOleajePreset(store, fallbackId) : undefined);
          if (resolved && resolved.params.behavior !== 'semantic') {
            preset = resolved;
            break;
          }
        }
      }
      if (preset) {
        const params = clampParams({
          ...preset.params,
          intensity: preset.params.intensity * Math.max(0, Math.min(1.5, fx?.intensity ?? 1)),
        });
        if (params.intensity > 0) assignments[key] = { presetId: preset.id, params, seed };
      }
    });
  });
  return assignments;
}
export function buildStudioKineticPlan(
  lyrics: Lyrics,
  fx: FxPlanData | null,
  track: string,
  store: OleajeStore,
  overrides?: OleajeOverrides,
): KineticPlanData {
  return store.enabled
    ? buildKineticPlan(lyrics, fx, 'lyric-semantics', track, { store, overrides })
    : {};
}
