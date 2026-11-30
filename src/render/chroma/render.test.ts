import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import CanvasKitInit from 'canvaskit-wasm';
import { expect, it } from 'vitest';
import { defaultParams } from '@/engine/params';
import { WM_SIZE } from '../overlays';
import { defaultStyle } from '../style';
import { Fonts } from '../text';
import { ChromaRenderer } from './index';
import type { SceneSpec } from '../renderer';
import desktopLayout from './desktop-layout.json';
import { SemanticFx } from './semantic';

const require = createRequire(import.meta.url);
const wasmPath = resolve(
  dirname(require.resolve('canvaskit-wasm/package.json')),
  'bin/canvaskit.wasm',
);
const bytes = (name: string): ArrayBuffer => {
  const data = readFileSync(resolve(process.cwd(), 'src/render/fonts', name));
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
};

it('keeps long words and simultaneous voices within Desktop safe clipping bounds', async () => {
  const ck = await CanvasKitInit({ locateFile: () => wasmPath }),
    data = bytes('Anton-Regular.ttf'),
    fonts = new Fonts(ck, data, data);
  try {
    for (const [width, height] of [
      [240, 240],
      [320, 180],
      [180, 320],
    ] as const) {
      const syllables = [
        { text: 'EXTRAORDINARILY', begin: 1000, end: 2600, wordEnd: true },
        { text: 'UNFORGETTABLE', begin: 2650, end: 4000, wordEnd: true },
      ];
      const spec: SceneSpec = {
        width,
        height,
        coverBytes: null,
        demoCoverLabel: false,
        clipStartMs: null,
        params: defaultParams(),
        style: { ...defaultStyle(), credit: false, wmText: '' },
        visualization: { mode: 'chroma' },
        lyrics: {
          lines: [
            { start: 1000, end: 4000, approx: false, agent: 'v1', bg: [], syllables },
            {
              start: 1000,
              end: 4000,
              approx: false,
              agent: 'v2',
              bg: [],
              syllables: syllables.map((p) => ({ ...p })),
            },
          ],
        },
      };
      const surface = ck.MakeSurface(width, height);
      if (!surface) throw new Error('Missing surface');
      const renderer = new ChromaRenderer(ck, fonts, data, spec, []);
      try {
        for (const time of [1000, 1030, 1200, 2200, 2700]) {
          renderer.render(surface.getCanvas(), time);
          const pixels = surface.getCanvas().readPixels(0, 0, {
            width,
            height,
            colorType: ck.ColorType.RGBA_8888,
            alphaType: ck.AlphaType.Unpremul,
            colorSpace: ck.ColorSpace.SRGB,
          });
          if (!(pixels instanceof Uint8Array)) throw new Error('Missing pixels');
          const portrait = height > width * 1.15,
            left = width * (portrait ? 0.075 : 0.065) * 0.6,
            right = width * ((portrait ? 0.83 : 0.935) + 0.02),
            top = height * (portrait ? 0.16 : 0.1) * 0.7,
            bottom = height * ((portrait ? 0.76 : 0.9) + 0.025);
          let ink = 0,
            outside = 0;
          for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++) {
              const p = (y * width + x) * 4;
              if (pixels[p] === 22 && pixels[p + 1] === 72 && pixels[p + 2] === 216) continue;
              ink++;
              if (
                x < Math.floor(left) - 1 ||
                x > Math.ceil(right) + 1 ||
                y < Math.floor(top) - 1 ||
                y > Math.ceil(bottom) + 1
              )
                outside++;
            }
          expect(ink).toBeGreaterThan(0);
          expect(outside).toBe(0);
        }
      } finally {
        renderer.dispose();
        surface.dispose();
      }
    }
  } finally {
    fonts.dispose();
  }
});

it('samples all material recipes with bounded native resources', async () => {
  const ck = await CanvasKitInit({ locateFile: () => wasmPath }),
    surface = ck.MakeSurface(240, 240);
  if (!surface) throw new Error('Missing surface');
  const fx = new SemanticFx(ck);
  try {
    for (const recipe of ['mote', 'ember', 'bead', 'wisp', 'drip', 'glint'])
      for (const t of [0.1, 0.4, 1.1, 1.7]) {
        surface.getCanvas().clear(ck.Color(22, 72, 216));
        surface.getCanvas().save();
        surface.getCanvas().translate(40, 140);
        fx.draw(
          surface.getCanvas(),
          {
            text: 'LIGHT',
            size: 40,
            width: 150,
            top: -30,
            bottom: 0,
            begin: 0,
            end: 1.4,
            seed: 123n,
            letters: [
              { x: 0, width: 30 },
              { x: 30, width: 30 },
              { x: 60, width: 30 },
              { x: 90, width: 30 },
              { x: 120, width: 30 },
            ],
            recipe,
          },
          t,
          [220, 240, 255],
        );
        surface.getCanvas().restore();
      }
    surface.flush();
    const image = surface.makeImageSnapshot();
    expect(image.encodeToBytes()?.length).toBeGreaterThan(100);
    image.delete();
  } finally {
    fx.dispose();
    surface.dispose();
  }
});

