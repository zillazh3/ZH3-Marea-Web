export interface CoverQuery {
  readonly title: string;
  readonly artist: string;
  /** Track duration in seconds when known; used to disambiguate edits and covers. */
  readonly durationSec?: number;
}

export interface CoverMatch {
  readonly provider: string;
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly durationSec: number;
  readonly coverSmall: string | null;
  readonly coverMedium: string | null;
  readonly coverBig: string | null;
  readonly coverXl: string | null;
  readonly confidence: number;
}

/** Provider interface for album-cover and canonical artist/title enrichment (Deezer now, iTunes/MusicBrainz later). */
export interface CoverProvider {
  readonly name: string;
  enrich(query: CoverQuery, signal?: AbortSignal): Promise<CoverMatch | null>;
}
