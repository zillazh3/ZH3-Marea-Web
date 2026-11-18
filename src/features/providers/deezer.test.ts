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

function searchResponse(...tracks: DeezerCandidate[]): Response {
  return Response.json({
    data: tracks.map((track) => ({
      id: Number(track.id),
      title: track.title,
      artist: { name: track.artist },
      duration: track.durationSec,
      album: { title: track.album, cover_medium: track.coverMedium },
    })),
  });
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

  it.each([
    ['When the Sun Goes Down', 'when the sun goes dwon'],
    ['When the Sun Goes Down', 'when the sun goes dwn'],
    ['When the Sun Goes Down', 'sun goes down when the'],
    ['Bésame Mucho', 'BESAME   MUCHO!'],
    ['Don’t Stop', 'Dont Stop'],
    ['When the Sun Goes Down', 'sun goes down'],
  ])('matches %s against %s with the same artist and duration', (title, queryTitle) => {
    expect(
      bestDeezerMatch({ title: queryTitle, artist: 'Humbe', durationSec: 287 }, [
        candidate({ title }),
      ])?.trackId,
    ).toBe('3243176841');
  });

  it.each(['Sun', 'The Sun (Reprise)', 'The Sun Part 2'])(
    'keeps %s distinct from similar titles by the same artist',
    (title) => {
      const other = title.includes('Part') ? 'The Sun Part 1' : 'The Sun';
      expect(
        bestDeezerMatch({ title, artist: 'Humbe', durationSec: 287 }, [
          candidate({ title: other }),
        ]),
      ).toBeNull();
    },
  );

  it('requires a close duration for an incomplete title', () => {
    const tracks = [candidate({ title: 'When the Sun Goes Down' })];
    expect(bestDeezerMatch({ title: 'Sun Goes Down', artist: 'Humbe' }, tracks)).toBeNull();
    expect(
      bestDeezerMatch({ title: 'Sun Goes Down', artist: 'Humbe', durationSec: 295 }, tracks),
    ).toBeNull();
  });

  it('matches credits in the artist field or title, even when the artist order changes', () => {
    const correct = candidate({ id: '1', title: 'fantasmas ft. Humbe', artist: 'Mora' });
    const other = candidate({
      id: '2',
      title: 'fantasmas (featuring someone else)',
      artist: 'Mora',
    });
    expect(
      bestDeezerMatch({ title: 'fantasmas (feat. Mora)', artist: 'Humbe' }, [other, correct])
        ?.trackId,
    ).toBe('1');
    expect(
      bestDeezerMatch({ title: 'fantasmas', artist: 'Humbe & Mora' }, [other, correct])?.trackId,
    ).toBe('1');
  });

  it('keeps recording labels distinct and recognizes edition labels on the album', () => {
    const original = candidate({ id: '1', title: 'Live Forever' });
    const live = candidate({ id: '2', title: 'Live Forever - Live' });
    const cover = candidate({ id: '3', title: 'Live Forever', album: 'Cover Sessions (Cover)' });
    const remaster = candidate({
      id: '4',
      title: 'Live Forever',
      album: 'Album (2020 Remastered)',
    });
    const deluxe = candidate({ id: '5', title: 'Live Forever', album: 'Album (Deluxe Edition)' });
    const explicit = candidate({ id: '6', title: 'Live Forever (Explicit)' });
    const recordings = [live, cover, remaster, deluxe, explicit, original];
    const editions = [
      ['Live Forever', '1'],
      ['Live Forever (Live)', '2'],
      ['Live Forever (2020 Remaster)', '4'],
      ['Live Forever (Deluxe)', '5'],
      ['Live Forever (Explicit)', '6'],
    ] as const;
    for (const [title, id] of editions) {
      expect(bestDeezerMatch({ title, artist: 'Humbe' }, recordings)?.trackId).toBe(id);
    }
  });

  it('uses duration to distinguish exact results and declines a tie across distinct IDs', () => {
    const query = { title: 'fantasmas', artist: 'Humbe', durationSec: 287 };
    const exact = candidate({ id: '1' });
    expect(bestDeezerMatch(query, [candidate({ id: '2', durationSec: 289 }), exact])?.trackId).toBe(
      '1',
    );
    expect(bestDeezerMatch(query, [candidate({ id: '2' }), exact])).toBeNull();
  });

  it('prioritizes an exact match and declines equally plausible fuzzy matches', () => {
    const query = { title: 'fantasmas', artist: 'Humbe', durationSec: 287 };
    const first = candidate({ id: '1', title: 'fantasmax' });
    const second = candidate({ id: '2', title: 'fantasmás' });
    const third = candidate({ id: '3', title: 'fantasmaz' });
    expect(bestDeezerMatch(query, [first, second, third])?.trackId).toBe('2');
    expect(bestDeezerMatch(query, [first, third])).toBeNull();
  });

  it('does not substitute a fuzzy candidate when the exact match has no cover', () => {
    const noCover = candidate({
      id: '1',
      coverSmall: null,
      coverMedium: null,
      coverBig: null,
      coverXl: null,
    });
    const similar = candidate({ id: '2', title: 'fantasmaz' });
    expect(bestDeezerMatch({ title: 'fantasmas', artist: 'Humbe' }, [similar, noCover])).toBeNull();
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

  it('tries normalized title first after an insufficient response and stops on an exact result', async () => {
    const track = candidate({ title: 'Bésame Mucho' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(searchResponse(candidate({ id: '2' })))
      .mockResolvedValueOnce(searchResponse(track));
    const provider = new DeezerCoverProvider({ fetchImpl: fetchMock, minIntervalMs: 0 });

    await expect(
      provider.enrich({ title: 'Bésame Mucho', artist: 'Humbe' }),
    ).resolves.toMatchObject({ title: track.title, trackId: track.id });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/deezer/search?q=Humbe+B%C3%A9same+Mucho&limit=5',
      '/api/deezer/search?q=besame+mucho+Humbe&limit=10',
    ]);
  });

  it('merges duplicate IDs across at most three searches and resolves an earlier ambiguity', async () => {
    const track = candidate();
    const first = candidate({ id: '1', title: 'fantasmax' });
    const second = candidate({ id: '2', title: 'fantasmaz' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(searchResponse(first, second))
      .mockResolvedValueOnce(searchResponse(first))
      .mockResolvedValueOnce(searchResponse(track, track));
    const provider = new DeezerCoverProvider({ fetchImpl: fetchMock, minIntervalMs: 0 });

    await expect(provider.enrich({ title: 'fantasmas', artist: 'Humbe' })).resolves.toMatchObject({
      trackId: track.id,
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/deezer/search?q=Humbe+fantasmas&limit=5',
      '/api/deezer/search?q=fantasmas+Humbe&limit=10',
      '/api/deezer/search?q=fantasmas&limit=10',
    ]);
  });

  it('skips follow-up searches when a fuzzy match is already confident', async () => {
    const track = candidate();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(searchResponse(track));
    const provider = new DeezerCoverProvider({ fetchImpl: fetchMock, minIntervalMs: 0 });

    await expect(provider.enrich({ title: 'fantsamas', artist: 'Humbe' })).resolves.toMatchObject({
      trackId: track.id,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('skips duplicate terms and very short title-only searches', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(searchResponse());
    const provider = new DeezerCoverProvider({ fetchImpl: fetchMock, minIntervalMs: 0 });

    await expect(provider.enrich({ title: 'Mora', artist: 'Mora' })).resolves.toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/deezer/search?q=Mora+Mora&limit=5',
    ]);
  });

  it('honors a stricter configured threshold for approximate results', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(searchResponse(candidate())));
    const provider = new DeezerCoverProvider({
      fetchImpl: fetchMock,
      minIntervalMs: 0,
      minConfidence: 0.99,
    });

    await expect(provider.enrich({ title: 'fantsamas', artist: 'Humbe' })).resolves.toBeNull();
  });

  it.each([429, 503])('stops expanding after HTTP %s', async (status) => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(searchResponse())
      .mockResolvedValueOnce(new Response(null, { status }));
    const provider = new DeezerCoverProvider({ fetchImpl: fetchMock, minIntervalMs: 0 });

    await expect(provider.enrich({ title: 'fantasmas', artist: 'Humbe' })).rejects.toMatchObject({
      code: 'busy',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops after a transport error', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('offline'));
    const provider = new DeezerCoverProvider({ fetchImpl: fetchMock, minIntervalMs: 0 });

    await expect(provider.enrich({ title: 'fantasmas', artist: 'Humbe' })).rejects.toMatchObject({
      code: 'noResponse',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores a response that arrives after cancellation and skips follow-up queries', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(() => {
      controller.abort();
      return Promise.resolve(searchResponse(candidate()));
    });
    const provider = new DeezerCoverProvider({ fetchImpl: fetchMock, minIntervalMs: 0 });

    await expect(
      provider.enrich({ title: 'fantasmas', artist: 'Humbe' }, controller.signal),
    ).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
