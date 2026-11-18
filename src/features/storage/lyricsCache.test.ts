import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('./db', () => ({ appDb: () => Promise.resolve(db) }));
import { idbLyricsCache } from './lyricsCache';

describe('persistent provider response cache', () => {
  beforeEach(() => vi.clearAllMocks());

  it('never reads or writes Spicy responses', async () => {
    await idbLyricsCache.put('spicy|track', { t: 1, data: 'SECRET LYRIC' });
    await expect(idbLyricsCache.get('spicy|track')).resolves.toBeUndefined();
    expect(db.get).not.toHaveBeenCalled();
    expect(db.put).not.toHaveBeenCalled();
  });

  it('keeps the existing cache for other providers', async () => {
    const entry = { t: 1, data: 'local response' };
    db.get.mockResolvedValue(entry);
    await idbLyricsCache.put('lrclib|track', entry);
    await expect(idbLyricsCache.get('lrclib|track')).resolves.toBe(entry);
    expect(db.put).toHaveBeenCalledWith('lyricsCache', entry, 'lrclib|track');
  });
});
