import { required } from './model';
import type { Canvas, CanvasKit, Paint, TextBlob } from 'canvaskit-wasm';
import {
  LineSim,
  type Frame,
  type Glyph,
  type GlyphPose,
  type KineticParams,
  type WordSpan,
} from '@/engine/kinetic';
import type { Syllable } from '@/engine/lyrics';
import { D_MIN, POST, PROFILES, TAIL, bump } from '@/engine/motion';
import { pyRound } from '@/shared/pycompat';
import type { SceneSpec } from '../renderer';
import { WM_SIZE } from '../overlays';
import type { Rgb } from '../style';
import { Fonts } from '../text';
import type { FxParams } from '@/engine/wordfx/fxtypes';
import { planRmsAt, planStrainAt } from '@/engine/wordfx/planLookup';
import type { KineticPose, KineticView } from '../oleaje';
import { backdropDarkFactor, WordfxRenderCaches, type LetterBox } from '../wordfx/caches';
import { drawWordFx } from '../wordfx/draw';
import { detectMood, MOOD_BLUR, MOOD_TINTS, type Mood } from './mood';
import { SemanticFx } from './semantic';
import { Atmosphere } from './atmosphere';
import { parseAtmosphereOptions } from './atmosphere-options';
import {
  BLUE,
  WHITE,
  BLOOD,
  buildCards,
  clamp,
  contrast,
  hash,
  mix,
  readable,
  SEMANTIC,
  smooth,
  type ChromaCard,
  type ChromaWord,
} from './model';
export { readable as readableInk } from './model';

interface Letter {
  ch: string;
  x: number;
  width: number;
  blob: TextBlob;
  syllable: number;
  ordinal: number;
  count: number;
}
interface InkWord extends ChromaWord {
  x: number;
  y: number;
  size: number;
  width: number;
  letters: Letter[];
  sim: LineSim | null;
  /** 1 for a word sung in 0.9 s or more, down to 0.3: scales how much it moves. */
  pace: number;
  /** Sung onsets of the word, in seconds. */
  beats: number[];
  /** Seconds at which every syllable is fully inked. */
  fullInkAt: number;
  /** An Oleaje assignment plays as authored, without the Chroma rebound. */
  assigned: boolean;
  /** The parameters its simulation runs with (an assignment's own, untouched). */
  kinetic: Partial<KineticParams>;
}
interface TimedCard extends ChromaCard {
  outStart: number;
  outEnd: number;
}
interface InkCard extends Omit<TimedCard, 'words'> {
  words: InkWord[];
  sx: number;
  sy: number;
  top: number;
  height: number;
}
const CARD_CACHE_SIZE = 32;
/** em above the baseline that letters rotate and scale around (desktop CENTER_Y). */
const CENTER_Y = 0.35;
/** Limits of a letter's pose (em / radians / scale delta): Chroma's own motion stays close to its slot, an Oleaje assignment does not. */
const NARROW = { reach: 0.3, turn: 0.45, lo: -0.4, hi: 0.5 } as const;
const WIDE = { reach: 4, turn: 3.2, lo: -0.9, hi: 1.5 } as const;
/** The word-level blur and the ghost trail cost ~250 and ~70 ms a frame on a 400 px word, and Oleaje's own trails already cover them. */
const GLOW_MIN_CONTRAST = 1.4;
/** Desktop default animation slider; the web has no control for it yet. */
const ANIMATION = 0.65;
const DEFAULT_ANIMATION = 0.65;
/** A finished word keeps its exit ripple this long, then settles. */
const EXIT_RIPPLE_S = 0.45;
const EXIT_SETTLE_S = 0.35;
const REBOUND = PROFILES.rebote;
const REBOUND_ATTACK_S = 0.03;
const REBOUND_STAGGER_S = 0.045;
const REBOUND_RATE = 2;
const REBOUND_WINDOW_S =
  REBOUND_ATTACK_S + REBOUND_STAGGER_S + (POST * D_MIN + TAIL) / REBOUND_RATE;

/** Press and rebound of a word impact: the first onset, or a quieter one per later onset. */
function impulse(elapsed: number, duration: number): { press: number; rebound: number } {
  if (!(elapsed >= 0 && elapsed < duration)) return { press: 0, rebound: 0 };
  const phase = elapsed / duration;
  return {
    press: 1 - smooth(phase / 0.34),
    rebound: smooth(phase / 0.28) * (1 - smooth((phase - 0.28) / 0.72)),
  };
}

function upperBound(times: readonly number[], time: number): number {
  let left = 0;
  let right = times.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (required(times[mid]) <= time) left = mid + 1;
    else right = mid;
  }
  return left;
}
const BEHAVIORS = {
  love: 'elastic',
  fire: 'pulse',
  sadness: 'neutral',
  celestial: 'float',
  loneliness: 'neutral',
  time: 'echo',
  anger: 'impact',
  freedom: 'wave',
  water: 'wave',
} as const;
const TINTS: Record<string, Rgb> = {
  love: [255, 140, 185],
  fire: [255, 115, 35],
  anger: [255, 115, 35],
  sadness: [150, 195, 255],
  water: [150, 195, 255],
  celestial: [200, 220, 255],
  loneliness: [175, 215, 230],
  freedom: [175, 215, 230],
  time: [175, 215, 230],
};

/** Independent song-time compositor; no scrolling-engine state is read or advanced. */
export class ChromaRenderer {
  private readonly fonts: Fonts;
  private readonly ownsFonts: boolean;
  private readonly paint: Paint;
  private readonly stroke: Paint;
  private readonly cards: TimedCard[];
  private readonly starts: number[];
  private readonly prefixEnds: number[];
  private readonly leads: TimedCard[];
  private readonly leadStarts: number[];
  private readonly layouts = new Map<TimedCard, InkCard>();
  private readonly palettes: readonly (readonly [Rgb, Rgb, Rgb])[];
  private readonly left: number;
  private readonly right: number;
  private readonly top: number;
  private readonly bottom: number;
  private readonly portrait: boolean;
  private readonly landscape: boolean;
  private readonly echoSlots = new Map<
    TimedCard,
    { word: ChromaWord; x: number; y: number; size: number }[]
  >();
  private disposed = false;
  private readonly mood: Mood;
  private readonly wfx: WordfxRenderCaches;
  /** The phrase's background colour of the frame being drawn (a word's glow must read against it). */
  private backdrop: Rgb = BLUE;
  private readonly fxParamCache = new Map<string, FxParams>();
  private readonly semantic: SemanticFx;
  private readonly atmosphere: Atmosphere;

