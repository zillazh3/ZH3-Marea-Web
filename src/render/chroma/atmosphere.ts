import type { Canvas, CanvasKit, Image, Paint, SkPicture } from 'canvaskit-wasm';
import { lineText } from '@/engine/lyrics';
import { sha1Uint64 } from '@/shared/sha1';
import type { SceneSpec } from '../renderer';
import type { Rgb } from '../style';
import { FX_IDS, type AtmosphereOptions, type GlitchSpan } from './atmosphere-options';
import { autoGlitchSpans, buildIntensity, intensityAt } from './intensity';
import { clamp, contrast, hash, mix, smooth } from './model';
import { MOOD_RECIPES, MOOD_TINTS, type Mood } from './mood';
import { Vhs } from './vhs';

const STAR_FACTORS: Record<Mood, number> = {
  stellar: 1,
  love: 0.8,
  fire: 0.7,
  rain: 0.6,
  void: 0.35,
  memory: 0.7,
  freedom: 0.8,
  euphoria: 1.1,
};
const MOTION: Record<Mood, readonly [number, number]> = {
  stellar: [1, 1],
  love: [0.7, 0.6],
  fire: [1.8, 1],
  rain: [0.6, 0.5],
  void: [0.4, 0.3],
  memory: [0.5, 0.4],
  freedom: [1, 1.4],
  euphoria: [2, 1.2],
};
const TAU = Math.PI * 2;
const mod = (x: number, n = 1): number => ((x % n) + n) % n;
/** Frame area with the short side at 1080 px, so the half-size preview and the export draw the same sky. */
function skyArea(width: number, height: number): number {
  const short = Math.min(width, height) || 1;
  return ((width * 1080) / short) * ((height * 1080) / short);
}
export function glitchBurst(
  seed: bigint,
  t: number,
  amount: number,
  energy: number,
): number | null {
  if (amount <= 0) return null;
  const window = Math.floor(t / 0.25),
    local = t - window * 0.25;
  if (hash(seed, 301, window) >= Math.min(0.95, (0.12 + 0.5 * amount) * (0.6 + 0.8 * energy)))
    return null;
  const start = hash(seed, 302, window) * 0.125,
    length = (0.4 + 0.6 * hash(seed, 303, window)) * 0.25;
  return local >= start && local < start + length ? Math.floor(t * 24) : null;
}
export class Atmosphere {
  private readonly paint: Paint;
  private readonly stroke: Paint;
  private readonly curve: Float32Array;
  private readonly spans: readonly GlitchSpan[];
  private readonly seed: bigint;
  private readonly tape: Vhs | null;
  private readonly sky: {
    x: number;
    y: number;
    birth: number;
    end: number;
    parent: number;
    reps: number;
  }[] = [];
  private readonly stars: {
    x: number;
    y: number;
    r: number;
    phase: number;
    depth: number;
    tw: number;
    theta: number;
    period: number;
    flarePhase: number;
    bright: boolean;
    flare: boolean;
  }[] = [];
  private readonly rises: number[] = [];
  private readonly glows = new Map<string, Image>();
  private readonly randomValues = new Map<number, number>();
  constructor(
    private readonly ck: CanvasKit,
    private readonly spec: SceneSpec,
    readonly options: AtmosphereOptions,
    private readonly mood: Mood,
  ) {
    this.paint = new ck.Paint();
    this.paint.setAntiAlias(true);
    this.stroke = new ck.Paint();
    this.stroke.setAntiAlias(true);
    this.stroke.setStyle(ck.PaintStyle.Stroke);
    this.seed = options.seed
      ? BigInt(options.seed)
      : (sha1Uint64(`atmosphere:${spec.lyrics.lines.map(lineText).join(' ')}:0`) % 999999n) + 1n;
    this.curve = buildIntensity(spec.lyrics, spec.fxPlan);
    this.spans =
      options.glitch === 'auto'
        ? autoGlitchSpans(this.curve, options.glitch_amount)
        : options.glitch_spans;
    this.tape =
      options.vhs && options.vhs_amount > 0
        ? new Vhs(ck, spec.width, spec.height, this.seed, options.vhs_amount, spec.params.reduce)
        : null;
    if (!options.enabled) return;
    const n = Math.max(
      12,
      Math.floor(
        (36 + 90 * options.density) *
          STAR_FACTORS[mood] *
          Math.min(1.6, Math.max(0.5, skyArea(spec.width, spec.height) / (1080 * 1350))),
      ),
    );
    const { width: w, height: h } = spec,
      scale = Math.min(w, h) / 1080;
    const minDistance = 0.62 * Math.sqrt((w * h) / n);
    for (let attempt = 0; attempt < n * 30 && this.stars.length < n; attempt++) {
      const x = (0.02 + 0.96 * this.r(attempt, 0)) * w,
        y = (0.02 + 0.96 * this.r(attempt, 1)) * h;
      if (this.stars.some((p) => Math.hypot(p.x - x, p.y - y) < minDistance)) continue;
      const i = this.stars.length;
      this.stars.push({
        x,
        y,
        r: (0.7 + 1.9 * this.r(i, 2) ** 2.2) * scale * 1.15,
        phase: this.r(i, 3) * TAU,
        depth: this.r(i, 4),
        tw: (0.35 + 0.9 * this.r(i, 5)) * MOTION[mood][0],
        theta: Math.max(0, 0.75 * this.r(i, 6) ** 1.5 - 0.15),
        period: 5 + 7 * this.r(i, 8),
        flarePhase: this.r(i, 9),
        bright: false,
        flare: false,
      });
    }
    const radii = this.stars.map((p) => p.r).sort((a, b) => a - b);
    for (const p of this.stars) {
      p.bright = p.r > (radii[Math.floor((radii.length - 1) * 0.7)] ?? 0);
      p.flare = p.r > (radii[Math.floor((radii.length - 1) * 0.82)] ?? 0);
    }
    const first = new Map<string, number>();
    let x = w * (0.3 + 0.4 * this.r(0, 70)),
      y = h * (0.3 + 0.4 * this.r(0, 71)),
      heading = this.r(0, 72) * TAU,
      previous = -1;
    const step = 0.11 * Math.min(w, h);
    for (const [i, line] of spec.lyrics.lines.entries()) {
      if (!line.syllables.length) continue;
      const key = lineText(line)
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]/gu, ''),
        parent = first.get(key) ?? previous;
      if (!key) continue;
      const home = this.sky[first.get(key) ?? -1],
        angle = this.r(i, 7) * TAU;
      let sx: number, sy: number;
      if (home) {
        sx = home.x + Math.cos(angle) * step * 0.55;
        sy = home.y + Math.sin(angle) * step * 0.55;
        home.reps = Math.min(3, home.reps + 1);
      } else {
        heading += ((this.r(i, 73) * 140 - 70) * Math.PI) / 180;
        let nx = x + Math.cos(heading) * step * (0.7 + 0.6 * this.r(i, 74)),
          ny = y + Math.sin(heading) * step * (0.7 + 0.6 * this.r(i, 75));
        if (nx <= 0.06 * w || nx >= 0.94 * w || ny <= 0.08 * h || ny >= 0.92 * h) {
          heading =
            Math.atan2(h * 0.5 - y, w * 0.5 - x) + ((this.r(i, 76) * 80 - 40) * Math.PI) / 180;
          nx = x + Math.cos(heading) * step;
          ny = y + Math.sin(heading) * step;
        }
        x = Math.max(0.06 * w, Math.min(0.94 * w, nx));
        y = Math.max(0.08 * h, Math.min(0.92 * h, ny));
        sx = x;
        sy = y;
        first.set(key, this.sky.length);
        previous = this.sky.length;
      }
      this.sky.push({
        x: sx,
        y: sy,
        birth: line.start / 1000 - 0.15,
        end: line.end / 1000,
        parent,
        reps: 0,
      });
    }
    for (let i = 0; i < this.curve.length - 1; i++) {
      let peak = i;
      for (let j = i + 1; j <= Math.min(this.curve.length - 1, i + 30); j++)
        if ((this.curve[j] ?? 0) > (this.curve[peak] ?? 0)) peak = j;
      if (
        (this.curve[peak] ?? 0) >= 0.6 &&
        (this.curve[peak] ?? 0) - (this.curve[i] ?? 0) >= 0.25 &&
        (!this.rises.length || i / 20 - (this.rises.at(-1) ?? 0) >= 6)
      )
        this.rises.push(i / 20);
    }
  }
  private r(i: number, k: number): number {
    const key = i * 10000 + k;
    const cached = this.randomValues.get(key);
    if (cached !== undefined) return cached;
    const value = hash(this.seed, 100 + i, k);
    if (this.randomValues.size < 32768) this.randomValues.set(key, value);
    return value;
  }
  private color(rgb: Rgb, a: number, p = this.paint): void {
    p.setColor(this.ck.Color(...rgb, clamp(a)));
  }
  private line(
    c: Canvas,
    x: number,
    y: number,
    xx: number,
    yy: number,
    rgb: Rgb,
    a: number,
    width = 1,
  ): void {
    this.color(rgb, a, this.stroke);
    this.stroke.setStrokeWidth(width);
    c.drawLine(x, y, xx, yy, this.stroke);
  }
  private glow(c: Canvas, x: number, y: number, r: number, rgb: Rgb, a: number): void {
    if (a < 0.01 || r <= 0) return;
    const key = rgb.join(',');
    let image = this.glows.get(key);
    if (!image) {
      const surface = this.ck.MakeSurface(64, 64);
      if (!surface) return;
      const shader = this.ck.Shader.MakeRadialGradient(
        [32, 32],
        32,
        [this.ck.Color(...rgb, 1), this.ck.Color(...rgb, 110 / 255), this.ck.Color(...rgb, 0)],
        [0, 0.35, 1],
        this.ck.TileMode.Clamp,
      );
      this.paint.setShader(shader);
      this.paint.setAlphaf(1);
      surface.getCanvas().drawPaint(this.paint);
      image = surface.makeImageSnapshot();
      surface.dispose();
      this.paint.setShader(null);
      shader.delete();
      this.glows.set(key, image);
      if (this.glows.size > 8) {
        const first = this.glows.entries().next().value;
        if (first) {
          first[1].delete();
          this.glows.delete(first[0]);
        }
      }
    }
    this.paint.setAlphaf(clamp(a));
    c.drawImageRect(
      image,
      this.ck.LTRBRect(0, 0, 64, 64),
      this.ck.LTRBRect(x - r, y - r, x + r, y + r),
      this.paint,
    );
  }
  private flare(c: Canvas, x: number, y: number, r: number, rgb: Rgb, a: number): void {
    if (a < 0.02 || r < 0.5) return;
    this.glow(c, x, y, r * 1.1, rgb, a * 0.55);
    for (const [angle, length, alpha] of [
      [0, r, a],
      [Math.PI / 2, r, a],
      [Math.PI / 4, r * 0.5, a * 0.45],
      [-Math.PI / 4, r * 0.5, a * 0.45],
    ]) {
      if (angle === undefined || length === undefined || alpha === undefined) continue;
      const dx = Math.cos(angle),
        dy = Math.sin(angle),
        width = Math.max(0.6, r * 0.07) * (length === r ? 1 : 0.8),
        path = new this.ck.PathBuilder();
      path.moveTo(x - dx * length, y - dy * length);
      path.lineTo(x - dy * width, y + dx * width);
      path.lineTo(x + dx * length, y + dy * length);
      path.lineTo(x + dy * width, y - dx * width);
      path.close();
      this.color(rgb, alpha);
      const shape = path.detachAndDelete();
      c.drawPath(shape, this.paint);
      shape.delete();
    }
    this.glow(
      c,
      x,
      y,
      r * 0.3,
      rgb.reduce((a, b) => a + b, 0) < 600 ? [255, 255, 255] : rgb,
      a * 0.9,
    );
  }
  draw(c: Canvas, time: number, bg: Rgb, fg: Rgb): void {
    if (!this.options.enabled) return;
    const { width: w, height: h } = this.spec,
      o = this.options,
      reduced = this.spec.params.reduce;
    const t = reduced ? 7.3 : time,
      en = reduced ? 0.5 : intensityAt(this.curve, time),
      s = Math.min(w, h) / 1080;
    let star = o.star_color ?? fg,
      fx = o.fx_color ?? mix(MOOD_TINTS[this.mood], fg, 0.25);
    if (contrast(star, bg) < 1.5) star = fg;
    if (!o.fx_color && contrast(fx, bg) < 2) fx = mix(fx, fg, 0.6);
    if (contrast(fx, bg) < 1.5) fx = fg;
    const amp = 0.625 + 0.375 * o.intensity;
    // Desktop draws the chosen effects in catalog order, whatever order they were picked in.
    const chosen = o.fx ?? MOOD_RECIPES[this.mood];
    for (const name of FX_IDS.filter((id) => chosen.includes(id))) {
      const count = {
        sparkles: 14,
        shooting: 3,
        embers: 36,
        rain: 70,
        bokeh: 10,
        aurora: 3,
        orbits: 3,
        wind: 9,
        dust: 48,
        pulse: 1,
      }[name];
      for (let i = 0; i < count; i++) {
        const a = this.r(i, 10),
          b = this.r(i, 11),
          ph = this.r(i, 12) * Math.PI * 2;
        const x = a * w,
          y = b * h;
        switch (name) {
          case 'sparkles': {
            const v =
              Math.max(0, Math.sin((TAU * t) / (4 + 8 * this.r(i, 13)) + ph)) ** 12 *
              (0.6 + 0.8 * en);
            if (v > 0.04)
              this.flare(
                c,
                x,
                y,
                (7 + 12 * this.r(i, 14)) * s * (0.4 + 0.6 * v),
                fx,
                Math.min(1, v) * amp,
              );
            break;
          }
          case 'shooting': {
            const period = 7 + 6 * a,
              phase = 13 * b,
              index = Math.floor((t + phase) / period),
              q = mod(t + phase, period) / period / 0.1;
            if (q >= 1) break;
            const energy = reduced ? en : intensityAt(this.curve, index * period - phase);
            if (hash(this.seed, 141 + i, index) > 0.25 + 0.9 * energy) break;
            const angle = ((18 + 30 * hash(this.seed, 121 + i, index)) * Math.PI) / 180,
              dx = Math.cos(angle) * (hash(this.seed, 131 + i, index) > 0.5 ? 1 : -1),
              dy = Math.sin(angle),
              run = 0.5 * Math.max(w, h) * q;
            const xx = (0.05 + 0.8 * hash(this.seed, 101 + i, index)) * w + dx * run,
              yy = 0.45 * h * hash(this.seed, 111 + i, index) + dy * run,
              alpha = Math.sin(Math.PI * q) * amp,
              length = 0.16 * Math.max(w, h);
            for (let j = 0; j < 8; j++) {
              const u = j / 8,
                v = (j + 1) / 8;
              this.line(
                c,
                xx - dx * length * u,
                yy - dy * length * u,
                xx - dx * length * v,
                yy - dy * length * v,
                fx,
                alpha * (1 - u) ** 2,
                2.2 * s * (1 - 0.6 * u),
              );
            }
            this.glow(c, xx, yy, 9 * s, fx, alpha);
            break;
          }
          case 'embers': {
            const count = 36 * (0.35 + 0.65 * en),
              life = mod(b + t * (0.04 + 0.08 * this.r(i, 13))),
              alpha =
                Math.sin(Math.PI * life) ** 0.6 *
                (0.55 + 0.45 * Math.sin(t * (2 + 5 * this.r(i, 17)) + ph)) *
                amp *
                smooth(count - i);
            if (alpha < 0.03) break;
            const xx =
                x +
                Math.sin(t * (0.6 + 1.6 * this.r(i, 15)) + ph) * w * (0.01 + 0.03 * this.r(i, 14)),
              yy = h * (1.08 - life * 1.16),
              r = (2 + 3.2 * this.r(i, 16)) * s;
            this.color(fx, alpha);
            c.drawCircle(xx, yy, r, this.paint);
            this.glow(c, xx, yy, r * 7, fx, alpha * 0.8);
            break;
          }
          case 'rain': {
            const length = (0.03 + 0.05 * this.r(i, 14)) * h,
              yy = mod(b + t * (0.55 + 0.5 * this.r(i, 13))) * (h + length) - length,
              xx = a * w * 1.15 - 0.1 * w + 0.16 * yy;
            this.line(
              c,
              xx,
              yy,
              xx - 0.16 * length,
              yy - length,
              fx,
              (0.22 + 0.3 * this.r(i, 15)) * amp * smooth(70 * (0.3 + 0.7 * en) - i),
              1.2 * s,
            );
            break;
          }
          case 'bokeh': {
            const om = 0.15 + 0.3 * this.r(i, 16),
              xx = x + Math.sin(t * om + ph) * (0.02 + 0.05 * this.r(i, 14)) * w,
              yy = y + Math.cos(t * om * 0.8 + ph) * (0.02 + 0.04 * this.r(i, 15)) * h,
              r = (0.035 + 0.05 * this.r(i, 13)) * Math.min(w, h),
              alpha =
                (0.09 + 0.09 * this.r(i, 17)) *
                (0.75 + 0.25 * Math.sin(t * om * 1.7 + ph)) *
                amp *
                (0.6 + 0.8 * en);
            this.glow(c, xx, yy, r, fx, alpha * 2.2);
            this.color(fx, alpha * 1.4, this.stroke);
            this.stroke.setStrokeWidth(1.4 * s);
            c.drawCircle(xx, yy, r * 0.55, this.stroke);
            break;
          }
          case 'dust': {
            const om = 0.2 + 0.5 * this.r(i, 14),
              move = (0.01 + 0.03 * this.r(i, 13)) * w,
              xx = x + Math.sin(t * om * 0.4 + ph) * move,
              yy = y + Math.cos(t * om * 0.3 + this.r(i, 17) * TAU) * move;
            this.color(
              fx,
              (0.25 + 0.4 * this.r(i, 16)) * (0.6 + 0.4 * Math.sin(t * om + ph)) * amp,
            );
            c.drawCircle(xx, yy, (1 + 1.4 * this.r(i, 15)) * s, this.paint);
            break;
          }
          case 'pulse': {
            for (const beat of [0, 0.24]) {
              const u = mod(t - beat, 1.5) / 1.5;
              this.color(fx, (1 - u) ** 2 * 0.3 * amp * (0.5 + en), this.stroke);
              this.stroke.setStrokeWidth(Math.max(0.8, 2.5 * s * (1 - u) + 0.6));
              c.drawCircle(
                w * 0.5,
                h * 0.46,
                s * 60 + 0.9 * Math.min(w, h) * u ** 0.7,
                this.stroke,
              );
            }
            break;
          }
          case 'orbits': {
            const rx = (0.18 + 0.2 * this.r(i, 13)) * Math.min(w, h),
              ry = (0.07 + 0.1 * this.r(i, 14)) * Math.min(w, h),
              angle = t * (0.25 + 0.4 * this.r(i, 17)) + ph;
            this.color(fx, amp * 0.3, this.stroke);
            this.stroke.setStrokeWidth(1.2 * s);
            c.save();
            c.translate((0.2 + 0.6 * a) * w, (0.25 + 0.5 * b) * h);
            c.rotate(this.r(i, 15) * 180 + (this.r(i, 16) - 0.5) * 6 * t, 0, 0);
            c.drawOval(this.ck.LTRBRect(-rx, -ry, rx, ry), this.stroke);
            const dx = rx * Math.cos(angle),
              dy = ry * Math.sin(angle);
            this.color(fx, 0.9 * amp);
            c.drawCircle(dx, dy, 2.6 * s, this.paint);
            this.glow(c, dx, dy, 12 * s, fx, 0.6 * amp);
            c.restore();
            break;
          }
          case 'wind': {
            const head = (mod(t * (0.05 + 0.1 * this.r(i, 14)) + ph / TAU, 1.3) - 0.15) * w,
              length = (0.18 + 0.2 * this.r(i, 15)) * w;
            const point = (j: number): readonly [number, number] => {
              const xx = head - (length * j) / 7;
              return [
                xx,
                h * (0.1 + 0.8 * a) +
                  (0.012 + 0.03 * b) *
                    h *
                    Math.sin(((0.6 + 1.2 * this.r(i, 13)) * TAU * xx) / w + t * 0.6 + ph),
              ];
            };
            for (let j = 0; j < 7; j++) {
              const p = point(j),
                q = point(j + 1);
              this.line(
                c,
                p[0],
                p[1],
                q[0],
                q[1],
                fx,
                (0.16 + 0.18 * this.r(i, 16)) * amp * (1 - j / 7) ** 2,
                1.6 * s,
              );
            }
            break;
          }
          case 'aurora': {
            const yc = 0.18 + 0.4 * a,
              amplitude = 0.03 + 0.05 * b,
              kx = 0.7 + 1.1 * this.r(i, 13),
              om = 0.12 + 0.2 * this.r(i, 14),
              height = 0.22 + 0.15 * this.r(i, 15);
            const points = Array.from(
              { length: 28 },
              (_, j) =>
                [
                  (w * j) / 27,
                  h *
                    (yc +
                      amplitude * Math.sin((kx * TAU * j) / 27 + t * om + ph) +
                      0.4 * amplitude * Math.sin((2.3 * kx * TAU * j) / 27 - t * om * 0.7)),
                ] as const,
            );
            const path = new this.ck.PathBuilder();
            points.forEach(([xx, yy], j) => (j ? path.lineTo(xx, yy) : path.moveTo(xx, yy)));
            for (const [xx, yy] of [...points].reverse()) path.lineTo(xx, yy + height * h);
            path.close();
            const top = h * (yc - amplitude * 1.4),
              shader = this.ck.Shader.MakeLinearGradient(
                [0, top],
                [0, top + h * (height + amplitude * 2.8)],
                [
                  this.ck.Color(...fx, (0.06 + 0.05 * this.r(i, 16)) * amp * (0.7 + 0.5 * en)),
                  this.ck.Color(...fx, 0),
                ],
                [0, 1],
                this.ck.TileMode.Clamp,
              );
            const shape = path.detachAndDelete();
            this.paint.setShader(shader);
            this.paint.setAlphaf(1);
            c.drawPath(shape, this.paint);
            this.paint.setShader(null);
            shader.delete();
            shape.delete();
            break;
          }
        }
      }
    }
    for (const p of this.stars) {
      const drift = reduced ? 0 : 0.018 * Math.min(w, h) * MOTION[this.mood][1],
        xx = p.x + p.depth * drift * Math.sin((TAU * t) / 83 + p.phase),
        yy = p.y + p.depth * drift * 0.7 * Math.cos((TAU * t) / 131 + p.phase);
      const twinkle = reduced
          ? 0.85
          : 0.65 + 0.35 * Math.sin(t * p.tw * (1 + 0.8 * en) * 2 + p.phase),
        visible = smooth((en * 1.15 + 0.05 - p.theta) / 0.3);
      const alpha =
        (0.35 + 0.35 * Math.min(1, p.r / (2.6 * s)) + 0.15 * p.depth) * twinkle * amp * visible;
      if (alpha < 0.02) continue;
      this.color(star, alpha);
      c.drawCircle(xx, yy, p.r, this.paint);
      if (p.bright) this.glow(c, xx, yy, p.r * 5, star, alpha * 0.35);
      if (p.flare && !reduced) {
        const f =
          Math.max(0, Math.sin(TAU * (t / p.period + p.flarePhase))) ** 14 *
          (0.6 + 0.8 * en) *
          visible;
        if (f > 0.05) this.flare(c, xx, yy, p.r * (4 + 9 * f), star, Math.min(1, f) * amp);
      }
    }
    if (o.links) {
      const skyTime = reduced ? Infinity : time,
        light = (0.7 + 0.3 * en) * amp;
      const active = (p: (typeof this.sky)[number]): number =>
        smooth((skyTime - p.birth - 0.15) / 0.2) * (1 - smooth((skyTime - p.end) / 0.6));
      for (const p of this.sky) {
        const progress = smooth((skyTime - p.birth) / 0.9),
          parent = this.sky[p.parent];
        if (!parent || progress <= 0) continue;
        const xx = parent.x + (p.x - parent.x) * progress,
          yy = parent.y + (p.y - parent.y) * progress;
        this.line(
          c,
          parent.x,
          parent.y,
          xx,
          yy,
          star,
          (0.34 + 0.3 * Math.max(active(parent), active(p))) * light,
          Math.max(1, 1.1 * s),
        );
        if (progress < 1) this.glow(c, xx, yy, 7 * s, star, 0.8 * light);
      }
      for (const p of this.sky) {
        const age = skyTime - p.birth;
        if (age < 0) continue;
        const grow = smooth(age / 0.5),
          act = active(p),
          r = (1.7 + 0.55 * p.reps) * s * 1.15 * (0.5 + 0.5 * grow) * (1 + 0.5 * act),
          alpha = Math.min(1, (0.55 + 0.12 * p.reps + 0.4 * act) * grow * light);
        this.color(star, alpha);
        c.drawCircle(p.x, p.y, r, this.paint);
        this.glow(c, p.x, p.y, r * (4 + 5 * act + p.reps), star, alpha * (0.3 + 0.4 * act));
        const flare = age < 1.4 ? Math.exp(-((age / 0.45) ** 2)) : 0;
        if (flare > 0.05)
          this.flare(c, p.x, p.y, (9 + 13 * flare) * s, star, Math.min(1, flare) * amp);
      }
    }
    if (!reduced)
      for (const rise of this.rises) {
        if (rise > time || rise < time - 2.2) continue;
        const u = (time - rise) / 2,
          reach = 0.75 * Math.max(w, h),
          cx = w * 0.5,
          cy = h * 0.46;
        if (u < 1) {
          this.color(fx, (1 - u) ** 2 * 0.4 * amp, this.stroke);
          this.stroke.setStrokeWidth(Math.max(1, 3 * s * (1 - u)));
          c.drawCircle(cx, cy, 12 * s + reach * u, this.stroke);
        }
        if (o.links)
          for (const p of this.sky) {
            if (p.birth > time) continue;
            const arrival = rise + (2 * Math.hypot(p.x - cx, p.y - cy)) / reach,
              f = Math.exp(-(((time - arrival) / 0.3) ** 2));
            if (f > 0.1) this.flare(c, p.x, p.y, (10 + 16 * f) * s, star, Math.min(1, f) * amp);
          }
      }
  }
  glitch(
    c: Canvas,
    picture: SkPicture,
    t: number,
    bandTop = this.spec.height * 0.1,
    bandBottom = this.spec.height * 0.9,
  ): void {
    const o = this.options;
    const amount =
      o.glitch === 'off' || this.spec.params.reduce
        ? 0
        : this.spans.reduce(
            (a, [start, end, v]) => (t >= start && t < end ? Math.max(a, v) : a),
            0,
          );
    const frame = glitchBurst(this.seed, t, amount, intensityAt(this.curve, t));
    if (frame === null) {
      c.drawPicture(picture);
      return;
    }
    const { width: w } = this.spec;
    const bandSpan = Math.max(1, bandBottom - bandTop);
    const bands = Array.from(
      { length: 3 + Math.floor(4 * amount * hash(this.seed, 310, frame)) },
      (_, k) => {
        const hh = (0.03 + 0.1 * hash(this.seed, 312, frame, k)) * bandSpan,
          top = bandTop + hash(this.seed, 311, frame, k) * (bandSpan - hh);
        return [
          top,
          top + hh,
          (hash(this.seed, 313, frame, k) - 0.5) * 2 * (0.02 + 0.08 * amount) * w,
        ] as const;
      },
    );
    const offset = (0.004 + 0.016 * amount) * w * (0.5 + hash(this.seed, 320, frame));
    for (const [rgb, sign] of [
      [[255, 50, 90], -1],
      [[40, 220, 255], 1],
    ] as const) {
      const filter = this.ck.ColorFilter.MakeBlend(
        this.ck.Color(rgb[0], rgb[1], rgb[2], 1),
        this.ck.BlendMode.SrcIn,
      );
      this.paint.setColorFilter(filter);
      this.paint.setAlphaf(0.55);
      c.saveLayer(this.paint);
      c.translate(sign * offset, 0);
      c.drawPicture(picture);
      c.restore();
      this.paint.setColorFilter(null);
      filter.delete();
    }
    const dim = hash(this.seed, 330, frame) < 0.25 * amount ? 0.55 : 1;
    if (dim < 1) {
      this.paint.setAlphaf(dim);
      c.saveLayer(this.paint);
    }
    c.save();
    for (const [a, b] of bands)
      c.clipRect(this.ck.LTRBRect(0, a, w, b), this.ck.ClipOp.Difference, false);
    c.drawPicture(picture);
    c.restore();
    for (const [a, b, dx] of bands) {
      c.save();
      c.clipRect(this.ck.LTRBRect(0, a, w, b), this.ck.ClipOp.Intersect, false);
      c.translate(dx, 0);
      c.drawPicture(picture);
      c.restore();
    }
    if (dim < 1) c.restore();
    this.paint.setAlphaf(1);
  }
  vhs(c: Canvas, t: number): void {
    this.tape?.draw(c, t);
  }
  dispose(): void {
    this.tape?.dispose();
    this.randomValues.clear();
    for (const image of this.glows.values()) image.delete();
    this.glows.clear();
    this.paint.delete();
    this.stroke.delete();
  }
}
