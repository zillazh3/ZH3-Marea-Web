import { describe, expect, it, vi } from 'vitest';
import {
  bestDeezerMatch,
  DEEZER_MIN_CONFIDENCE,
  DeezerCoverProvider,
  scoreDeezerMatch,
  type DeezerCandidate,
} from './deezer';

function candidate(overrides: Partial<DeezerCandidate> = {}): DeezerCandidate {
  return {
    id: '3243176841',
    title: 'fantasmas',
    artist: 'Humbe',
    album: 'fantasmas',
    durationSec: 287,
    coverSmall: 'https://cdn-images.dzcdn.net/images/cover/abc/56x56.jpg',
    coverMedium: 'https://cdn-images.dzcdn.net/images/cover/abc/250x250.jpg',
    coverBig: 'https://cdn-images.dzcdn.net/images/cover/abc/500x500.jpg',
    coverXl: 'https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg',
    ...overrides,
  };
}

describe('scoreDeezerMatch and bestDeezerMatch', () => {
  it('scores exact normalized title, artist, and close duration with maximum confidence', () => {
    const score = scoreDeezerMatch(
      { title: 'Humbe - fantasmas (Lyric Video)', artist: 'HUMBE', durationSec: 286 },
      candidate(),
    );
    expect(score).toBe(1);
  });

  it('rejects a remix or sped-up candidate when the query is the original track', () => {
    expect(
      scoreDeezerMatch(
        { title: 'KINTSUGI', artist: 'Humbe', durationSec: 200 },
        candidate({ title: 'KINTSUGI (Remix)', durationSec: 200 }),
      ),
    ).toBe(0);

    expect(
      scoreDeezerMatch(
        { title: 'KINTSUGI', artist: 'Humbe', durationSec: 200 },
        candidate({ title: 'KINTSUGI (Sped Up)', durationSec: 160 }),
      ),
    ).toBe(0);
  });

  it('matches a Sped Up query only to the Sped Up candidate', () => {
    const original = candidate({ id: '1', title: 'KINTSUGI', durationSec: 200 });
    const spedUp = candidate({ id: '2', title: 'KINTSUGI (Sped Up)', durationSec: 165 });
    const match = bestDeezerMatch(
      { title: 'KINTSUGI (Sped Up)', artist: 'Humbe', durationSec: 165 },
      [original, spedUp],
    );
    expect(match?.trackId).toBe('2');
    expect(match?.title).toBe('KINTSUGI (Sped Up)');
  });

  it('penalizes large duration mismatches and stays below threshold on wrong tracks', () => {
    const score = scoreDeezerMatch(
      { title: 'fantasmas', artist: 'Otro Artista', durationSec: 287 },
      candidate(),
    );
    expect(score).toBeLessThan(DEEZER_MIN_CONFIDENCE);
    expect(
      bestDeezerMatch({ title: 'fantasmas', artist: 'Otro Artista', durationSec: 287 }, [
        candidate(),
      ]),
    ).toBeNull();
  });
});

describe('DeezerCoverProvider', () => {
  it('queries the Deezer proxy endpoint and returns canonical artist casing and cover sizes', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          data: [
            {
              id: 3243176841,
              title: 'fantasmas',
              duration: 287,
              artist: { name: 'Humbe' },
              album: {
                title: 'DUEÑO DEL CIELO',
                cover_small: 'https://cdn-images.dzcdn.net/images/cover/x/56x56.jpg',
                cover_medium: 'https://cdn-images.dzcdn.net/images/cover/x/250x250.jpg',
                cover_big: 'https://cdn-images.dzcdn.net/images/cover/x/500x500.jpg',
                cover_xl: 'https://cdn-images.dzcdn.net/images/cover/x/1000x1000.jpg',
              },
            },
          ],
        }),
      ),
    );

    const provider = new DeezerCoverProvider({
      fetchImpl: fetchMock,
      minIntervalMs: 0,
    });
    const match = await provider.enrich({
      title: 'HUMBE - fantasmas (Lyric Video)',
      artist: 'HUMBE',
      durationSec: 287,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstArg = fetchMock.mock.calls[0]?.[0];
    const requestedUrl =
      typeof firstArg === 'string'
        ? firstArg
        : firstArg instanceof URL
          ? firstArg.href
          : (firstArg?.url ?? '');
    expect(requestedUrl).toContain('/api/deezer/search?q=HUMBE+fantasmas&limit=5');
    expect(match).toMatchObject({
      provider: 'deezer',
      artist: 'Humbe',
      title: 'fantasmas',
      album: 'DUEÑO DEL CIELO',
      coverMedium: 'https://cdn-images.dzcdn.net/images/cover/x/250x250.jpg',
      coverXl: 'https://cdn-images.dzcdn.net/images/cover/x/1000x1000.jpg',
    });
  });

  it('skips network request if AbortSignal is already aborted', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const provider = new DeezerCoverProvider({ fetchImpl: fetchMock, minIntervalMs: 0 });
    const controller = new AbortController();
    controller.abort();

    await expect(
      provider.enrich({ title: 'fantasmas', artist: 'Humbe' }, controller.signal),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
