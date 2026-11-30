import { required } from './model';
import { describe, expect, it } from 'vitest';
import { defaultParams } from '@/engine/params';
import type { FxPlanData } from '@/engine/wordfx/fxtypes';
import { defaultStyle } from '../style';
import type { SceneSpec } from '../renderer';
import { BLUE, WHITE, buildCards, contrast, readable } from './model';

function fixture(): SceneSpec {
  return {
    lyrics: {
      lines: [
        {
          start: 0,
          end: 1100,
          agent: '',
          approx: false,
          bg: [],
          syllables: [
            { text: 'one', begin: 0, end: 100, wordEnd: true },
            { text: 'two', begin: 120, end: 220, wordEnd: true },
            { text: 'three', begin: 240, end: 340, wordEnd: true },
            { text: 'four', begin: 360, end: 460, wordEnd: true },
            { text: 'five', begin: 480, end: 580, wordEnd: true },
          ],
        },
      ],
    },
    coverBytes: null,
    demoCoverLabel: false,
    width: 1080,
    height: 1080,
    params: defaultParams(),
    style: defaultStyle(),
    clipStartMs: null,
    visualization: { mode: 'chroma' },
  };
}

describe('Chroma card model', () => {
  it('uses the two-second initial inversion gate and 3.5-second cooldown', () => {
    const base = fixture();
    const line = required(base.lyrics.lines[0]);
    const spec = {
      ...base,
      lyrics: {
        lines: [0, 3000, 4000, 7000].map((start) => ({
          ...line,
          start,
          end: start + 1000,
          syllables: [{ text: 'PEAK', begin: start, end: start + 1000, wordEnd: true }],
        })),
      },
    };
    const fxPlan: FxPlanData = {
      words: {},
      ambient: {},
      bgWords: {},
      intensity: 1,
      adaptBg: false,
      rms: [],
      rmsRate: 1,
      strain: [0.9],
      strainRate: 1,
      momentumSamples: [],
      momentumRateHz: 1,
      audioOffsetMs: 0,
    };
    expect(buildCards({ ...spec, fxPlan }).map((c) => c.inverted)).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(
      buildCards({ ...spec, fxPlan, params: { ...spec.params, reduce: true } }).every(
        (c) => !c.inverted,
      ),
    ).toBe(true);
  });
  it('groups at most four timed words and preserves the original word indices', () => {
    const cards = buildCards(fixture());
    expect(cards.map((c) => c.words.map((w) => w.text))).toEqual([
      ['ONE', 'TWO', 'THREE', 'FOUR'],
      ['FIVE'],
    ]);
    expect(required(required(cards[1]).words[0]).index).toBe(4);
    expect(required(cards[0]).end).toBe(0.48);
    expect(required(cards[1]).end).toBe(1.03);
  });
  it('keeps approximate lyrics visible for their complete line', () => {
    const spec = fixture();
    required(spec.lyrics.lines[0]).approx = true;
    const cards = buildCards(spec);
    expect(cards).toHaveLength(1);
    expect(required(cards[0]).begin).toBe(0);
    expect(required(cards[0]).end).toBe(1.1);
  });
  it('does not mutate source syllables across repeated deterministic builds', () => {
    const spec = fixture(),
      before = JSON.stringify(spec.lyrics);
    expect(buildCards(spec)).toEqual(buildCards(spec));
    expect(JSON.stringify(spec.lyrics)).toBe(before);
  });
  it('protects 4.5 contrast for either blue-white pole and custom low contrast colors', () => {
    expect(readable(BLUE, WHITE)).toEqual(WHITE);
    for (const background of [BLUE, WHITE, [140, 140, 140] as const])
      expect(contrast(background, readable(background, [130, 130, 130]))).toBeGreaterThanOrEqual(
        4.5,
      );
  });
});
