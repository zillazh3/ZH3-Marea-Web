import { describe, expect, it } from 'vitest';
import { demoLyrics } from '@/features/lyrics/demo';
import { newLyrics } from '@/features/lyrics/model';
import { at } from '@/shared/indexed';
import { projectMeta } from '@/features/storage/meta';
import { parseProjectText, parseStoredProjectText, projectToJson, serializeProject } from './file';
import { newProject } from './project';
import { hydrateReference, isReferenceProject, toReferenceProject } from './reference';

function spicyProject(source = 'apple_music') {
  return newProject({
    title: 'Song',
    artist: 'Artist',
    lyrics: { ...demoLyrics(), source, delivery: { provider: 'spicy', trackId: 'track-123' } },
    editor: {
      first: 2,
      last: 4,
      style: { font_frac: 0.07, opaque: 'SECRET LYRIC' },
      opaque: 'SECRET LYRIC',
    },
    extra: { payload: 'SECRET LYRIC' },
  });
}

describe('Spicy project references', () => {
  it.each(['apple_music', 'spicy_lyrics', 'spotify', 'other-upstream'])(
    'never exports lyrics delivered by Spicy (%s)',
    (source) => {
      const project = spicyProject(source);
      const raw = projectToJson(project);
      const text = serializeProject(project);
      expect(raw.schema).toBe('marea.web-reference');
      expect(raw).not.toHaveProperty('lyrics');
      expect(text).not.toContain(at(at(project.lyrics.lines, 0).syllables, 0).text);
      expect(text).not.toContain('SECRET LYRIC');
      expect(projectMeta(project, 'id', 0).preview).toEqual([]);
      expect(isReferenceProject(parseStoredProjectText(text))).toBe(true);
      expect(() => parseProjectText(text)).toThrow(/unsupportedSchema/);
    },
  );

  it.each(['apple_music', 'spicy_lyrics', 'spotify'])(
    'migrates recognizable legacy source %s without an ID',
    (source) => {
      const project = spicyProject(source);
      delete project.lyrics.delivery;
      const reference = toReferenceProject(project);
      expect(reference.reference.trackId).toBe('');
      expect(reference.editor.first).toBe(2);
      expect(serializeProject(reference)).not.toContain('syllables');
    },
  );

  it('keeps local and LRCLIB desktop files compatible', () => {
    for (const source of ['', 'lrclib']) {
      const project = newProject({
        title: 'Local',
        artist: '',
        lyrics: { ...demoLyrics(), source },
      });
      expect(projectToJson(project).schema).toBe('marea.project');
      expect(parseProjectText(serializeProject(project)).lyrics.lines.length).toBe(11);
    }
  });

  it('retains recognizable delivery provenance through the strict desktop reader', () => {
    const raw = projectToJson(
      newProject({ title: 'Song', artist: 'Artist', lyrics: demoLyrics() }),
    );
    raw.delivery = { provider: 'spicy', trackId: 'track' };
    const project = parseProjectText(JSON.stringify(raw));
    expect(projectToJson(project)).toMatchObject({
      schema: 'marea.web-reference',
      reference: { provider: 'spicy', trackId: 'track' },
    });
    expect(projectToJson(project)).not.toHaveProperty('lyrics');
  });

  it('keeps the original reference when hydration falls back to LRCLIB', () => {
    const reference = toReferenceProject(spicyProject());
    const fallback = newLyrics(demoLyrics().lines, { source: 'lrclib', credit: 'LRCLIB' });
    const { project, selectionReset } = hydrateReference(reference, fallback);
    expect(selectionReset).toBe(false);
    expect(project.lyrics).toBe(fallback);
    expect(project.reference?.trackId).toBe('track-123');
    expect(projectToJson(project).schema).toBe('marea.web-reference');
    expect(projectMeta(project, 'id', 0).preview).toEqual([]);
  });

  it('resets a saved verse selection when refetched timings change', () => {
    const reference = toReferenceProject(spicyProject());
    const lyrics = demoLyrics();
    const changed = { ...lyrics, lines: lyrics.lines.slice(4) };
    const result = hydrateReference(reference, changed);
    expect(result.selectionReset).toBe(true);
    expect(result.project.editor).toMatchObject({ first: 0, last: 5 });
    expect(result.project.editor.style).toEqual({ font_frac: 0.07 });
  });

  it('detects changed syllable timing even when the line count and boundaries match', () => {
    const project = spicyProject();
    const reference = toReferenceProject(project);
    const lines = project.lyrics.lines.map((line, index) =>
      index === 0
        ? {
            ...line,
            syllables: line.syllables.map((syllable, i) =>
              i === 0 ? { ...syllable, end: syllable.end + 1 } : syllable,
            ),
          }
        : line,
    );
    expect(hydrateReference(reference, { ...project.lyrics, lines }).selectionReset).toBe(true);
  });

  it('drops unrecognized nested payloads on imported reference files', () => {
    const raw = projectToJson(spicyProject());
    raw.lyrics = { lines: ['SECRET LYRIC'] };
    raw.opaque = 'SECRET LYRIC';
    raw.editor = { first: 2, style: { font_frac: 0.06, payload: 'SECRET LYRIC' } };
    const stored = parseStoredProjectText(JSON.stringify(raw));
    expect(serializeProject(stored)).not.toContain('SECRET LYRIC');
  });

  it('keeps every watermark setting through a reference round trip', () => {
    const project = spicyProject();
    project.editor = {
      style: { wm_text: 'mine', wm_side: 'right', wm_glyph: true, wm_alpha: 0.7 },
    };
    const { project: restored } = hydrateReference(toReferenceProject(project), project.lyrics);
    expect(restored.editor.style).toEqual({
      wm_text: 'mine',
      wm_side: 'right',
      wm_glyph: true,
      wm_alpha: 0.7,
    });
  });
});