  constructor(
    private readonly ck: CanvasKit,
    private readonly sharedFonts: Fonts,
    antonData: ArrayBuffer | null,
    private readonly spec: SceneSpec,
    palette: readonly Rgb[],
  ) {
    this.fonts = antonData ? new Fonts(ck, antonData, antonData) : sharedFonts;
    this.ownsFonts = !!antonData;
    const atmosphere = parseAtmosphereOptions(
      spec.visualization?.mode === 'chroma' ? spec.visualization.atmosphere : undefined,
    );
    this.mood = atmosphere.mood === 'auto' ? detectMood(spec.fxPlan) : atmosphere.mood;
    this.atmosphere = new Atmosphere(ck, spec, atmosphere, this.mood);
    this.semantic = new SemanticFx(ck);
    this.wfx = new WordfxRenderCaches(ck);
    this.paint = new ck.Paint();
    this.paint.setAntiAlias(true);
    this.stroke = new ck.Paint();
    this.stroke.setAntiAlias(true);
    this.stroke.setStyle(ck.PaintStyle.Stroke);
    this.stroke.setStrokeCap(ck.StrokeCap.Round);
    const { width: w, height: h } = spec;
    this.portrait = h > w * 1.15;
    this.landscape = w > h * 1.3;
    this.left = w * (this.portrait ? 0.075 : 0.065);
    this.right = w * (this.portrait ? 0.83 : 0.935);
    this.top = h * (this.portrait ? 0.16 : 0.1);
    this.bottom = h * (this.portrait ? 0.76 : 0.9);
    const colors = spec.visualization?.mode === 'chroma' ? spec.visualization.colors : undefined;
    const bg = colors?.background ?? BLUE,
      fg = colors?.lyrics ?? WHITE;
    this.palettes = [
      [bg, readable(bg, fg)],
      [fg, readable(fg, bg)],
    ].map(([bg, fg]) => {
      const candidates = colors?.accent
        ? [colors.accent]
        : palette.filter((c) => Math.max(...c) - Math.min(...c) >= 24);
      const accent =
        [...candidates, [255, 185, 143] as Rgb]
          .map((c) => mix(required(fg), c, 0.35))
          .find((c) => contrast(c, required(bg)) >= 4.5) ?? required(fg);
      return [required(bg), required(fg), accent] as const;
    });
    this.cards = buildCards(spec).map((card) => ({ ...card, outStart: 0, outEnd: 0 }));
    const leads = this.cards.filter((c) => !c.background);
    leads.forEach((card, i) => {
      if (spec.params.reduce || card.words.every((w) => w.crack > 0)) return;
      const span = card.end - card.begin,
        duration = Math.max(0.08, Math.min(0.16, 0.12 * span));
      const end = Math.min(
        card.end + Math.max(0, Math.min(duration, (leads[i + 1]?.begin ?? Infinity) - card.end)),
        leads[i + 1]?.begin ?? Infinity,
      );
      const ink = card.approx
        ? card.begin + Math.min(0.18, span * 0.5)
        : Math.max(
            ...card.words.flatMap((w) =>
              w.parts.map(
                (p) => p.begin / 1000 + Math.min(0.1, Math.max(0, p.end - p.begin) * 0.0004),
              ),
            ),
          );
      const start = Math.max(ink, end - duration);
      if (ink <= card.end && end - start >= 0.05) {
        card.outStart = start;
        card.outEnd = end;
      }
    });
    this.leads = leads;
    this.leadStarts = leads.map((card) => card.begin);
    this.starts = this.cards.map((card) => card.begin);
    let tail = -Infinity;
    this.prefixEnds = this.cards.map((card) => {
      tail = Math.max(tail, card.outEnd, card.end + (card.background ? 0.5 : 0.8));
      return tail;
    });
  }

  private width(text: string, size: number): number {
    return this.fonts.glyphs(text, size).width;
  }
  private letterBlob(ch: string, size: number): TextBlob {
    return this.ck.TextBlob.MakeFromText(ch, this.fonts.font(size));
  }
  private layoutFor(card: TimedCard): InkCard {
    const cached = this.layouts.get(card);
    const layout = cached ?? this.layout(card);
    this.layouts.delete(card);
    this.layouts.set(card, layout);
    return layout;
  }

  private layout(card: TimedCard): InkCard {
    const { width: w, height: h } = this.spec,
      single = card.words.length === 1;
    const sx = single ? (this.landscape ? 0.9 : 0.64) : 0.85,
      sy = single ? (this.landscape ? 1.12 : 1.26) : 1.06;
    const avail = (this.right - this.left) / sx,
      lineHeight = single ? 1.04 : 1.12,
      maxHeight = (this.bottom - this.top) * (single ? 0.95 : 0.92);
    let size = single ? Math.min(w * 0.76, h * 0.84) : Math.min(w * 0.26, h * 0.3);
    let rows: { word: ChromaWord; x: number; width: number }[][] = [],
      widths: number[] = [];
    for (let attempt = 0; attempt < 24; attempt++) {
      rows = [[]];
      widths = [0];
      const space = this.width(' ', size),
        ww = card.words.map((word) => this.width(word.text, size));
      card.words.forEach((word, i) => {
        const width = required(ww[i]),
          limit = avail * (this.landscape ? 0.88 : 1);
        let needed = width;
        if (word.text.length <= 2 && i + 1 < ww.length) {
          const pair = width + space + required(ww[i + 1]);
          if (pair <= limit) needed = pair;
        }
        const row = required(rows.at(-1)),
          lastConnector = !!row.length && required(row.at(-1)).word.text.length <= 2;
        if (
          row.length &&
          (required(widths.at(-1)) + space + needed > limit ||
            (this.portrait && card.words.length <= 4 && !lastConnector))
        ) {
          rows.push([]);
          widths.push(0);
        }
        const x = required(widths.at(-1)) + (required(rows.at(-1)).length ? space : 0);
        required(rows.at(-1)).push({ word, x, width });
        widths[widths.length - 1] = x + width;
      });
      const height = rows.length * size * lineHeight * sy;
      if (Math.max(...widths) <= avail * 0.97 && height <= maxHeight) break;
      size *= Math.min(0.9, (avail * 0.95) / Math.max(...widths, 1), maxHeight / height);
    }
    const height = rows.length * size * lineHeight * sy,
      top = (this.top + this.bottom - height) / 2;
    const words: InkWord[] = [];
    rows.forEach((row, ri) => {
      const bias = this.landscape && !single ? (ri % 2 === 0 ? 0.13 : 0.87) : 0.5;
      const x0 = this.left + (avail - required(widths[ri])) * bias * sx,
        y = top + (ri * lineHeight + 0.86) * size * sy;
      row.forEach(({ word, x, width }) => {
        const letters: Letter[] = [];
        let px = 0;
        word.parts.forEach((part, si) => {
          let text = part.text.toUpperCase();
          if (si === 0) text = text.trimStart();
          if (si === word.parts.length - 1) text = text.trimEnd();
          const chars = Array.from(text);
          chars.forEach((ch, ordinal) => {
            const width = this.width(ch, size);
            letters.push({
              ch,
              x: px,
              width,
              blob: this.letterBlob(ch, size),
              syllable: si,
              ordinal,
              count: chars.length,
            });
            px += width;
          });
        });
        const hero = card.words[card.hero] === word;
        const pace = Math.max(0.3, Math.min(1, (word.end - word.begin) / 0.9));
        const assignment =
          this.spec.visualization?.mode === 'chroma'
            ? this.spec.visualization.kinetic?.[`${String(card.line)}:${String(word.index)}`]
            : undefined;
        const kinetic = this.kineticParams(word, hero, pace, assignment?.params);
        let sim: LineSim | null = null;
        if (!this.spec.params.reduce && !card.approx && letters.length) {
          // Desktop ids a simulated word as index * 64 + syllable, so per-glyph random draws match.
          const wordId = (syllable: number): number => word.index * 64 + Math.min(syllable, 63);
          const glyphs: Glyph[] = letters.map((l) => ({
            ch: l.ch,
            x: (l.x + l.width / 2) / size,
            y: -CENTER_Y,
            w: l.width / size,
            word: wordId(l.syllable),
            i: l.ordinal,
          }));
          const spans: WordSpan[] = word.parts.map((p, i) => [
            wordId(i),
            p.begin / 1000,
            Math.max(p.begin, p.end) / 1000,
          ]);
          sim = new LineSim(glyphs, spans, kinetic, card.seed, [-3, -3, width / size + 3, 3], {
            lineStartS: card.begin,
            lineEndS: card.end,
            originS: card.begin - 0.15,
            leadS: 0.1,
            tailS: 0.6,
          });
        }
        const beats = [
          ...new Set(word.parts.filter((p) => p.text.trim()).map((p) => p.begin / 1000)),
        ].sort((m, n) => m - n);
        const fullInkAt = Math.max(
          word.begin,
          ...word.parts
            .filter((p) => p.text.trim())
            .map((p) => {
              const begin = p.begin / 1000,
                next = beats.find((b) => b > begin);
              return (
                begin +
                Math.min(
                  0.1,
                  Math.max(0, p.end - p.begin) * 0.0004,
                  ((next ?? begin + 0.2) - begin) * 0.5,
                )
              );
            }),
        );
        words.push({
          ...word,
          x: x0 + x * sx,
          y,
          size,
          width,
          letters,
          sim,
          pace,
          beats,
          fullInkAt,
          assigned: assignment !== undefined,
          kinetic,
        });
      });
    });
    return { ...card, words, sx, sy, top, height };
  }

