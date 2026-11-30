import type { FxPlanData, Rgb } from '@/engine/wordfx/fxtypes';
import type { AtmosphereFx } from './atmosphere-options';

export const MOODS = [
  'stellar',
  'love',
  'fire',
  'rain',
  'void',
  'memory',
  'freedom',
  'euphoria',
] as const;
export type Mood = (typeof MOODS)[number];
export const MOOD_RECIPES: Record<Mood, readonly AtmosphereFx[]> = {
  stellar: ['sparkles', 'shooting', 'dust'],
  love: ['bokeh', 'pulse', 'sparkles'],
  fire: ['embers', 'sparkles'],
  rain: ['rain', 'dust'],
  void: ['dust', 'orbits'],
  memory: ['orbits', 'dust', 'bokeh'],
  freedom: ['wind', 'aurora', 'shooting'],
  euphoria: ['sparkles', 'shooting', 'bokeh', 'pulse'],
};
export const MOOD_TINTS: Record<Mood, Rgb> = {
  stellar: [190, 215, 255],
  love: [255, 140, 185],
  fire: [255, 150, 70],
  rain: [150, 195, 255],
  void: [175, 170, 215],
  memory: [240, 195, 140],
  freedom: [140, 235, 205],
  euphoria: [255, 215, 110],
};
export const MOOD_BLUR: Record<Mood, number> = {
  love: 0.04,
  fire: 0.03,
  rain: 0.022,
  void: 0.055,
  memory: 0.035,
  freedom: 0.03,
  euphoria: 0.022,
  stellar: 0.04,
};
const GROUPS: Record<Mood, readonly string[]> = {
  love: ['love', 'desire', 'tenderness', 'longing', 'healing', 'whisper'],
  fire: ['fire', 'anger', 'scream', 'electric', 'summer'],
  rain: ['sadness', 'loss', 'anguish', 'water', 'winter', 'cold', 'broken'],
  void: ['loneliness', 'numbness', 'shadow', 'death', 'fear', 'dryness'],
  memory: [
    'time',
    'memory',
    'photo',
    'autumn',
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ],
  freedom: ['freedom', 'air', 'hope', 'breath', 'cloud', 'spring', 'growth', 'earth'],
  euphoria: ['joy', 'intoxication'],
  stellar: ['celestial', 'light', 'dream', 'calm'],
};
export function readMood(plan: FxPlanData | null | undefined) {
  const weights = new Map<Mood, number>(MOODS.map((m) => [m, 0]));
  for (const fx of Object.values(plan?.words ?? {}))
    fx.match.categories.slice(0, 2).forEach((category, rank) => {
      const root = category.split('.')[0] ?? '',
        mood = MOODS.find((m) => GROUPS[m].includes(root));
      if (mood)
        weights.set(
          mood,
          (weights.get(mood) ?? 0) + Math.max(0.05, fx.match.score) * (rank === 0 ? 1 : 0.5),
        );
    });
  const ranked = [...weights].filter(([, weight]) => weight > 0).sort((a, b) => b[1] - a[1]);
  const sum = ranked.reduce((total, [, weight]) => total + weight, 0);
  return {
    top: ranked[0]?.[0] ?? 'stellar',
    shares: ranked.map(([mood, weight]) => ({ mood, share: weight / sum })),
  } as const;
}

export function detectMood(plan: FxPlanData | null | undefined): Mood {
  return readMood(plan).top;
}
