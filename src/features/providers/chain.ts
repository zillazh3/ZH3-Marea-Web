import { lyricsSyncQuality, type Lyrics, type SyncQuality } from '@/features/lyrics/model';
import { ProviderError } from './errors';
import type { LyricsProvider, TrackQuery } from './types';

const QUALITY_RANK: Record<SyncQuality, number> = {
  syllable: 0,
  line: 1,
  static: 2,
};

/**
 * Picks between a primary and fallback `Lyrics` result: `primary` wins whenever its sync quality is
 * equal to or better than `fallback` (`syllable > line > static`).
 */
export function pickPreferredLyrics(
  primary: Lyrics | null,
  fallback: Lyrics | null,
): Lyrics | null {
  if (!primary) return fallback;
  if (!fallback) return primary;
  return QUALITY_RANK[lyricsSyncQuality(primary)] <= QUALITY_RANK[lyricsSyncQuality(fallback)]
    ? primary
    : fallback;
}

/**
 * Several providers in order of preference: the first with real syllables wins; if none has them, the first with line timing,
 * then static lyrics as a last resort. A provider that fails (offline, bad key, rate limit) does not stop another from
 * answering; the error surfaces only when nobody had lyrics.
 */
export class ChainProvider implements LyricsProvider {
  private readonly providers: readonly LyricsProvider[];
  private readonly onFailure: ((error: ProviderError) => void) | undefined;

  constructor(
    providers: readonly LyricsProvider[],
    options: { onFailure?: (error: ProviderError) => void } = {},
  ) {
    this.providers = providers;
    this.onFailure = options.onFailure;
  }

  async fetch(query: TrackQuery): Promise<Lyrics | null> {
    let best: Lyrics | null = null;
    let bestRank = Number.POSITIVE_INFINITY;
    let failure: ProviderError | null = null;
    for (const provider of this.providers) {
      let lyrics: Lyrics | null;
      try {
        lyrics = await provider.fetch(query);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        this.onFailure?.(error);
        failure ??= error;
        continue;
      }
      if (!lyrics) continue;
      const rank = QUALITY_RANK[lyricsSyncQuality(lyrics)];
      if (rank === 0) return lyrics;
      if (rank < bestRank) {
        best = lyrics;
        bestRank = rank;
      }
    }
    if (best === null && failure) throw failure;
    return best;
  }
}
