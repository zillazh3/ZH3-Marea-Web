import type { KineticParams } from '@/engine/kinetic/params';
import type { Rgb } from '@/engine/wordfx/fxtypes';
import type { AtmosphereOptions } from './chroma/atmosphere-options';

export interface KineticAssignment {
  readonly presetId: string;
  readonly params: KineticParams;
  readonly seed: string;
}

export type KineticPlanData = Readonly<Record<string, KineticAssignment>>;

export interface ChromaColors {
  readonly background?: Rgb;
  readonly lyrics?: Rgb;
  readonly accent?: Rgb | null;
  readonly invert?: boolean;
}

export type Visualization =
  | { readonly mode: 'standard'; readonly kinetic?: KineticPlanData }
  | {
      readonly mode: 'chroma';
      readonly colors?: ChromaColors;
      readonly kinetic?: KineticPlanData;
      readonly atmosphere?: AtmosphereOptions;
    };

export type VisualizationMode = Visualization['mode'];
