import { ProviderError } from './errors';
import { ThrottledFetcher } from './http';

const SERVICE = 'Spicy Lyrics';
const BASE = 'https://api.spicylyrics.org/v1';
const PROBE_ID = '7KNmIjcmGJIBrhP2s5Vioe';
const PUBLIC_KEY = /^sl_pk_[A-Za-z0-9_-]{1,200}$/;
/** Larger than any real lyric payload; anything beyond is treated as unusable. */
const MAX_RESPONSE_CHARS = 2_000_000;
/** Responses kept in memory per key for this page visit. */
const MAX_CACHED = 200;
const PLACEHOLDER_KEY = 'sl_pk_REPLACE_ME';
const SECRET_KEY = /^sl_s[k]_/;

/** Empty clears an override; server credentials never belong in a browser. */
export function validateSpicyKey(value: string): string {
  const key = value.trim();
  if (SECRET_KEY.test(key)) throw new ProviderError('spicySecretKey', SERVICE);
  if (key && (!PUBLIC_KEY.test(key) || key === PLACEHOLDER_KEY))
    throw new ProviderError('spicyKeyInvalid', SERVICE);
  return key;
}

/** The deployment public key is read only here, and is never copied to user storage. */
export function getEffectiveSpicyKey(override = ''): string {
  if (override.trim()) return validateSpicyKey(override);
  const configured = import.meta.env.VITE_SPICY_LYRICS_PK?.trim() ?? '';
  return PUBLIC_KEY.test(configured) && configured !== PLACEHOLDER_KEY ? configured : '';
}

export interface SpicyClientOptions {
  /** The user's override, read again for each lookup. */
  key?: () => string;
  fetcher?: ThrottledFetcher;
  now?: () => number;
  random?: () => number;
}

interface KeySession {
  readonly cache: Map<string, unknown>;
  readonly pending: Map<string, Promise<unknown>>;
  readonly fetcher: ThrottledFetcher;
  queue: Promise<unknown>;
  failures: number;
  blockedUntil: number;
}

/** Spicy responses stay in memory for this page visit, isolated by the effective public key. */
export class SpicyLyricsClient {
  private readonly key: () => string;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly fetcher: ThrottledFetcher | undefined;
  private readonly sessions = new Map<string, KeySession>();

  constructor(options: SpicyClientOptions = {}) {
    this.key = options.key ?? (() => '');
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
    this.fetcher = options.fetcher;
  }

  async fetch(trackId: string): Promise<unknown> {
    return this.lookup(trackId, true);
  }

  /** A probe bypasses completed cache entries, but shares a matching request already in flight. */
  async checkKey(): Promise<void> {
    await this.lookup(PROBE_ID, false);
  }

  private async lookup(trackId: string, cache: boolean): Promise<unknown> {
    const key = this.effectiveKey();
    const session = this.session(key);
    if (cache && session.cache.has(trackId)) return session.cache.get(trackId);
    const pending = session.pending.get(trackId);
    if (pending) return pending;
    const request = this.enqueue(session, () => this.request(session, trackId, key)).then(
      async (response) => {
        const raw = response.status === 200 ? await this.readBody(response) : null;
        if (cache) this.remember(session, trackId, raw);
        return raw;
      },
    );
    session.pending.set(trackId, request);
    try {
      return await request;
    } finally {
      session.pending.delete(trackId);
    }
  }

  /** Null for an oversized or malformed body: it has no usable lyrics. */
  private async readBody(response: Response): Promise<unknown> {
    if (Number(response.headers.get('content-length')) > MAX_RESPONSE_CHARS) return null;
    try {
      const text = await response.text();
      return text.length > MAX_RESPONSE_CHARS ? null : (JSON.parse(text) as unknown);
    } catch {
      return null;
    }
  }

  private remember(session: KeySession, trackId: string, raw: unknown): void {
    const oldest = session.cache.keys().next();
    if (session.cache.size >= MAX_CACHED && !oldest.done) session.cache.delete(oldest.value);
    session.cache.set(trackId, raw);
  }

  private effectiveKey(): string {
    const key = getEffectiveSpicyKey(this.key());
    if (!key) throw new ProviderError('spicyKeyMissing', SERVICE);
    return key;
  }

  private session(key: string): KeySession {
    let session = this.sessions.get(key);
    if (!session) {
      session = {
        cache: new Map(),
        pending: new Map(),
        fetcher: this.fetcher ?? new ThrottledFetcher({ minIntervalMs: 250 }),
        queue: Promise.resolve(),
        failures: 0,
        blockedUntil: 0,
      };
      this.sessions.set(key, session);
    }
    return session;
  }

  private enqueue(session: KeySession, request: () => Promise<Response>): Promise<Response> {
    const run = session.queue.then(request);
    session.queue = run.catch(() => undefined);
    return run;
  }

  private async request(session: KeySession, trackId: string, key: string): Promise<Response> {
    if (this.now() < session.blockedUntil) {
      throw new ProviderError(
        'wait',
        SERVICE,
        Math.ceil((session.blockedUntil - this.now()) / 1000),
      );
    }
    const response = await session.fetcher.get(`${BASE}/lyrics/${encodeURIComponent(trackId)}`, {
      headers: { Authorization: `Bearer ${key}` },
      service: SERVICE,
      redirect: 'error',
    });
    if (response.status === 429) {
      session.failures += 1;
      const backoff = Math.min(60, 2 ** Math.min(session.failures - 1, 6) + this.random());
      const seconds = Math.max(backoff, this.retryAfter(response));
      session.blockedUntil = this.now() + seconds * 1000;
      throw new ProviderError('wait', SERVICE, Math.ceil(seconds));
    }
    if (response.status === 401 || response.status === 403)
      throw new ProviderError('spicyKeyRejected', SERVICE);
    if (response.status >= 500) throw new ProviderError('busy', SERVICE);
    if (response.status !== 200 && response.status !== 404)
      throw new ProviderError('busy', SERVICE);
    session.failures = 0;
    session.blockedUntil =
      response.headers.get('ratelimit-remaining') === '0'
        ? this.now() + Math.max(1, this.retryAfter(response)) * 1000
        : 0;
    return response;
  }

  private retryAfter(response: Response): number {
    const value = response.headers.get('retry-after');
    if (value !== null) {
      const seconds = Number(value);
      if (Number.isFinite(seconds)) return Math.max(0, seconds);
      const date = Date.parse(value);
      if (Number.isFinite(date)) return Math.max(0, (date - this.now()) / 1000);
    }
    const reset = Number(response.headers.get('ratelimit-reset'));
    return Number.isFinite(reset) ? Math.max(0, reset) : 0;
  }
}
