import { asArray, asNumber, asString, isRecord } from '@/shared/json';
import { cleanArtist, cleanTitle } from '@/shared/trackNormalize';
import type { CoverMatch, CoverProvider, CoverQuery } from './cover';
import { ProviderError } from './errors';
import { isValidSpicyTrackId } from './trackId';

const SERVICE = 'Deezer';
const DEFAULT_BASE_URL = '/api/deezer';
const TRACK_ID_RE = /^\d{1,20}$/;
const SEARCH_LIMIT = 5;
const REQUEST_TIMEOUT_MS = 8000;
/** Deezer allows ~50 requests per 5 seconds; 110 ms spacing stays safely below that ceiling. */
const MIN_INTERVAL_MS = 110;
export const DEEZER_MIN_CONFIDENCE = 0.72;

const VERSION_KEYWORDS = new Set([
  'remix',
  'live',
  'vivo',
  'acoustic',
  'acustico',
  'acustica',
  'unplugged',
  'sped',
  'slowed',
  'reverb',
  'instrumental',
  'karaoke',
  'remaster',
  'remastered',
  'demo',
  'acapella',
  'extended',
  'vip',
]);

const FEATURE_TAIL_RE = /\s*[([](?:feat\.?|ft\.?|featuring)\s+[^)\]]+[)\]]/gi;

export interface DeezerCandidate {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly durationSec: number;
  readonly coverSmall: string | null;
  readonly coverMedium: string | null;
  readonly coverBig: string | null;
  readonly coverXl: string | null;
}

function safeCoverUrl(raw: unknown): string | null {
  const value = asString(raw).trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:') return parsed.href;
  } catch {
    return null;
  }
  return null;
}

export function parseDeezerCandidate(raw: unknown): DeezerCandidate | null {
  if (!isRecord(raw)) return null;
  const id = Math.trunc(asNumber(raw.id, 0));
  const title = asString(raw.title).trim();
  const artist = isRecord(raw.artist) ? asString(raw.artist.name).trim() : '';
  if (id <= 0 || !title || !artist) return null;

  const albumObj = isRecord(raw.album) ? raw.album : null;
  const album = albumObj ? asString(albumObj.title).trim() : '';
  const durationSec = Math.max(0, Math.round(asNumber(raw.duration, 0)));

  return {
    id: String(id),
    title,
    artist,
    album,
    durationSec,
    coverSmall: safeCoverUrl(albumObj?.cover_small),
    coverMedium: safeCoverUrl(albumObj?.cover_medium),
    coverBig: safeCoverUrl(albumObj?.cover_big),
    coverXl: safeCoverUrl(albumObj?.cover_xl),
  };
}

function normWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function extractVersionMarkers(title: string): string[] {
  const markers = new Set<string>();
  for (const word of normWords(title)) {
    if (VERSION_KEYWORDS.has(word)) {
      markers.add(word === 'remaster' ? 'remastered' : word);
    }
  }
  return [...markers].sort();
}

function stripFeatureTail(title: string): string {
  return title.replace(FEATURE_TAIL_RE, '').replace(/\s+/g, ' ').trim();
}

function tokenSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let shared = 0;
  for (const token of setA) {
    if (setB.has(token)) shared += 1;
  }
  return (2 * shared) / (setA.size + setB.size);
}

function primaryArtistTokens(artist: string): string[] {
  const primary = artist.split(/[,&/]|\b(?:feat\.?|ft\.?|x)\b/i)[0] ?? artist;
  return normWords(primary);
}

export interface TrackScoreCandidate {
  readonly title: string;
  readonly artist: string;
  readonly durationSec: number;
}

/**
 * Scores a candidate track against a normalized query (0..1).
 * Rejects mismatched version markers (e.g. Remix/Sped Up/Live vs. original) with 0.
 */
export function scoreTrackMatch(query: CoverQuery, candidate: TrackScoreCandidate): number {
  const qTitleClean = cleanTitle(query.title, query.artist);
  const cTitleClean = cleanTitle(candidate.title, candidate.artist);
  const qArtistClean = cleanArtist(query.artist);
  const cArtistClean = cleanArtist(candidate.artist);

  if (!qTitleClean || !cTitleClean || !qArtistClean || !cArtistClean) return 0;

  // Never match a Remix / Live / Sped Up / Acoustic variant against an original (or vice versa).
  const qMarkers = extractVersionMarkers(qTitleClean);
  const cMarkers = extractVersionMarkers(cTitleClean);
  if (
    qMarkers.length !== cMarkers.length ||
    !qMarkers.every((marker, idx) => marker === cMarkers[idx])
  ) {
    return 0;
  }

  const qTitleWords = normWords(qTitleClean);
  const cTitleWords = normWords(cTitleClean);
  const qCoreWords = normWords(stripFeatureTail(qTitleClean));
  const cCoreWords = normWords(stripFeatureTail(cTitleClean));

  let titleScore: number;
  if (qTitleWords.join(' ') === cTitleWords.join(' ')) {
    titleScore = 1;
  } else if (qCoreWords.length > 0 && qCoreWords.join(' ') === cCoreWords.join(' ')) {
    titleScore = 0.94;
  } else {
    titleScore = tokenSimilarity(qCoreWords, cCoreWords);
  }

  const qArtistWords = normWords(qArtistClean);
  const cArtistWords = normWords(cArtistClean);
  const qPrimaryWords = primaryArtistTokens(qArtistClean);
  const cPrimaryWords = primaryArtistTokens(cArtistClean);

  let artistScore: number;
  if (qArtistWords.join(' ') === cArtistWords.join(' ')) {
    artistScore = 1;
  } else if (qPrimaryWords.length > 0 && qPrimaryWords.join(' ') === cPrimaryWords.join(' ')) {
    artistScore = 0.9;
  } else {
    artistScore = Math.max(
      tokenSimilarity(qArtistWords, cArtistWords),
      tokenSimilarity(qPrimaryWords, cPrimaryWords) * 0.9,
    );
  }

  if (titleScore < 0.5 || artistScore < 0.4) return 0;

  const hasDuration =
    query.durationSec !== undefined && query.durationSec > 0 && candidate.durationSec > 0;
  if (!hasDuration) {
    return Math.max(0, Math.min(1, titleScore * 0.58 + artistScore * 0.42));
  }

  const diff = Math.abs((query.durationSec ?? 0) - candidate.durationSec);
  let score = titleScore * 0.5 + artistScore * 0.35;
  if (diff <= 3) score += 0.15;
  else if (diff <= 7) score += 0.1;
  else if (diff <= 15) score += 0.04;
  else score -= 0.35;

  return Math.max(0, Math.min(1, score));
}

