import type { Rgb } from '../style';
import { MOODS, type Mood } from './mood';

export const FX_IDS = [
  'sparkles',
  'shooting',
  'embers',
  'rain',
  'bokeh',
  'aurora',
  'orbits',
  'wind',
  'dust',
  'pulse',
] as const;
export type AtmosphereFx = (typeof FX_IDS)[number];
export type GlitchSpan = readonly [number, number, number];
export interface AtmosphereOptions {
  readonly enabled: boolean;
  readonly mood: Mood | 'auto';
  readonly seed: number;
  readonly density: number;
  readonly intensity: number;
  readonly links: boolean;
  readonly star_color: Rgb | null;
  readonly fx_color: Rgb | null;
  readonly fx: readonly AtmosphereFx[] | null;
  readonly glitch: 'off' | 'auto' | 'custom';
  readonly glitch_spans: readonly GlitchSpan[];
  readonly glitch_amount: number;
  readonly echo: boolean;
  readonly echo_amount: number;
  readonly vhs: boolean;
  readonly vhs_amount: number;
}
export const DEFAULT_ATMOSPHERE: AtmosphereOptions = {
  enabled: false,
  mood: 'auto',
  seed: 0,
  density: 0.5,
  intensity: 0.6,
  links: true,
  star_color: null,
  fx_color: null,
  fx: null,
  glitch: 'off',
  glitch_spans: [],
  glitch_amount: 0.5,
  echo: true,
  echo_amount: 0.6,
  vhs: false,
  vhs_amount: 0.5,
};
function number(value: unknown, fallback: number, max = 1): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(max, value))
    : fallback;
}
function color(value: unknown): Rgb | null {
  return Array.isArray(value) &&
    value.length === 3 &&
    value.every((c) => Number.isInteger(c) && c >= 0 && c <= 255)
    ? (value as unknown as Rgb)
    : null;
}
export function parseAtmosphereOptions(value: unknown): AtmosphereOptions {
  const d = DEFAULT_ATMOSPHERE;
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  let spans: GlitchSpan[] = [];
  if (Array.isArray(v.glitch_spans))
    for (const entry of v.glitch_spans) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 3 ||
        !entry.every((x) => typeof x === 'number' && Number.isFinite(x))
      )
        continue;
      const a = number(entry[0], 0, 36000),
        b = number(entry[1], 0, 36000);
      if (b >= a + 0.1) spans.push([a, b, number(entry[2], 0)]);
    }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  spans = spans.slice(0, 200);
  const amount = number(v.glitch_amount, d.glitch_amount);
  let glitch: AtmosphereOptions['glitch'] =
    v.glitch === 'custom' || v.glitch === 'auto' ? v.glitch : 'off';
  if (v.glitch === 'manual' || v.glitch === 'song') {
    glitch = 'custom';
    spans = [[v.glitch === 'song' ? 0 : number(v.glitch_start_s, 0, 36000), 36000, amount]];
  }
  return {
    enabled: v.enabled === true,
    mood: MOODS.includes(v.mood as Mood) ? (v.mood as Mood) : 'auto',
    seed:
      typeof v.seed === 'number' && Number.isInteger(v.seed) && v.seed >= 0 && v.seed <= 999999
        ? v.seed
        : 0,
    density: number(v.density, d.density),
    intensity: number(v.intensity, d.intensity),
    links: v.links !== false,
    star_color: color(v.star_color),
    fx_color: color(v.fx_color),
    fx: Array.isArray(v.fx) ? FX_IDS.filter((f) => (v.fx as unknown[]).includes(f)) : null,
    glitch,
    glitch_spans: spans,
    glitch_amount: amount,
    echo: v.echo !== false,
    echo_amount: number(v.echo_amount, d.echo_amount),
    vhs: v.vhs === true,
    vhs_amount: number(v.vhs_amount, d.vhs_amount),
  };
}
