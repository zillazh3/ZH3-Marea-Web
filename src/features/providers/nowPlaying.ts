export interface NowPlayingTrack {
  readonly id: string;
  readonly title: string;
  readonly artists: readonly string[];
  readonly artist: string;
  readonly album: string;
  readonly durationMs: number;
  readonly coverUrl: string | null;
}

export interface NowPlayingPlayback {
  readonly track: NowPlayingTrack;
  readonly progressMs: number;
  readonly isPlaying: boolean;
  readonly timestampMs: number;
}

/** Optional credential-free external now-playing source seam for future integrations. */
export interface NowPlayingProvider {
  readonly name: string;
  fetchCurrent(): Promise<NowPlayingPlayback | null>;
}
