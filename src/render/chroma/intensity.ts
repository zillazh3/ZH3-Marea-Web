import type { Lyrics } from '@/engine/lyrics';
import type { FxPlanData } from '@/engine/wordfx/fxtypes';
import type { GlitchSpan } from './atmosphere-options';
import { clamp } from './model';

const RATE = 20;
export { RATE as INTENSITY_RATE };
export function buildIntensity(
  lyrics: Lyrics,
  plan?: Pick<FxPlanData, 'rms' | 'rmsRate' | 'audioOffsetMs'> | null,
): Float32Array {
  const end = Math.min(36000, lyrics.lines.reduce((n, l) => Math.max(n, l.end), 0) / 1000 + 2);
  const raw = new Float64Array(Math.max(2, Math.floor(end * RATE) + 1));
  const audio = !!plan?.rms.length;
  if (audio) {
    const span = Math.max(1, Math.floor(plan.rmsRate / RATE));
    const cumulative = new Float64Array(plan.rms.length + 1);
    for (let i = 0; i < plan.rms.length; i++)
      cumulative[i + 1] = (cumulative[i] ?? 0) + (plan.rms[i] ?? 0);
    for (let i = 0; i < raw.length; i++) {
      const index = Math.max(
        0,
        Math.min(
          plan.rms.length - 1,
          Math.trunc((i / RATE + plan.audioOffsetMs / 1000) * plan.rmsRate),
        ),
      );
      const lo = Math.max(0, index - Math.floor(span / 2)),
        hi = Math.min(plan.rms.length, index + Math.floor((span + 1) / 2));
      raw[i] = ((cumulative[hi] ?? 0) - (cumulative[lo] ?? 0)) / Math.max(1, hi - lo);
    }
  } else
    for (const line of lyrics.lines)
      for (const syllable of line.syllables) {
        const i = Math.min(raw.length - 1, Math.max(0, Math.floor((syllable.begin / 1000) * RATE)));
        raw[i] = (raw[i] ?? 0) + RATE;
      }
  const window = audio ? 24 : 60,
    half = window / 2;
  const prefix = new Float64Array(raw.length + 1);
  for (let i = 0; i < raw.length; i++) prefix[i + 1] = (prefix[i] ?? 0) + (raw[i] ?? 0);
  const smooth = Array.from(raw, (_, i) => {
    const lo = Math.max(0, i - half),
      hi = Math.min(raw.length, i + half);
    return (
      ((prefix[hi] ?? 0) -
        (prefix[lo] ?? 0) +
        Math.max(0, half - i) * (raw[0] ?? 0) +
        Math.max(0, i + half - raw.length) * (raw.at(-1) ?? 0)) /
      window
    );
  });
  const sorted = [...smooth].sort((a, b) => a - b);
  const percentile = (p: number): number => {
    const x = (sorted.length - 1) * p,
      i = Math.floor(x);
    return (sorted[i] ?? 0) + ((sorted[Math.ceil(x)] ?? 0) - (sorted[i] ?? 0)) * (x - i);
  };
  const lo = percentile(0.1),
    range = Math.max(0.5, percentile(0.95) - lo);
  return Float32Array.from(smooth, (v) => clamp((v - lo) / range));
}
export function intensityAt(curve: Float32Array, t: number): number {
  const x = Math.max(0, Math.min(curve.length - 1, t * RATE)),
    i = Math.floor(x);
  return (
    (curve[i] ?? 0) + ((curve[Math.min(curve.length - 1, i + 1)] ?? 0) - (curve[i] ?? 0)) * (x - i)
  );
}
export function spansFromIntensity(curve: Float32Array): GlitchSpan[] {
  const raw: [number, number][] = [];
  let on = false,
    hold = 0,
    start = 0;
  for (let i = 0; i < curve.length; i++) {
    hold = (on ? (curve[i] ?? 0) < 0.45 : (curve[i] ?? 0) >= 0.62) ? hold + 1 : 0;
    if (hold < RATE) continue;
    if (on) raw.push([start, i - RATE + 1]);
    else start = i - RATE + 1;
    on = !on;
    hold = 0;
  }
  if (on) raw.push([start, curve.length]);
  const merged: [number, number][] = [];
  for (const [a, b] of raw) {
    const last = merged.at(-1);
    if (last && a - last[1] < 1.5 * RATE) last[1] = b;
    else merged.push([a, b]);
  }
  return merged
    .filter(([a, b]) => b - a >= 1.5 * RATE)
    .map(([a, b]) => {
      let sum = 0;
      for (let i = a; i < b; i++) sum += curve[i] ?? 0;
      return [
        a / RATE,
        b / RATE,
        Math.round((0.35 + 0.65 * clamp((sum / (b - a) - 0.62) / 0.38 + 0.2)) * 1000) / 1000,
      ];
    });
}
export function autoGlitchSpans(curve: Float32Array, amount: number): GlitchSpan[] {
  return spansFromIntensity(curve).map(([start, end, weight]) => [
    start,
    end,
    amount * (0.5 + 0.5 * weight),
  ]);
}
