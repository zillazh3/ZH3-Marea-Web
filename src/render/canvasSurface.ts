import type { CanvasKit, GrDirectContext, Surface, WebGLContextHandle } from 'canvaskit-wasm';

/** Owns the drawing surface while keeping the transferred canvas and its WebGL context on resize. */
export class CanvasSurface {
  private handle: WebGLContextHandle | null = null;
  private context: GrDirectContext | null = null;
  private surface: Surface | null = null;

  constructor(
    private readonly ck: CanvasKit,
    private readonly canvas: OffscreenCanvas,
  ) {
    this.handle = ck.GetWebGLContext(canvas);
    if (this.handle > 0) {
      this.context = ck.MakeWebGLContext(this.handle);
      if (!this.context) {
        ck.deleteContext(this.handle);
        this.handle = null;
        throw new Error('CanvasKit could not initialize the WebGL renderer.');
      }
    }
  }

  get gpu(): boolean {
    return this.context !== null;
  }

  resize(width: number, height: number): Surface {
    if (this.surface && this.canvas.width === width && this.canvas.height === height) {
      return this.surface;
    }
    this.surface?.dispose();
    this.surface = null;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const surface = this.context
      ? this.ck.MakeOnScreenGLSurface(this.context, width, height, this.ck.ColorSpace.SRGB)
      : this.ck.MakeSWCanvasSurface(this.canvas);
    if (!surface) throw new Error('CanvasKit could not create a canvas surface.');
    this.surface = surface;
    return surface;
  }

  dispose(): void {
    this.surface?.dispose();
    this.surface = null;
    if (this.context) {
      this.context.releaseResourcesAndAbandonContext();
      this.context.delete();
      this.context = null;
    }
    if (this.handle !== null && this.handle > 0) this.ck.deleteContext(this.handle);
    this.handle = null;
  }
}
