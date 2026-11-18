import { describe, expect, it } from 'vitest';
import { demoLyrics } from '@/features/lyrics/demo';
import { newProject } from '@/features/projects/project';
import { toReferenceProject } from '@/features/projects/reference';
import { COVER_TONES, projectMeta, toneFor } from './meta';

describe('projectMeta', () => {
  const project = newProject({ title: 'Marea de luz', artist: 'Demo', lyrics: demoLyrics() });

  it('summarizes a project for the library listing', () => {
    const meta = projectMeta(project, 'abc', 1234);
    expect(meta).toMatchObject({
      id: 'abc',
      title: 'Marea de luz',
      artist: 'Demo',
      updatedAt: 1234,
      kind: 'syllable',
      lineCount: 11,
    });
    expect(meta.preview).toHaveLength(3);
    expect(meta.preview[1]).toBe('como un eco azul'); // the middle line is the one the thumbnail highlights
  });

  it('marks a project as line-timed as soon as one line is', () => {
    const lines = project.lyrics.lines.map((l, i) => (i === 0 ? { ...l, approx: true } : l));
    expect(projectMeta({ ...project, lyrics: { ...project.lyrics, lines } }, 'x', 0).kind).toBe(
      'line',
    );
  });

  it('always gives the same song the same palette, inside the available ones', () => {
    expect(toneFor('Marea de luz', 'Demo')).toBe(toneFor('Marea de luz', 'Demo'));
    for (const title of ['a', 'b', 'c', 'ñandú', '']) {
      expect(toneFor(title, 'x')).toBeLessThan(COVER_TONES);
    }
  });

  it('copes with lyrics shorter than the preview', () => {
    const short = {
      ...project,
      lyrics: { ...project.lyrics, lines: project.lyrics.lines.slice(0, 2) },
    };
    expect(projectMeta(short, 'x', 0).preview).toHaveLength(2);
  });

  it('uses the saved verse range and appearance for the thumbnail', () => {
    const edited = {
      ...project,
      editor: {
        first: 0,
        last: 0,
        params: { align: 0.65 },
        style: { font_frac: 0.085, text_rgb: [234, 213, 90] },
      },
    };
    const meta = projectMeta(edited, 'x', 0);
    expect(meta.preview).toEqual(['Camino solo por la ciudad']);
    expect(meta.previewLook).toMatchObject({
      align: 0.65,
      fontFrac: 0.085,
      textRgb: [234, 213, 90],
      hasArtwork: false,
    });
  });

  it('keeps the appearance of a reference without saving lyric text or cover bytes in the list', () => {
    const reference = toReferenceProject({
      ...project,
      coverPngB64: 'eA==',
      editor: { style: { bg_sat: 1.6 } },
    });
    const meta = projectMeta(reference, 'x', 0);
    expect(meta.preview).toEqual([]);
    expect(meta.previewLook).toMatchObject({ saturation: 1.6, hasArtwork: true });
    expect(JSON.stringify(meta)).not.toContain(reference.coverPngB64);
    expect(projectMeta({ ...project, reference: reference.reference }, 'x', 0).preview).toEqual([]);
  });
});
