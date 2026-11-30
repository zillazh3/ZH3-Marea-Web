import type { Canvas } from 'canvaskit-wasm';
import { LineSim, type Glyph } from '@/engine/kinetic';
import type { Item, Word } from '@/engine/items';
import type { LetterState } from '@/engine/wordfx/anim';
import type { KineticPlanData } from './visualization';
import { lerpRgb } from '@/shared/color';
import { rgba4f } from './overlays';
import { LINE_H, PAD_V, type Fonts, type ItemLayout } from './text';
import type { LetterBox, WordfxRenderCaches } from './wordfx/caches';

export const KIN_PAD_EM = 3;
export interface KineticPose {
  dx: number;
  dy: number;
  rot: number;
  sx: number;
  sy: number;
  alpha: number;
  flash: number;
  sep: number;
  cut: number;
  vx: number;
  vy: number;
}
export interface KineticView {
  poses: KineticPose[];
  trails: KineticPose[][];
  blur: boolean;
  trailAlpha: number[];
  ghosts: { glyph: number; pose: KineticPose }[];
  echo: boolean;
}

/** Static, line-local anchors; scrolling and carrier motion never feed back into the simulation. */
export class KineticLines {
  private readonly groups = new Map<
    string,
    { sim: LineSim; words: Map<Word, [number, number]>; glyphs: Glyph[] }
  >();
  constructor(
    private readonly fonts: Fonts,
    private readonly caches: WordfxRenderCaches,
  ) {}

  clear(): void {
    this.groups.clear();
  }

