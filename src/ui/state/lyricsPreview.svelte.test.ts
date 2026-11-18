import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newLine, newLyrics } from '@/features/lyrics/model';

const mocks = vi.hoisted(() => ({
  fetchTrackIsrc: vi.fn<(id: string) => Promise<string | null>>(),
  spicyFetch: vi.fn<(query: { trackId?: string }) => Promise<unknown>>(),
  findAppleMusicTrackId: vi.fn<() => Promise<string | null>>(),
}));

vi.mock('../services', () => ({
  coverProvider: { fetchTrackIsrc: mocks.fetchTrackIsrc },
  spicy: { fetch: mocks.spicyFetch },
}));
vi.mock('@/features/providers/trackMeta', () => ({
  findAppleMusicTrackId: mocks.findAppleMusicTrackId,
}));
vi.mock('./spicyKey.svelte', () => ({ spicyKey: { available: true } }));

const syllableLyrics = newLyrics([
  newLine({
    start: 0,
    end: 1000,
    syllables: [{ text: 'hey', begin: 0, end: 800, wordEnd: false }],
  }),
]);
const spec = { title: 'Song', artist: 'Artist', lrcBadgeKind: 'line' } as const;

/** A fresh module (it keeps queue state), with the `ProviderError` class that module sees. */
async function load() {
  vi.resetModules();
  const { ProviderError } = await import('@/features/providers/errors');
  const { lyricsPreview } = await import('./lyricsPreview.svelte');
  return { lyricsPreview, ProviderError };
}

beforeEach(() => {
  mocks.fetchTrackIsrc.mockReset();
  mocks.spicyFetch.mockReset();
  mocks.findAppleMusicTrackId.mockReset().mockResolvedValue('1440857781');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('lyricsPreview', () => {
  it('still asks Spicy through the Apple Music id when the cover lookup found nothing', async () => {
    mocks.spicyFetch.mockResolvedValue(syllableLyrics);
    const { lyricsPreview } = await load();

    lyricsPreview.requestForRow('row', spec, null);

    await vi.waitFor(() => {
      expect(lyricsPreview.peek('row')).toMatchObject({
        provider: 'Spicy Lyrics',
        badgeKind: 'syllable',
      });
    });
    expect(mocks.spicyFetch).toHaveBeenCalledWith(
      expect.objectContaining({ trackId: '1440857781' }),
    );
  });

  it('backs off when Spicy is busy and gives up on a row after a few tries', async () => {
    vi.useFakeTimers();
    const { lyricsPreview, ProviderError } = await load();
    mocks.spicyFetch.mockRejectedValue(new ProviderError('busy', 'Spicy Lyrics'));

    lyricsPreview.requestForRow('row', spec, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.spicyFetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000); // still inside the 30 s backoff
    expect(mocks.spicyFetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100_000);
    expect(mocks.spicyFetch).toHaveBeenCalledTimes(4); // first try + 3 retries
    expect(lyricsPreview.peek('row')).toEqual({ provider: 'LRCLIB', badgeKind: 'line' });
  });

  it('resumes queued rows after a Spicy rate limit instead of dropping them', async () => {
    vi.useFakeTimers();
    const { lyricsPreview, ProviderError } = await load();
    mocks.spicyFetch
      .mockRejectedValueOnce(new ProviderError('wait', 'Spicy Lyrics', 30))
      .mockResolvedValue(syllableLyrics);

    lyricsPreview.requestForRow('first', spec, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(lyricsPreview.peek('first')).toBeUndefined();

    lyricsPreview.requestForRow('second', spec, null); // arrives while blocked
    await vi.advanceTimersByTimeAsync(31_000);

    expect(lyricsPreview.peek('first')?.provider).toBe('Spicy Lyrics');
    expect(lyricsPreview.peek('second')?.provider).toBe('Spicy Lyrics');
  });
});