  private impact(word: InkWord, t: number): { press: number; rebound: number } {
    const first = word.beats[0] ?? word.begin,
      k = ANIMATION * word.pace;
    let { press, rebound } = impulse(t - first, Math.min(0.2, (word.end - first) * 0.5));
    const index = upperBound(word.beats, t) - 1;
    if (index > 0) {
      const onset = required(word.beats[index]),
        next = word.beats[index + 1] ?? word.end,
        short = impulse(t - onset, Math.min(0.115, next - onset));
      press = Math.max(press, short.press * 0.42);
      rebound = Math.max(rebound, short.rebound * 0.42);
    }
    return { press: press * k, rebound: rebound * k };
  }

  /** How far a letter is into its syllable's elastic rebound (desktop `_rebound`). */
  private rebound(
    card: InkCard,
    word: InkWord,
    part: Syllable,
    letter: Letter,
    reveal: number,
    t: number,
  ): number {
    if (card.background || card.approx || word.assigned || reveal <= 0) return 0;
    const elapsed = t - part.begin / 1000;
    if (!(elapsed > 0 && elapsed < REBOUND_WINDOW_S)) return 0;
    const stagger = Math.min(REBOUND_STAGGER_S, reveal / 2) / Math.max(1, letter.count - 1),
      peak = REBOUND_ATTACK_S + letter.ordinal * stagger;
    return (
      bump((elapsed - peak) * REBOUND_RATE, D_MIN, REBOUND.settle) *
      smooth(elapsed / REBOUND_ATTACK_S) *
      (0.35 + (0.65 * reveal) / 0.1)
    );
  }

  /** Desktop `_kin_params`: an Oleaje assignment plays exactly as authored. */
  private kineticParams(
    word: ChromaWord,
    hero: boolean,
    pace: number,
    assigned: KineticParams | undefined,
  ): Partial<KineticParams> {
    // A fast word settles sooner (rounded so words of similar pace share one rhythm).
    const settle = Math.max(0.08, pyRound((0.42 * pace) / 0.02) * 0.02),
      release = Math.max(0.1, pyRound((0.35 * pace) / 0.02) * 0.02);
    if (assigned) return { ...assigned };
    return {
      behavior: word.category ? BEHAVIORS[word.category as keyof typeof BEHAVIORS] : 'elastic',
      intensity: word.category ? (hero ? 1 : 0.7) : 0.9,
      response: 1,
      settleS: settle,
      releaseS: release,
      activeGain: word.category && hero ? 0.12 : 0,
      trails: hero,
      blur: hero,
    };
  }

  private color(rgb: Rgb, alpha = 1, paint = this.paint): void {
    paint.setColor(this.ck.Color(rgb[0], rgb[1], rgb[2], clamp(alpha)));
  }

  render(canvas: Canvas, tMs: number): void {
    if (this.disposed) return;
    const t = Math.round(tMs * 1e6) / 1e9,
      { width: w } = this.spec;
    const inverted = this.leads[upperBound(this.leadStarts, t) - 1]?.inverted ?? false;
    const [bg, fg, accent] = required(this.palettes[Number(inverted)]);
    this.backdrop = bg;
    canvas.clear(this.ck.Color(...bg));
    this.atmosphere.draw(canvas, t, bg, fg);
    const visible = this.cards.slice(upperBound(this.prefixEnds, t), upperBound(this.starts, t));
    for (const card of visible) {
      if (this.atmosphere.options.echo && card.background && card.begin <= t && t < card.end + 0.5)
        this.echo(canvas, card, t, fg, bg);
    }
    this.atmosphere.vhs(canvas, t);
    // Backing vocals are drawn only by the echo layer; with echo off they are not drawn at all.
    const active = visible.filter((c) => !c.background && t < Math.max(c.end, c.outEnd));
    // The focused word is the hero of the latest lead card whose hero is being sung.
    const focusCard = [...active].reverse().find((c) => {
      const hero = c.words[c.hero];
      return hero !== undefined && hero.begin <= t && t < hero.end;
    });
    const destination = canvas;
    const recorder =
      this.atmosphere.options.glitch !== 'off' && !this.spec.params.reduce
        ? new this.ck.PictureRecorder()
        : null;
    if (recorder)
      canvas = recorder.beginRecording(this.ck.LTRBRect(0, 0, this.spec.width, this.spec.height));
    canvas.save();
    canvas.clipRect(
      this.ck.LTRBRect(
        this.left * 0.6,
        this.top * 0.7,
        this.right + this.spec.width * 0.02,
        this.bottom + this.spec.height * 0.025,
      ),
      this.ck.ClipOp.Intersect,
      true,
    );
    active.forEach((source, lane) => {
      const card = this.layoutFor(source);
      const room = (this.bottom - this.top) / active.length;
      const voiceScale = active.length > 1 ? Math.min(1, (room * 0.86) / card.height) : 1;
      const voiceX = ((this.left + this.right) / 2) * (1 - voiceScale);
      const voiceY =
        active.length > 1
          ? this.top + (lane + 0.5) * room - voiceScale * (card.top + card.height / 2)
          : 0;
      const out =
        card.outEnd > card.outStart && t >= card.outStart
          ? smooth((t - card.outStart) / (card.outEnd - card.outStart))
          : 0;
      canvas.save();
      canvas.translate(voiceX, voiceY);
      canvas.scale(voiceScale, voiceScale);
      canvas.translate(w / 2, card.top + card.height / 2);
      canvas.scale(1 - 0.12 * out, 1 - 0.12 * out);
      canvas.translate(-w / 2, -card.top - card.height / 2);
      for (const word of card.words) {
        if (!card.approx && t < word.begin) continue;
        if (word.fragments && t >= word.end) continue;
        this.word(
          canvas,
          card,
          word,
          t,
          card.words[card.hero] === word ? accent : fg,
          accent,
          1 - out,
          source === focusCard && card.words[card.hero] === word,
        );
      }
      canvas.restore();
    });
    canvas.restore();
    if (!this.spec.params.reduce)
      for (const source of visible) {
        if (source.background || t > source.end + 0.8) continue;
        const card = this.layoutFor(source);
        for (const word of card.words) {
          if (word.fragments && t >= word.end && t < word.end + 0.65)
            this.fragments(canvas, card, word, t, card.words[card.hero] === word ? accent : fg);
          if (
            card.words[card.hero] === word &&
            word.category &&
            t >= word.begin &&
            t < word.end + 0.8
          )
            this.particles(canvas, card, word, t, fg, bg);
        }
      }
    if (recorder) {
      const picture = recorder.finishRecordingAsPicture();
      this.atmosphere.glitch(
        destination,
        picture,
        t,
        this.top * 0.7,
        this.bottom + this.spec.height * 0.025,
      );
      picture.delete();
      recorder.delete();
      canvas = destination;
    }
    this.overlays(canvas, fg);
    for (const [key, card] of this.layouts) {
      if (this.layouts.size <= CARD_CACHE_SIZE) break;
      this.deleteLayout(card);
      this.layouts.delete(key);
    }
  }

