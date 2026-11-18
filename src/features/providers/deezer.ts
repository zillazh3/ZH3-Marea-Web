import { asArray, asNumber, asString, isRecord } from '@/shared/json';
import { cleanArtist, cleanTitle } from '@/shared/trackNormalize';
import type { CoverMatch, CoverProvider, CoverQuery } from './cover';
import { describeDeezerTrack, normWords, rankDeezerTrack } from './deezerMatch';
import { ProviderError } from './errors';
import { isValidSpicyTrackId } from './trackId';

const SERVICE = 'Deezer';
const DEFAULT_BASE_URL = '/api/deezer';
const TRACK_ID_RE = /^\d{1,20}$/;
const SEARCH_LIMIT = 5;
const RELAXED_SEARCH_LIMIT = 10;
const MAX_QUERY_CHARS = 200;
const REQUEST_TIMEOUT_MS = 8000;
/** Deezer allows ~50 requests per 5 seconds; 110 ms spacing stays safely below that ceiling. */
const MIN_INTERVAL_MS = 110;
/** Threshold for the shared metadata matcher used by iTunes. */
export const DEEZER_MIN_CONFIDENCE = 0.72;
const DEFAULT_SEARCH_CONFIDENCE = 0.86;
const DEFAULT_CONFIDENCE_MARGIN = 0.05;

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
  else if (titleScore >= 0.94 && artistScore >= 0.9) score -= 0.08;
  else score -= 0.35;

  return Math.max(0, Math.min(1, score));
}

export function scoreDeezerMatch(query: CoverQuery, candidate: DeezerCandidate): number {
  return rankDeezerTrack(describeDeezerTrack(query), describeDeezerTrack(candidate))?.score ?? 0;
}

function hasCover(candidate: DeezerCandidate): boolean {
  return Boolean(
    candidate.coverMedium ?? candidate.coverBig ?? candidate.coverXl ?? candidate.coverSmall,
  );
}

function selectDeezerCandidate(
  query: ReturnType<typeof describeDeezerTrack>,
  candidates: Iterable<DeezerCandidate>,
  minConfidence: number,
  confidenceMargin: number,
) {
  const ranked = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    const rank = rankDeezerTrack(query, describeDeezerTrack(candidate));
    if (rank) ranked.push({ candidate, ...rank });
  }
  ranked.sort(
    (a, b) =>
      Number(b.exact) - Number(a.exact) || b.score - a.score || a.durationDelta - b.durationDelta,
  );
  const [best, runnerUp] = ranked;
  if (!best || best.score < minConfidence || !hasCover(best.candidate)) return null;
  if (
    runnerUp?.exact &&
    best.score === runnerUp.score &&
    best.durationDelta === runnerUp.durationDelta
  ) {
    return null;
  }
  if (!best.exact && runnerUp && best.score - runnerUp.score <= Math.max(0, confidenceMargin)) {
    return null;
  }
  return best;
}

function toCoverMatch({
  candidate,
  score,
}: NonNullable<ReturnType<typeof selectDeezerCandidate>>): CoverMatch {
  return {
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
    confidence: score,
  };
}

export function bestDeezerMatch(
  query: CoverQuery,
  candidates: readonly DeezerCandidate[],
): CoverMatch | null {
  const best = selectDeezerCandidate(
    describeDeezerTrack(query),
    candidates,
    DEFAULT_SEARCH_CONFIDENCE,
    DEFAULT_CONFIDENCE_MARGIN,
  );
  return best ? toCoverMatch(best) : null;
}

export interface DeezerOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly minIntervalMs?: number;
  readonly minConfidence?: number;
  readonly confidenceMargin?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export class DeezerCoverProvider implements CoverProvider {
  readonly name = 'Deezer';
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly minIntervalMs: number;
  private readonly minConfidence: number;
  private readonly confidenceMargin: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private gate: Promise<void> = Promise.resolve();
  private readonly trackIsrcs = new Map<string, string | null>();

  constructor(options: DeezerOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;
    this.minConfidence = options.minConfidence ?? DEFAULT_SEARCH_CONFIDENCE;
    this.confidenceMargin = options.confidenceMargin ?? DEFAULT_CONFIDENCE_MARGIN;
    this.now = options.now ?? (() => performance.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async enrich(query: CoverQuery, signal?: AbortSignal): Promise<CoverMatch | null> {
    if (signal?.aborted) return null;
    const normalized = describeDeezerTrack(query);
    if (!normalized.title || !normalized.primary) return null;

    const cleanedTitle = stripFeatureTail(cleanTitle(query.title, query.artist));
    const cleanedArtist = cleanArtist(query.artist.split(/[,&/]|\b(?:feat\.?|ft\.?)\b/i)[0] ?? '');
    const titleOnly = normalized.title.length >= 7 || normalized.title.includes(' ');
    const queries = [
      { term: [cleanedArtist, cleanedTitle].filter(Boolean).join(' '), limit: SEARCH_LIMIT },
      { term: normalized.title + ' ' + normalized.primaryArtist, limit: RELAXED_SEARCH_LIMIT },
      ...(titleOnly ? [{ term: normalized.title, limit: RELAXED_SEARCH_LIMIT }] : []),
    ];
    const searched = new Set<string>();
    const candidates = new Map<string, DeezerCandidate>();

    for (const { term, limit } of queries) {
      const key = term.toLowerCase();
      if (!term || term.length > MAX_QUERY_CHARS || searched.has(key)) continue;
      searched.add(key);

      const found = await this.search(term, limit, signal);
      if (!found || signal?.aborted) return null;
      for (const candidate of found) {
        const prior = candidates.get(candidate.id);
        if (!prior || (!hasCover(prior) && hasCover(candidate))) {
          candidates.set(candidate.id, candidate);
        }
      }
      const best = selectDeezerCandidate(
        normalized,
        candidates.values(),
        this.minConfidence,
        this.confidenceMargin,
      );
      if (best) return toCoverMatch(best);
    }
    return null;
  }

  private async search(
    term: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<DeezerCandidate[] | null> {
    const url = `${this.baseUrl}/search?${new URLSearchParams({
      q: term,
      limit: String(limit),
    }).toString()}`;

    const response = await this.throttledGet(url, signal);
    if (!response || signal?.aborted) return null;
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
    if (!isRecord(rawJson) || rawJson.error || !Array.isArray(rawJson.data)) return null;

    return asArray(rawJson.data)
      .slice(0, limit)
      .map(parseDeezerCandidate)
      .filter((c): c is DeezerCandidate => c !== null);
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
