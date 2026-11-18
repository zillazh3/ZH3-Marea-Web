import type { CoverMatch, CoverProvider, CoverQuery } from './cover';

export interface CoverCacheStore {
  peekMemory(key: string): { readonly hit: boolean; readonly match: CoverMatch | null };
  read(key: string): Promise<{ readonly hit: boolean; readonly match: CoverMatch | null }>;
  write(key: string, match: CoverMatch | null): Promise<void>;
}

interface QueueTask {
  readonly key: string;
  readonly query: CoverQuery;
  readonly generation: number;
  readonly resolve: (match: CoverMatch | null) => void;
}

const MAX_CONCURRENT = 4;

/**
 * Concurrency-limited cover enrichment queue with generation-based abort on query changes.
 * Kept out of `.svelte.ts` so internal `Map`s never accidentally subscribe `$effect`s.
 */
export class CoverEnrichmentQueue {
  private readonly provider: CoverProvider;
  private readonly cache: CoverCacheStore;
  private readonly onResolved: (key: string, match: CoverMatch | null) => void;
  private readonly inFlight = new Map<string, Promise<CoverMatch | null>>();
  private readonly queued = new Map<string, QueueTask>();
  private activeCount = 0;
  private generation = 0;
  private controller = new AbortController();

  constructor(options: {
    provider: CoverProvider;
    cache: CoverCacheStore;
    onResolved: (key: string, match: CoverMatch | null) => void;
  }) {
    this.provider = options.provider;
    this.cache = options.cache;
    this.onResolved = options.onResolved;
  }

  reset(): void {
    this.generation += 1;
    this.controller.abort();
    this.controller = new AbortController();
    for (const task of this.queued.values()) {
      task.resolve(null);
    }
    this.queued.clear();
    this.inFlight.clear();
  }

  enqueue(key: string, query: CoverQuery): Promise<CoverMatch | null> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const mem = this.cache.peekMemory(key);
    if (mem.hit) {
      this.onResolved(key, mem.match);
      return Promise.resolve(mem.match);
    }

    const generation = this.generation;
    const promise = new Promise<CoverMatch | null>((resolve) => {
      this.queued.set(key, { key, query, generation, resolve });
      this.pump();
    }).finally(() => {
      if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  async resolveDirect(key: string, query: CoverQuery): Promise<CoverMatch | null> {
    const cached = await this.cache.read(key);
    if (cached.hit) {
      this.onResolved(key, cached.match);
      return cached.match;
    }
    try {
      const match = await this.provider.enrich(query);
      await this.cache.write(key, match);
      this.onResolved(key, match);
      return match;
    } catch {
      return null;
    }
  }

  private pump(): void {
    while (this.activeCount < MAX_CONCURRENT && this.queued.size > 0) {
      const nextEntry = this.queued.entries().next().value;
      if (!nextEntry) break;
      const [key, task] = nextEntry;
      this.queued.delete(key);
      if (task.generation !== this.generation) {
        task.resolve(null);
        continue;
      }
      this.activeCount += 1;
      const signal = this.controller.signal;
      void this.runTask(task, signal).finally(() => {
        this.activeCount -= 1;
        this.pump();
      });
    }
  }

  private async runTask(task: QueueTask, signal: AbortSignal): Promise<void> {
    const isCurrent = (): boolean => !signal.aborted && task.generation === this.generation;
    let match: CoverMatch | null = null;
    try {
      const cached = await this.cache.read(task.key);
      if (!isCurrent()) return;
      if (cached.hit) {
        match = cached.match;
      } else {
        match = await this.provider.enrich(task.query, signal);
        if (!isCurrent()) return;
        await this.cache.write(task.key, match);
      }
      if (isCurrent()) this.onResolved(task.key, match);
    } catch {
      // A failed cover lookup still resolves the row, so dependents (the Spicy probe) are not left waiting.
      match = null;
      if (isCurrent()) this.onResolved(task.key, null);
    } finally {
      task.resolve(isCurrent() ? match : null);
    }
  }
}