  private echo(canvas: Canvas, card: TimedCard, t: number, fg: Rgb, bg: Rgb): void {
    const fade = t < card.end ? 1 : this.spec.params.reduce ? 0 : 1 - smooth((t - card.end) / 0.5);
    if (fade <= 0) return;
    const { width: w, height: h } = this.spec;
    let slots = this.echoSlots.get(card);
    if (!slots) {
      let size = Math.min(w * 0.62, h * 0.4),
        rows: { word: ChromaWord; x: number }[][] = [],
        widths: number[] = [];
      for (let attempt = 0; attempt < 30; attempt++) {
        rows = [[]];
        widths = [0];
        const space = this.width(' ', size);
        for (const word of card.words) {
          const width = this.width(word.text, size);
          if (required(rows.at(-1)).length && required(widths.at(-1)) + space + width > w * 0.92) {
            rows.push([]);
            widths.push(0);
          }
          const x = required(widths.at(-1)) + (required(rows.at(-1)).length ? space : 0);
          required(rows.at(-1)).push({ word, x });
          widths[widths.length - 1] = x + width;
        }
        const height = rows.length * size * 0.92;
        if (Math.max(...widths) <= w * 0.92 && rows.length <= 3 && height <= h * 0.6) break;
        size *=
          rows.length > 3
            ? 0.9
            : Math.min(0.95, (w * 0.92) / Math.max(...widths, 1), (h * 0.6) / height);
      }
      const height = rows.length * size * 0.92,
        top = Math.min(
          Math.max(h * (0.3 + 0.4 * hash(card.seed, 1)) - height / 2, h * 0.04),
          h * 0.96 - height,
        );
      slots = rows.flatMap((row, r) =>
        row.map(({ word, x }) => ({
          word,
          x: (w - required(widths[r])) / 2 + x,
          y: top + (r + 0.86) * size * 0.92,
          size,
        })),
      );
      this.echoSlots.set(card, slots);
      if (this.echoSlots.size > CARD_CACHE_SIZE) {
        const oldest = this.echoSlots.keys().next();
        if (!oldest.done) this.echoSlots.delete(oldest.value);
      }
    }
    const size = slots[0]?.size ?? 1;
    const blur = this.ck.MaskFilter.MakeBlur(
      this.ck.BlurStyle.Normal,
      size * MOOD_BLUR[this.mood],
      true,
    );
    this.paint.setMaskFilter(blur);
    const baseTint = mix(MOOD_TINTS[this.mood], fg, 0.25),
      tint =
        [0, 0.3, 0.6, 1].map((m) => mix(baseTint, fg, m)).find((c) => contrast(c, bg) >= 1.6) ?? fg;
    const move = this.spec.params.reduce ? 0 : 1,
      en = planRmsAt(this.spec.fxPlan, t);
    for (const slot of slots) {
      const age = t - slot.word.begin;
      if (age < 0) continue;
      const fin = this.spec.params.reduce ? 1 : smooth(age / 0.35);
      const ph = hash(card.seed, 2, slot.word.index) * Math.PI * 2,
        a = fade * fin * (0.08 + 0.16 * this.atmosphere.options.echo_amount);
      const blit = (alpha: number, sx = 1, sy = 1, dx = 0, dy = 0): void => {
        const width = this.width(slot.word.text, size),
          cx = slot.x + width / 2 + dx,
          cy = slot.y - size * 0.36 + dy;
        this.color(tint, alpha);
        canvas.save();
        canvas.translate(cx, cy);
        canvas.scale(sx, sy);
        canvas.drawTextBlob(
          this.fonts.text(slot.word.text, size).blob,
          -width / 2,
          size * 0.36,
          this.paint,
        );
        canvas.restore();
      };
      switch (this.mood) {
        case 'love': {
          const b = 1 + 0.03 * Math.sin((Math.PI * 2 * t) / 4 + ph) * move;
          blit(a * 0.55, b * 1.07, b * 1.07);
          blit(a, b, b);
          break;
        }
        case 'fire': {
          const rise = -Math.min(age, 4) * 0.012 * h * move,
            flick = 1 - (0.14 + 0.1 * en) * (0.5 + 0.5 * Math.sin(t * 13 + ph)) * move;
          blit(a * 0.5 * flick, 1, 1.12, 0, rise - 0.025 * h);
          blit(a * flick, 1, 1.04, 0, rise);
          break;
        }
        case 'rain': {
          const fall = Math.min(age, 6) * 0.006 * h * move;
          for (let k = 0; k < 3; k++)
            blit(a * (1 - 0.32 * k) * (k === 0 ? 1 : 0.7), 1, 1.12, 0, fall + k * 0.022 * h);
          break;
        }
        case 'void':
          blit(a * 0.55, 1 + 0.012 * Math.sin((Math.PI * 2 * t) / 9 + ph) * move, 1);
          break;
        case 'memory': {
          const drift = 0.018 * w * (0.6 + 0.4 * Math.sin((Math.PI * 2 * t) / 7 + ph) * move);
          [1, 0.5, 0.25].forEach((level, k) => {
            blit(a * level, 1, 1, -k * drift, k * drift * 0.5);
          });
          break;
        }
        case 'freedom': {
          const lean = Math.min(age, 5) * 0.012 * w * move;
          [1, 0.5, 0.25].forEach((level, k) => {
            blit(a * level, 1.16, 1, lean - k * 0.035 * w, 0);
          });
          break;
        }
        case 'euphoria': {
          const pump = 1 + 0.07 * en * (0.5 + 0.5 * Math.sin(t * 6 + ph)) * move;
          blit(a * (0.8 + 0.4 * en), pump, pump);
          break;
        }
        case 'stellar':
          blit(a * (0.8 + 0.2 * Math.sin(t * 1.7 + ph) * move));
          break;
      }
    }
    this.paint.setMaskFilter(null);
    blur.delete();
  }

