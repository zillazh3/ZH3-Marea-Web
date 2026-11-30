import { describe, expect, it } from 'vitest';
import { keepIfSame, sameValue } from './sameValue';

describe('sameValue', () => {
  it('compares nested plain data', () => {
    expect(sameValue({ a: [1, { b: 'x' }], c: null }, { a: [1, { b: 'x' }], c: null })).toBe(true);
    expect(sameValue({ a: [1, 2] }, { a: [1, 3] })).toBe(false);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameValue([], {})).toBe(false);
    expect(sameValue(NaN, NaN)).toBe(true);
  });
  it('compares typed arrays by content and type', () => {
    expect(sameValue(new Float32Array([1, 2]), new Float32Array([1, 2]))).toBe(true);
    expect(sameValue(new Float32Array([1, 2]), new Float32Array([1, 3]))).toBe(false);
    expect(sameValue(new Float32Array([1]), new Float64Array([1]))).toBe(false);
  });
  it('keeps the previous reference only when equal', () => {
    const prev = { v: [1, 2] };
    expect(keepIfSame(prev, { v: [1, 2] })).toBe(prev);
    const next = { v: [1, 4] };
    expect(keepIfSame(prev, next)).toBe(next);
  });
});
