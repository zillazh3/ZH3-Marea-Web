import { lineText, type Lyrics } from '@/engine/lyrics';
import { asArray, asNumber, asString, isRecord } from '@/shared/json';
import { cleanArtist, cleanTitle } from '@/shared/trackNormalize';
import type { CoverProvider, CoverQuery } from './cover';
import { DEEZER_MIN_CONFIDENCE, scoreTrackMatch } from './deezer';
import { ThrottledFetcher } from './http';
import type { SpicyTrackIds } from './spicy';
import type { ParsedTrackIdentifier } from './trackId';

export interface TrackMetadata {
  readonly title?: string;
  readonly artist?: string;
  readonly album?: string;
  readonly durationMs: number;
  readonly coverUrl: string | null;
}

const SPOTIFY_OEMBED_URL = 'https://open.spotify.com/oembed';
const ITUNES_LOOKUP_URL = 'https://itunes.apple.com/lookup';
const ITUNES_SEARCH_URL = 'https://itunes.apple.com/search';
const LRCLIB_SEARCH_URL = 'https://lrclib.net/api/search';
const LRCLIB_HEADERS = { 'Lrclib-Client': 'ZH3 Marea Web/0.1' };
const APPLE_ID_RE = /^\d{4,20}$/;
/** iTunes Search allows about 20 requests a minute, and every visible search row may ask. */
const itunesSearch = new ThrottledFetcher({ minIntervalMs: 2000 });

function upscaleItunesArt(url: string): string {
  return url.replace(/\/\d+x\d+bb(\.[a-z]+)$/i, '/600x600bb$1');
}