  private word(
    canvas: Canvas,
    card: InkCard,
    word: InkWord,
    t: number,
    ink: Rgb,
    accent: Rgb,
    alpha: number,
    focused: boolean,
  ): void {
    const size = word.size,
      reduce = this.spec.params.reduce,
      current = t < word.end,
      // Letter amplitude: slower words move less, and a finished word's ripple settles back to rest.
      amp = reduce
        ? 0
        : (ANIMATION / DEFAULT_ANIMATION) *
          (word.assigned ? 1 : 0.5 + 0.5 * word.pace) *
          (1 - smooth((t - word.end - EXIT_RIPPLE_S) / EXIT_SETTLE_S));
    let sx = 1,
      sy = 1,
      dx = 0,
      dy = 0,
      echo = 0;
    if (!reduce && current) {
      const { press, rebound } = this.impact(word, t);
      sx += 0.14 * rebound - 0.21 * press;
      sy += 0.24 * rebound - 0.3 * press;
      if (this.landscape) dx -= size * (0.19 * press - 0.06 * rebound);
      else dy += size * (0.22 * press - 0.08 * rebound);
    }
    // Semantic poses belong to the word being sung in focus, never to the others on screen.
    const motion = focused && !reduce && current ? ANIMATION * SEMANTIC : 0;
    if (motion > 0) {
      const u = clamp((t - word.begin) / Math.max(0.05, word.end - word.begin)),
        amount = Math.sin(Math.PI * u) * motion;
      switch (word.category) {
        case 'love':
          sx += 0.19 * amount;
          sy += 0.14 * amount;
          break;
        case 'fire':
          dy -= size * 0.42 * u * amount;
          sy += 0.22 * amount;
          break;
        case 'sadness':
          dy += size * 0.27 * amount;
          sy -= 0.26 * amount;
          alpha *= 1 - 0.12 * amount;
          break;
        case 'celestial':
          dy -= size * 0.3 * amount;
          break;
        case 'loneliness':
          sx -= 0.3 * amount;
          sy -= 0.23 * amount;
          break;
        case 'time':
          echo = 0.48 * amount;
          break;
        case 'anger': {
          const impulse = Math.sin(Math.PI * Math.min(u * 4, 1)) * motion;
          sx += 0.26 * impulse;
          sy -= 0.24 * impulse;
          break;
        }
        case 'freedom':
          sx += 0.32 * amount;
          dy -= size * 0.22 * amount;
          break;
      }
    }
    // Keep whole-word poses within their authored safe area.
    sx = Math.min(sx, (this.right - this.left) / (word.width * card.sx));
    sy = Math.min(sy, (this.bottom - this.top) / (size * card.sy));
    const cx = word.x + (word.width * card.sx) / 2,
      cy = word.y - size * card.sy * 0.36;
    canvas.save();
    canvas.translate(cx + dx, cy + dy);
    canvas.scale(card.sx * sx, card.sy * sy);
    canvas.translate(-word.width / 2, size * 0.36);
    if (echo > 0 && t >= word.fullInkAt) {
      this.color(accent, alpha * echo);
      for (const letter of word.letters)
        canvas.drawTextBlob(letter.blob, letter.x - size * 0.14, 0, this.paint);
    }
    const limit = word.assigned ? WIDE : NARROW;
    const poses = amp ? word.sim?.sample(t) : undefined;
    const extras = amp ? word.sim?.stateAt(t, true) : undefined;
    if (this.drawsFx(card, word)) {
      this.fxWord(canvas, card, word, t, ink, alpha, amp, poses, extras);
      canvas.restore();
      return;
    }
    if (extras) {
      const copy = (
        i: number,
        x: number,
        y: number,
        rotation: number,
        sx: number,
        sy: number,
        level: number,
        outline = false,
      ): void => {
        const letter = word.letters[i];
        if (!letter) return;
        const part = required(word.parts[letter.syllable]);
        const reveal = Math.min(0.1, Math.max(0, part.end - part.begin) * 0.0004);
        if (t < part.begin / 1000 + reveal || level < 0.01) return;
        const anchor = (letter.x + letter.width / 2) / size;
        const dx = Math.max(-limit.reach, Math.min(limit.reach, x - anchor)) * amp,
          dy = Math.max(-limit.reach, Math.min(limit.reach, y + CENTER_Y)) * amp;
        canvas.save();
        canvas.translate(letter.x + letter.width / 2 + dx * size, (-CENTER_Y + dy) * size);
        canvas.rotate((rotation * 180) / Math.PI, 0, 0);
        canvas.scale(1 + (sx - 1) * amp, 1 + (sy - 1) * amp);
        const paint = outline ? this.stroke : this.paint;
        this.color(ink, alpha * level, paint);
        if (outline) this.stroke.setStrokeWidth((1.4 * size) / 120 / Math.max(0.2, sx));
        canvas.drawTextBlob(letter.blob, -letter.width / 2, size * CENTER_Y, paint);
        canvas.restore();
      };
      extras.trails.forEach((trail, k) => {
        trail.forEach((pose, i) => {
          copy(
            i,
            pose.x,
            pose.y,
            pose.rotation,
            pose.scaleX,
            pose.scaleY,
            (extras.trailAlpha[k] ?? 0) * pose.alpha * 0.24,
          );
        });
      });
      for (const ghost of extras.ghosts)
        copy(
          ghost.glyph,
          ghost.x,
          ghost.y,
          ghost.rotation,
          ghost.scale,
          ghost.scale,
          ghost.alpha,
          true,
        );
      const assignment =
        this.spec.visualization?.mode === 'chroma'
          ? this.spec.visualization.kinetic?.[`${String(card.line)}:${String(word.index)}`]
          : undefined;
      if (assignment?.params.blur || card.words[card.hero] === word) {
        poses?.forEach((pose, i) => {
          if (pose.vx * pose.vx + pose.vy * pose.vy <= 9) return;
          for (let j = 1; j <= 3; j++)
            copy(
              i,
              pose.x - pose.vx * j * 0.012,
              pose.y - pose.vy * j * 0.012,
              pose.rotation,
              pose.scaleX,
              pose.scaleY,
              (0.16 / j) * pose.alpha,
            );
        });
      }
    }
    word.letters.forEach((letter, i) => {
      const part = required(word.parts[letter.syllable]),
        begin = part.begin / 1000,
        elapsed = t - begin;
      if (!card.approx && elapsed < 0) return;
      const pose = poses?.[i],
        { dx, dy, rot, scaleX, scaleY, wave } = this.letterPose(card, word, letter, t, amp, pose),
        reveal = this.reveal(word, part);
      canvas.save();
      canvas.translate(letter.x + letter.width / 2 + dx * size, -size * CENTER_Y + dy * size);
      canvas.rotate((rot * 180) / Math.PI, 0, 0);
      canvas.scale(scaleX, scaleY);
      canvas.translate(-letter.width / 2, size * CENTER_Y);
      if (!card.approx && elapsed < reveal) {
        const open = 0.42 + 0.58 * (1 - (1 - clamp(elapsed / reveal)) ** 3);
        canvas.clipRect(
          this.ck.LTRBRect(-size, -size * 0.74 * open, letter.width + size, size * 0.1),
          this.ck.ClipOp.Intersect,
          true,
        );
      }
      this.color(
        mix(ink, accent, Math.max(wave * 0.5, (pose?.flash ?? 0) * 0.9)),
        alpha * (pose?.alpha ?? 1),
      );
      const cracking =
        word.crack > 0 &&
        !this.spec.params.reduce &&
        hash(card.seed, word.index, i, 0) < 0.3 + 0.5 * word.crack;
      if (cracking)
        canvas.saveLayer(
          undefined,
          this.ck.LTRBRect(-size * 0.2, -size * 0.9, letter.width + size * 0.2, size * 0.2),
        );
      const separation = (pose?.splitSep ?? 0) * amp;
      if (separation > 0.01 && !cracking)
        this.bodySplit(canvas, letter, size, separation, pose?.splitAngle ?? 0);
      else canvas.drawTextBlob(letter.blob, 0, 0, this.paint);
      if (cracking) {
        this.crack(canvas, card, word, letter, i, t, ink);
        canvas.restore();
      }
      canvas.restore();
    });
    canvas.restore();
  }

