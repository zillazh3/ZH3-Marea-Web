import { describe, expect, it, vi } from 'vitest';
import { LineSim } from '@/engine/kinetic';
import { DEFAULT_PARAMS } from '@/engine/kinetic/params';
import { Item, Part, Word } from '@/engine/items';
import type { LetterState } from '@/engine/wordfx/anim';
import { KineticLines, kineticState, type KineticPose } from '@/render/oleaje';
import type { Fonts, ItemLayout } from '@/render/text';
import type { WordfxRenderCaches } from '@/render/wordfx/caches';

function fixture() {
  const word = (index: number, bg = false) =>
    new Word([new Part('A', 10, 11)], bg, 10, 11, false, false, false, index);
  const words = [word(2), word(7), word(9, true)];
  const item = new Item('line', 0, null, 9, 12);
  item.words = words;
  item.act = 1;
  const lay = {
    main: [words.map((word, i) => ({ word, x: i * 20, width: 10 }))],
    mainW: [60],
    size: 10,
    width: 100,
    padL: 5,
    padR: 5,
    hInactive: 20,
  } as unknown as ItemLayout;
  const caches = { lettersFor: () => [{ ch: 'A', x: 0, w: 10 }] } as unknown as WordfxRenderCaches;
  const lines = new KineticLines({} as unknown as Fonts, caches);
  const assignment = { presetId: 'neutral', params: { ...DEFAULT_PARAMS }, seed: '123' };
  const plan = { '3:2': assignment, '3:7': { ...assignment }, '3:9': assignment };
  return { words, item, lay, lines, plan };
}

describe('Oleaje rendering bridge', () => {
  it('groups assignments by value, uses source word indices and absolute song seconds', () => {
    const { words, item, lay, lines, plan } = fixture();
    const [first, second, background] = words;
    if (!first || !second || !background) throw new Error('Missing fixture words');
    const sample = vi.spyOn(LineSim.prototype, 'stateAt');
    try {
      const views = lines.views(item, lay, 3, plan, 10.5, false);
      expect(sample).toHaveBeenCalledTimes(1);
      expect(sample).toHaveBeenCalledWith(10.5, true);
      expect(views.has(first)).toBe(true);
      expect(views.has(second)).toBe(true);
      expect(views.has(background)).toBe(false);
      expect(views.get(first)?.poses).toHaveLength(1);
      lines.views(item, lay, 3, plan, 11, true);
      expect(sample).toHaveBeenLastCalledWith(11, false);
    } finally {
      sample.mockRestore();
    }
  });

  it('uses spread timings for assigned words and keeps unassigned lines on the standard path', () => {
    const { item, lay, lines, plan } = fixture();
    item.approx = true;
    expect(lines.views(item, lay, 3, plan, 10, false).size).toBe(2);
    expect(lines.views(item, lay, 4, plan, 10, false).size).toBe(0);
  });

  it('reuses geometry simulations and clears them when the plan changes', () => {
    const { item, lay, lines, plan } = fixture();
    const sample = vi.spyOn(LineSim.prototype, 'stateAt');
    try {
      lines.views(item, lay, 3, plan, 10, false);
      lines.views(item, lay, 3, plan, 10.1, false);
      expect(sample.mock.contexts[1]).toBe(sample.mock.contexts[0]);
      lines.clear();
      lines.views(item, lay, 3, plan, 10.1, false);
      expect(sample.mock.contexts[2]).not.toBe(sample.mock.contexts[0]);
    } finally {
      sample.mockRestore();
    }
  });

  it('composes anisotropic scale with carrier stretch and hides collapsed glyphs', () => {
    const state: LetterState = {
      dx: 1,
      dy: 2,
      scale: 2,
      rotDeg: 20,
      alpha: 0.8,
      color: [20, 40, 60],
      blurEm: 0,
      glow: 0,
      stretch: 0.5,
    };
    const pose: KineticPose = {
      dx: 3,
      dy: -1,
      rot: Math.PI / 2,
      sx: 0.5,
      sy: 2,
      alpha: 0.5,
      flash: 0,
      sep: 0,
      cut: 0,
      vx: 0,
      vy: 0,
    };
    const result = kineticState(state, pose);
    expect(result).toMatchObject({ dx: 4, dy: 1, scale: 2, rotDeg: 110, alpha: 0.4, stretch: 2 });
    expect(result.scale / (1 + result.stretch)).toBeCloseTo(
      (state.scale / (1 + state.stretch)) * pose.sx,
    );
    expect(result.scale * (1 + result.stretch)).toBeCloseTo(
      state.scale * (1 + state.stretch) * pose.sy,
    );
    expect(kineticState(state, { ...pose, sx: 0 }).alpha).toBe(0);
    expect(state.dx).toBe(1);
  });
});
