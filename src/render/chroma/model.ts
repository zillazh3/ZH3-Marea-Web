import { wordGroups, type Syllable } from '@/engine/lyrics';
import type { FxWordEntry, Rgb } from '@/engine/wordfx/fxtypes';
import { planRmsAt, planStrainAt, planWordFx } from '@/engine/wordfx/planLookup';
import type { SceneSpec } from '../renderer';
import { hash01 } from '@/engine/wordfx/animParticles';
import { sha1Uint64 } from '@/shared/sha1';

export const WHITE: Rgb = [255, 255, 255];
export const BLUE: Rgb = [22, 72, 216];
export const clamp = (x: number): number => Math.max(0, Math.min(1, x));
export const smooth = (x: number): number => {
  const u = clamp(x);
  return u * u * (3 - 2 * u);
};
export function hash(seed: number | bigint, ...keys: number[]): number {
  return hash01(seed, ...keys);
}
function seedOf(text: string): bigint {
  return sha1Uint64(`chroma:${text}:0`);
}
export function contrast(a: Rgb, b: Rgb): number {
  const lum = (rgb: Rgb): number =>
    rgb.reduce((s, v, i) => {
      const c = v / 255;
      return (
        s +
        (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) *
          required([0.2126, 0.7152, 0.0722][i])
      );
    }, 0);
  const x = lum(a),
    y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
export function readable(background: Rgb, preferred: Rgb): Rgb {
  return contrast(background, preferred) >= 4.5
    ? preferred
    : contrast(background, WHITE) >= contrast(background, [0, 0, 0])
      ? WHITE
      : [0, 0, 0];
}
export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [0, 1, 2].map((i) =>
    Math.round(required(a[i]) + (required(b[i]) - required(a[i])) * t),
  ) as unknown as Rgb;
}
const ALIASES: Record<string, string> = {
  love: 'love',
  desire: 'love',
  tenderness: 'love',
  fire: 'fire',
  sadness: 'sadness',
  loss: 'sadness',
  celestial: 'celestial',
  light: 'celestial',
  loneliness: 'loneliness',
  numbness: 'loneliness',
  time: 'time',
  memory: 'time',
  anger: 'anger',
  scream: 'anger',
  freedom: 'freedom',
  hope: 'freedom',
  air: 'freedom',
  water: 'water',
};
const CRACK: Record<string, number> = {
  broken: 1,
  anguish: 1,
  death: 1,
  scream: 0.9,
  fear: 0.75,
  anger: 0.7,
  sadness: 0.7,
  loss: 0.7,
  shadow: 0.6,
};
export const BLOOD = new Set([
  'sangre',
  'sangrar',
  'sangrando',
  'herida',
  'heridas',
  'blood',
  'bleed',
  'bleeding',
  'wound',
  'wounds',
  'bleeds',
]);
/** Desktop default of the semantic slider; the web has no control for it yet. */
export const SEMANTIC = 0.55;
export interface ChromaWord {
  text: string;
  parts: readonly Syllable[];
  index: number;
  begin: number;
  end: number;
  category: string;
  crack: number;
  fragments: boolean;
  fx: FxWordEntry | null;
}
export interface ChromaCard {
  words: ChromaWord[];
  begin: number;
  end: number;
  line: number;
  background: boolean;
  approx: boolean;
  hero: number;
  seed: bigint;
  inverted: boolean;
}
export function buildCards(spec: SceneSpec): ChromaCard[] {
  const cards: ChromaCard[] = [];
  const add = (
    parts: readonly Syllable[],
    line: number,
    background: boolean,
    approx: boolean,
    start: number,
    end: number,
    offset = 0,
  ): void => {
    const words = wordGroups(parts)
      .map((parts, i): ChromaWord => {
        const text = parts
          .map((p) => p.text)
          .join('')
          .trim()
          .toUpperCase();
        const fx = planWordFx(spec.fxPlan, line, i + offset, background);
        const cats = fx?.match.categories.map((c) => required(c.split('.')[0])) ?? [];
        const begin = Math.min(...parts.map((p) => p.begin)) / 1000,
          end = Math.max(...parts.map((p) => Math.max(p.begin, p.end))) / 1000;
        const category =
          cats.map((c) => ALIASES[c]).find(Boolean) ??
          (fx && BLOOD.has(text.toLowerCase()) ? 'anger' : '');
        const crack =
          spec.params.reduce || background
            ? 0
            : Math.max(
                ...cats.map((c) => CRACK[c] ?? 0),
                end - begin >= 0.5 && planStrainAt(spec.fxPlan, (begin + end) / 2) >= 0.75
                  ? 0.6
                  : 0,
              ) * Math.min(1, SEMANTIC * 1.6);
        const assignment =
          spec.visualization?.mode === 'chroma'
            ? spec.visualization.kinetic?.[`${String(line)}:${String(i + offset)}`]
            : undefined;
        const fragments =
          !spec.params.reduce &&
          !background &&
          (crack > 0 ||
            (assignment?.params.behavior === 'fragment' && assignment.params.intensity > 0));
        return { text, parts, index: i + offset, begin, end, category, crack, fragments, fx };
      })
      .filter((w) => w.text);
    approx ||= !words.some((w) => w.end > w.begin);
    const batches: ChromaWord[][] = [];
    let batch: ChromaWord[] = [];
    for (const word of words) {
      const featured =
        !background &&
        word.category &&
        word.end - word.begin >= 0.85 &&
        word.text.length >= 2 &&
        word.text.length <= 12;
      if (
        !approx &&
        batch.length &&
        (batch.length >= 4 || word.begin - required(batch.at(-1)).end >= 0.27 || featured)
      ) {
        batches.push(batch);
        batch = [];
      }
      if (!approx && featured) batches.push([word]);
      else batch.push(word);
    }
    if (batch.length) batches.push(batch);
    for (const words of batches) {
      const begin = approx ? start / 1000 : Math.max(start / 1000, required(words[0]).begin);
      let hero = -1;
      // Highest (score, duration, length); a full tie goes to the later word.
      const rank = (w: ChromaWord): number[] => [
        w.fx?.match.score ?? 0,
        w.end - w.begin,
        w.text.length,
      ];
      words.forEach((w, i) => {
        if (!w.category) return;
        const mine = rank(w),
          best = hero < 0 ? null : rank(required(words[hero]));
        const lead = best?.findIndex((v, k) => v !== mine[k]) ?? -1;
        if (!best || lead < 0 || required(mine[lead]) > required(best[lead])) hero = i;
      });
      cards.push({
        words,
        begin,
        end: Math.max(
          begin + 0.04,
          approx ? end / 1000 : Math.min(end / 1000, Math.max(...words.map((w) => w.end))),
        ),
        line,
        background,
        approx,
        hero,
        seed: seedOf(words.map((w) => w.text).join(' ')),
        inverted: false,
      });
    }
  };
  spec.lyrics.lines.forEach((line, i) => {
    add(line.syllables, i, false, line.approx, line.start, line.end);
    let offset = wordGroups(line.syllables).length;
    for (const bg of line.bg) {
      add(bg.syllables, i, true, false, bg.start, bg.end, offset);
      offset += wordGroups(bg.syllables).length;
    }
  });
  cards.sort(
    (a, b) => a.begin - b.begin || Number(a.background) - Number(b.background) || a.line - b.line,
  );
  let nextFlip = (cards[0]?.begin ?? Infinity) + 2,
    inverted = false;
  for (const card of cards) {
    const midpoint = (card.begin + card.end) / 2,
      hero = card.words[card.hero];
    const peak =
      card.end - card.begin >= 0.7 &&
      ((planRmsAt(spec.fxPlan, midpoint) >= 0.72 &&
        planRmsAt(spec.fxPlan, midpoint) - planRmsAt(spec.fxPlan, card.begin - 0.25) >= 0.12) ||
        planStrainAt(spec.fxPlan, midpoint) >= 0.72 ||
        (!!hero && hero.end - hero.begin >= 0.7 && (hero.fx?.params.vector[1] ?? 0) >= 0.55));
    if (
      spec.visualization?.mode === 'chroma' &&
      spec.visualization.colors?.invert !== false &&
      !spec.params.reduce &&
      !card.background &&
      card.begin >= nextFlip &&
      peak
    ) {
      inverted = !inverted;
      nextFlip = card.begin + 3.5;
    }
    card.inverted = inverted;
  }
  for (const background of [false, true]) {
    const lane = cards.filter((c) => c.background === background);
    lane.forEach((c, i) => {
      if (!c.approx)
        c.end = Math.max(
          c.end,
          Math.min(required(c.words.at(-1)).begin + 0.55, lane[i + 1]?.begin ?? Infinity),
        );
    });
  }
  return cards;
}

export function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing Chroma geometry.');
  return value;
}
