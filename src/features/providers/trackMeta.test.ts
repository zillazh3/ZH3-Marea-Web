import { describe, expect, it, vi } from 'vitest';
import { newLine, newLyrics } from '@/features/lyrics/model';
import type { CoverProvider } from './cover';
import { enrichMissingTrackCover, fetchTrackMetadata } from './trackMeta';

describe('fetchTrackMetadata', () => {
  it('merges Spotify oEmbed title/cover with iTunes track artist and album when Apple Music ID is resolved', async () => {
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://open.spotify.com/oembed')) {
        return Promise.resolve(
          Response.json({
            title: 'Animals',
            thumbnail_url: 'https://image-cdn-ak.spotifycdn.com/image/ab67616d',
          }),
        );
      }
      if (url.startsWith('https://itunes.apple.com/lookup')) {
        return Promise.resolve(
          Response.json({
            resultCount: 1,
            results: [
              {
                wrapperType: 'track',
                trackName: 'Animals',
                artistName: 'Maroon 5',
                collectionName: 'V',
                trackTimeMillis: 231000,
                artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg',
              },
            ],
          }),
        );
      }
      return Promise.resolve(new Response('', { status: 404 }));
    });

    const meta = await fetchTrackMetadata(
      {
        identifier: { kind: 'spotify', id: '2bL2gyO6kBdLkNSkxXNh6x' },
        resolvedIds: { spotify: '2bL2gyO6kBdLkNSkxXNh6x', appleMusic: '1440857781' },
      },
      fetchMock,
    );

    expect(meta).toEqual({
      title: 'Animals',
      artist: 'Maroon 5',
      album: 'V',
      durationMs: 231000,
      coverUrl: 'https://image-cdn-ak.spotifycdn.com/image/ab67616d',
    });
  });

  it('verifies artist via LRCLIB lyrics when only Spotify oEmbed title and Spicy lyrics are available', async () => {
    const lyrics = newLyrics([
      newLine({
        start: 1000,
        end: 3000,
        syllables: [
          { text: "Baby, I'm preying on you tonight", begin: 1000, end: 3000, wordEnd: false },
        ],
      }),
      newLine({
        start: 4000,
        end: 6000,
        syllables: [
          { text: 'Hunt you down, eat you alive', begin: 4000, end: 6000, wordEnd: false },
        ],
      }),
    ]);

    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://open.spotify.com/oembed')) {
        return Promise.resolve(
          Response.json({
            title: 'Animals',
            thumbnail_url: 'https://image-cdn-ak.spotifycdn.com/image/ab67616d',
          }),
        );
      }
      if (url.startsWith('https://lrclib.net/api/search')) {
        return Promise.resolve(
          Response.json([
            {
              trackName: 'Animals',
              artistName: 'Martin Garrix',
              albumName: 'Single',
              duration: 185,
              plainLyrics: 'We are the animals',
            },
            {
              trackName: 'Animals',
              artistName: 'Maroon 5',
              albumName: 'V',
              duration: 231,
              plainLyrics:
                "Baby, I'm preying on you tonight\nHunt you down, eat you alive\nJust like animals",
            },
          ]),
        );
      }
      return Promise.resolve(new Response('', { status: 404 }));
    });

    const meta = await fetchTrackMetadata(
      { identifier: { kind: 'spotify', id: '2bL2gyO6kBdLkNSkxXNh6x' }, lyrics },
      fetchMock,
    );

    expect(meta).toEqual({
      title: 'Animals',
      artist: 'Maroon 5',
      album: 'V',
      durationMs: 231000,
      coverUrl: 'https://image-cdn-ak.spotifycdn.com/image/ab67616d',
    });
  });

  it('does not guess an unrelated artist when LRCLIB lyrics do not match', async () => {
    const lyrics = newLyrics([
      newLine({
        start: 1000,
        end: 3000,
        syllables: [
          { text: 'Completely unique verse line', begin: 1000, end: 3000, wordEnd: false },
        ],
      }),
    ]);

    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://open.spotify.com/oembed')) {
        return Promise.resolve(
          Response.json({
            title: 'Animals',
            thumbnail_url: 'https://image-cdn-ak.spotifycdn.com/image/ab67616d',
          }),
        );
      }
      if (url.startsWith('https://lrclib.net/api/search')) {
        return Promise.resolve(
          Response.json([
            {
              trackName: 'Animals',
              artistName: 'Wrong Artist',
              plainLyrics: 'Totally unrelated lyrics here',
            },
          ]),
        );
      }
      return Promise.resolve(new Response('', { status: 404 }));
    });

    const meta = await fetchTrackMetadata(
      { identifier: { kind: 'spotify', id: '2bL2gyO6kBdLkNSkxXNh6x' }, lyrics },
      fetchMock,
    );
    expect(meta).toEqual({
      title: 'Animals',
      durationMs: 0,
      coverUrl: 'https://image-cdn-ak.spotifycdn.com/image/ab67616d',
    });
  });

  it('returns null gracefully when public metadata endpoints fail', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.reject(new Error('offline')));
    await expect(
      fetchTrackMetadata(
        { identifier: { kind: 'spotify', id: '2bL2gyO6kBdLkNSkxXNh6x' } },
        fetchMock,
      ),
    ).resolves.toBeNull();
  });
});

describe('enrichMissingTrackCover', () => {
  it('skips cover provider when a real cover URL already exists', async () => {
    const enrich = vi.fn();
    const provider: CoverProvider = { name: 'Deezer', enrich };
    const meta = {
      title: 'Animals',
      artist: 'Maroon 5',
      album: 'V',
      durationMs: 231000,
      coverUrl: 'https://image-cdn-ak.spotifycdn.com/image/ab67616d',
    };
    await expect(enrichMissingTrackCover(meta, provider)).resolves.toEqual(meta);
    expect(enrich).not.toHaveBeenCalled();
  });

  it('fills missing cover art and canonical artist casing when coverUrl is null', async () => {
    const provider: CoverProvider = {
      name: 'Deezer',
      enrich: vi.fn().mockResolvedValue({
        provider: 'deezer',
        trackId: '3243176841',
        title: 'fantasmas',
        artist: 'Humbe',
        album: 'fantasmas',
        durationSec: 287,
        coverSmall: 'https://cdn-images.dzcdn.net/56.jpg',
        coverMedium: 'https://cdn-images.dzcdn.net/250.jpg',
        coverBig: 'https://cdn-images.dzcdn.net/500.jpg',
        coverXl: 'https://cdn-images.dzcdn.net/1000.jpg',
        confidence: 1,
      }),
    };
    await expect(
      enrichMissingTrackCover(
        {
          title: 'Humbe - fantasmas (Lyric Video)',
          artist: 'HUMBE',
          durationMs: 0,
          coverUrl: null,
        },
        provider,
      ),
    ).resolves.toEqual({
      title: 'fantasmas',
      artist: 'Humbe',
      album: 'fantasmas',
      durationMs: 287000,
      coverUrl: 'https://cdn-images.dzcdn.net/1000.jpg',
    });
  });
});
