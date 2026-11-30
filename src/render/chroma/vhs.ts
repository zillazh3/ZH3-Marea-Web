import type { Canvas, CanvasKit, Image, Paint } from 'canvaskit-wasm';
import { clamp, hash } from './model';

/** Cached alpha textures keep the VHS overlay to a few blits per frame. */
export class Vhs {
  private readonly paint: Paint;
  private readonly period: number;
  private readonly lines: Image;
  private readonly noise: Image | null;
  private readonly tracking: Image | null;
  private readonly vignette: Image;

  constructor(
    private readonly ck: CanvasKit,
    private readonly width: number,
    private readonly height: number,
    private readonly seed: bigint,
    private readonly amount: number,
    private readonly reduced: boolean,
  ) {
    this.paint = new ck.Paint();
    this.period = Math.max(2, Math.round((4 * Math.min(width, height)) / 1080));
    this.lines = this.mask(1, height + 2 * this.period, (_, y) =>
      y % this.period === 0 ? Math.round(255 * (0.1 + 0.22 * amount)) : 0,
    );
    const vw = Math.max(2, Math.floor(width / 8));
    const vh = Math.max(2, Math.floor(height / 8));
    this.vignette = this.mask(vw, vh, (x, y) => {
      const edge = Math.hypot((2 * x) / (vw - 1) - 1, (2 * y) / (vh - 1) - 1) / Math.SQRT2;
      return clamp((edge - 0.55) / 0.45) ** 1.5 * 255 * 0.38 * amount;
    });
    let noiseState = Number(seed & 0xffffffffn) ^ 0x5648;
    this.noise = reduced
      ? null
      : this.mask(Math.max(1, Math.floor(width / 4)), Math.max(1, Math.floor(height / 4)), () => {
          noiseState = Math.imul(noiseState, 1664525) + 1013904223;
          return Math.floor(((noiseState >>> 24) / 256) * (10 + 40 * amount));
        });
    this.tracking = reduced
      ? null
      : this.mask(1, 65, (_, y) => (1 - Math.abs(y / 32 - 1)) * 255 * 0.12 * (0.4 + amount));
  }

  private mask(width: number, height: number, alpha: (x: number, y: number) => number): Image {
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) pixels[y * width + x] = alpha(x, y);
    const image = this.ck.MakeImage(
      {
        width,
        height,
        colorType: this.ck.ColorType.Alpha_8,
        alphaType: this.ck.AlphaType.Premul,
        colorSpace: this.ck.ColorSpace.SRGB,
      },
      pixels,
      width,
    );
    if (!image) throw new Error('Could not create a VHS overlay texture.');
    return image;
  }

  private blit(
    c: Canvas,
    image: Image,
    x: number,
    y: number,
    w: number,
    h: number,
    smooth = false,
  ) {
    c.drawImageRectOptions(
      image,
      this.ck.XYWHRect(0, 0, image.width(), image.height()),
      this.ck.XYWHRect(x, y, w, h),
      smooth ? this.ck.FilterMode.Linear : this.ck.FilterMode.Nearest,
      this.ck.MipmapMode.None,
      this.paint,
    );
  }

  /** Desktop overlays are white premultiplied alpha, whatever the lyric ink is. */
  draw(c: Canvas, t: number): void {
    const { width: w, height: h } = this;
    const shift = this.reduced ? 0 : (t * 18) % this.period;
    this.paint.setColor(this.ck.Color(255, 255, 255));
    this.blit(c, this.lines, 0, shift - 2 * this.period, w, this.lines.height());
    if (this.noise && this.tracking) {
      const frame = Math.floor(t * 12);
      const dx = hash(this.seed, 7, frame) * 40;
      const dy = hash(this.seed, 8, frame) * 40;
      this.blit(c, this.noise, -dx, -dy, w + 40, h + 40);
      const top = (((t * 0.12 + hash(this.seed, 9, 0)) % 1.2) - 0.1) * h;
      const barHeight = h * 0.06;
      this.blit(c, this.tracking, 0, top, w, barHeight, true);
      const alpha = 0.1 + 0.18 * this.amount;
      for (let j = 0; j < 10; j++) {
        const x = hash(this.seed, 20 + j, frame) * w;
        const y = top + hash(this.seed, 40 + j, frame) * barHeight;
        const length = (0.05 + 0.25 * hash(this.seed, 60 + j, frame)) * w;
        const shade = hash(this.seed, 80 + j, frame) > 0.4 ? 255 : 0;
        this.paint.setColor(this.ck.Color(shade, shade, shade, alpha));
        c.drawRect(this.ck.XYWHRect(x, y, length, Math.max(1, h * 0.0025)), this.paint);
      }
      this.paint.setColor(this.ck.Color(255, 255, 255));
    }
    this.blit(c, this.vignette, 0, 0, w, h, true);
  }

  dispose(): void {
    this.lines.delete();
    this.noise?.delete();
    this.tracking?.delete();
    this.vignette.delete();
    this.paint.delete();
  }
}