it('matches real Desktop Anton card layout measurements across all aspect ratios', async () => {
  const ck = await CanvasKitInit({ locateFile: () => wasmPath });
  const data = bytes('Anton-Regular.ttf'),
    fonts = new Fonts(ck, data, data);
  try {
    for (const reference of desktopLayout) {
      const width = reference.size[0] ?? 0,
        height = reference.size[1] ?? 0;
      const spec: SceneSpec = {
        width,
        height,
        coverBytes: null,
        demoCoverLabel: false,
        clipStartMs: null,
        params: { ...defaultParams(), reduce: true },
        style: defaultStyle(),
        visualization: { mode: 'chroma' },
        lyrics: {
          lines: [
            {
              start: 1000,
              end: 4000,
              approx: false,
              agent: '',
              bg: [],
              syllables: [
                { text: 'CHANGE', begin: 1000, end: 2200, wordEnd: true },
                { text: 'THE', begin: 2250, end: 2600, wordEnd: true },
                { text: 'WORLD', begin: 2650, end: 4000, wordEnd: true },
              ],
            },
          ],
        },
      };
      const surface = ck.MakeSurface(width, height);
      if (!surface) throw new Error('Missing surface');
      const renderer = new ChromaRenderer(ck, fonts, data, spec, []);
      try {
        const layouts = (
          renderer as unknown as {
            layouts: Map<
              unknown,
              {
                begin: number;
                end: number;
                sx: number;
                sy: number;
                top: number;
                height: number;
                seed: bigint;
                words: { text: string; x: number; y: number; width: number; size: number }[];
              }
            >;
          }
        ).layouts;
        expect(layouts.size).toBe(0);
        for (const card of reference.cards)
          renderer.render(surface.getCanvas(), card.begin * 1000 + 5);
        const cards = [...layouts.values()].sort((a, b) => a.begin - b.begin);
        expect(cards).toHaveLength(reference.cards.length);
        reference.cards.forEach((expected, i) => {
          const actual = cards[i];
          if (!actual) throw new Error('Missing card');
          expect(actual.seed.toString()).toBe(expected.seed);
          for (const key of ['begin', 'end', 'sx', 'sy', 'top', 'height'] as const)
            expect(actual[key]).toBeCloseTo(expected[key], 3);
          expected.words.forEach((word, j) => {
            const actualWord = actual.words[j];
            if (!actualWord) throw new Error('Missing word');
            expect(actualWord.text).toBe(word.text);
            for (const key of ['x', 'y', 'width', 'size'] as const)
              // Desktop FreeType and WASM Skia differ by subpixel glyph metric rounding.
              expect(Math.abs(actualWord[key] - word[key])).toBeLessThan(0.05);
          });
        });
      } finally {
        renderer.dispose();
        surface.dispose();
      }
    }
  } finally {
    fonts.dispose();
  }
});