export function scoreDeezerMatch(query: CoverQuery, candidate: DeezerCandidate): number {
  return scoreTrackMatch(query, candidate);
}

export function bestDeezerMatch(
  query: CoverQuery,
  candidates: readonly DeezerCandidate[],
): CoverMatch | null {
  let best: CoverMatch | null = null;
  for (const candidate of candidates) {
    if (
      !candidate.coverMedium &&
      !candidate.coverBig &&
      !candidate.coverXl &&
      !candidate.coverSmall
    ) {
      continue;
    }
    const confidence = scoreDeezerMatch(query, candidate);
    if (confidence < DEEZER_MIN_CONFIDENCE) continue;
    if (!best || confidence > best.confidence) {
      best = {
        provider: 'deezer',
        trackId: candidate.id,
        title: cleanTitle(candidate.title, candidate.artist),
        artist: cleanArtist(candidate.artist),
        album: candidate.album,
        durationSec: candidate.durationSec,
        coverSmall: candidate.coverSmall,
        coverMedium: candidate.coverMedium,
        coverBig: candidate.coverBig,
        coverXl: candidate.coverXl,
        confidence,
      };
    }
  }
  return best;
}

export interface DeezerOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly minIntervalMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export class DeezerCoverProvider implements CoverProvider {
  readonly name = 'Deezer';
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private gate: Promise<void> = Promise.resolve();
  private readonly trackIsrcs = new Map<string, string | null>();

  constructor(options: DeezerOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;
    this.now = options.now ?? (() => performance.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async enrich(query: CoverQuery, signal?: AbortSignal): Promise<CoverMatch | null> {
    if (signal?.aborted) return null;
    const cleanedTitle = stripFeatureTail(cleanTitle(query.title, query.artist));
    const cleanedArtist = cleanArtist(query.artist.split(/[,&/]|\b(?:feat\.?|ft\.?)\b/i)[0] ?? '');
    const searchQ = [cleanedArtist, cleanedTitle].filter(Boolean).join(' ').trim();
    if (!searchQ) return null;

    const url = `${this.baseUrl}/search?${new URLSearchParams({
      q: searchQ,
      limit: String(SEARCH_LIMIT),
    }).toString()}`;

    const response = await this.throttledGet(url, signal);
    if (!response) return null;
    if (response.status === 429 || response.status >= 500) {
      throw new ProviderError('busy', SERVICE);
    }
    if (!response.ok) return null;

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      return null;
    }
    if (!isRecord(rawJson)) return null;

    const candidates = asArray(rawJson.data)
      .map(parseDeezerCandidate)
      .filter((c): c is DeezerCandidate => c !== null);
    return bestDeezerMatch(query, candidates);
  }

  /** Fetches the track ISRC for a resolved Deezer track ID so Spicy Lyrics can be queried directly. */
  async fetchTrackIsrc(trackId: string, signal?: AbortSignal): Promise<string | null> {
    const id = trackId.trim();
    if (!TRACK_ID_RE.test(id)) return null;
    if (this.trackIsrcs.has(id)) return this.trackIsrcs.get(id) ?? null;

    const url = `${this.baseUrl}/track/${encodeURIComponent(id)}`;
    let response: Response | null;
    try {
      response = await this.throttledGet(url, signal);
    } catch {
      return null;
    }
    if (!response?.ok) return null;

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      return null;
    }
    if (!isRecord(rawJson)) return null;

    const candidate = asString(rawJson.isrc).trim().toUpperCase();
    const isrc = isValidSpicyTrackId(candidate) ? candidate : null;
    this.trackIsrcs.set(id, isrc);
    return isrc;
  }

  private throttledGet(url: string, signal?: AbortSignal): Promise<Response | null> {
    const run = this.gate.then(async (): Promise<Response | null> => {
      if (signal?.aborted) return null;
      const elapsed = this.now() - this.lastRequestAt;
      const waitMs = Math.max(0, this.minIntervalMs - elapsed);
      if (waitMs > 0) {
        await this.sleep(waitMs);
        if (signal?.aborted) return null;
      }
      const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      try {
        return await this.fetchImpl(url, { signal: combined });
      } catch (error) {
        if (signal?.aborted) return null;
        if (error instanceof DOMException && error.name === 'AbortError') return null;
        throw new ProviderError('noResponse', SERVICE);
      } finally {
        this.lastRequestAt = this.now();
      }
    });
    this.gate = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
