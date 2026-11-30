import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PARAMS } from '@/engine/kinetic/params';
import type { Lyrics } from '@/engine/lyrics';
import type { FxPlanData } from '@/engine/wordfx/fxtypes';
import {
  addOleajePreset,
  defaultOleajeStore,
  deleteOleajePreset,
  exportOleajePresets,
  importOleajePresets,
  readProjectOleaje,
  readOleajeStore,
  writeOleajeStore,
  writeProjectOleaje,
} from '@/features/kinetic/store';
import { buildKineticPlan, buildStudioKineticPlan } from '@/features/wordfx/kineticPlan';

const lyrics: Lyrics = {
  lines: [
    {
      start: 0,
      end: 1000,
      agent: '',
      bg: [],
      approx: false,
      syllables: [
        { text: 'Marea', begin: 0, end: 500, wordEnd: true },
        { text: 'luz', begin: 500, end: 1000, wordEnd: false },
      ],
    },
  ],
};
const fx = {
  words: {
    '0:0': { match: { categories: ['water'] } },
    '0:1': { match: { categories: ['love'] } },
  },
} as unknown as FxPlanData;
describe('Oleaje store and resolution', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('reads storage safely and reports failed writes without hiding them', () => {
    let text: string | null = null;
    vi.stubGlobal('localStorage', {
      getItem: () => text,
      setItem: (_key: string, value: string) => {
        text = value;
      },
    });
    expect(readOleajeStore().enabled).toBe(false);
    writeOleajeStore({ ...defaultOleajeStore(), enabled: true });
    expect(readOleajeStore().enabled).toBe(true);
    text = '{broken';
    expect(readOleajeStore()).toEqual(defaultOleajeStore());
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('Blocked');
      },
      setItem: () => {
        throw new Error('Full');
      },
    });
    expect(readOleajeStore()).toEqual(defaultOleajeStore());
    expect(() => {
      writeOleajeStore(defaultOleajeStore());
    }).toThrow('Full');
  });
  it('shares configured categories with Chroma even when Standard is disabled', () => {
    const store = { ...defaultOleajeStore(), assignments: { water: 'bass-drop' } };
    expect(buildStudioKineticPlan(lyrics, fx, 'track', store)).toEqual({});
    expect(
      buildKineticPlan(lyrics, fx, 'lyric-semantics', 'track', { store })['0:0']?.presetId,
    ).toBe('bass-drop');
  });
  it('scales authored intensity by the FX plan, while standalone previews use authored intensity', () => {
    const authored = buildKineticPlan(lyrics, null, 'heartbeat', 'track')['0:0']?.params.intensity;
    expect(authored).toBe(1.15);
    expect(
      buildKineticPlan(lyrics, { ...fx, intensity: 0.5 }, 'heartbeat', 'track')['0:0']?.params
        .intensity,
    ).toBe(0.575);
    expect(buildKineticPlan(lyrics, { ...fx, intensity: 0 }, 'heartbeat', 'track')).toEqual({});
  });
  it('resolves word over line, none blocks fallback, and inherit restores categories', () => {
    const options = { overrides: { lines: { '0': 'heartbeat' }, words: { '0:0': 'none' } } };
    const plan = buildKineticPlan(lyrics, fx, 'lyric-semantics', 'track', options);
    expect(plan['0:0']).toBeUndefined();
    expect(plan['0:1']?.presetId).toBe('heartbeat');
    expect(buildKineticPlan(lyrics, fx, 'lyric-semantics', 'track')['0:0']?.presetId).toBe(
      'liquid-motion',
    );
  });
  it('handles semantic categories and unknown explicit ids, preserving spread line timing', () => {
    const store = { ...defaultOleajeStore(), assignments: { water: 'lyric-semantics' } };
    expect(
      buildKineticPlan(lyrics, fx, 'lyric-semantics', 'track', { store })['0:0'],
    ).toBeUndefined();
    expect(buildKineticPlan(lyrics, fx, 'missing', 'track')).toEqual({});
    expect(
      buildKineticPlan(
        { lines: lyrics.lines.map((l) => ({ ...l, approx: true })) },
        fx,
        'heartbeat',
        'track',
      )['0:0']?.presetId,
    ).toBe('heartbeat');
  });
  it('exports desktop snake_case and imports with fresh ids, without mutating existing data', () => {
    const original = addOleajePreset(defaultOleajeStore(), 'Test', {
      ...DEFAULT_PARAMS,
      impStrength: 1.2,
    });
    const text = exportOleajePresets(original);
    expect(text).toContain('imp_strength');
    const imported = importOleajePresets(original, text);
    expect(imported.presets).toHaveLength(2);
    expect(imported.presets[1]?.id).not.toBe(original.presets[0]?.id);
    expect(imported.presets[1]?.params.impStrength).toBe(1.2);
    expect(original.presets).toHaveLength(1);
    expect(() => importOleajePresets(original, '{"schemaVersion":99}')).toThrow();
  });
  it('deletes custom assignments and protects built-ins', () => {
    const store = addOleajePreset(defaultOleajeStore(), 'Test', { ...DEFAULT_PARAMS });
    const id = store.presets[0]?.id;
    if (!id) throw new Error('Missing test preset.');
    expect(deleteOleajePreset({ ...store, assignments: { water: id } }, id).assignments).toEqual(
      {},
    );
    expect(() => deleteOleajePreset(store, 'heartbeat')).toThrow();
  });
  it('keeps project overrides text-free and migrates a legacy explicit preset', () => {
    const editor = {
      other: { keep: true },
      lyrics_visualization: { mode: 'oleaje', oleaje_preset: 'heartbeat' },
    };
    expect(readProjectOleaje(editor).defaultPreset).toBe('heartbeat');
    const saved = writeProjectOleaje(editor, {
      lines: { '0': 'none', bad: 'heartbeat' },
      words: { '0:1': 'inherit', '0:0': 'bass-drop' },
    });
    expect(saved.other).toEqual({ keep: true });
    expect(readProjectOleaje(saved)).toEqual({
      lines: { '0': 'none' },
      words: { '0:0': 'bass-drop' },
    });
    expect(JSON.stringify(saved.oleaje)).not.toContain('Marea');
  });
});
