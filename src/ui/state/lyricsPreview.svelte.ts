import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { lyricsSyncQuality, type Lyrics } from '@/features/lyrics/model';
import type { LyricsProviderLabel } from '@/features/projects/reference';
import type { CoverMatch } from '@/features/providers/cover';
import { ProviderError } from '@/features/providers/errors';
import { findAppleMusicTrackId } from '@/features/providers/trackMeta';
import { coverProvider, spicy } from '../services';
import { spicyKey } from './spicyKey.svelte';

export type PreviewBadgeKind = 'syllable' | 'line' | 'static' | 'none';

export interface LyricsPreviewResult {
  readonly provider?: LyricsProviderLabel;
  readonly badgeKind: PreviewBadgeKind;
  readonly lyrics?: Lyrics;
}

export interface TrackPreviewSpec {
  readonly title: string;
  readonly artist: string;
  readonly durationSec?: number;
  readonly lrcBadgeKind: 'syllable' | 'line' | 'none';
  deezerTrackId?: string;
}

/** Better timing sorts first. */
export const SYNC_RANK: Record<PreviewBadgeKind, number> = {
  syllable: 0,
  line: 1,
  static: 2,
  none: 3,
};

const MAX_CONCURRENT = 2;
/** Resolved previews hold whole lyrics, so only the most recent ones are kept. */
const MAX_PREVIEWS = 200;
const MAX_RETRIES = 3;
/** Pause after a provider that is busy or unreachable, so the other rows do not pile onto it. */
const BACKOFF_SECONDS = 30;

const previews = new SvelteMap<string, LyricsPreviewResult>();
const specs = new SvelteMap<string, TrackPreviewSpec>();
const pending = new SvelteSet<string>();
const probed = new SvelteSet<string>();
const retries = new SvelteMap<string, number>();
const queue: string[] = [];

let generation = 0;
let active = 0;
let blockedUntil = 0;
let resumeTimer: ReturnType<typeof setTimeout> | undefined;

export function fallbackResult(lrcBadgeKind: 'syllable' | 'line' | 'none'): LyricsPreviewResult {
  return lrcBadgeKind === 'none'
    ? { badgeKind: 'none' }
    : { provider: 'LRCLIB', badgeKind: lrcBadgeKind };
}

function remember(key: string, result: LyricsPreviewResult): void {
  const oldest = previews.keys().next();
  if (previews.size >= MAX_PREVIEWS && !oldest.done) previews.delete(oldest.value);
  previews.set(key, result);
}

function isRateLimited(): boolean {
  return Date.now() < blockedUntil;
}

/** Visible rows never re-announce themselves, so a temporary block must resume the queue on its own. */
function resumeAfterBlock(): void {
  clearTimeout(resumeTimer);
  resumeTimer = setTimeout(pump, Math.max(0, blockedUntil - Date.now()));
}

function pump(): void {
  const runGen = generation;
  while (active < MAX_CONCURRENT && queue.length > 0 && !isRateLimited()) {
    const key = queue.shift();
    if (!key) continue;
    active += 1;
    void probeKey(key, runGen).finally(() => {
      active -= 1;
      if (!queue.includes(key)) pending.delete(key);
      if (runGen === generation) pump();
    });
  }
}

function enqueue(key: string): void {
  if (!spicyKey.available || blockedUntil === Number.POSITIVE_INFINITY) return;
  if (probed.has(key) || pending.has(key) || previews.has(key)) return;
  pending.add(key);
  queue.push(key);
  pump();
}

async function resolveSpicyForSpec(spec: TrackPreviewSpec, runGen: number): Promise<Lyrics | null> {
  const durationMs = spec.durationSec ? spec.durationSec * 1000 : undefined;
  const askSpicy = (trackId: string): Promise<Lyrics | null> =>
    spicy.fetch({
      title: spec.title,
      artist: spec.artist,
      ...(durationMs ? { durationMs } : {}),
      trackId,
    });

  const isrc = spec.deezerTrackId ? await coverProvider.fetchTrackIsrc(spec.deezerTrackId) : null;
  if (runGen !== generation) return null;
  if (isrc) {
    const fromIsrc = await askSpicy(isrc);
    if (fromIsrc) return fromIsrc;
  }
  if (runGen !== generation) return null;

  const appleId = await findAppleMusicTrackId({
    title: spec.title,
    artist: spec.artist,
    ...(spec.durationSec ? { durationSec: spec.durationSec } : {}),
  });
  if (runGen !== generation || !appleId) return null;
  return askSpicy(appleId);
}

async function probeKey(key: string, runGen: number): Promise<void> {
  if (runGen !== generation || !spicyKey.available || isRateLimited()) return;
  const spec = specs.get(key);
  if (!spec || probed.has(key) || previews.has(key)) return;

  probed.add(key);
  try {
    const spicyLyrics = await resolveSpicyForSpec(spec, runGen);
    if (runGen !== generation) {
      probed.delete(key);
      return;
    }
    if (spicyLyrics) {
      const spicyKind = lyricsSyncQuality(spicyLyrics);
      if (SYNC_RANK[spicyKind] <= SYNC_RANK[spec.lrcBadgeKind]) {
        remember(key, { provider: 'Spicy Lyrics', badgeKind: spicyKind, lyrics: spicyLyrics });
        return;
      }
    }
    remember(key, fallbackResult(spec.lrcBadgeKind));
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.code === 'wait' || error.code === 'busy' || error.code === 'noResponse') {
        const seconds = error.code === 'wait' ? Math.max(10, error.seconds) : BACKOFF_SECONDS;
        blockedUntil = Date.now() + seconds * 1000;
        probed.delete(key);
        const attempts = (retries.get(key) ?? 0) + 1;
        if (runGen === generation && attempts <= MAX_RETRIES) {
          retries.set(key, attempts);
          queue.unshift(key);
          resumeAfterBlock();
          return;
        }
      } else if (error.code === 'spicyKeyMissing' || error.code === 'spicyKeyRejected') {
        blockedUntil = Number.POSITIVE_INFINITY;
        queue.length = 0;
        pending.clear();
        return;
      }
    }
    if (runGen === generation) {
      remember(key, fallbackResult(spec.lrcBadgeKind));
    } else {
      probed.delete(key);
    }
  }
}

export const lyricsPreview = {
  /** Reads the resolved lyrics provider and sync quality for a grouped row key. */
  peek(key: string): LyricsPreviewResult | undefined {
    return previews.get(key);
  },

  /** Cancels queued background checks when the search query changes. */
  resetForQuery(): void {
    generation += 1;
    queue.length = 0;
    pending.clear();
    specs.clear();
    probed.clear();
    retries.clear();
  },

  /** Registers a visible search row for Spicy Lyrics badge/provider resolution once Deezer responds. */
  requestForRow(
    key: string,
    spec: Omit<TrackPreviewSpec, 'deezerTrackId'>,
    existingCover: CoverMatch | null | undefined,
  ): void {
    if (!spicyKey.available || probed.has(key) || previews.has(key)) return;
    specs.set(key, {
      ...spec,
      ...(existingCover?.trackId ? { deezerTrackId: existingCover.trackId } : {}),
    });
    if (existingCover !== undefined) {
      enqueue(key);
    }
  },

  /** Triggers background Spicy Lyrics resolution as soon as Deezer resolves a row. */
  onDeezerResolved(key: string, match: CoverMatch | null): void {
    const spec = specs.get(key);
    if (!spec || probed.has(key) || previews.has(key)) return;
    specs.set(key, {
      ...spec,
      ...(match?.trackId ? { deezerTrackId: match.trackId } : {}),
    });
    enqueue(key);
  },
};
