export type Behavior =
  | 'neutral'
  | 'elastic'
  | 'gravity'
  | 'fragment'
  | 'wave'
  | 'impact'
  | 'morph'
  | 'float'
  | 'pulse'
  | 'echo'
  | 'stretch'
  | 'semantic';
export interface KineticParams {
  behavior: Behavior;
  speed: number;
  intensity: number;
  gravity: number;
  elasticity: number;
  damping: number;
  spacing: number;
  size: number;
  response: number;
  bounce: number;
  friction: number;
  cycle: number;
  dispersion: number;
  amp: number;
  freq: number;
  phase: number;
  impStrength: number;
  recovery: number;
  morphHold: number;
  drift: number;
  settleS: number;
  activeGain: number;
  releaseS: number;
  floorEm: number;
  trails: boolean;
  blur: boolean;
  bpm: number;
  beatOffsetS: number;
}
export const DEFAULT_PARAMS: Readonly<KineticParams> = {
  behavior: 'neutral',
  speed: 1.0,
  intensity: 0.8,
  gravity: 0.55,
  elasticity: 0.55,
  damping: 0.35,
  spacing: 0.04,
  size: 120.0,
  response: 0.8,
  bounce: 0.45,
  friction: 0.25,
  cycle: 3.2,
  dispersion: 0.7,
  amp: 0.35,
  freq: 0.6,
  phase: 0.5,
  impStrength: 0.8,
  recovery: 0.55,
  morphHold: 2.2,
  drift: 0.6,
  settleS: 0.12,
  activeGain: 0.04,
  releaseS: 0.25,
  floorEm: 2.0,
  trails: false,
  blur: false,
  bpm: 0.0,
  beatOffsetS: 0.0,
};
export const RANGES = {
  speed: [0.1, 2.5],
  intensity: [0.0, 1.5],
  gravity: [0.0, 1.0],
  elasticity: [0.0, 1.0],
  damping: [0.0, 1.0],
  spacing: [-0.15, 0.8],
  size: [40.0, 220.0],
  response: [0.0, 1.5],
  bounce: [0.0, 0.95],
  friction: [0.0, 1.0],
  cycle: [1.0, 8.0],
  dispersion: [0.0, 1.5],
  amp: [0.0, 1.0],
  freq: [0.05, 2.5],
  phase: [0.0, 1.5],
  impStrength: [0.0, 1.5],
  recovery: [0.0, 1.0],
  morphHold: [0.6, 5.0],
  drift: [0.0, 1.5],
  settleS: [0.05, 0.6],
  activeGain: [0.0, 0.2],
  releaseS: [0.1, 1.0],
  floorEm: [0.8, 6.0],
  bpm: [0.0, 220.0],
  beatOffsetS: [-2.0, 2.0],
} as const;
export function clampParams(raw: Partial<KineticParams> = {}): KineticParams {
  const p = { ...DEFAULT_PARAMS, ...raw };
  for (const key of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
    const [lo, hi] = RANGES[key];
    const v = numeric(p[key]);
    p[key] = Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : DEFAULT_PARAMS[key];
  }
  if (
    ![
      'neutral',
      'elastic',
      'gravity',
      'fragment',
      'wave',
      'impact',
      'morph',
      'float',
      'pulse',
      'echo',
      'stretch',
      'semantic',
    ].includes(p.behavior)
  )
    p.behavior = 'neutral';
  p.trails = Boolean(p.trails as unknown);
  p.blur = Boolean(p.blur as unknown);
  return p;
}
export interface Preset {
  id: string;
  name: string;
  description: string;
  params: KineticParams;
  builtin: boolean;
}
export const BUILTIN_PRESETS: readonly Preset[] = [
  {
    id: 'weightless-dream',
    name: 'Weightless Dream',
    description: 'Slow, ethereal drift',
    params: {
      behavior: 'float',
      speed: 0.55,
      intensity: 0.9,
      gravity: 0.1,
      elasticity: 0.3,
      damping: 0.7,
      spacing: 0.06,
      size: 150,
      response: 0.3,
      bounce: 0.45,
      friction: 0.25,
      cycle: 3.2,
      dispersion: 0.7,
      amp: 0.35,
      freq: 0.6,
      phase: 0.5,
      impStrength: 0.8,
      recovery: 0.55,
      morphHold: 2.2,
      drift: 1.05,
      settleS: 0.12,
      activeGain: 0.04,
      releaseS: 0.25,
      floorEm: 2.0,
      trails: true,
      blur: false,
      bpm: 0.0,
      beatOffsetS: 0.0,
    },
    builtin: true,
  },
  {
    id: 'shattered-memories',
    name: 'Shattered Memories',
    description: 'Letters break apart and rebuild',
    params: {
      behavior: 'fragment',
      speed: 1.0,
      intensity: 1.0,
      gravity: 0.55,
      elasticity: 0.5,
      damping: 0.45,
      spacing: 0.02,
      size: 110,
      response: 0.9,
      bounce: 0.45,
      friction: 0.25,
      cycle: 3.2,
      dispersion: 1.1,
      amp: 0.35,
      freq: 0.6,
      phase: 0.5,
      impStrength: 0.8,
      recovery: 0.55,
      morphHold: 2.2,
      drift: 0.6,
      settleS: 0.12,
      activeGain: 0.04,
      releaseS: 0.25,
      floorEm: 2.0,
      trails: true,
      blur: true,
      bpm: 0.0,
      beatOffsetS: 0.0,
    },
    builtin: true,
  },
  {
    id: 'heartbeat',
    name: 'Heartbeat',
    description: 'Elastic impulses on every word',
    params: {
      behavior: 'elastic',
      speed: 1.0,
      intensity: 1.15,
      gravity: 0.55,
      elasticity: 0.82,
      damping: 0.2,
      spacing: 0.03,
      size: 130,
      response: 1.25,
      bounce: 0.45,
      friction: 0.25,
      cycle: 3.2,
      dispersion: 0.7,
      amp: 0.35,
      freq: 0.6,
      phase: 0.5,
      impStrength: 0.8,
      recovery: 0.55,
      morphHold: 2.2,
      drift: 0.6,
      settleS: 0.12,
      activeGain: 0.04,
      releaseS: 0.25,
      floorEm: 2.0,
      trails: false,
      blur: false,
      bpm: 0.0,
      beatOffsetS: 0.0,
    },
    builtin: true,
  },
  {
    id: 'falling-apart',
    name: 'Falling Apart',
    description: 'Every letter falls on its own',
    params: {
      behavior: 'gravity',
      speed: 1.0,
      intensity: 0.9,
      gravity: 0.6,
      elasticity: 0.55,
      damping: 0.4,
      spacing: 0.02,
      size: 120,
      response: 0.6,
      bounce: 0.42,
      friction: 0.3,
      cycle: 3.5,
      dispersion: 0.7,
      amp: 0.35,
      freq: 0.6,
      phase: 0.5,
      impStrength: 0.8,
      recovery: 0.55,
      morphHold: 2.2,
      drift: 0.6,
      settleS: 0.12,
      activeGain: 0.04,
      releaseS: 0.25,
      floorEm: 2.0,
      trails: false,
      blur: true,
      bpm: 0.0,
      beatOffsetS: 0.0,
    },
    builtin: true,
  },
  {
    id: 'liquid-motion',
    name: 'Liquid Motion',
    description: 'Continuous fluid deformation',
    params: {
      behavior: 'wave',
      speed: 1.0,
      intensity: 1.0,
      gravity: 0.55,
      elasticity: 0.6,
      damping: 0.5,
      spacing: 0.0,
      size: 150,
      response: 0.55,
      bounce: 0.45,
      friction: 0.25,
      cycle: 3.2,
      dispersion: 0.7,
      amp: 0.45,
      freq: 0.55,
      phase: 0.42,
      impStrength: 0.8,
      recovery: 0.55,
      morphHold: 2.2,
      drift: 0.6,
      settleS: 0.12,
      activeGain: 0.04,
      releaseS: 0.25,
      floorEm: 2.0,
      trails: true,
      blur: false,
      bpm: 0.0,
      beatOffsetS: 0.0,
    },
    builtin: true,
  },
  {
    id: 'bass-drop',
    name: 'Bass Drop',
    description: 'Dry, hard hits',
    params: {
      behavior: 'impact',
      speed: 1.0,
      intensity: 1.0,
      gravity: 0.6,
      elasticity: 0.6,
      damping: 0.35,
      spacing: 0.02,
      size: 110,
      response: 1.0,
      bounce: 0.45,
      friction: 0.25,
      cycle: 3.2,
      dispersion: 0.7,
      amp: 0.35,
      freq: 0.6,
      phase: 0.5,
      impStrength: 1.0,
      recovery: 0.5,
      morphHold: 2.2,
      drift: 0.6,
      settleS: 0.12,
      activeGain: 0.04,
      releaseS: 0.25,
      floorEm: 2.0,
      trails: false,
      blur: true,
      bpm: 0.0,
      beatOffsetS: 0.0,
    },
    builtin: true,
  },
  {
    id: 'shape-shift',
    name: 'Shape Shift',
    description: 'Compositions that transform',
    params: {
      behavior: 'morph',
      speed: 1.0,
      intensity: 0.8,
      gravity: 0.55,
      elasticity: 0.45,
      damping: 0.55,
      spacing: 0.05,
      size: 130,
      response: 0.6,
      bounce: 0.45,
      friction: 0.25,
      cycle: 3.2,
      dispersion: 0.7,
      amp: 0.35,
      freq: 0.6,
      phase: 0.5,
      impStrength: 0.8,
      recovery: 0.55,
      morphHold: 2.0,
      drift: 0.6,
      settleS: 0.12,
      activeGain: 0.04,
      releaseS: 0.25,
      floorEm: 2.0,
      trails: false,
      blur: true,
      bpm: 0.0,
      beatOffsetS: 0.0,
    },
    builtin: true,
  },
  {
    id: 'lyric-semantics',
    name: 'Lyric Semantics',
    description: 'Each word moves by what it means',
    params: {
      behavior: 'semantic',
      speed: 1.0,
      intensity: 0.9,
      gravity: 0.55,
      elasticity: 0.55,
      damping: 0.4,
      spacing: 0.02,
      size: 100,
      response: 0.8,
      bounce: 0.4,
      friction: 0.3,
      cycle: 2.6,
      dispersion: 0.8,
      amp: 0.35,
      freq: 0.6,
      phase: 0.5,
      impStrength: 0.8,
      recovery: 0.55,
      morphHold: 2.2,
      drift: 0.8,
      settleS: 0.12,
      activeGain: 0.04,
      releaseS: 0.25,
      floorEm: 2.0,
      trails: false,
      blur: true,
      bpm: 0.0,
      beatOffsetS: 0.0,
    },
    builtin: true,
  },
];
export const DEFAULT_ASSIGNMENTS: Readonly<Record<string, string>> = {
  broken: 'shattered-memories',
  water: 'liquid-motion',
  dream: 'weightless-dream',
  air: 'weightless-dream',
  cloud: 'weightless-dream',
  love: 'heartbeat',
  anger: 'bass-drop',
  scream: 'bass-drop',
  sadness: 'falling-apart',
  loss: 'falling-apart',
  time: 'shape-shift',
};
export const BUILTIN = BUILTIN_PRESETS;
export const getBuiltin = (id: string): Preset | undefined =>
  BUILTIN_PRESETS.find((p) => p.id === id);
export function presetForCategory(
  category: string,
  assignments: Readonly<Record<string, string>> = {},
): Preset | undefined {
  if (assignments[category] === 'none') return undefined;
  return getBuiltin(assignments[category] ?? '') ?? getBuiltin(DEFAULT_ASSIGNMENTS[category] ?? '');
}

function numeric(value: unknown): number {
  return Number(value);
}
