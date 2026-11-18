interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface WorkerEnv {
  readonly ASSETS?: AssetsFetcher;
  readonly ALLOWED_ORIGIN?: string;
}

export interface WorkerDeps {
  readonly fetchImpl?: typeof fetch;
  readonly cache?: Cache | null;
}

const DEEZER_UPSTREAM = 'https://api.deezer.com';
const SEARCH_PATH = '/api/deezer/search';
const TRACK_PATH_RE = /^\/api\/deezer\/track\/(\d{1,20})$/;
const MAX_QUERY_CHARS = 200;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;
const HIT_TTL_SECONDS = 7 * 86_400;
const MISS_TTL_SECONDS = 3600;
const UPSTREAM_TIMEOUT_MS = 8000;
/** Worker responses do not get the `_headers` rules, so JSON must not be sniffed as anything else. */
const NOSNIFF = { 'X-Content-Type-Options': 'nosniff' };

function allowedOriginFor(request: Request, env: WorkerEnv): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  const selfOrigin = new URL(request.url).origin;
  if (origin === selfOrigin) return origin;
  const configured = env.ALLOWED_ORIGIN?.trim();
  if (configured && origin === configured) return origin;
  return null;
}

function corsHeaders(allowedOrigin: string | null): Record<string, string> {
  if (!allowedOrigin) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function jsonError(status: number, error: string, headers: Record<string, string>): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...NOSNIFF, ...headers },
  });
}

function buildUpstreamUrl(url: URL): URL | null {
  if (url.pathname === SEARCH_PATH) {
    const q = (url.searchParams.get('q') ?? '').trim();
    if (!q || q.length > MAX_QUERY_CHARS) return null;
    const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, MAX_LIMIT) : DEFAULT_LIMIT;
    const upstream = new URL(`${DEEZER_UPSTREAM}/search`);
    upstream.searchParams.set('q', q);
    upstream.searchParams.set('limit', String(limit));
    return upstream;
  }

  const trackMatch = TRACK_PATH_RE.exec(url.pathname);
  if (trackMatch?.[1]) {
    return new URL(`${DEEZER_UPSTREAM}/track/${trackMatch[1]}`);
  }
  return null;
}

function isHitPayload(bodyText: string, isSearch: boolean): boolean {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (!parsed || typeof parsed !== 'object') return false;
    const record = parsed as Record<string, unknown>;
    if ('error' in record && record.error) return false;
    if (isSearch) {
      return Array.isArray(record.data) && record.data.length > 0;
    }
    return typeof record.id === 'number' && record.id > 0;
  } catch {
    return false;
  }
}

function defaultEdgeCache(): Cache | null {
  try {
    const storage = globalThis.caches as unknown as { default?: Cache } | undefined;
    return storage?.default ?? null;
  } catch {
    return null;
  }
}

export async function handleDeezerProxy(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContext,
  deps: WorkerDeps = {},
): Promise<Response> {
  const originHeader = request.headers.get('Origin');
  const allowedOrigin = allowedOriginFor(request, env);
  if (originHeader && !allowedOrigin) {
    return jsonError(403, 'origin_forbidden', { Vary: 'Origin' });
  }
  const cors = corsHeaders(allowedOrigin);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }
  if (request.method !== 'GET') {
    return jsonError(405, 'method_not_allowed', cors);
  }

  const url = new URL(request.url);
  const upstreamUrl = buildUpstreamUrl(url);
  if (!upstreamUrl) {
    return jsonError(url.pathname === SEARCH_PATH ? 400 : 404, 'invalid_deezer_request', cors);
  }

  const edgeCache = deps.cache === undefined ? defaultEdgeCache() : deps.cache;
  const cacheKey = new Request(upstreamUrl.toString(), { method: 'GET' });
  if (edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const headers = new Headers(cached.headers);
      for (const [k, v] of Object.entries(cors)) headers.set(k, v);
      return new Response(cached.body, { status: cached.status, headers });
    }
  }

  const fetchImpl = deps.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  let upstreamRes: Response;
  try {
    upstreamRes = await fetchImpl(upstreamUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return jsonError(502, 'upstream_unreachable', cors);
  }

  if (upstreamRes.status === 429 || upstreamRes.status >= 500) {
    const retryAfter = upstreamRes.headers.get('Retry-After');
    const headers: Record<string, string> = {
      ...cors,
      'Cache-Control': 'no-store',
      ...(retryAfter ? { 'Retry-After': retryAfter } : {}),
    };
    return jsonError(upstreamRes.status, 'upstream_busy', headers);
  }

  const bodyText = await upstreamRes.text();
  const isSearch = url.pathname === SEARCH_PATH;
  const ttl =
    upstreamRes.ok && isHitPayload(bodyText, isSearch) ? HIT_TTL_SECONDS : MISS_TTL_SECONDS;
  const cacheHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': `public, max-age=${String(ttl)}`,
    ...NOSNIFF,
  };

  if (edgeCache && (upstreamRes.ok || upstreamRes.status === 404)) {
    const toCache = new Response(bodyText, { status: upstreamRes.status, headers: cacheHeaders });
    ctx.waitUntil(edgeCache.put(cacheKey, toCache));
  }

  return new Response(bodyText, {
    status: upstreamRes.status,
    headers: { ...cacheHeaders, ...cors },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/deezer/')) {
      return handleDeezerProxy(request, env, ctx);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
};