function normalizeLyricText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\[\d+:\d+(?:\.\d+)?\]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function baseTrackTitle(title: string): string {
  return title
    .replace(/\s*[([].*?[)\]]\s*/g, ' ')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchSpotifyOembed(
  spotifyId: string,
  fetchImpl: typeof fetch,
): Promise<Partial<TrackMetadata> | null> {
  try {
    const trackUrl = `https://open.spotify.com/track/${encodeURIComponent(spotifyId)}`;
    const res = await fetchImpl(`${SPOTIFY_OEMBED_URL}?url=${encodeURIComponent(trackUrl)}`);
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    if (!isRecord(raw)) return null;
    const title = asString(raw.title).trim();
    const coverUrl = asString(raw.thumbnail_url).trim() || null;
    if (!title && !coverUrl) return null;
    return { title, coverUrl };
  } catch {
    return null;
  }
}

async function fetchItunesLookup(
  appleMusicId: string,
  fetchImpl: typeof fetch,
): Promise<Partial<TrackMetadata> | null> {
  try {
    const res = await fetchImpl(`${ITUNES_LOOKUP_URL}?id=${encodeURIComponent(appleMusicId)}`);
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    if (!isRecord(raw)) return null;
    const items = asArray(raw.results).filter(isRecord);
    const track =
      items.find((item) => item.wrapperType === 'track' || item.kind === 'song') ?? items[0];
    if (!track) return null;
    const title = asString(track.trackName).trim();
    const artist = asString(track.artistName).trim();
    const album = asString(track.collectionName).trim();
    const durationMs = Math.max(0, Math.round(asNumber(track.trackTimeMillis, 0)));
    const rawArt = asString(track.artworkUrl100 ?? track.artworkUrl60).trim();
    const coverUrl = rawArt ? upscaleItunesArt(rawArt) : null;
    if (!title && !artist && !coverUrl) return null;
    return { title, artist, album, durationMs, coverUrl };
  } catch {
    return null;
  }
}

/**
 * When oEmbed only provides the song title, searches LRCLIB by title and verifies candidate tracks against
 * the fetched Spicy lyric lines to identify the artist without guessing from title alone.
 */
async function lookupArtistByLyrics(
  title: string,
  lyrics: Lyrics,
  fetchImpl: typeof fetch,
): Promise<Partial<TrackMetadata> | null> {
  const sampleLines: string[] = [];
  for (const line of lyrics.lines) {
    const norm = normalizeLyricText(lineText(line));
    if (norm.length >= 6 && !sampleLines.includes(norm)) sampleLines.push(norm);
    if (sampleLines.length >= 6) break;
  }
  if (sampleLines.length === 0) return null;

  const queryTitle = baseTrackTitle(title) || title.trim();
  if (!queryTitle) return null;

  try {
    const url = `${LRCLIB_SEARCH_URL}?${new URLSearchParams({ track_name: queryTitle }).toString()}`;
    const res = await fetchImpl(url, { headers: LRCLIB_HEADERS });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    const items = asArray(raw).filter(isRecord);
    if (items.length === 0) return null;

    const minHits = Math.min(2, sampleLines.length);
    const normFull = normalizeLyricText(title);
    const normBase = normalizeLyricText(queryTitle);
    const votes = new Map<
      string,
      { score: number; album: string; durationMs: number; exactTitle: boolean }
    >();

    for (const item of items) {
      const artist = asString(item.artistName).trim();
      const candTitle = asString(item.trackName).trim();
      if (!artist || !candTitle) continue;
      const normCand = normalizeLyricText(candTitle);
      const titleMatches =
        normCand === normFull ||
        normCand === normBase ||
        (normBase.length >= 4 && normCand.startsWith(normBase));
      if (!titleMatches) continue;

      const text = normalizeLyricText(asString(item.plainLyrics ?? item.syncedLyrics));
      if (!text) continue;
      const hits = sampleLines.filter((line) => text.includes(line)).length;
      if (hits < minHits || hits / sampleLines.length < 0.5) continue;

      const exactTitle = normCand === normFull || normCand === normBase;
      const weight = hits * (exactTitle ? 2 : 1);
      const durationMs = Math.max(0, Math.round(asNumber(item.duration, 0) * 1000));
      const album = asString(item.albumName).trim();
      const prev = votes.get(artist);
      if (prev) {
        prev.score += weight;
        if (!prev.album && album) prev.album = album;
        if (!prev.durationMs && durationMs) prev.durationMs = durationMs;
        prev.exactTitle = prev.exactTitle || exactTitle;
      } else {
        votes.set(artist, { score: weight, album, durationMs, exactTitle });
      }
    }

    let bestArtist = '';
    let bestInfo: { score: number; album: string; durationMs: number; exactTitle: boolean } | null =
      null;
    for (const [artist, info] of votes.entries()) {
      if (
        !bestInfo ||
        info.score > bestInfo.score ||
        (info.score === bestInfo.score && info.exactTitle && !bestInfo.exactTitle)
      ) {
        bestArtist = artist;
        bestInfo = info;
      }
    }
    if (!bestArtist || !bestInfo) return null;
    return {
      artist: bestArtist,
      ...(bestInfo.album ? { album: bestInfo.album } : {}),
      durationMs: bestInfo.durationMs,
    };
  } catch {
    return null;
  }
}

/**
 * Fetches track title, artist, and cover art URL using public unauthenticated endpoints
 * (`open.spotify.com/oembed`, `itunes.apple.com/lookup`, and lyric-verified `lrclib.net/api/search`),
 * never calling the Spotify Web API.
 */
export async function fetchTrackMetadata(
  opts: {
    readonly identifier?: ParsedTrackIdentifier | null;
    readonly resolvedIds?: SpicyTrackIds;
    readonly lyrics?: Lyrics | null;
  },
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
): Promise<TrackMetadata | null> {
  const spotifyId =
    opts.resolvedIds?.spotify ??
    (opts.identifier?.kind === 'spotify' ? opts.identifier.id : undefined);
  const appleMusicId =
    opts.resolvedIds?.appleMusic ??
    (opts.identifier?.kind === 'apple_music' ? opts.identifier.id : undefined);

  const [oembed, itunes] = await Promise.all([
    spotifyId ? fetchSpotifyOembed(spotifyId, fetchImpl) : Promise.resolve(null),
    appleMusicId ? fetchItunesLookup(appleMusicId, fetchImpl) : Promise.resolve(null),
  ]);

  const rawTitle = (itunes?.title ?? '') || (oembed?.title ?? '');
  let artist = cleanArtist(itunes?.artist ?? '');
  let album = itunes?.album ?? '';
  let durationMs = itunes?.durationMs ?? 0;
  const coverUrl = oembed?.coverUrl ?? itunes?.coverUrl ?? null;

  if (!artist && rawTitle && opts.lyrics) {
    const matched = await lookupArtistByLyrics(rawTitle, opts.lyrics, fetchImpl);
    if (matched?.artist) {
      artist = cleanArtist(matched.artist);
      if (!album && matched.album) album = matched.album;
      if (!durationMs && matched.durationMs) durationMs = matched.durationMs;
    }
  }

  const title = rawTitle ? cleanTitle(rawTitle, artist) : '';
  if (!title && !artist && !coverUrl) return null;
  return {
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
    ...(album ? { album } : {}),
    durationMs,
    coverUrl,
  };
}

/**
 * Enriches resolved track metadata with a cover provider only when `coverUrl` is still missing.
 * Already-present covers (e.g. Spotify oEmbed or iTunes Lookup) are preserved untouched.
 */
export async function enrichMissingTrackCover(
  meta: TrackMetadata | null,
  coverProvider: CoverProvider,
  signal?: AbortSignal,
): Promise<TrackMetadata | null> {
  if (!meta) return null;
  if (meta.coverUrl || !meta.title || !meta.artist) return meta;
  try {
    const match = await coverProvider.enrich(
      {
        title: meta.title,
        artist: meta.artist,
        ...(meta.durationMs > 0 ? { durationSec: Math.round(meta.durationMs / 1000) } : {}),
      },
      signal,
    );
    if (!match) return meta;
    const coverUrl = match.coverXl ?? match.coverBig ?? match.coverMedium ?? match.coverSmall;
    return {
      title: match.title || meta.title,
      artist: match.artist || meta.artist,
      album: meta.album ?? match.album,
      durationMs: meta.durationMs || match.durationSec * 1000,
      coverUrl,
    };
  } catch {
    return meta;
  }
}

export async function fetchCoverBytes(
  url: string,
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
): Promise<Uint8Array | null> {
  try {
    const res = await fetchImpl(url);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Resolves a matching Apple Music track ID via iTunes Search for Spicy Lyrics fallback when Deezer ISRC is unavailable.
 */
export async function findAppleMusicTrackId(
  query: CoverQuery,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<string | null> {
  const cleanedTitle = cleanTitle(query.title, query.artist);
  const primaryArtist = cleanArtist(query.artist.split(/[,&/]|\b(?:feat\.?|ft\.?)\b/i)[0] ?? '');
  const term = [primaryArtist, cleanedTitle].filter(Boolean).join(' ').trim();
  if (!term || !cleanedTitle || !primaryArtist) return null;

  try {
    const params = new URLSearchParams({ term, entity: 'song', limit: '5' });
    const url = `${ITUNES_SEARCH_URL}?${params.toString()}`;
    const res = fetchImpl
      ? await fetchImpl(url, signal ? { signal } : undefined)
      : await itunesSearch.get(url, { service: 'iTunes' });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    if (!isRecord(raw)) return null;

    let bestId: string | null = null;
    let bestScore = 0;
    for (const item of asArray(raw.results)) {
      if (!isRecord(item)) continue;
      if (item.wrapperType !== 'track' && item.kind !== 'song') continue;
      const trackId = String(Math.trunc(asNumber(item.trackId, 0)));
      if (!APPLE_ID_RE.test(trackId)) continue;
      const candTitle = asString(item.trackName).trim();
      const candArtist = asString(item.artistName).trim();
      const durationSec = Math.max(0, Math.round(asNumber(item.trackTimeMillis, 0) / 1000));
      const score = scoreTrackMatch(query, {
        title: candTitle,
        artist: candArtist,
        durationSec,
      });
      if (score >= DEEZER_MIN_CONFIDENCE && score > bestScore) {
        bestScore = score;
        bestId = trackId;
      }
    }
    return bestId;
  } catch {
    return null;
  }
}
