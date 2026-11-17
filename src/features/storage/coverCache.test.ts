import { describe, expect, it } from 'vitest';
import type { CacheEntry } from '@/features/providers/cache';
import type { CoverMatch } from '@/features/providers/cover';
import {
  COVER_HIT_TTL_MS,
  COVER_MISS_TTL_MS,
  CoverCache,
  type CoverCacheBackend,
} from './coverCache';

const SAMPLE_MATCH: CoverMatch = {
  provider: 'deezer',
  trackId: '3243176841',
  title: 'fantasmas',
  artist: 'Humbe',
  album: 'fantasmas',
  durationSec: 287,
  coverSmall: 'https://cdn-images.dzcdn.net/images/cover/a/56.jpg',
  coverMedium: 'https://cdn-images.dzcdn.net/images/cover/a/250.jpg',
  coverBig: 'https://cdn-images.dzcdn.net/images/cover/a/500.jpg',
  coverXl: 'https://cdn-images.dzcdn.net/images/cover/a/1000.jpg',
  confidence: 1,
};

function memoryBackend(): CoverCacheBackend & { store: Map<string, CacheEntry> } {
  const store = new Map<string, CacheEntry>();
  return {
    store,
    get(key) {
      return Promise.resolve(store.get(key));
    },
    put(key, entry) {
      store.set(key, entry);
      return Promise.resolve();
    },
  };
}

describe('CoverCache', () => {
  it('caches positive hits for 30 days and serves from L1 memory', async () => {
    let nowMs = 1_000_000;
    const backend = memoryBackend();
    const cache = new CoverCache({ backend, now: () => nowMs });

    await cache.write('humbe|fantasmas', SAMPLE_MATCH);
    expect(cache.peekMemory('humbe|fantasmas')).toEqual({ hit: true, match: SAMPLE_MATCH });

    nowMs += COVER_HIT_TTL_MS - 1000;
    await expect(cache.read('humbe|fantasmas')).resolves.toEqual({
      hit: true,
      match: SAMPLE_MATCH,
    });

    nowMs += 2000;
    await expect(cache.read('humbe|fantasmas')).resolves.toEqual({ hit: false, match: null });
  });

  it('negative-caches misses for 24 hours', async () => {
    let nowMs = 5_000_000;
    const backend = memoryBackend();
    const cache = new CoverCache({ backend, now: () => nowMs });

    await cache.write('unknown|song', null);
    await expect(cache.read('unknown|song')).resolves.toEqual({ hit: true, match: null });

    nowMs += COVER_MISS_TTL_MS + 1;
    await expect(cache.read('unknown|song')).resolves.toEqual({ hit: false, match: null });
  });
});
