import { SvelteMap } from 'svelte/reactivity';
import type { CoverMatch, CoverQuery } from '@/features/providers/cover';
import { CoverEnrichmentQueue } from '@/features/providers/coverQueue';
import { matchKey } from '@/shared/trackNormalize';
import { coverCache, coverProvider } from '../services';
import { lyricsPreview } from './lyricsPreview.svelte';

const results = new SvelteMap<string, CoverMatch | null>();

const queue = new CoverEnrichmentQueue({
  provider: coverProvider,
  cache: coverCache,
  onResolved: (key, match) => {
    results.set(key, match);
    lyricsPreview.onDeezerResolved(key, match);
  },
});

export const coverEnricher = {
  /** Synchronously reads a previously resolved (or memory-cached) match for reactive rendering. */
  peek(key: string): CoverMatch | null | undefined {
    if (results.has(key)) return results.get(key);
    const mem = coverCache.peekMemory(key);
    if (mem.hit) return mem.match;
    return undefined;
  },

  /** Aborts all in-flight enrichment requests and clears queued work when the search query changes. */
  resetForQuery(): void {
    queue.reset();
  },

  /** Triggers lazy enrichment for a visible result row. */
  requestVisible(query: CoverQuery, key = matchKey(query.artist, query.title)): void {
    if (!query.title.trim() || !query.artist.trim()) return;
    if (results.has(key)) return;
    void queue.enqueue(key, query);
  },

  /** Resolves the highest-resolution cover match before creating a clip in the Editor. */
  async resolveForClip(
    query: CoverQuery,
    key = matchKey(query.artist, query.title),
  ): Promise<CoverMatch | null> {
    if (!query.title.trim() || !query.artist.trim()) return null;
    if (results.has(key)) return results.get(key) ?? null;
    return queue.resolveDirect(key, query);
  },
};
