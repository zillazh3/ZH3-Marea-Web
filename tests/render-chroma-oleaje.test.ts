import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import CanvasKitInit from 'canvaskit-wasm';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS } from '@/engine/kinetic/params';
import { defaultParams } from '@/engine/params';
import { newLine, newLyrics } from '@/features/lyrics/model';
import { loadBundledLibrary } from '@/features/wordfx/library';
import { buildFxPlan } from '@/features/wordfx/plan';
import { loadBundledRules } from '@/features/wordfx/rules';
import type { ChromaWord } from '@/render/chroma/model';
import { ChromaRenderer } from '@/render/chroma';
import type { SceneSpec } from '@/render/renderer';
import { defaultStyle } from '@/render/style';
import { Fonts } from '@/render/text';
import { WordfxRenderCaches } from '@/render/wordfx/caches';

const require = createRequire(import.meta.url);
const wasmPath = resolve(
  dirname(require.resolve('canvaskit-wasm/package.json')),
  'bin/canvaskit.wasm',
);
const bytes = (name: string): ArrayBuffer => {
  const data = readFileSync(resolve(process.cwd(), 'src/render/fonts', name));
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
};

const syllables = [
  { text: 'FUE', begin: 1000, end: 1600, wordEnd: false },
  { text: 'GO', begin: 1600, end: 2800, wordEnd: true },
];
const lyrics = newLyrics([newLine({ start: 1000, end: 3000, syllables })]);
const spec = (patch: Partial<SceneSpec> = {}): SceneSpec => ({
  width: 180,
  height: 320,
  coverBytes: null,
  demoCoverLabel: false,
  clipStartMs: null,
  params: defaultParams(),
  style: { ...defaultStyle(), credit: false, wmText: '' },
  visualization: { mode: 'chroma' },
  lyrics,
  ...patch,
});

describe('Chroma Kinetic with Oleaje assignments and WordFX effects', () => {
  it('plays an assignment exactly as authored, with no intensity, settle or trail caps', async () => {
    const ck = await CanvasKitInit({ locateFile: () => wasmPath }),
      data = bytes('Anton-Regular.ttf'),
      fonts = new Fonts(ck, data, data),
      renderer = new ChromaRenderer(ck, fonts, data, spec(), []);
    try {
      const authored = {
        ...DEFAULT_PARAMS,
        behavior: 'gravity' as const,
        intensity: 1.5,
        settleS: 0.05,
        releaseS: 0.1,
        activeGain: 0,
        trails: false,
        blur: false,
      };
      const word = { category: 'fire' } as unknown as ChromaWord;
      const { kineticParams } = renderer as unknown as {
        kineticParams: (...a: unknown[]) => { behavior: string };
      };
      expect(kineticParams.call(renderer, word, true, 0.3, authored)).toEqual(authored);
      // Without an assignment the semantic behavior still decides.
      expect(kineticParams.call(renderer, word, true, 0.3, undefined).behavior).toBe('pulse');
    } finally {
      renderer.dispose();
      fonts.dispose();
    }
  });

  it('draws WordFX letter effects on the moving letters and stays seek-safe', async () => {
    const ck = await CanvasKitInit({ locateFile: () => wasmPath }),
      data = bytes('Anton-Regular.ttf'),
      fonts = new Fonts(ck, data, data),
      plan = buildFxPlan(lyrics, {
        lib: loadBundledLibrary(),
        rules: loadBundledRules(),
        intensity: 1,
        trackId: 'chroma-fx',
      });
    expect(Object.keys(plan.words).length).toBeGreaterThan(0);
    const surface = ck.MakeSurface(180, 320);
    if (!surface) throw new Error('Cannot create test surface');
    const make = (fxPlan: typeof plan | null) =>
      new ChromaRenderer(ck, fonts, data, spec({ fxPlan }), []);
    const withFx = make(plan),
      plain = make(null);
    const snapshot = (renderer: ChromaRenderer, t: number): Uint8Array => {
      renderer.render(surface.getCanvas(), t);
      surface.flush();
      const image = surface.makeImageSnapshot(),
        png = image.encodeToBytes();
      image.delete();
      if (!png) throw new Error('Cannot encode frame');
      return png;
    };
    try {
      const first = snapshot(withFx, 2000);
      expect(first).not.toEqual(snapshot(plain, 2000));
      snapshot(withFx, 3400);
      expect(snapshot(withFx, 2000)).toEqual(first);
    } finally {
      withFx.dispose();
      plain.dispose();
      fonts.dispose();
      surface.delete();
    }
  });

  it('keeps the glow sprite of a huge word small and leaves editor sizes untouched', async () => {
    const ck = await CanvasKitInit({ locateFile: () => wasmPath }),
      data = bytes('Anton-Regular.ttf'),
      fonts = new Fonts(ck, data, data),
      caches = new WordfxRenderCaches(ck);
    try {
      const big = caches.glowSprite(fonts, 'A', 400, 240, 2),
        small = caches.glowSprite(fonts, 'A', 76, 46, 2);
      expect(big.scale).toBeLessThan(1);
      expect(big.img.width()).toBeLessThan(300);
      expect(big.pad).toBeGreaterThan(small.pad);
      expect(small.scale).toBe(1);
    } finally {
      caches.dispose();
      fonts.dispose();
    }
  });
});