  /** Seconds a syllable's ink takes to open upwards. */
  private reveal(word: InkWord, part: Syllable): number {
    if (this.spec.params.reduce) return 0;
    const next = word.parts.find((p) => p.begin > part.begin)?.begin ?? part.begin + 200;
    return Math.min(0.1, Math.max(0, part.end - part.begin) * 0.0004, (next - part.begin) / 2000);
  }

  /**
   * One letter's final pose: the simulation plus Chroma's syllable rebound and the held-syllable wave, kept on the stage.
   * An Oleaje assignment is bound only by the stage; Chroma's own motion also keeps a short reach and soft limits.
   */
  private letterPose(
    card: InkCard,
    word: InkWord,
    letter: Letter,
    t: number,
    amp: number,
    pose: GlyphPose | undefined,
  ): { dx: number; dy: number; rot: number; scaleX: number; scaleY: number; wave: number } {
    const size = word.size,
      part = required(word.parts[letter.syllable]),
      elapsed = t - part.begin / 1000,
      limit = word.assigned ? WIDE : NARROW,
      reveal = this.reveal(word, part),
      anchor = (letter.x + letter.width / 2) / size,
      bounce = this.rebound(card, word, part, letter, reveal, t);
    let dx = Math.max(-limit.reach, Math.min(limit.reach, ((pose?.x ?? anchor) - anchor) * amp));
    let dy = Math.max(
      -limit.reach,
      Math.min(limit.reach, ((pose?.y ?? -CENTER_Y) + CENTER_Y - REBOUND.lift * bounce) * amp),
    );
    const held = (part.end - part.begin) / 1000 >= 0.8;
    const front = ((elapsed / 1.2) % 1) * (letter.count + 1.5) - 0.75;
    const wave = held
      ? smooth((elapsed - 0.3) / 0.3) *
        (1 - smooth((elapsed - (part.end - part.begin) / 1000 + 0.3) / 0.3)) *
        Math.exp(-(((front - letter.ordinal) / 0.85) ** 2)) *
        amp
      : 0;
    dy -= 0.1 * wave;
    const swell = REBOUND.swell * bounce,
      stretch = (value: number | undefined): number =>
        1 + Math.max(limit.lo, Math.min(limit.hi, ((value ?? 1) - 1 + swell) * amp)) + 0.08 * wave;
    if (word.assigned) {
      // Anywhere in the lane: the letter's rest position plus its offset stays between the stage margins.
      const rest = word.x + card.sx * (letter.x + letter.width / 2),
        unit = size * card.sx;
      dx = Math.max((this.left - rest) / unit, Math.min((this.right - rest) / unit, dx));
    } else {
      const marginX = Math.max(
        0,
        (this.right - this.left - word.width * card.sx) / 2 / (size * card.sx),
      );
      dx = Math.max(-marginX, Math.min(marginX, dx));
    }
    return {
      dx,
      dy,
      rot: Math.max(-limit.turn, Math.min(limit.turn, pose?.rotation ?? 0)) * amp,
      scaleX: stretch(pose?.scaleX),
      scaleY: stretch(pose?.scaleY),
      wave,
    };
  }

  /** Words with a WordFX effect are drawn by the editor's own letter renderer (glow, chromatic split, grain, particles...). */
  private drawsFx(card: InkCard, word: InkWord): boolean {
    return (
      word.fx !== null &&
      word.crack <= 0 &&
      word.letters.length > 0 &&
      !this.spec.params.reduce &&
      !card.approx &&
      !card.background
    );
  }

  /** The word's WordFX params in Chroma's two inks, without the word blur and ghost trail that cost most of a frame on a huge word. */
  private fxParams(word: InkWord, color: Rgb): FxParams {
    const fx = word.fx;
    if (!fx) throw new Error('A word without WordFX has no fx params');
    const key = `${String(word.index)}|${String(word.begin)}|${color.join(',')}|${this.backdrop.join(',')}`;
    let params = this.fxParamCache.get(key);
    if (!params) {
      const hue = fx.params.glowColor ?? fx.params.colorFrom,
        glow =
          [0, 0.3, 0.6, 1]
            .map((m) => mix(hue, color, m))
            .find((c) => contrast(c, this.backdrop) >= GLOW_MIN_CONTRAST) ?? color;
      params = {
        ...fx.params,
        colorFrom: color,
        colorTo: color,
        oscHz: 0,
        tintSpread: '',
        spacingEm: 0,
        blurEm: 0,
        trail: 0,
        glowColor: glow,
      };
      if (this.fxParamCache.size > 256) this.fxParamCache.clear();
      this.fxParamCache.set(key, params);
    }
    return params;
  }