  views(
    item: Item,
    lay: ItemLayout,
    lineIndex: number,
    plan: KineticPlanData,
    time: number,
    reduced: boolean,
  ): Map<Word, KineticView> {
    const out = new Map<Word, KineticView>();
    const members = new Map<
      string,
      { assignment: KineticPlanData[string]; words: { word: Word; row: number; x: number }[] }
    >();
    lay.main.forEach((row, ri) => {
      const x0 = item.duet ? lay.width - lay.padR - (lay.mainW[ri] ?? 0) : lay.padL;
      for (const box of row) {
        const assignment = plan[`${String(lineIndex)}:${String(box.word.wordIndex)}`];
        if (!assignment || box.word.bg) continue;
        const key = JSON.stringify([assignment.presetId, assignment.params, assignment.seed]);
        let group = members.get(key);
        if (!group) {
          group = { assignment, words: [] };
          members.set(key, group);
        }
        group.words.push({ word: box.word, row: ri, x: x0 + box.x });
      }
    });
    for (const [assignmentKey, member] of members) {
      const key = `${String(lineIndex)}|${String(lay.size)}|${String(lay.width)}|${String(reduced)}|${assignmentKey}`;
      let group = this.groups.get(key);
      if (!group) {
        const glyphs: Glyph[] = [];
        const words = new Map<Word, [number, number]>();
        const spans: [number, number, number][] = [];
        for (const { word, row, x } of member.words) {
          const start = glyphs.length;
          this.caches.lettersFor(this.fonts, word.text, lay.size).forEach((letter, i) => {
            glyphs.push({
              ch: letter.ch,
              x: (x + letter.x + letter.w / 2) / lay.size,
              y: PAD_V + (row + 0.5) * LINE_H,
              w: letter.w / lay.size,
              word: word.wordIndex,
              i,
            });
          });
          spans.push([word.wordIndex, word.b, word.e]);
          words.set(word, [start, glyphs.length]);
        }
        const pad = KIN_PAD_EM - 0.2;
        group = {
          glyphs,
          words,
          sim: new LineSim(
            glyphs,
            spans,
            member.assignment.params,
            BigInt(member.assignment.seed),
            [-pad, -pad, lay.width / lay.size + pad, lay.hInactive / lay.size + pad],
            { lineStartS: item.start, lineEndS: item.end, reduced },
          ),
        };
        this.groups.set(key, group);
        if (this.groups.size > 32) {
          const oldest = this.groups.keys().next();
          if (!oldest.done) this.groups.delete(oldest.value);
        }
      } else {
        this.groups.delete(key);
        this.groups.set(key, group);
      }
      const extras = item.act > 0.02 && !reduced;
      const frame = group.sim.stateAt(time, extras);
      const poses = group.glyphs.map((g, i): KineticPose => ({
        dx: (frame.x[i] ?? g.x) - g.x,
        dy: (frame.y[i] ?? g.y) - g.y,
        rot: frame.rotation[i] ?? 0,
        sx: frame.scaleX[i] ?? 1,
        sy: frame.scaleY[i] ?? 1,
        alpha: frame.alpha[i] ?? 1,
        flash: frame.flash[i] ?? 0,
        sep: frame.splitSep[i] ?? 0,
        cut: frame.splitAngle[i] ?? 0,
        vx: frame.vx[i] ?? 0,
        vy: frame.vy[i] ?? 0,
      }));
      const trails = extras
        ? frame.trails.map((trail) =>
            trail.map((p, i): KineticPose => ({
              dx: p.x - (group.glyphs[i]?.x ?? 0),
              dy: p.y - (group.glyphs[i]?.y ?? 0),
              rot: p.rotation,
              sx: p.scaleX,
              sy: p.scaleY,
              alpha: p.alpha,
              flash: 0,
              sep: 0,
              cut: 0,
              vx: 0,
              vy: 0,
            })),
          )
        : [];
      for (const [word, [a, b]] of group.words)
        out.set(word, {
          poses: poses.slice(a, b),
          trails: trails
            .filter((_, i) => (trails.length - 1 - i) % 2 === 0)
            .map((trail) => trail.slice(a, b)),
          trailAlpha: Array.from(frame.trailAlpha).filter(
            (_, i) => (trails.length - 1 - i) % 2 === 0,
          ),
          ghosts: extras
            ? frame.ghosts
                .filter((g) => g.glyph >= a && g.glyph < b)
                .map((g) => ({
                  glyph: g.glyph - a,
                  pose: {
                    dx: g.x - (group.glyphs[g.glyph]?.x ?? 0),
                    dy: g.y - (group.glyphs[g.glyph]?.y ?? 0),
                    rot: g.rotation,
                    sx: g.scale,
                    sy: g.scale,
                    alpha: g.alpha,
                    flash: 0,
                    sep: 0,
                    cut: 0,
                    vx: 0,
                    vy: 0,
                  },
                }))
            : [],
          blur: extras && member.assignment.params.blur,
          echo: member.assignment.params.behavior === 'echo',
        });
    }
    return out;
  }
}

