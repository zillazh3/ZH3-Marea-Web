import { describe, expect, it, vi } from 'vitest';
import { handleDeezerProxy } from './worker';

function memoryCache(): Cache {
  const store = new Map<string, Response>();
  return {
    match(req: RequestInfo | URL) {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
      const hit = store.get(key);
      return Promise.resolve(hit ? hit.clone() : undefined);
    },
    put(req: RequestInfo | URL, res: Response) {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
      store.set(key, res.clone());
      return Promise.resolve();
    },
  } as unknown as Cache;
}

describe('Deezer Cloudflare Worker proxy', () => {
  it('allowlists /api/deezer/search and /api/deezer/track/:id and rejects other routes', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ data: [{ id: 1, title: 'fantasmas' }] })),
    );
    const ctx = { waitUntil: vi.fn() };
    const cache = memoryCache();

    const disallowed = await handleDeezerProxy(
      new Request('https://marea.example/api/deezer/artist/1'),
      {},
      ctx,
      { fetchImpl: fetchMock, cache },
    );
    expect(disallowed.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();

    const search = await handleDeezerProxy(
      new Request('https://marea.example/api/deezer/search?q=Humbe+fantasmas&limit=99&extra=bad', {
        headers: { Origin: 'https://marea.example' },
      }),
      {},
      ctx,
      { fetchImpl: fetchMock, cache },
    );
    expect(search.status).toBe(200);
    expect(search.headers.get('Access-Control-Allow-Origin')).toBe('https://marea.example');
    expect(search.headers.get('Cache-Control')).toContain('max-age=604800');
    const firstArg = fetchMock.mock.calls[0]?.[0];
    const upstreamUrl =
      typeof firstArg === 'string'
        ? firstArg
        : firstArg instanceof URL
          ? firstArg.href
          : (firstArg?.url ?? '');
    expect(upstreamUrl).toBe('https://api.deezer.com/search?q=Humbe+fantasmas&limit=10');
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1);

    // Second identical search serves from edge Cache API without hitting upstream.
    const cachedRes = await handleDeezerProxy(
      new Request('https://marea.example/api/deezer/search?q=Humbe+fantasmas&limit=99'),
      {},
      ctx,
      { fetchImpl: fetchMock, cache },
    );
    expect(cachedRes.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('marks every JSON response nosniff, errors included', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ data: [{ id: 1, title: 'fantasmas' }] })),
    );
    const deps = { fetchImpl: fetchMock, cache: memoryCache() };
    const ctx = { waitUntil: vi.fn() };

    const ok = await handleDeezerProxy(
      new Request('https://marea.example/api/deezer/search?q=fantasmas'),
      {},
      ctx,
      deps,
    );
    const missing = await handleDeezerProxy(
      new Request('https://marea.example/api/deezer/artist/1'),
      {},
      ctx,
      deps,
    );

    expect(ok.status).toBe(200);
    expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('rejects foreign origins and uses a short TTL for empty misses', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ data: [] })));
    const ctx = { waitUntil: vi.fn() };
    const cache = memoryCache();

    const foreign = await handleDeezerProxy(
      new Request('https://marea.example/api/deezer/search?q=test', {
        headers: { Origin: 'https://evil.example' },
      }),
      {},
      ctx,
      { fetchImpl: fetchMock, cache },
    );
    expect(foreign.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();

    const miss = await handleDeezerProxy(
      new Request('https://marea.example/api/deezer/search?q=nonexistent'),
      {},
      ctx,
      { fetchImpl: fetchMock, cache },
    );
    expect(miss.status).toBe(200);
    expect(miss.headers.get('Cache-Control')).toContain('max-age=3600');
  });

  it('does not cache upstream 429 rate-limit responses', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response('rate limit', { status: 429, headers: { 'Retry-After': '5' } })),
    );
    const ctx = { waitUntil: vi.fn() };
    const cache = memoryCache();

    const res = await handleDeezerProxy(
      new Request('https://marea.example/api/deezer/track/12345'),
      {},
      ctx,
      { fetchImpl: fetchMock, cache },
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(ctx.waitUntil).not.toHaveBeenCalled();
  });
});
