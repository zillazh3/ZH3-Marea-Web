import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PRESETS,
  DEFAULT_ASSIGNMENTS,
  LineSim,
  clampParams,
  compileEvents,
  seed64,
} from './index';
const glyphs = Array.from('test', (ch, i) => ({ ch, x: 2 + i * 0.6, y: 3, w: 0.6, word: 5, i }));
const make = (behavior = 'fragment') =>
  new LineSim(glyphs, [[5, 2, 3]], { behavior: behavior as 'fragment' }, 123n, [0, 0, 10, 10]);
describe('kinetic engine', () => {
  it('preserves the eight authored presets and assignments', () => {
    expect(BUILTIN_PRESETS).toHaveLength(8);
    expect(DEFAULT_ASSIGNMENTS.broken).toBe('shattered-memories');
  });
  it('clamps nonfinite and imported numeric values', () => {
    expect(clampParams({ speed: Infinity, intensity: 99 })).toMatchObject({
      speed: 1,
      intensity: 1.5,
    });
  });
  it('uses counter-based unsigned 64-bit seeds', () => {
    expect(seed64(123, 5, 0)).toBe(10189207783820801635n);
    expect(seed64(123, 5, 0)).toBe(seed64(123n, 5n, 0n));
    expect(seed64(-1)).toBe(seed64((1n << 64n) - 1n));
    expect(seed64(123, 5, 0)).not.toBe(seed64(123, 5, 1));
  });
  it('orders simultaneous events and never invents beats', () => {
    const e = compileEvents(0, [[1, 2]], 2, 0.6);
    expect(e.map((v) => v[1])).toEqual([0, 1, 2, 3, 4]);
    expect(e[1]?.[0]).toBe(48);
  });
  it.each(BUILTIN_PRESETS.filter((p) => p.params.behavior !== 'semantic'))(
    'seeks reproducibly for $name',
    (p) => {
      const a = new LineSim(glyphs, [[5, 2, 3]], p.params, 234n, [0, 0, 10, 10]);
      const original = a.sample(4.213);
      a.sample(0.6);
      a.sample(6);
      expect(a.sample(4.213)).toEqual(original);
    },
  );
  it('keeps sung letters within the readability cap', () => {
    const sim = make();
    for (const pose of sim.sample(2.5)) {
      expect(Number.isFinite(pose.x)).toBe(true);
    }
    sim.sample(2.5).forEach((p, i) => {
      expect(
        Math.hypot(p.x - required(glyphs[i]).x, p.y - required(glyphs[i]).y),
      ).toBeLessThanOrEqual(0.05000001);
      expect(Math.abs(p.rotation)).toBeLessThanOrEqual(0.08000001);
    });
  });
  it('gates later words at their anchors', () => {
    const sim = new LineSim(glyphs, [[5, 5, 6]], { behavior: 'fragment' }, 1, [0, 0, 10, 10], {
      gate: true,
      originS: 0,
    });
    sim.sample(1).forEach((p, i) => {
      expect([p.x, p.y, Math.abs(p.rotation), p.scaleX, p.scaleY]).toEqual([
        required(glyphs[i]).x,
        3,
        0,
        1,
        1,
      ]);
    });
  });
  it('does not change transforms when extras are disabled', () => {
    const sim = make('echo');
    const a = Array.from(sim.stateAt(3.2).x);
    expect(Array.from(sim.stateAt(3.2, false).x)).toEqual(a);
  });
  it('repeats a tick and then continues without replaying', () => {
    const sim = make('gravity');
    const fresh = make('gravity');
    const first = Array.from(sim.stateAt(2.5).y);
    expect(Array.from(sim.stateAt(2.5).y)).toEqual(first);
    expect(Array.from(sim.stateAt(2.51).y)).toEqual(Array.from(fresh.stateAt(2.51).y));
    expect(Array.from(sim.stateAt(2.5).y)).toEqual(first);
  });
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Invalid kinetic state index');
  return value;
}