it('renders repeatable seek-safe frames in all three aspect ratios and draws no lyrics credits', async () => {
  const ck = await CanvasKitInit({ locateFile: () => wasmPath });
  const fonts = new Fonts(ck, bytes('InterTight-Bold.ttf'), bytes('InterTight-Regular.ttf'));
  try {
    for (const [width, height] of [
      [240, 240],
      [320, 180],
      [180, 320],
    ]) {
      if (width === undefined || height === undefined) throw new Error('Missing size');
      const spec: SceneSpec = {
        width,
        height,
        coverBytes: null,
        demoCoverLabel: false,
        clipStartMs: 1000,
        params: defaultParams(),
        style: { ...defaultStyle(), credit: false, wmText: '' },
        visualization: { mode: 'chroma' },
        lyrics: {
          delivery: { provider: 'spicy', trackId: 'fixture' },
          lines: [
            {
              start: 1000,
              end: 4000,
              approx: false,
              agent: '',
              bg: [
                {
                  start: 1500,
                  end: 2800,
                  syllables: [{ text: 'echo', begin: 1500, end: 2800, wordEnd: true }],
                },
              ],
              syllables: [
                { text: 'CHA', begin: 1000, end: 1800, wordEnd: false },
                { text: 'NGE', begin: 1800, end: 3000, wordEnd: true },
              ],
            },
          ],
        },
      };
      const surface = ck.MakeSurface(width, height);
      if (!surface) throw new Error('Cannot create test surface');
      const renderer = new ChromaRenderer(ck, fonts, bytes('Anton-Regular.ttf'), spec, []);
      const snapshot = (t: number): Uint8Array => {
        renderer.render(surface.getCanvas(), t);
        surface.flush();
        const image = surface.makeImageSnapshot();
        const png = image.encodeToBytes();
        image.delete();
        if (!png) throw new Error('Cannot encode frame');
        return png;
      };
      try {
        const first = snapshot(2200);
        snapshot(3900);
        expect(snapshot(2200)).toEqual(first);
        expect(snapshot(0)).not.toEqual(first);
        const without = new ChromaRenderer(
          ck,
          fonts,
          null,
          { ...spec, lyrics: { lines: spec.lyrics.lines } },
          [],
        );
        const canvas = surface.getCanvas();
        without.render(canvas, 0);
        const band = (y: number) =>
          canvas.readPixels(0, y, {
            width,
            height: Math.floor(height / 8),
            colorType: ck.ColorType.RGBA_8888,
            alphaType: ck.AlphaType.Unpremul,
            colorSpace: ck.ColorSpace.SRGB,
          });
        const footerY = Math.floor((height * 7) / 8);
        const cleanTop = band(0);
        const cleanFooter = band(footerY);
        const image = surface.makeImageSnapshot();
        const plain = image.encodeToBytes();
        image.delete();
        without.dispose();
        // Spicy delivery adds no attribution overlay: the frame is identical to one without it.
        expect(snapshot(0)).toEqual(plain);
        const credited = new ChromaRenderer(
          ck,
          fonts,
          null,
          {
            ...spec,
            style: { ...spec.style, credit: true },
            lyrics: { lines: spec.lyrics.lines, credit: 'LRCLIB' },
          },
          [],
        );
        try {
          credited.render(canvas, 0);
          expect(band(0)).toEqual(cleanTop);
          expect(band(footerY)).toEqual(cleanFooter);
        } finally {
          credited.dispose();
        }
      } finally {
        renderer.dispose();
        renderer.dispose();
        surface.dispose();
      }
    }
  } finally {
    fonts.dispose();
  }
});

it('draws the watermark waves beside the text in Chroma on either side', async () => {
  const ck = await CanvasKitInit({ locateFile: () => wasmPath });
  const fonts = new Fonts(ck, bytes('InterTight-Bold.ttf'), bytes('InterTight-Regular.ttf'));
  const width = 360;
  const height = 640;
  const size = height * WM_SIZE;
  const surface = ck.MakeSurface(width, height);
  if (!surface) throw new Error('Cannot create test surface');
  const footer = (wmText: string, wmGlyph: boolean, wmSide: 'left' | 'right'): Uint8Array => {
    const renderer = new ChromaRenderer(
      ck,
      fonts,
      bytes('Anton-Regular.ttf'),
      {
        width,
        height,
        coverBytes: null,
        demoCoverLabel: false,
        clipStartMs: null,
        params: defaultParams(),
        style: { ...defaultStyle(), credit: false, wmText, wmGlyph, wmSide, wmAlpha: 1 },
        visualization: { mode: 'chroma' },
        lyrics: { lines: [] },
      },
      [],
    );
    try {
      renderer.render(surface.getCanvas(), 0);
      const pixels = surface.getCanvas().readPixels(0, Math.floor(height * 0.92), {
        width,
        height: Math.floor(height * 0.05),
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      });
      if (!(pixels instanceof Uint8Array)) throw new Error('Missing pixels');
      return pixels;
    } finally {
      renderer.dispose();
    }
  };
  /** Columns where the footer differs from the same frame without a watermark. */
  const inkColumns = (side: 'left' | 'right', glyph: boolean): boolean[] => {
    const base = footer('', false, side);
    const marked = footer('Marea', glyph, side);
    const cols = Array.from({ length: width }, () => false);
    marked.forEach((value, i) => {
      if (value !== base[i]) cols[Math.floor(i / 4) % width] = true;
    });
    return cols;
  };
  try {
    const left = Math.floor(width * 0.065);
    const waves = inkColumns('left', true);
    expect(waves.slice(left, left + Math.floor(1.5 * size) - 1).some(Boolean)).toBe(true);
    // A half-size gap separates the waves from the text.
    const gap = waves.slice(
      Math.ceil(left + 1.5 * size + 0.1 * size),
      Math.floor(left + 1.9 * size),
    );
    expect(gap.some(Boolean)).toBe(false);

    const first = (cols: boolean[]): number => cols.indexOf(true);
    expect(first(inkColumns('right', true))).toBeLessThan(
      first(inkColumns('right', false)) - 1.4 * size,
    );
  } finally {
    surface.dispose();
    fonts.dispose();
  }
});