  /** The per-letter pose WordFX draws with: Chroma's bounded poses, each letter's reveal in `alpha`, and the simulation's trails and echoes. */
  private kineticView(
    card: InkCard,
    word: InkWord,
    t: number,
    amp: number,
    poses: GlyphPose[] | undefined,
    extras: Frame | undefined,
  ): KineticView {
    const size = word.size,
      limit = word.assigned ? WIDE : NARROW,
      none: KineticPose = {
        dx: 0,
        dy: 0,
        rot: 0,
        sx: 1,
        sy: 1,
        alpha: 1,
        flash: 0,
        sep: 0,
        cut: 0,
        vx: 0,
        vy: 0,
      },
      own = word.letters.map((letter, i): KineticPose => {
        const pose = poses?.[i],
          p = this.letterPose(card, word, letter, t, amp, pose),
          part = required(word.parts[letter.syllable]),
          elapsed = t - part.begin / 1000,
          reveal = this.reveal(word, part),
          shown =
            elapsed < 0
              ? 0
              : elapsed >= reveal
                ? 1
                : 0.42 + 0.58 * (1 - (1 - elapsed / reveal) ** 3);
        return {
          ...none,
          dx: p.dx,
          dy: p.dy,
          rot: p.rot,
          sx: p.scaleX,
          sy: p.scaleY,
          alpha: shown * (pose?.alpha ?? 1),
          flash: pose?.flash ?? 0,
          sep: (pose?.splitSep ?? 0) * amp,
          cut: pose?.splitAngle ?? 0,
          vx: pose?.vx ?? 0,
          vy: pose?.vy ?? 0,
        };
      }),
      // A past pose or an echo copy, relative to its letter's anchor and bounded like the letter itself.
      copy = (
        i: number,
        x: number,
        y: number,
        rot: number,
        sx: number,
        sy: number,
        alpha: number,
      ): KineticPose => {
        const letter = word.letters[i],
          anchor = letter ? (letter.x + letter.width / 2) / size : x;
        return {
          ...none,
          dx: Math.max(-limit.reach, Math.min(limit.reach, x - anchor)) * amp,
          dy: Math.max(-limit.reach, Math.min(limit.reach, y + CENTER_Y)) * amp,
          rot,
          sx: 1 + (sx - 1) * amp,
          sy: 1 + (sy - 1) * amp,
          alpha,
        };
      },
      kept = (k: number): boolean => !extras || (extras.trails.length - 1 - k) % 2 === 0;
    return {
      poses: own,
      trails: (extras?.trails ?? [])
        .filter((_, k) => kept(k))
        .map((trail) =>
          trail.map((p, i) => copy(i, p.x, p.y, p.rotation, p.scaleX, p.scaleY, p.alpha)),
        ),
      trailAlpha: Array.from(extras?.trailAlpha ?? []).filter((_, k) => kept(k)),
      ghosts: (extras?.ghosts ?? []).map((g) => ({
        glyph: g.glyph,
        pose: copy(g.glyph, g.x, g.y, g.rotation, g.scale, g.scale, g.alpha),
      })),
      blur: !!extras && !!word.kinetic.blur,
      echo: word.kinetic.behavior === 'echo',
    };
  }

  private fxWord(
    canvas: Canvas,
    card: InkCard,
    word: InkWord,
    t: number,
    ink: Rgb,
    alpha: number,
    amp: number,
    poses: GlyphPose[] | undefined,
    extras: Frame | undefined,
  ): void {
    const fx = word.fx;
    if (!fx) return;
    const plan = this.spec.fxPlan,
      params = this.fxParams(word, ink),
      letters: LetterBox[] = word.letters.map((l) => ({ ch: l.ch, x: l.x, w: l.width }));
    drawWordFx(canvas, this.wfx, this.fonts, { ...fx, params }, letters, 0, 0, word.size, t, {
      rms: planRmsAt(plan, t),
      strain: planStrainAt(plan, t),
      reduce: false,
      onsets: word.letters.map((l) => required(word.parts[l.syllable]).begin / 1000),
      wipeAlpha: alpha,
      adaptedParams: params,
      darkFactor: backdropDarkFactor(this.backdrop),
      kinetic: this.kineticView(card, word, t, amp, poses, extras),
    });
  }

  private crack(
    canvas: Canvas,
    card: InkCard,
    word: InkWord,
    letter: Letter,
    i: number,
    t: number,
    ink: Rgb,
  ): void {
    const progress = smooth(
      (t - required(word.parts[letter.syllable]).begin / 1000 - 0.05 * (i % 3)) / 0.2,
    );
    if (progress <= 0) return;
    const size = word.size,
      h = (k: number): number => hash(card.seed, word.index, i, k),
      bounds = this.fonts.font(size).getGlyphBounds(this.fonts.font(size).getGlyphIDs(letter.ch));
    const top = (bounds[1] ?? -size * 0.76) - size * 0.03,
      bottom = (bounds[3] ?? 0) + size * 0.03,
      steps = 5 + Math.floor(3 * h(3));
    const x0 = letter.width * (0.2 + 0.6 * h(1)),
      x1 = letter.width * (0.2 + 0.6 * h(2));
    const main: [number, number][] = [];
    for (let j = 0; j <= steps; j++) {
      const f = j / steps,
        wobble =
          j === 0 || j === steps ? 0 : (j % 2 ? 1 : -1) * letter.width * (0.06 + 0.12 * h(10 + j));
      main.push([x0 + (x1 - x0) * f + wobble, top + (bottom - top) * f]);
    }
    const lines = [main];
    if (h(4) < 0.4 + 0.4 * word.crack) {
      const [bx, by] = required(main[Math.floor(steps / 2)]),
        side = h(5) > 0.5 ? 1 : -1;
      lines.push([
        [bx, by],
        [bx + side * letter.width * (0.15 + 0.1 * h(6)), by + (bottom - top) * 0.07],
        [bx + side * letter.width * (0.32 + 0.2 * h(7)), by + (bottom - top) * 0.2 * (0.6 + h(8))],
      ]);
    }
    const width = Math.max(1.2, 0.026 * size);
    lines.forEach((line, index) => {
      const lengths = line
        .slice(1)
        .map((p, j) => Math.hypot(p[0] - required(line[j])[0], p[1] - required(line[j])[1]));
      const goal = progress * lengths.reduce((a, b) => a + b, 0);
      let covered = 0;
      const builder = new this.ck.PathBuilder();
      builder.moveTo(...required(line[0]));
      for (let j = 0; j < lengths.length; j++) {
        if (covered >= goal) break;
        const a = required(line[j]),
          b = required(line[j + 1]),
          length = required(lengths[j]),
          f = Math.min(1, (goal - covered) / Math.max(1e-9, length));
        builder.lineTo(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f);
        covered += length;
      }
      const path = builder.detachAndDelete();
      this.stroke.setBlendMode(this.ck.BlendMode.Clear);
      this.stroke.setStrokeWidth(width * (index ? 0.55 : 1));
      canvas.drawPath(path, this.stroke);
      this.stroke.setBlendMode(this.ck.BlendMode.SrcATop);
      this.stroke.setStrokeWidth(Math.max(1, width * 0.35));
      this.color(mix(ink, WHITE, 0.6), 110 / 255, this.stroke);
      canvas.save();
      canvas.translate(width * 0.7, width * 0.5);
      canvas.drawPath(path, this.stroke);
      canvas.restore();
      this.stroke.setBlendMode(this.ck.BlendMode.SrcOver);
      path.delete();
    });
  }

