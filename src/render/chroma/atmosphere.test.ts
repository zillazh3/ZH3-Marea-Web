import { expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import CanvasKitInit from 'canvaskit-wasm';
import { DEFAULT_ATMOSPHERE, FX_IDS, parseAtmosphereOptions } from './atmosphere-options';
import { autoGlitchSpans, buildIntensity, spansFromIntensity } from './intensity';
import { Atmosphere, glitchBurst } from './atmosphere';
import { defaultParams } from '@/engine/params';
import { defaultStyle } from '../style';
import type { SceneSpec } from '../renderer';
import { Fonts } from '../text';
import { ChromaRenderer } from './index';

it('sanitizes persisted options and migrates legacy glitch modes', () => {
  expect(parseAtmosphereOptions(null)).toEqual(DEFAULT_ATMOSPHERE);
  const options = parseAtmosphereOptions({
    enabled: 'yes',
    density: 2,
    intensity: NaN,
    seed: -1,
    fx: ['rain', 'rain', 'invalid'],
    star_color: [0, 0, 256],
    glitch: 'manual',
    glitch_start_s: 3,
    glitch_amount: 0.8,
  });
  expect(options).toMatchObject({
    enabled: false,
    density: 1,
    intensity: 0.6,
    seed: 0,
    fx: ['rain'],
    star_color: null,
    glitch: 'custom',
    glitch_spans: [[3, 36000, 0.8]],
  });
  expect(
    parseAtmosphereOptions({
      glitch_spans: [
        [4, 6, 0.9],
        [0, 0.05, 1],
        [2, 3, Infinity],
        [1, 2, 2],
      ],
    }).glitch_spans,
  ).toEqual([
    [1, 2, 1],
    [4, 6, 0.9],
  ]);
});
it('detects held loud stretches and rejects short spikes', () => {
  const curve = new Float32Array(200);
  curve.fill(1, 20, 100);
  curve.fill(1, 140, 145);
  expect(spansFromIntensity(curve)).toEqual([[1, 5, 1]]);
  expect(spansFromIntensity(buildIntensity({ lines: [] }))).toEqual([]);
  expect(glitchBurst(1n, 2, 0, 1)).toBeNull();
  const nonEmptyLyrics = {
    lines: [
      ...Array.from({ length: 5 }, (_, i) => ({
        start: 1000 * i,
        end: 1000 * i + 100,
        syllables: [{ text: 'a', begin: 1000 * i, end: 1000 * i + 100, wordEnd: true }],
        bg: [],
        agent: '',
        approx: false,
      })),
      ...Array.from({ length: 40 }, (_, i) => ({
        start: 10000 + 200 * i,
        end: 10100 + 200 * i,
        syllables: [{ text: 'b', begin: 10000 + 200 * i, end: 10100 + 200 * i, wordEnd: true }],
        bg: [],
        agent: '',
        approx: false,
      })),
    ],
  };
  const lyricCurve = buildIntensity(nonEmptyLyrics, null);
  expect(lyricCurve.length).toBeGreaterThan(280);
  expect(lyricCurve[280] ?? 0).toBeGreaterThan(lyricCurve[40] ?? 0);
});

it('matches Desktop audio glitch spans and timing offset for the same RMS input', () => {
  const rms = Array.from({ length: 2100 }, (_, index) =>
    (index >= 400 && index < 700) || (index >= 1300 && index < 1800) ? 0.75 : 0.05,
  );
  const lyrics = {
    lines: [{ start: 0, end: 19000, syllables: [], bg: [], agent: '', approx: false }],
  };
  const intensity = buildIntensity(lyrics, { rms, rmsRate: 100, audioOffsetMs: 500 });
  expect(intensity[80]).toBeCloseTo(0.9, 6);
  expect(spansFromIntensity(intensity)).toEqual([
    [3.7, 6.6, 0.976],
    [12.7, 17.6, 1],
  ]);
  expect(autoGlitchSpans(intensity, 0.5)).toEqual([
    [3.7, 6.6, 0.494],
    [12.7, 17.6, 0.5],
  ]);
});
it('renders every recipe and glitch deterministically after seeking, and freezes reduced motion', async () => {
  const require = createRequire(import.meta.url);
  const ck = await CanvasKitInit({
    locateFile: () =>
      resolve(dirname(require.resolve('canvaskit-wasm/package.json')), 'bin/canvaskit.wasm'),
  });
  const spec: SceneSpec = {
    width: 160,
    height: 200,
    coverBytes: null,
    demoCoverLabel: false,
    clipStartMs: null,
    params: defaultParams(),
    style: defaultStyle(),
    lyrics: {
      lines: [
        {
          start: 0,
          end: 10000,
          agent: '',
          approx: false,
          bg: [],
          syllables: [{ text: 'sky', begin: 0, end: 10000, wordEnd: true }],
        },
      ],
    },
  };
  const options = {
    ...DEFAULT_ATMOSPHERE,
    enabled: true,
    fx: FX_IDS,
    glitch: 'custom' as const,
    glitch_spans: [[0, 20, 1] as const],
    vhs: true,
  };
  const surface = ck.MakeSurface(160, 200);
  if (!surface) throw new Error('Missing surface');
  const observedCanvas = surface.getCanvas();
  const circles = vi.spyOn(observedCanvas, 'drawCircle');
  const pulse = new Atmosphere(
    ck,
    { ...spec, params: { ...spec.params, reduce: true } },
    { ...DEFAULT_ATMOSPHERE, enabled: true, fx: ['pulse'], links: false },
    'love',
  );
  pulse.draw(observedCanvas, 100, [22, 72, 216], [255, 255, 255]);
  // Desktop's reduced frame is 7.3s, with paired 1.5s rings centered at (0.5w, 0.46h).
  const u = (7.3 % 1.5) / 1.5;
  expect(
    circles.mock.calls.some(
      ([x, y, r]) =>
        x === 80 && y === 92 && Math.abs(r - ((160 / 1080) * 60 + 0.9 * 160 * u ** 0.7)) < 1e-6,
    ),
  ).toBe(true);
  circles.mockRestore();
  pulse.dispose();
  const lines = vi.spyOn(observedCanvas, 'drawLine');
  const original = spec.lyrics.lines[0];
  if (!original) throw new Error('Missing fixture line');
  const constellation = new Atmosphere(
    ck,
    { ...spec, lyrics: { lines: [original, { ...original, start: 1000 }] } },
    { ...DEFAULT_ATMOSPHERE, enabled: true, fx: [], seed: 123 },
    'stellar',
  );
  constellation.draw(observedCanvas, 20, [22, 72, 216], [255, 255, 255]);
  // A repeated lyric links to its first star at exactly 0.55 * 0.11 * min(w,h).
  expect(lines.mock.calls).toHaveLength(1);
  const edge = lines.mock.calls[0];
  if (!edge) throw new Error('Missing constellation edge');
  expect(Math.hypot(edge[2] - edge[0], edge[3] - edge[1])).toBeCloseTo(0.55 * 0.11 * 160, 8);
  lines.mockRestore();
  constellation.dispose();
  for (const reduce of [false, true]) {
    const tape = new Atmosphere(
      ck,
      { ...spec, params: { ...spec.params, reduce } },
      { ...DEFAULT_ATMOSPHERE, vhs: true },
      'stellar',
    );
    const tapeFrame = (time: number | null) => {
      observedCanvas.clear(ck.Color(22, 72, 216));
      if (time !== null) tape.vhs(observedCanvas, time, [255, 255, 255]);
      surface.flush();
      const image = surface.makeImageSnapshot();
      const bytes = image.encodeToBytes();
      image.delete();
      return bytes;
    };
    try {
      const clean = tapeFrame(null);
      const first = tapeFrame(1);
      expect(first).not.toEqual(clean);
      if (reduce) expect(tapeFrame(9)).toEqual(first);
      else expect(tapeFrame(9)).not.toEqual(first);
    } finally {
      tape.dispose();
    }
  }
  for (const reduce of [false, true]) {
    const renderer = new Atmosphere(
      ck,
      { ...spec, params: { ...spec.params, reduce } },
      options,
      'stellar',
    );
    const recorder = new ck.PictureRecorder(),
      canvas = recorder.beginRecording(ck.LTRBRect(0, 0, 160, 200)),
      paint = new ck.Paint();
    paint.setColor(ck.Color(255, 255, 255));
    canvas.drawRect(ck.LTRBRect(40, 50, 110, 140), paint);
    const picture = recorder.finishRecordingAsPicture();
    const snapshot = (t: number) => {
      const c = surface.getCanvas();
      c.clear(ck.Color(22, 72, 216));
      renderer.draw(c, t, [22, 72, 216], [255, 255, 255]);
      renderer.glitch(c, picture, t);
      renderer.vhs(c, t, [255, 255, 255]);
      surface.flush();
      const image = surface.makeImageSnapshot(),
        bytes = image.encodeToBytes();
      image.delete();
      return bytes;
    };
    try {
      const first = snapshot(2);
      snapshot(9);
      expect(snapshot(2)).toEqual(first);
      if (reduce) expect(snapshot(9)).toEqual(first);
      else expect(snapshot(9)).not.toEqual(first);
      for (let t = 0; t < 2; t += 0.04) snapshot(t);
    } finally {
      renderer.dispose();
      picture.delete();
      recorder.delete();
      paint.delete();
    }
  }
  const data = readFileSync(resolve(process.cwd(), 'src/render/fonts/Anton-Regular.ttf'));
  const fontData = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const fonts = new Fonts(ck, fontData, fontData);
  const integrated = new ChromaRenderer(
    ck,
    fonts,
    null,
    { ...spec, visualization: { mode: 'chroma', atmosphere: options } },
    [],
  );
  const frame = (t: number) => {
    integrated.render(surface.getCanvas(), t);
    surface.flush();
    const image = surface.makeImageSnapshot(),
      bytes = image.encodeToBytes();
    image.delete();
    return bytes;
  };
  try {
    const first = frame(2000);
    frame(9000);
    expect(frame(2000)).toEqual(first);
  } finally {
    integrated.dispose();
    fonts.dispose();
    surface.dispose();
  }
});