export function drawKineticExtras(
  canvas: Canvas,
  caches: WordfxRenderCaches,
  fonts: Fonts,
  letters: readonly LetterBox[],
  xs: readonly number[],
  base: number,
  cy: number,
  size: number,
  states: readonly LetterState[],
  kin: KineticView,
  wipeAlpha: number,
): void {
  const copy = (i: number, pose: KineticPose, alpha: number, outline = false): void => {
    const st = states[i],
      letter = letters[i];
    if (!st || !letter || alpha < 0.004) return;
    enterKineticLetter(
      canvas,
      kineticState(st, { ...pose, alpha: 1 }),
      (xs[i] ?? 0) + letter.w / 2,
      cy,
      size,
    );
    const paint = outline ? caches.pStroke : caches.pBody;
    paint.setBlendMode(caches.ck.BlendMode.SrcOver);
    paint.setColor(rgba4f(st.color, alpha));
    if (outline) paint.setStrokeWidth((1.4 * size) / 120 / Math.max(0.2, st.scale * pose.sx));
    canvas.drawTextBlob(fonts.text(letter.ch, size, true).blob, xs[i] ?? 0, base, paint);
    canvas.restore();
  };
  for (const ghost of kin.ghosts)
    copy(
      ghost.glyph,
      ghost.pose,
      ghost.pose.alpha *
        wipeAlpha *
        (states[ghost.glyph]?.alpha ?? 0) *
        (kin.poses[ghost.glyph]?.alpha ?? 0),
      true,
    );
  kin.trails.forEach((trail, j) => {
    trail.forEach((pose, i) => {
      const now = kin.poses[i];
      if (
        now &&
        Math.abs(pose.dx - now.dx) +
          Math.abs(pose.dy - now.dy) +
          0.5 * Math.abs(pose.rot - now.rot) +
          Math.abs(pose.sx - now.sx) +
          Math.abs(pose.sy - now.sy) >
          0.012
      )
        copy(
          i,
          pose,
          (kin.echo ? 0.4 : 0.24) *
            (kin.trailAlpha[j] ?? 0) *
            wipeAlpha *
            (states[i]?.alpha ?? 0) *
            now.alpha,
        );
    });
  });
  if (kin.blur)
    kin.poses.forEach((pose, i) => {
      if (pose.vx * pose.vx + pose.vy * pose.vy > 9)
        for (const j of [1, 2, 3])
          copy(
            i,
            { ...pose, dx: pose.dx - pose.vx * j * 0.012, dy: pose.dy - pose.vy * j * 0.012 },
            (0.16 / j) * wipeAlpha * (states[i]?.alpha ?? 0) * pose.alpha,
          );
    });
}

export function kineticState(st: LetterState, pose: KineticPose): LetterState {
  const scale = pose.sx > 0 && pose.sy > 0 ? Math.sqrt(pose.sx * pose.sy) : 0;
  const stretch = pose.sx > 1e-6 && pose.sy > 0 ? Math.sqrt(pose.sy / pose.sx) : 1;
  return {
    ...st,
    dx: st.dx + pose.dx,
    dy: st.dy + pose.dy,
    rotDeg: st.rotDeg + (pose.rot * 180) / Math.PI,
    scale: st.scale * scale,
    stretch: (1 + st.stretch) * stretch - 1,
    alpha: scale < 0.01 ? 0 : Math.min(1, st.alpha * pose.alpha),
    color: pose.flash > 0.03 ? lerpRgb(st.color, [255, 255, 255], pose.flash * 0.7) : st.color,
  };
}

export function enterKineticLetter(
  canvas: Canvas,
  st: LetterState,
  cx: number,
  cy: number,
  size: number,
): void {
  canvas.save();
  canvas.translate(cx + st.dx * size, cy + st.dy * size);
  if (st.rotDeg) canvas.rotate(st.rotDeg, 0, 0);
  canvas.scale(st.scale / (1 + st.stretch), st.scale * (1 + st.stretch));
  canvas.translate(-cx, -cy);
}

export function drawKineticSplit(
  canvas: Canvas,
  caches: WordfxRenderCaches,
  fonts: Fonts,
  letter: LetterBox,
  x: number,
  base: number,
  size: number,
  color: LetterState['color'],
  alpha: number,
  pose: KineticPose,
): void {
  const cx = x + letter.w / 2,
    cy = base - 0.35 * size;
  caches.pBody.setColor(rgba4f(color, alpha));
  for (const side of [-1, 1]) {
    canvas.save();
    canvas.rotate((pose.cut * 180) / Math.PI, cx, cy);
    canvas.translate(0, side * pose.sep * size * 0.5);
    canvas.rotate((side * pose.sep * 0.48 * 180) / Math.PI, cx, cy);
    canvas.clipRect(
      caches.ck.LTRBRect(
        cx - 1.4 * size,
        side > 0 ? cy : cy - 1.4 * size,
        cx + 1.4 * size,
        side > 0 ? cy + 1.4 * size : cy,
      ),
      caches.ck.ClipOp.Intersect,
      true,
    );
    canvas.rotate((-pose.cut * 180) / Math.PI, cx, cy);
    canvas.drawTextBlob(fonts.text(letter.ch, size, true).blob, x, base, caches.pBody);
    canvas.restore();
  }
}
