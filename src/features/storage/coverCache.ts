import { DAY_MS, type CacheEntry } from '@/features/providers/cache';
import type { CoverMatch } from '@/features/providers/cover';
import { asNumber, asString, isRecord } from '@/shared/json';
import { appDb } from './db';

export const COVER_HIT_TTL_MS = 30 * DAY_MS;
export const COVER_MISS_TTL_MS = DAY_MS;
const LOCAL_STORAGE_KEY = 'zh3marea.coverCache';
const MAX_LOCAL_ENTRIES = 120;

export interface CoverCacheBackend {
  get(key: string): Promise<CacheEntry | undefined>;
  put(key: string, entry: CacheEntry): Promise<void>;
}

function parseCoverMatch(raw: unknown): CoverMatch | null {
  if (!isRecord(raw)) return null;
  const provider = asString(raw.provider);
  const trackId = asString(raw.trackId);
  const title = asString(raw.title);
  const artist = asString(raw.artist);
  if (!provider || !trackId || !title || !artist) return null;
  const nullableUrl = (v: unknown): string | null =>
    typeof v === 'string' && v.startsWith('https://') ? v : null;
  return {
    provider,
    trackId,
    title,
    artist,
    album: asString(raw.album),
    durationSec: Math.max(0, Math.round(asNumber(raw.durationSec, 0))),
    coverSmall: nullableUrl(raw.coverSmall),
    coverMedium: nullableUrl(raw.coverMedium),
    coverBig: nullableUrl(raw.coverBig),
    coverXl: nullableUrl(raw.coverXl),
    confidence: asNumber(raw.confidence, 0),
  };
}

function isFresh(entry: CacheEntry, nowMs: number): boolean {
  const ttl = entry.data === null ? COVER_MISS_TTL_MS : COVER_HIT_TTL_MS;
  return nowMs - entry.t < ttl;
}

function readLocalFallback(key: string): CacheEntry | undefined {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return undefined;
    const entry = parsed[key];
    if (!isRecord(entry) || typeof entry.t !== 'number') return undefined;
    return { t: entry.t, data: entry.data ?? null };
  } catch {
    return undefined;
  }
}

function writeLocalFallback(key: string, entry: CacheEntry): void {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const record: Record<string, CacheEntry> = isRecord(parsed)
      ? ({ ...parsed } as Record<string, CacheEntry>)
      : {};
    record[key] = entry;
    const entries = Object.entries(record);
    if (entries.length > MAX_LOCAL_ENTRIES) {
      entries.sort((a, b) => b[1].t - a[1].t);
      const trimmed = Object.fromEntries(entries.slice(0, MAX_LOCAL_ENTRIES));
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(trimmed));
      return;
    }
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export const idbCoverCacheBackend: CoverCacheBackend = {
  async get(key: string): Promise<CacheEntry | undefined> {
    try {
      return await (await appDb()).get('coverCache', key);
    } catch {
      return readLocalFallback(key);
    }
  },
  async put(key: string, entry: CacheEntry): Promise<void> {
    try {
      await (await appDb()).put('coverCache', entry, key);
    } catch {
      writeLocalFallback(key, entry);
    }
  },
};

export interface CoverCacheRead {
  readonly hit: boolean;
  readonly match: CoverMatch | null;
}

export class CoverCache {
  private readonly memory = new Map<string, CacheEntry>();
  private readonly backend: CoverCacheBackend;
  private readonly now: () => number;

  constructor(options: { backend?: CoverCacheBackend; now?: () => number } = {}) {
    this.backend = options.backend ?? idbCoverCacheBackend;
    this.now = options.now ?? (() => Date.now());
  }

  peekMemory(key: string): CoverCacheRead {
    const entry = this.memory.get(key);
    if (!entry) return { hit: false, match: null };
    if (!isFresh(entry, this.now())) {
      this.memory.delete(key);
      return { hit: false, match: null };
    }
    return { hit: true, match: entry.data === null ? null : parseCoverMatch(entry.data) };
  }

  async read(key: string): Promise<CoverCacheRead> {
    const mem = this.peekMemory(key);
    if (mem.hit) return mem;

    const stored = await this.backend.get(key);
    if (!stored || !isFresh(stored, this.now())) {
      return { hit: false, match: null };
    }
    this.memory.set(key, stored);
    return { hit: true, match: stored.data === null ? null : parseCoverMatch(stored.data) };
  }

  async write(key: string, match: CoverMatch | null): Promise<void> {
    const entry: CacheEntry = { t: this.now(), data: match };
    this.memory.set(key, entry);
    await this.backend.put(key, entry);
  }
}
