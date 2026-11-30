import { clampParams } from './params';
import type { KineticParams } from './params';
import { DT, compileEvents, seed64, mix64, u01 } from './events';
export interface Glyph {
  ch: string;
  x: number;
  y: number;
  w: number;
  word: number;
  i: number;
}
export type WordSpan = readonly [word: number, beginS: number, endS: number];
export interface GlyphPose {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  alpha: number;
  splitSep: number;
  splitAngle: number;
  flash: number;
  vx: number;
  vy: number;
}
export interface GhostPose {
  glyph: number;
  x: number;
  y: number;
  rotation: number;
  scale: number;
  alpha: number;
}
export interface Frame {
  n: number;
  x: Float64Array;
  y: Float64Array;
  rotation: Float64Array;
  scaleX: Float64Array;
  scaleY: Float64Array;
  alpha: Float64Array;
  splitSep: Float64Array;
  splitAngle: Float64Array;
  flash: Float64Array;
  vx: Float64Array;
  vy: Float64Array;
  trails: GlyphPose[][];
  trailAlpha: Float64Array;
  ghosts: GhostPose[];
}
export interface SimOptions {
  lineStartS?: number;
  lineEndS?: number;
  originS?: number;
  leadS?: number;
  reduced?: boolean;
  tailS?: number;
  gate?: boolean;
}
interface State {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  vr: number;
  sc: number;
  vs: number;
  q: number;
  vq: number;
  sep: number;
  vsep: number;
  a: number;
  flash: number;
  cuta: number;
  delay: number;
  kick: number;
  free: number;
  rel: number;
}
interface Word {
  id: number;
  b: number;
  e: number;
  cx: number;
  cy: number;
  width: number;
  ph: number;
  pt: number;
  mi: number;
  mp: number;
  mt: number;
  ec: number;
  dur: number;
  seed: bigint;
}
interface Ghost extends GhostPose {
  tick: number;
  rate: number;
  fade: number;
}
interface Snapshot {
  s: State[];
  w: Word[];
  tick: number;
  event: number;
  t: number;
  trail: {
    tick: number;
    s: State[];
  }[];
  ghosts: Ghost[];
}
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smooth = (v: number) => {
  v = clamp(v, 0, 1);
  return v * v * (3 - 2 * v);
};
const ease = (v: number) => {
  v = clamp(v, 0, 1);
  return v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2;
};
const finite = (v: number) => (Number.isFinite(v) ? v : 0);
const copy = (s: State[]) => s.map((g) => ({ ...g }));
const fields = [
  'x',
  'y',
  'rotation',
  'scaleX',
  'scaleY',
  'alpha',
  'splitSep',
  'splitAngle',
  'flash',
  'vx',
  'vy',
] as const;
export class LineSim {
  readonly glyphs: readonly Glyph[];
  readonly origin: number;
  readonly frame: Frame;
  readonly bounds: readonly [number, number, number, number];
  private p: KineticParams;
  private options: SimOptions;
  private s: State[] = [];
  private w: Word[];
  private wi: number[];
  private seeds: bigint[];
  private initialWords: Word[];
  private tick = 0;
  private event = 0;
  private t = 0;
  private maxTick: number;
  private events: ReturnType<typeof compileEvents>;
  private snaps = new Map<number, Snapshot>();
  // States at tick n and n + 1 from the last stateAt call, so a repeat call at the same tick does not rewind.
  private at: { n: number; a: State[]; b: State[] } | null = null;
  private trail: {
    tick: number;
    s: State[];
  }[] = [];
  private ghosts: Ghost[] = [];
  private h = DT;
  private k = 0;
  private c = 0;
  private zs = 0;
  private I = 0;
  private rmf = 1;
  constructor(
    glyphs: readonly Glyph[],
    spans: readonly WordSpan[],
    params: Partial<KineticParams>,
    seed: number | bigint,
    bounds: readonly [number, number, number, number],
    options: SimOptions = {},
  ) {
    if (!glyphs.length) throw new Error('A kinetic simulation needs at least one glyph');
    this.p = clampParams(params);
    if (this.p.behavior === 'semantic')
      throw new Error('Resolve semantic behavior before simulating');
    this.options = options;
    this.bounds = bounds;
    this.glyphs = glyphs.map((g) => ({
      ...g,
      x: finite(g.x),
      y: finite(g.y),
      w: Math.max(0.05, finite(g.w)),
    }));
    this.w = spans.map(([id, b, e]) => {
      const gs = this.glyphs.filter((g) => g.word === id);
      if (!gs.length) throw new Error('Timing span has no glyphs');
      const lo = Math.min(...gs.map((g) => g.x - g.w / 2)),
        hi = Math.max(...gs.map((g) => g.x + g.w / 2));
      return {
        id,
        b,
        e: Math.max(b, e),
        cx: (lo + hi) / 2,
        cy: gs.reduce((a, g) => a + g.y, 0) / gs.length,
        width: Math.max(0.5, hi - lo),
        ph: 0,
        pt: 0,
        mi: 0,
        mp: 0,
        mt: 0,
        ec: 0,
        dur: 1.7,
        seed: seed64(seed, id),
      };
    });
    this.initialWords = this.w.map((w) => ({ ...w }));
    this.wi = this.glyphs.map((g) => {
      const i = this.w.findIndex((w) => w.id === g.word);
      if (i < 0) throw new Error(`Glyph word ${String(g.word)} has no timing span`);
      return i;
    });
    this.seeds = this.glyphs.map((g) => seed64(seed, g.word, g.i));
    const start = options.lineStartS ?? Math.min(...this.w.map((w) => w.b)),
      end = options.lineEndS ?? Math.max(...this.w.map((w) => w.e));
    this.origin = options.originS ?? start - 1.5;
    this.maxTick = Math.max(0, Math.floor((end + (options.tailS ?? 6) - this.origin) / DT));
    this.events = compileEvents(
      this.origin,
      this.w.map((w) => [w.b, w.e] as const),
      end,
      options.leadS ?? 0.6,
      this.p.bpm,
      this.p.beatOffsetS,
      this.p.behavior === 'morph' ? this.p.morphHold + 1.1 : 0,
    );
    this.frame = {
      n: glyphs.length,
      x: new Float64Array(glyphs.length),
      y: new Float64Array(glyphs.length),
      rotation: new Float64Array(glyphs.length),
      scaleX: new Float64Array(glyphs.length),
      scaleY: new Float64Array(glyphs.length),
      alpha: new Float64Array(glyphs.length),
      splitSep: new Float64Array(glyphs.length),
      splitAngle: new Float64Array(glyphs.length),
      flash: new Float64Array(glyphs.length),
      vx: new Float64Array(glyphs.length),
      vy: new Float64Array(glyphs.length),
      trails: [],
      trailAlpha: new Float64Array(0),
      ghosts: [],
    };
    this.derive();
    this.reset();
  }
  private word(i: number): Word {
    return required(this.w[required(this.wi[i])]);
  }
  private rand(i: number, salt: number): number {
    return u01(
      mix64(
        required(this.seeds[i]) ^
          ((BigInt(this.word(i).ec) * 0xd1b54a32d192ed03n) & ((1n << 64n) - 1n)) ^
          ((BigInt(salt) * 0x9e3779b97f4a7c15n) & ((1n << 64n) - 1n)),
      ),
    );
  }
  private wrand(w: Word, salt: number): number {
    return u01(
      mix64(
        w.seed ^
          ((BigInt(w.ec) * 0xd1b54a32d192ed03n) & ((1n << 64n) - 1n)) ^
          ((BigInt(salt) * 0x9e3779b97f4a7c15n) & ((1n << 64n) - 1n)),
      ),
    );
  }
  private derive() {
    const p = this.p;
    this.rmf = this.options.reduced ? 0.45 : 1;
    this.I = p.intensity * this.rmf;
    this.k = 60 + 380 * p.elasticity;
    this.zs = 0.06 + 1.1 * p.damping;
    this.c = 2 * Math.sqrt(this.k) * this.zs;
    this.h = DT * p.speed * (this.options.reduced ? 0.7 : 1);
  }
  reset() {
    this.w = this.initialWords.map((w) => ({ ...w }));
    this.s = this.glyphs.map((g) => ({
      x: g.x,
      y: g.y,
      vx: 0,
      vy: 0,
      r: 0,
      vr: 0,
      sc: 1,
      vs: 0,
      q: 0,
      vq: 0,
      sep: 0,
      vsep: 0,
      a: 1,
      flash: 0,
      cuta: 0,
      delay: -1,
      kick: 0,
      free: 0,
      rel: 0,
    }));
    this.tick = 0;
    this.event = 0;
    this.t = 0;
    this.trail = [];
    this.ghosts = [];
    this.snaps.clear();
    this.runEvents();
    this.bound();
    this.snaps.set(0, this.pack());
  }
  retune(params: Partial<KineticParams>) {
    const next = clampParams(params);
    if (next.behavior === 'semantic')
      throw new Error('Resolve semantic behavior before simulating');
    const changed = next.behavior !== this.p.behavior;
    this.p = next;
    this.derive();
    if (changed) {
      this.reset();
      return;
    }
    this.events = compileEvents(
      this.origin,
      this.w.map((w) => [w.b, w.e] as const),
      this.options.lineEndS ?? Math.max(...this.w.map((w) => w.e)),
      this.options.leadS ?? 0.6,
      next.bpm,
      next.beatOffsetS,
      next.behavior === 'morph' ? next.morphHold + 1.1 : 0,
    );
    this.event = this.events.filter((e) => e[0] <= this.tick).length;
    this.snaps.clear();
    this.at = null;
  }
  private pack(): Snapshot {
    return {
      s: copy(this.s),
      w: this.w.map((w) => ({ ...w })),
      tick: this.tick,
      event: this.event,
      t: this.t,
      trail: this.trail.map((t) => ({ tick: t.tick, s: copy(t.s) })),
      ghosts: this.ghosts.map((g) => ({ ...g })),
    };
  }
  private restore(s: Snapshot) {
    this.s = copy(s.s);
    this.w = s.w.map((w) => ({ ...w }));
    this.tick = s.tick;
    this.event = s.event;
    this.t = s.t;
    this.trail = s.trail.map((t) => ({ tick: t.tick, s: copy(t.s) }));
    this.ghosts = s.ghosts.map((g) => ({ ...g }));
  }
  private gravityPhase(w: Word, ph: number) {
    w.ph = ph;
    w.pt = 0;
    this.s.forEach((s, i) => {
      if (this.word(i) !== w) return;
      s.free = 0;
      if (ph === 1) s.rel = 0.05 + this.rand(i, 2) * 0.45 + (i % 7) * 0.03;
      else s.r = Math.atan2(Math.sin(s.r), Math.cos(s.r));
    });
  }
  private scatter(w: Word, instant: boolean) {
    const p = this.p,
      amount = p.dispersion * (0.5 + 0.5 * p.intensity) * this.rmf;
    this.s.forEach((s, i) => {
      if (this.word(i) !== w) return;
      const g = required(this.glyphs[i]),
        a = Math.atan2(g.y - w.cy, g.x - w.cx + 0.01) + (this.rand(i, 41) - 0.5) * 1.8;
      if (instant) {
        const d = (0.8 + 1.7 * this.rand(i, 42)) * amount;
        s.x = g.x + Math.cos(a) * d;
        s.y = g.y + Math.sin(a) * d;
        s.r = (this.rand(i, 43) - 0.5) * 4 * p.dispersion * this.rmf;
        s.sep = p.dispersion * 0.32;
      } else {
        const v = (3 + 6 * this.rand(i, 42)) * amount;
        s.vx += Math.cos(a) * v;
        s.vy += Math.sin(a) * v;
        s.vr += (this.rand(i, 43) - 0.5) * 10 * p.dispersion * this.rmf;
        s.vsep += 3 * p.dispersion;
        s.flash = 0.8;
      }
      s.cuta = this.rand(i, 44) * Math.PI;
    });
    w.ph = 1;
    w.pt = 0;
  }
  private dispatch(w: Word, accent: number) {
    const p = this.p,
      amt = accent * p.response * this.rmf * (0.4 + 0.6 * p.intensity);
    this.s.forEach((s, i) => {
      if (this.word(i) !== w) return;
      const g = required(this.glyphs[i]);
      switch (p.behavior) {
        case 'elastic':
        case 'stretch':
        case 'impact':
        case 'pulse':
          s.kick = amt;
          s.delay =
            p.behavior === 'pulse'
              ? (Math.abs(g.x - w.cx) / w.width) * 0.3
              : g.i * (p.behavior === 'impact' ? 0.02 : 0.028);
          break;
        case 'gravity':
          if (accent >= 0.8 && s.free > 0.5 && this.rand(i, 21) < 0.5) {
            s.vy -= amt * 8 * this.rand(i, 22);
            s.vr += (this.rand(i, 23) - 0.5) * 4 * amt;
          }
          break;
        case 'float':
          s.vy -= amt * 0.9;
          break;
        case 'neutral':
        case 'morph':
          s.vy -= amt * 0.6;
          break;
        case 'fragment':
          if (w.ph === 0) {
            s.vx += (this.rand(i, 24) - 0.5) * amt;
            s.vr += (this.rand(i, 25) - 0.5) * amt;
          }
          break;
        case 'echo':
          if (accent >= 0.55) {
            const env = this.envelope(i, this.origin + this.tick * DT)[0];
            this.ghosts.push({
              glyph: i,
              tick: this.tick,
              x: g.x + (s.x - g.x) * env,
              y: g.y + (s.y - g.y) * env,
              rotation: s.r,
              scale: s.sc,
              rate: 0.9 * amt + 0.3,
              alpha: 0.5 * Math.min(1, amt + 0.2),
              fade: 0.75,
            });
            if (this.ghosts.length > 24) this.ghosts.shift();
          }
          break;
      }
    });
  }
  private runEvents() {
    while (this.event < this.events.length && required(this.events[this.event])[0] <= this.tick) {
      const [, kind, wi, arg] = required(this.events[this.event++]);
      for (const w of wi < 0 ? this.w : [required(this.w[wi])]) {
        w.ec++;
        switch (kind) {
          case 0:
            if (this.p.behavior === 'fragment') this.scatter(w, true);
            if (this.p.behavior === 'morph') {
              w.mi = w.mp = 1 + Math.floor(this.wrand(w, 5) * 5);
              w.mt = 9;
            }
            break;
          case 1:
            if (this.p.behavior === 'fragment') {
              w.ph = 2;
              w.pt = 0;
              w.dur = Math.max(0.25, arg);
            }
            if (this.p.behavior === 'morph') {
              w.mp = w.mi;
              w.mi = 0;
              w.mt = 0;
            }
            break;
          case 2:
            this.dispatch(w, 1);
            break;
          case 3:
            this.dispatch(w, 0.9);
            if (this.p.behavior === 'gravity') this.gravityPhase(w, 1);
            if (this.p.behavior === 'fragment') this.scatter(w, false);
            if (this.p.behavior === 'morph') {
              w.mp = w.mi;
              w.mi = 1 + ((w.mi + 1 + Math.floor(this.wrand(w, 6) * 4)) % 5);
              w.mt = 0;
            }
            break;
          case 5:
            this.dispatch(w, arg);
            break;
          case 6:
            w.mp = w.mi;
            w.mi = 1 + (w.mi % 5);
            w.mt = 0;
            break;
        }
      }
    }
  }
  private fire(s: State, i: number) {
    const a = s.kick,
      p = this.p;
    switch (p.behavior) {
      case 'elastic':
        s.vq += a * 7;
        s.vy -= a * 2.2;
        s.flash = Math.max(s.flash, a * 0.35);
        break;
      case 'pulse':
        s.vs += a * 4.5;
        s.vq += a * 1.2;
        s.flash = Math.max(s.flash, a * 0.7);
        break;
      case 'stretch':
        s.vq += a * 6;
        break;
      case 'impact':
        s.vy -= a * 9 * p.impStrength;
        s.vq -= a * 1.6 * p.impStrength;
        s.vr += (this.rand(i, 11) - 0.5) * 7 * a * p.impStrength;
        s.vx += (this.rand(i, 12) - 0.5) * 3 * a;
        s.flash = Math.max(s.flash, a);
        break;
    }
  }
  private target(i: number, state: number): number[] {
    const g = required(this.glyphs[i]),
      w = this.word(i),
      o = g.i % 2 ? 1 : -1,
      a = ((g.x - w.cx) / w.width) * 1.5,
      R = w.width / 1.5;
    switch (state) {
      case 1:
        return [
          w.cx + (g.x - w.cx) * clamp(((this.bounds[2] - this.bounds[0]) * 0.92) / w.width, 1, 1.6),
          g.y,
          0,
          0.82,
          -0.12,
        ];
      case 2:
        return [w.cx + R * Math.sin(a), g.y + R * (1 - Math.cos(a)) - R * 0.16, a, 0.9, 0];
      case 3:
        return [g.x, g.y + o * 0.18, 0, o > 0 ? 0.72 : 1.16, 0];
      case 4:
        return [w.cx + (g.x - w.cx) * 0.62, g.y, 0, 1, 0.55];
      case 5:
        return [g.x, g.y + (i % 2 ? 1 : -1) * 0.06, (i % 2 ? 1 : -1) * 0.42, 0.95, 0.1];
      default:
        return [g.x, g.y, 0, 1, 0];
    }
  }
  private step() {
    this.runEvents();
    const p = this.p,
      h = this.h,
      k = this.k,
      c = this.c,
      I = this.I,
      t = (this.t += h);
    for (const w of this.w) {
      w.pt += h;
      w.mt += h;
      if (p.behavior === 'gravity') {
        if (w.ph === 1 && w.pt > p.cycle + 1.2) this.gravityPhase(w, 2);
        if (w.ph === 2 && w.pt > 1.6) this.gravityPhase(w, 0);
      }
    }
    const old = copy(this.s);
    this.s.forEach((s, i) => {
      const g = required(this.glyphs[i]),
        w = this.word(i),
        sd = u01(mix64(required(this.seeds[i])));
      let bounceKick = 0;
      let tx = g.x,
        ty = g.y,
        tr = 0,
        ts = 1,
        tq = 0,
        kk = k,
        cc = c,
        kq = k,
        cq = c,
        alpha = 1;
      if (s.delay >= 0) {
        s.delay -= h;
        if (s.delay < 0) this.fire(s, i);
      }
      switch (p.behavior) {
        case 'neutral':
          ty += Math.sin(t * 1.3 + i * 0.45) * 0.025 * I;
          break;
        case 'elastic': {
          let nx = 0,
            ny = 0,
            n = 0;
          for (const j of [i - 1, i + 1])
            if (j >= 0 && j < this.s.length && this.wi[j] === this.wi[i]) {
              nx += required(old[j]).x - required(this.glyphs[j]).x;
              ny += required(old[j]).y - required(this.glyphs[j]).y;
              n++;
            }
          const f = Math.sin(t * 1.9 - (g.x - w.cx) * 1.1);
          tx += (nx / Math.max(n, 1)) * 0.45;
          ty += (ny / Math.max(n, 1)) * 0.45 + f * 0.03 * I;
          tr = clamp(s.vx / 30, -0.35, 0.35);
          tq = clamp(-s.vy / 20, -0.45, 0.75) * I + f * 0.05 * I;
          kq = k * 1.6;
          cq = 2 * Math.sqrt(kq) * this.zs;
          break;
        }
        case 'wave': {
          const A = p.amp * 0.6 * (0.4 + 0.6 * I),
            arg = 2 * Math.PI * p.freq * t - p.phase * (g.x - w.cx) * 2;
          kk = k * 1.4;
          cc = 2 * Math.sqrt(kk) * Math.max(0.5, this.zs);
          tx += A * 0.15 * Math.cos(arg * 0.5 + sd * 6);
          ty += A * Math.sin(arg);
          tr = Math.cos(arg) * 0.32 * p.amp * I;
          tq = Math.sin(arg) * 0.28 * p.amp * I;
          kq = kk;
          cq = cc;
          break;
        }
        case 'impact':
          kk = 40 + 520 * p.recovery;
          cc = 2 * Math.sqrt(kk) * this.zs;
          kq = kk * 1.3;
          cq = 2 * Math.sqrt(kq) * this.zs * 0.8;
          break;
        case 'float': {
          const d = p.drift * 0.42 * (0.4 + 0.6 * I);
          kk = k * 0.12;
          cc = 2 * Math.sqrt(kk) * 0.6;
          tx += d * (Math.sin(t * 0.31 + sd * 9) + 0.5 * Math.sin(t * 0.73 + sd * 3));
          ty += d * (Math.cos(t * 0.27 + sd * 5) + 0.5 * Math.sin(t * 0.61 + sd * 11)) * 0.8;
          tr = 0.28 * Math.sin(t * 0.4 + sd * 6) * p.drift;
          ts += 0.06 * Math.sin(t * 0.5 + sd * 4);
          alpha = 0.72 + 0.28 * Math.sin(t * 0.6 + sd * 8);
          break;
        }
        case 'pulse': {
          const br = Math.sin(t * 2.1 - Math.abs(g.x - w.cx) * 0.6) * 0.035 * I;
          ts += br;
          tq = br * 0.6;
          break;
        }
        case 'echo': {
          const o = Math.sin(t * 0.9 + g.i * 0.6);
          kk = k * 0.6;
          cc = 2 * Math.sqrt(kk) * 0.7;
          tx += o * 0.07 * I;
          ty += Math.cos(t * 0.7 + g.i * 0.4) * 0.03 * I;
          tr = o * 0.05 * I;
          break;
        }
        case 'stretch': {
          const o = Math.sin(t * 1.5 + g.i * 0.55);
          tq = (0.25 + 0.3 * o) * I;
          tr = o * 0.05 * I;
          kq = k * 0.9;
          cq = 2 * Math.sqrt(kq) * this.zs * 0.6;
          break;
        }
        case 'morph': {
          const a = this.target(i, w.mp),
            b = this.target(i, w.mi),
            e = ease(w.mt / 1.1),
            v = a.map((x, j) => x + (required(b[j]) - x) * e);
          [tx, ty, tr, ts, tq] = v as [number, number, number, number, number];
          break;
        }
        case 'fragment': {
          const drift = w.ph === 1,
            reb = w.ph === 2;
          if (reb) {
            kk = k * (0.06 + 1.1 * ease(w.pt / Math.max(w.dur, 1e-3)));
            cc = 2 * Math.sqrt(kk) * 0.9;
          }
          if (drift) {
            kk = cc = 0;
            const n = t * 1.1 + sd * 20;
            s.vx += Math.sin(n) * 1.5 * I * h;
            s.vy += Math.cos(n * 1.3) * 1.5 * I * h;
            s.vx *= 1 - 1.2 * h;
            s.vy *= 1 - 1.2 * h;
            s.vr *= 1 - 0.9 * h;
            ts = 0.9;
            alpha = 0.85;
          }
          s.vsep +=
            ((drift ? 30 : kk) * ((drift ? p.dispersion * 0.32 : 0) - s.sep) -
              (drift ? 7 : cc) * s.vsep) *
            h;
          break;
        }
        case 'gravity': {
          const drop = w.ph === 1,
            rise = w.ph === 2;
          if (drop && s.free < 0.5) {
            s.rel -= h;
            if (s.rel <= 0) {
              s.free = 1;
              s.vx += (this.rand(i, 31) - 0.5) * 1.6 * I;
              s.vr += (this.rand(i, 32) - 0.5) * 5 * I;
              s.vy -= this.rand(i, 33) * 1.2 * I;
            }
          }
          const e = rise ? smooth(w.pt / 1.2) : 1;
          kk = k * (0.12 + 0.88 * e);
          cc = drop ? c : 2 * Math.sqrt(kk) * Math.max(0.75, this.zs);
          if (s.free > 0.5) {
            kk = cc = 0;
            kq = k * 1.4;
            cq = 2 * Math.sqrt(kq) * (0.2 + 0.5 * p.damping);
            s.vy += p.gravity * (2800 / 120) * h;
            s.vx *= 1 - 0.15 * h;
            s.vr *= 1 - 0.4 * h;
            const ry = 0.46 * s.sc,
              rx = g.w * 0.45 * s.sc + 0.02,
              floor = Math.min(g.y + p.floorEm, this.bounds[3]);
            if (s.y > floor - ry) {
              const v = s.vy;
              s.y = floor - ry;
              if (v > 0) {
                s.vy = -v * p.bounce;
                if (v > 2) bounceKick -= Math.min(v / 14, 6) * this.rmf;
                s.vx *= 1 - p.friction * 0.5;
                s.vr = s.vr * (1 - p.friction) + s.vx / 3;
              }
              const damp = 1 - Math.min(1, p.friction * 6 * h);
              s.vx *= damp;
              s.vr *= damp;
            }
            if (s.y < ry) {
              s.y = ry;
              s.vy = Math.abs(s.vy) * p.bounce;
            }
            if (s.x < this.bounds[0] + rx) {
              s.x = this.bounds[0] + rx;
              s.vx = Math.abs(s.vx) * p.bounce;
            }
            if (s.x > this.bounds[2] - rx) {
              s.x = this.bounds[2] - rx;
              s.vx = -Math.abs(s.vx) * p.bounce;
            }
          }
          break;
        }
      }
      s.vx += (kk * (tx - s.x) - cc * s.vx) * h;
      s.vy += (kk * (ty - s.y) - cc * s.vy) * h;
      if (p.behavior === 'elastic') {
        tr = clamp(s.vx / 30, -0.35, 0.35);
        const f = Math.sin(t * 1.9 - (g.x - w.cx) * 1.1);
        tq = clamp(-s.vy / 20, -0.45, 0.75) * I + f * 0.05 * I;
      }
      s.vr += (kk * (tr - s.r) - cc * s.vr) * h;
      const scaleK =
          p.behavior === 'float' || p.behavior === 'morph' || p.behavior === 'impact' ? kk : k,
        scaleC =
          p.behavior === 'float' || p.behavior === 'morph' || p.behavior === 'impact' ? cc : c;
      s.vs += (scaleK * (ts - s.sc) - scaleC * s.vs) * h;
      s.vq += (kq * (tq - s.q) - cq * s.vq) * h;
      s.vq += bounceKick;
      if (p.behavior !== 'fragment') s.vsep += (-k * s.sep - c * s.vsep) * h;
      s.x += s.vx * h;
      s.y += s.vy * h;
      s.r += s.vr * h;
      s.sc += s.vs * h;
      s.q += s.vq * h;
      s.sep += s.vsep * h;
      if (s.q < -0.6 || s.q > 1.3) {
        s.q = clamp(s.q, -0.6, 1.3);
        s.vq *= -0.3;
      }
      if (s.sc < 0) s.sc = s.vs = 0;
      if (s.sep < 0) s.sep = s.vsep = 0;
      s.a += (alpha - s.a) * Math.min(1, h * 4);
      s.flash *= Math.exp(-h * 6);
    });
    this.bound();
    if (p.behavior === 'gravity') this.collide();
    this.tick++;
    if (this.tick % 4 === 0) {
      this.trail.push({ tick: this.tick, s: copy(this.s) });
      if (this.trail.length > 9) this.trail.shift();
    }
    if (this.tick % 60 === 0 && this.snaps.size < 600 && !this.snaps.has(this.tick))
      this.snaps.set(this.tick, this.pack());
  }
  private collide() {
    const old = copy(this.s);
    for (let i = 0; i < old.length; i++)
      for (let j = i + 1; j < old.length; j++) {
        const a = required(old[i]),
          b = required(old[j]);
        if (a.free < 0.5 || b.free < 0.5) continue;
        const dx = b.x - a.x,
          dy = b.y - a.y,
          d2 = dx * dx + dy * dy,
          R = 0.33 * (a.sc + b.sc);
        if (d2 >= R * R || d2 <= 0.01) continue;
        const d = Math.sqrt(d2),
          nx = dx / d,
          ny = dy / d,
          o = (R - d) * 0.5,
          vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny,
          imp = vn < 0 ? -(1 + this.p.bounce) * vn * 0.5 : 0;
        const aa = required(this.s[i]),
          bb = required(this.s[j]);
        aa.x -= nx * o;
        aa.y -= ny * o;
        bb.x += nx * o;
        bb.y += ny * o;
        aa.vx -= nx * imp;
        aa.vy -= ny * imp;
        bb.vx += nx * imp;
        bb.vy += ny * imp;
      }
  }
  private bound() {
    this.s.forEach((s, i) => {
      const g = required(this.glyphs[i]);
      if (!Object.values(s).every(Number.isFinite)) {
        Object.assign(s, {
          x: g.x,
          y: g.y,
          vx: 0,
          vy: 0,
          r: 0,
          vr: 0,
          sc: 1,
          vs: 0,
          q: 0,
          vq: 0,
          sep: 0,
          vsep: 0,
          a: 1,
          flash: 0,
          cuta: 0,
          delay: -1,
          kick: 0,
          free: 0,
          rel: 0,
        });
      }
      const lx = Math.min(this.bounds[0] + 0.3, g.x),
        hx = Math.max(this.bounds[2] - 0.3, g.x),
        ly = Math.min(this.bounds[1] + 0.3, g.y),
        hy = Math.max(this.bounds[3] - 0.27, g.y);
      if (s.x < lx) {
        s.x = lx;
        s.vx = Math.abs(s.vx) * 0.4;
      }
      if (s.x > hx) {
        s.x = hx;
        s.vx = -Math.abs(s.vx) * 0.4;
      }
      if (s.y < ly) {
        s.y = ly;
        s.vy = Math.abs(s.vy) * 0.4;
      }
      if (s.y > hy) {
        s.y = hy;
        s.vy = -Math.abs(s.vy) * 0.4;
      }
    });
  }
  private gate(i: number, time: number) {
    return this.options.gate
      ? smooth((time - (this.word(i).b - (this.options.leadS ?? 0.6))) / 0.2)
      : 1;
  }
  private envelope(i: number, time: number): [number, number] {
    const w = this.word(i),
      act = smooth((time - w.b) / this.p.settleS) * (1 - smooth((time - w.e) / this.p.releaseS));
    return [(1 - (1 - this.p.activeGain) * act) * this.gate(i, time), act];
  }
  private pose(s: State, i: number, time: number): GlyphPose {
    const g = required(this.glyphs[i]),
      [env, act] = this.envelope(i, time),
      dx = (s.x - g.x) * env,
      dy = (s.y - g.y) * env,
      f = Math.min(1, (0.05 + 4 * (1 - act)) / (Math.hypot(dx, dy) + 1e-9)),
      sc = 1 + (s.sc - 1) * env,
      q = s.q * env;
    return {
      x: g.x + dx * f,
      y: g.y + dy * f,
      rotation: clamp(
        Math.atan2(Math.sin(s.r), Math.cos(s.r)) * env,
        -(0.08 + 8 * (1 - act)),
        0.08 + 8 * (1 - act),
      ),
      scaleX: sc * (1 - 0.45 * q),
      scaleY: sc * (1 + q),
      alpha: 1 + (s.a - 1) * env,
      splitSep: s.sep * env,
      splitAngle: s.cuta,
      flash: s.flash * this.gate(i, time),
      vx: s.vx * env,
      vy: s.vy * env,
    };
  }
  stateAt(timeS: number, trails = true): Frame {
    const u = clamp((finite(timeS) - this.origin) / DT, 0, this.maxTick),
      n = Math.floor(u),
      frac = u - n;
    if (this.at?.n !== n || this.tick !== n + 1) {
      if (n < this.tick) {
        const key = Math.max(...[...this.snaps.keys()].filter((t) => t <= n));
        const snapshot = this.snaps.get(key);
        if (snapshot) this.restore(snapshot);
        else this.reset();
      }
      while (this.tick < n) this.step();
      const start = copy(this.s);
      this.step();
      this.at = { n, a: start, b: this.s };
    }
    const a = copy(this.at.a);
    const b = this.at.b;
    const time = Math.min(timeS, this.origin + this.maxTick * DT);
    a.forEach((s, i) => {
      for (const key of Object.keys(s) as (keyof State)[])
        s[key] += (required(b[i])[key] - s[key]) * frac;
      const pose = this.pose(s, i, time);
      for (const field of fields) this.frame[field][i] = pose[field];
    });
    this.frame.trails = [];
    if (trails && (this.p.trails || this.p.behavior === 'echo') && !this.options.reduced)
      this.frame.trails = this.trail
        .filter((t) => t.tick <= n)
        .slice(-8)
        .map((t) => t.s.map((s, i) => this.pose(s, i, this.origin + t.tick * DT)));
    this.frame.trailAlpha = Float64Array.from(
      this.frame.trails,
      (_, i) => (i + 1) / this.frame.trails.length,
    );
    this.frame.ghosts = trails
      ? this.ghosts.flatMap((g) => {
          const age = time - (this.origin + g.tick * DT),
            alpha = (g.alpha - g.fade * age) * this.gate(g.glyph, time);
          return age < 0 || alpha <= 0
            ? []
            : [
                {
                  glyph: g.glyph,
                  x: g.x,
                  y: g.y,
                  rotation: g.rotation,
                  scale: g.scale + g.rate * age,
                  alpha,
                },
              ];
        })
      : [];
    return this.frame;
  }
  sample(timeS: number): GlyphPose[] {
    const f = this.stateAt(timeS);
    return this.glyphs.map(
      (_, i) =>
        Object.fromEntries(
          fields.map((field) => [field, required(f[field][i])]),
        ) as unknown as GlyphPose,
    );
  }
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Invalid kinetic state index');
  return value;
}
