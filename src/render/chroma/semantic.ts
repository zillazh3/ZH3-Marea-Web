import type { Canvas, CanvasKit, Image, Paint } from 'canvaskit-wasm';
import type { Rgb } from '../style';
import { hash, smooth } from './model';

export interface SemanticSpot {
  text: string;
  size: number;
  width: number;
  top: number;
  bottom: number;
  begin: number;
  end: number;
  seed: bigint;
  letters: readonly { x: number; width: number }[];
  recipe: string;
}
/** Chroma's six material recipes, sampled from absolute song time. */
export class SemanticFx {
  private readonly fill: Paint;
  private readonly stroke: Paint;
  private readonly spritePaint: Paint;
  private readonly sprites = new Map<string, Image>();
  constructor(private readonly ck: CanvasKit) {
    this.fill = new ck.Paint();
    this.fill.setAntiAlias(true);
    this.stroke = new ck.Paint();
    this.stroke.setAntiAlias(true);
    this.stroke.setStyle(ck.PaintStyle.Stroke);
    this.stroke.setStrokeCap(ck.StrokeCap.Round);
    this.spritePaint = new ck.Paint();
  }
  private color(rgb: Rgb, a: number, paint = this.fill): void {
    paint.setColor(this.ck.Color(...rgb, Math.max(0, Math.min(1, a))));
  }
  private glow(canvas: Canvas, x: number, y: number, r: number, rgb: Rgb, a: number): void {
    if (a < 0.01 || r <= 0) return;
    const key = rgb.join(',');
    let image = this.sprites.get(key);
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
      this.fill.setShader(shader);
      this.fill.setAlphaf(1);
      surface.getCanvas().drawPaint(this.fill);
      this.fill.setShader(null);
      shader.delete();
      image = surface.makeImageSnapshot();
      surface.dispose();
      this.sprites.set(key, image);
    }
    this.spritePaint.setAlphaf(Math.min(1, a));
    canvas.drawImageRect(
      image,
      this.ck.LTRBRect(0, 0, 64, 64),
      this.ck.LTRBRect(x - r, y - r, x + r, y + r),
      this.spritePaint,
    );
  }
  private emission(
    spot: SemanticSpot,
    age: number,
    delay: number,
    period: number,
  ): readonly [number, number] | null {
    if (age < delay) return null;
    const cycle = Math.floor((age - delay) / period),
      birth = delay + cycle * period;
    return spot.begin + birth < spot.end ? [age - birth, cycle] : null;
  }
  private spike(
    canvas: Canvas,
    x: number,
    y: number,
    length: number,
    width: number,
    angle: number,
    rgb: Rgb,
    a: number,
  ): void {
    canvas.save();
    canvas.translate(x, y);
    canvas.rotate((angle * 180) / Math.PI, 0, 0);
    const b = new this.ck.PathBuilder();
    b.moveTo(-length, 0);
    b.quadTo(-width, -width, 0, -width);
    b.quadTo(length * 0.35, -width, length, 0);
    b.quadTo(width, width, 0, width);
    b.quadTo(-length * 0.35, width, -length, 0);
    b.close();
    const path = b.detachAndDelete();
    this.color(rgb, a);
    canvas.drawPath(path, this.fill);
    path.delete();
    canvas.restore();
  }
  private drop(
    canvas: Canvas,
    x: number,
    y: number,
    r: number,
    rgb: Rgb,
    a: number,
    blood = false,
  ): void {
    const highlight: Rgb = blood ? [255, 210, 210] : [255, 255, 255];
    const shadow: Rgb = blood ? [70, 6, 14] : rgb;
    const shader = this.ck.Shader.MakeRadialGradient(
      [x - 0.3 * r, y - 0.3 * r],
      1.5 * r,
      [
        this.ck.Color(...highlight, a * 0.85),
        this.ck.Color(...rgb, a * (blood ? 0.95 : 0.5)),
        this.ck.Color(...shadow, a * (blood ? 0.95 : 0.22)),
      ],
      [0, 0.45, 1],
      this.ck.TileMode.Clamp,
    );
    this.fill.setShader(shader);
    canvas.drawCircle(x, y, r, this.fill);
    this.fill.setShader(null);
    shader.delete();
    if (!blood) {
      this.color([255, 255, 255], 0.5 * a, this.stroke);
      this.stroke.setStrokeWidth(Math.max(0.8, r * 0.14));
      canvas.drawCircle(x, y, r, this.stroke);
      this.color([255, 255, 255], 0.95 * a);
      canvas.drawCircle(x - 0.38 * r, y - 0.4 * r, r * 0.22, this.fill);
    }
  }
  draw(canvas: Canvas, spot: SemanticSpot, t: number, rgb: Rgb, strength = 0.55): void {
    const age = t - spot.begin,
      fade = (1 - smooth((t - spot.end) / 0.8)) * strength;
    if (age < 0 || fade <= 0) return;
    const size = spot.size,
      span = Math.max(spot.width, 1),
      h = (i: number, j = 0): number => hash(spot.seed, i, j);
    if (spot.recipe === 'mote' || spot.recipe === 'ember') {
      const ember = spot.recipe === 'ember';
      for (let i = 0; i < (ember ? 12 : 10); i++) {
        const salt = ember ? 900 : 800,
          life = (ember ? 0.55 : 0.95) + (ember ? 0.45 : 0.5) * h(salt + i),
          delay = (ember ? 0.022 : 0.035) * i + (ember ? 0.19 : 0.24) * h(salt + 1 + i),
          emission = this.emission(spot, age, delay, life + 0.08);
        if (!emission) continue;
        const [elapsed, cycle] = emission,
          u = elapsed / life;
        if (u >= 1) continue;
        if (ember) {
          const drift = (h(902 + i, cycle) - 0.5) * 0.68,
            rise = 1 - (1 - u) ** 1.7,
            x = span * h(903 + i, cycle) + (drift * u + 0.09 * Math.sin(4 * u)) * size,
            y = spot.bottom - size * 0.05 - rise * (spot.bottom - spot.top + 0.72 * size),
            a = smooth(u / 0.11) * (1 - smooth((u - 0.22) / 0.78)) * fade;
          if (a < 0.03) continue;
          const heat: Rgb = [255, 215 - Math.floor(110 * u), 110 - Math.floor(90 * u)];
          this.spike(
            canvas,
            x,
            y + size * 0.08,
            size * (0.06 + 0.15 * (1 - u)),
            size * 0.021,
            Math.atan2(-1, drift * 1.2) + Math.PI,
            heat,
            a,
          );
          this.glow(canvas, x, y, size * (0.09 + 0.04 * h(904 + i, cycle)), heat, a);
        } else {
          const bend = (h(802 + i, cycle) - 0.5) * size * 0.48,
            x = span * h(803 + i, cycle) + bend * u ** 1.5 + Math.sin(u * 5) * size * 0.06,
            y = spot.bottom - u ** 0.8 * (spot.bottom - spot.top + 0.52 * size),
            a = smooth(u / 0.16) * (1 - smooth((u - 0.38) / 0.62)) * fade * 0.9,
            r = size * (0.018 + 0.025 * h(804 + i, cycle)) * (1 - 0.24 * u);
          this.glow(canvas, x, y, r * 4, rgb, a * 0.5);
          this.color([255, 255, 255], a * 0.9);
          canvas.drawCircle(x, y, r * 0.45, this.fill);
        }
      }
    } else if (spot.recipe === 'bead') {
      for (let k = 0; k < 1 + Math.min(2, Math.floor(spot.text.length / 4)); k++) {
        const emission = this.emission(spot, age, 0.19 * k, 1.25);
        if (!emission || !spot.letters.length) continue;
        const [u, cycle] = emission,
          slot =
            spot.letters[Math.floor(h(600 + k, cycle) * spot.letters.length) % spot.letters.length];
        if (!slot) continue;
        const x = slot.x + slot.width * (0.25 + 0.5 * h(610 + k, cycle)),
          r = size * (0.05 + 0.025 * h(620 + k, cycle)),
          top = spot.top + 0.22 * (spot.bottom - spot.top),
          end = spot.bottom + 0.05 * size,
          fall = 0.43 + 0.18 * h(630 + k, cycle),
          impact = u - fall;
        if (impact < 0.1) {
          const p = Math.min(1, u / fall) ** 2,
            y = top + (end - top) * p,
            drift = Math.sin(p * Math.PI) * r * 0.45,
            a = fade * smooth(u / 0.09) * (1 - smooth(impact / 0.1)),
            y0 = Math.max(top, y - r * (2 + 3 * p));
          if (y - y0 >= r)
            this.spike(
              canvas,
              x + drift,
              (y0 + y) / 2,
              (y - y0) / 2,
              r * 0.32,
              Math.PI / 2,
              rgb,
              0.35 * a,
            );
          this.drop(canvas, x + drift, y, r * (1 + 0.15 * (1 - p)), rgb, a);
        }
        for (let ring = 0; ring < 2; ring++) {
          const q = impact / 0.48 - 0.15 * ring;
          if (q <= 0 || q >= 1) continue;
          const rx = r * (1.5 + 7 * q),
            a = smooth(q / 0.15) * (1 - smooth(q)) * 0.9 * fade;
          this.color(rgb, a, this.stroke);
          this.stroke.setStrokeWidth(Math.max(0.8, r * 0.16 * (1 - 0.5 * q)));
          canvas.drawOval(
            this.ck.LTRBRect(x - rx, end - rx * 0.26, x + rx, end + rx * 0.26),
            this.stroke,
          );
        }
      }
    } else if (spot.recipe === 'wisp') {
      const left = -0.18 * size,
        travel = span + 0.56 * size;
      for (let i = 0; i < 4; i++) {
        const life = 0.78 + 0.4 * h(1001 + i),
          emission = this.emission(spot, age, 0.13 * i, life + 0.12);
        if (!emission) continue;
        const [elapsed, cycle] = emission,
          u = elapsed / life;
        if (u >= 1) continue;
        const y0 =
            spot.top +
            (spot.bottom - spot.top) * (0.1 + 0.8 * h(1000 + i, cycle)) -
            size * 0.22 * u,
          length = travel * (0.22 + 0.27 * h(1002 + i, cycle)) * smooth(u / 0.45),
          head = left + (0.28 * h(1003 + i, cycle) + 1.2 * u ** 1.4) * travel,
          amp = size * (0.04 + 0.04 * h(1004 + i, cycle)),
          envelope = smooth(u / 0.2) * (1 - smooth((u - 0.43) / 0.57));
        for (let j = 0; j < 9; j++) {
          const x = head - (length * j) / 9,
            nx = head - (length * (j + 1)) / 9;
          this.color(rgb, (1 - j / 9) ** 1.6 * 0.52 * fade * envelope, this.stroke);
          this.stroke.setStrokeWidth(Math.max(1, size * 0.016 * (1 - (0.5 * j) / 9)));
          canvas.drawLine(
            x,
            y0 + amp * Math.sin((x / size) * 5 + t * 1.2 + i),
            nx,
            y0 + amp * Math.sin((nx / size) * 5 + t * 1.2 + i),
            this.stroke,
          );
        }
      }
    } else if (spot.recipe === 'drip') {
      for (let k = 0; k < Math.min(3, 1 + Math.floor(spot.text.length / 3)); k++) {
        const t0 = 0.04 + 0.18 * k + 0.1 * h(700 + k),
          u = age - t0;
        if (u < 0 || spot.begin + t0 >= spot.end || !spot.letters.length) continue;
        const slot =
          spot.letters[Math.floor(h(710 + k) * spot.letters.length) % spot.letters.length];
        if (!slot) continue;
        const x = slot.x + slot.width * (0.3 + 0.4 * h(720 + k)),
          top = spot.bottom - 0.04 * size,
          reach = size * (0.3 + 0.28 * h(730 + k)),
          grow = Math.min(
            0.54 + 0.3 * h(740 + k),
            Math.max(0.18, spot.end - spot.begin - t0 + 0.12),
          ),
          p = smooth(u / grow),
          length = reach * (1 - (1 - p) ** 3),
          bulb = size * (0.05 + 0.012 * p),
          drop = (u - grow) / 0.48,
          neck = size * 0.028,
          tip = top + length + Math.max(0, drop) ** 2 * size * 0.5,
          a = fade * smooth(u / 0.11) * (1 - smooth(drop));
        if (a <= 0.02) continue;
        const end = drop < 0 ? tip : top + Math.max(0, length * (1 - Math.min(1, drop * 2)));
        if (end - top > 1) {
          const b = new this.ck.PathBuilder();
          b.moveTo(x - size * 0.025, top);
          b.cubicTo(
            x - size * 0.025,
            top + (end - top) * 0.35,
            x - neck / 2,
            top + (end - top) * 0.55,
            x - neck / 2,
            end - bulb,
          );
          b.lineTo(x + neck / 2, end - bulb);
          b.cubicTo(
            x + neck / 2,
            top + (end - top) * 0.55,
            x + size * 0.025,
            top + (end - top) * 0.35,
            x + size * 0.025,
            top,
          );
          b.close();
          const path = b.detachAndDelete();
          this.color(rgb, a);
          canvas.drawPath(path, this.fill);
          path.delete();
        }
        this.drop(canvas, x, tip, bulb, rgb, a, true);
      }
    } else if (spot.recipe === 'glint') {
      // CanvasKit exposes glyph bounds rather than outline paths: seed glints on the ink edges.
      spot.letters.forEach((letter, i) => {
        for (let k = 0; k < 2; k++) {
          const x = letter.x + letter.width * (k ? 0.8 : 0.2),
            y = spot.top + (spot.bottom - spot.top) * h(500 + i, k),
            phase = h(520 + i, k),
            delay = (x / span + 0.12 * phase) * Math.min(1.3, spot.end - spot.begin) * 0.82,
            emission = this.emission(spot, age, Math.max(0, delay), 0.7 + 0.42 * phase);
          if (!emission) continue;
          const [u, cycle] = emission,
            level =
              smooth(u / 0.08) *
              Math.exp(-(((u - 0.09) / (0.13 + 0.04 * phase)) ** 2)) *
              fade *
              (cycle ? 0.45 : 1);
          if (level <= 0.04) continue;
          const r = size * (0.1 + 0.2 * level);
          this.glow(canvas, x, y, r, rgb, level * 0.6);
          this.spike(canvas, x, y, r, r * 0.05, (14 * (phase - 0.5) * Math.PI) / 180, rgb, level);
          this.spike(canvas, x, y, r * 0.65, r * 0.05, Math.PI / 2, rgb, level);
        }
      });
    }
  }
  dispose(): void {
    for (const image of this.sprites.values()) image.delete();
    this.sprites.clear();
    this.fill.delete();
    this.stroke.delete();
    this.spritePaint.delete();
  }
}