  private bodySplit(
    canvas: Canvas,
    letter: Letter,
    size: number,
    separation: number,
    cut: number,
    pieces?: readonly (readonly [number, number, number])[],
  ): void {
    const cx = letter.width / 2,
      cy = -CENTER_Y * size,
      r = 1.4 * size;
    [1, -1].forEach((side, i) => {
      canvas.save();
      const piece = pieces?.[i];
      if (piece) {
        canvas.translate(piece[0], piece[1]);
        canvas.rotate(piece[2], cx, cy);
      }
      canvas.rotate((cut * 180) / Math.PI, cx, cy);
      canvas.translate(0, side * separation * size * 0.5);
      canvas.rotate((side * separation * 0.48 * 180) / Math.PI, cx, cy);
      canvas.clipRect(
        this.ck.LTRBRect(cx - r, side > 0 ? cy : cy - r, cx + r, side > 0 ? cy + r : cy),
        this.ck.ClipOp.Intersect,
        true,
      );
      canvas.rotate((-cut * 180) / Math.PI, cx, cy);
      canvas.drawTextBlob(letter.blob, 0, 0, this.paint);
      canvas.restore();
    });
  }

  private fragments(canvas: Canvas, card: InkCard, word: InkWord, t: number, ink: Rgb): void {
    const u = clamp((t - word.end) / 0.65),
      size = word.size;
    this.color(ink, 1 - smooth((u - 0.25) / 0.75));
    canvas.save();
    canvas.translate(word.x, word.y);
    canvas.scale(card.sx, card.sy);
    const poses = word.sim?.sample(Math.min(word.end, card.end) - 0.000001);
    word.letters.forEach((letter, i) => {
      if (!letter.ch.trim()) return;
      const pose = poses?.[i],
        anchor = (letter.x + letter.width / 2) / size;
      const cut =
        (pose?.splitSep ?? 0) > 0.01
          ? (pose?.splitAngle ?? 0)
          : Math.PI * hash(card.seed, word.index, i, 61);
      canvas.save();
      canvas.translate(
        letter.x + Math.max(-0.3, Math.min(0.3, (pose?.x ?? anchor) - anchor)) * size,
        Math.max(-0.3, Math.min(0.3, (pose?.y ?? -CENTER_Y) + CENTER_Y)) * size,
      );
      const pieces = [1, -1].map((side, j): readonly [number, number, number] => {
        const speed = hash(card.seed, word.index, i, 62 + j);
        return [
          side * size * (0.16 + 0.3 * speed) * u,
          (this.spec.height / card.sy) * ((0.15 + 0.1 * speed) * u + (0.82 + 0.3 * speed) * u * u),
          side * (18 + 32 * speed) * u,
        ];
      });
      this.bodySplit(canvas, letter, size, (pose?.splitSep ?? 0) + 0.2 * u, cut, pieces);
      canvas.restore();
    });
    canvas.restore();
  }

  private particles(
    canvas: Canvas,
    card: InkCard,
    word: InkWord,
    t: number,
    fg: Rgb,
    bg: Rgb,
  ): void {
    const blood = BLOOD.has(word.text.toLowerCase());
    const recipe = blood
      ? 'drip'
      : (
          {
            love: 'mote',
            fire: 'ember',
            anger: 'ember',
            sadness: 'bead',
            water: 'bead',
            celestial: 'glint',
            loneliness: 'wisp',
            freedom: 'wisp',
            time: 'wisp',
          } as Record<string, string | undefined>
        )[word.category];
    if (!recipe) return;
    const base = blood ? ([176, 22, 38] as Rgb) : (TINTS[word.category] ?? fg);
    const tint =
      [0, 0.3, 0.6, 1].map((m) => mix(base, fg, m)).find((c) => contrast(c, bg) >= 1.4) ?? fg;
    canvas.save();
    canvas.translate(word.x, word.y);
    canvas.scale(card.sx, card.sy);
    this.semantic.draw(
      canvas,
      {
        text: word.text,
        size: word.size,
        width: word.width,
        top: -word.size * 0.76,
        bottom: 0,
        begin: word.begin,
        end: word.end,
        seed: card.seed + 131n * BigInt(word.index),
        letters: word.letters,
        recipe,
      },
      t,
      tint,
      // Desktop: min(1, semantic * 1.5) * min(1, animation / default animation).
      Math.min(1, SEMANTIC * 1.5) * Math.min(1, ANIMATION / DEFAULT_ANIMATION),
    );
    canvas.restore();
  }

  private overlays(canvas: Canvas, fg: Rgb): void {
    const { width: w, height: h, style } = this.spec;
    // Chroma stays clean on purpose: the watermark is the only overlay, no lyrics credits.
    if (!style.wmText.trim()) return;
    const size = h * WM_SIZE; // same size as Standard and the desktop app
    const run = this.sharedFonts.text(style.wmText, size);
    // Same layout as Standard: three waves, a half-size gap, then the text.
    const gw = style.wmGlyph ? 1.5 * size : 0;
    const boxW = gw + (gw > 0 ? 0.5 * size : 0) + run.width;
    const scale = Math.min(1, (w * 0.86) / Math.max(1, boxW));
    canvas.save();
    canvas.translate(style.wmSide === 'right' ? w * 0.935 - boxW * scale : w * 0.065, h * 0.94);
    canvas.scale(scale, scale);
    this.color(fg, style.wmAlpha);
    canvas.drawTextBlob(run.blob, boxW - run.width, 0, this.paint);
    if (gw > 0) {
      this.stroke.setBlendMode(this.ck.BlendMode.SrcOver);
      this.color(fg, style.wmAlpha, this.stroke);
      (
        [
          [-0.34, 0.07],
          [0, 0.12],
          [0.34, 0.07],
        ] as const
      ).forEach(([dy, thick], index) => {
        const builder = new this.ck.PathBuilder();
        for (let s = 0; s <= 16; s++) {
          const x = (gw * s) / 16;
          const y =
            (-0.35 + dy) * size + 0.1 * size * Math.sin(((s / 16) * 2 + index * 0.3) * Math.PI);
          if (s === 0) builder.moveTo(x, y);
          else builder.lineTo(x, y);
        }
        const path = builder.detachAndDelete();
        this.stroke.setStrokeWidth(thick * size);
        canvas.drawPath(path, this.stroke);
        path.delete();
      });
    }
    canvas.restore();
  }

  private deleteLayout(card: InkCard): void {
    for (const word of card.words) for (const letter of word.letters) letter.blob.delete();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const card of this.layouts.values()) this.deleteLayout(card);
    this.layouts.clear();
    this.echoSlots.clear();
    this.paint.delete();
    this.stroke.delete();
    this.semantic.dispose();
    this.atmosphere.dispose();
    this.wfx.dispose();
    if (this.ownsFonts) this.fonts.dispose();
  }
}
