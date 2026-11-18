import { describe, expect, it, vi } from 'vitest';
import type { CoverMatch, CoverProvider } from './cover';
import { CoverEnrichmentQueue, type CoverCacheStore } from './coverQueue';

const emptyCache: CoverCacheStore = {
  peekMemory: () => ({ hit: false, match: null }),
  read: () => Promise.resolve({ hit: false, match: null }),
  write: () => Promise.resolve(),
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(enrich: CoverProvider['enrich'], cache = emptyCache) {
  const onResolved = vi.fn<(key: string, match: CoverMatch | null) => void>();
  const queue = new CoverEnrichmentQueue({
    provider: { name: 'test', enrich },
    cache,
    onResolved,
  });
  return { queue, onResolved };
}

describe('CoverEnrichmentQueue', () => {
  it('still resolves a row when the cover provider fails, so the Spicy probe can run', async () => {
    const { queue, onResolved } = setup(() => Promise.reject(new Error('busy')));

    await expect(queue.enqueue('k', { title: 't', artist: 'a' })).resolves.toBeNull();

    expect(onResolved).toHaveBeenCalledExactlyOnceWith('k', null);
  });

  it('does not report a failure for a query that was already replaced', async () => {
    let fail: ((reason: Error) => void) | undefined;
    const { queue, onResolved } = setup(
      () =>
        new Promise<CoverMatch | null>((_, reject) => {
          fail = reject;
        }),
    );

    const pending = queue.enqueue('k', { title: 't', artist: 'a' });
    await vi.waitFor(() => {
      expect(fail).toBeDefined();
    });
    queue.reset();
    fail?.(new Error('aborted'));
    await pending;

    expect(onResolved).not.toHaveBeenCalled();
  });

  it('ignores a cache read that finishes after reset', async () => {
    const read = deferred<Awaited<ReturnType<CoverCacheStore['read']>>>();
    const enrich = vi.fn<CoverProvider['enrich']>();
    const { queue, onResolved } = setup(enrich, { ...emptyCache, read: () => read.promise });
    const previous = queue.enqueue('k', { title: 't', artist: 'a' });

    queue.reset();
    read.resolve({ hit: true, match: null });

    await expect(previous).resolves.toBeNull();
    expect(onResolved).not.toHaveBeenCalled();
    expect(enrich).not.toHaveBeenCalled();
  });

  it('ignores a cache write that finishes after reset', async () => {
    const write = deferred<undefined>();
    const save = vi.fn(() => write.promise);
    const { queue, onResolved } = setup(() => Promise.resolve(null), {
      ...emptyCache,
      write: save,
    });
    const previous = queue.enqueue('k', { title: 't', artist: 'a' });
    await vi.waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
    });

    queue.reset();
    write.resolve(undefined);

    await expect(previous).resolves.toBeNull();
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('keeps a newer request in flight when an older request with the same key finishes', async () => {
    const oldResult = deferred<CoverMatch | null>();
    const newResult = deferred<CoverMatch | null>();
    const enrich = vi
      .fn<CoverProvider['enrich']>()
      .mockReturnValueOnce(oldResult.promise)
      .mockReturnValueOnce(newResult.promise);
    const { queue, onResolved } = setup(enrich);
    const query = { title: 't', artist: 'a' };
    const previous = queue.enqueue('k', query);
    await vi.waitFor(() => {
      expect(enrich).toHaveBeenCalledTimes(1);
    });

    queue.reset();
    const current = queue.enqueue('k', query);
    oldResult.resolve(null);
    await previous;

    expect(queue.enqueue('k', query)).toBe(current);
    newResult.resolve(null);
    await current;
    expect(enrich).toHaveBeenCalledTimes(2);
    expect(onResolved).toHaveBeenCalledExactlyOnceWith('k', null);
  });

  it('reuses a cached miss without requesting another match', async () => {
    const enrich = vi.fn<CoverProvider['enrich']>();
    const { queue, onResolved } = setup(enrich, {
      ...emptyCache,
      read: () => Promise.resolve({ hit: true, match: null }),
    });

    await expect(queue.enqueue('k', { title: 't', artist: 'a' })).resolves.toBeNull();
    expect(onResolved).toHaveBeenCalledExactlyOnceWith('k', null);
    expect(enrich).not.toHaveBeenCalled();
  });
});
