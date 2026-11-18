import { describe, expect, it, vi } from 'vitest';
import { demoLyrics } from '@/features/lyrics/demo';
import { projectToJson } from '@/features/projects/file';
import { newProject } from '@/features/projects/project';
import { scrubSpicyStorage, type AppDb } from './db';

function fakeDb(
  files: Map<string, unknown>,
  metas: Map<string, unknown>,
  cache: Map<string, unknown>,
) {
  const maps = { projectFiles: files, projects: metas, lyricsCache: cache };
  const tx = {
    done: Promise.resolve(),
    objectStore(name: keyof typeof maps) {
      const map = maps[name];
      const keys = [...map.keys()];
      function cursor(index: number): unknown {
        const key = keys[index];
        return key === undefined
          ? null
          : {
              key,
              value: map.get(key),
              update: (value: unknown) => {
                map.set(key, value);
                return Promise.resolve(key);
              },
              delete: () => {
                map.delete(key);
                return Promise.resolve();
              },
              continue: () => Promise.resolve(cursor(index + 1)),
            };
      }
      return {
        openCursor: () => Promise.resolve(cursor(0)),
        get: (key: string) => Promise.resolve(map.get(key)),
        put: (value: { id: string }) => {
          map.set(value.id, value);
          return Promise.resolve(value.id);
        },
      };
    },
  };
  return { transaction: vi.fn(() => tx) } as unknown as AppDb;
}

describe('legacy Spicy storage migration', () => {
  it('removes legacy lyric bodies and preview text, preserving editor settings and missing-ID records', async () => {
    const local = projectToJson(newProject({ title: 'Local', artist: '', lyrics: demoLyrics() }));
    const files = new Map<string, unknown>([['local', local]]);
    const metas = new Map<string, unknown>();
    for (const source of ['apple_music', 'spicy_lyrics', 'spotify']) {
      files.set(source, {
        ...local,
        lyrics: { ...(local.lyrics as object), source },
        editor: { first: 2, style: { font_frac: 0.08 } },
        payload: 'SECRET LYRIC',
      });
      metas.set(source, {
        id: source,
        title: 'Song',
        artist: '',
        updatedAt: 1,
        preview: ['SECRET LYRIC'],
      });
    }
    const cache = new Map<string, unknown>([
      ['spicy|one', 'SECRET LYRIC'],
      ['spicy|two', null],
      ['lrclib|one', 'local response'],
    ]);
    await scrubSpicyStorage(fakeDb(files, metas, cache));
    for (const source of ['apple_music', 'spicy_lyrics', 'spotify']) {
      expect(files.get(source)).toMatchObject({
        schema: 'marea.web-reference',
        reference: { provider: 'spicy', trackId: '' },
        editor: { first: 2, style: { font_frac: 0.08 } },
      });
      expect(JSON.stringify(files.get(source))).not.toContain('SECRET LYRIC');
      expect(files.get(source)).not.toHaveProperty('lyrics');
      expect(metas.get(source)).toMatchObject({ preview: [], updatedAt: 1 });
    }
    expect(files.get('local')).toBe(local);
    expect([...cache.keys()]).toEqual(['lrclib|one']);
    await scrubSpicyStorage(fakeDb(files, metas, cache));
    expect(files.get('spotify')).not.toHaveProperty('lyrics');
  });

  it('recognizes delivery independent of upstream source and scrubs damaged legacy lyrics', async () => {
    const files = new Map<string, unknown>([
      [
        'id',
        {
          schema: 'marea.project',
          version: 1,
          title: 'Song',
          lyrics: {
            delivery: { provider: 'spicy', trackId: 'track' },
            source: 'new-upstream',
            lines: ['SECRET LYRIC'],
          },
        },
      ],
    ]);
    await scrubSpicyStorage(fakeDb(files, new Map(), new Map()));
    expect(files.get('id')).toMatchObject({ reference: { trackId: 'track' } });
    expect(JSON.stringify(files.get('id'))).not.toContain('SECRET LYRIC');
  });

  it('leaves a reference record this build cannot read instead of failing the whole scrub', async () => {
    const unreadable = { schema: 'marea.web-reference', version: 999, title: 'Future' };
    const files = new Map<string, unknown>([
      ['future', unreadable],
      [
        'legacy',
        {
          schema: 'marea.project',
          version: 1,
          title: 'Song',
          lyrics: { source: 'spotify', lines: ['SECRET LYRIC'] },
        },
      ],
    ]);
    await scrubSpicyStorage(fakeDb(files, new Map(), new Map()));
    expect(files.get('future')).toBe(unreadable);
    expect(JSON.stringify(files.get('legacy'))).not.toContain('SECRET LYRIC');
  });

  it('scrubs raw text even when unrelated legacy metadata is malformed', async () => {
    const files = new Map<string, unknown>([
      [
        'id',
        {
          schema: 'marea.project',
          version: 1,
          title: 'Song',
          track: { id: 'track', artists: 'invalid', duration_ms: 'invalid' },
          audio: { offset_ms: 'invalid', path: {} },
          lyrics: { source: 'spotify', lines: ['SECRET LYRIC'] },
        },
      ],
    ]);
    await scrubSpicyStorage(fakeDb(files, new Map(), new Map()));
    expect(files.get('id')).toMatchObject({
      reference: { trackId: 'track' },
      audio: { offset_ms: 0, path: '' },
    });
    expect(JSON.stringify(files.get('id'))).not.toContain('SECRET LYRIC');
  });
});
