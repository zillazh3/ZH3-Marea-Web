import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThrottledFetcher } from './http';
import { getEffectiveSpicyKey, SpicyLyricsClient, validateSpicyKey } from './spicyLyricsClient';

const TRACK = '7KNmIjcmGJIBrhP2s5Vioe';
const KEY = 'sl_pk_test';

function clientWith(answer: () => Response, key: () => string = () => KEY) {
  let now = 0;
  const request = vi.fn<typeof fetch>(() => Promise.resolve(answer()));
  const client = new SpicyLyricsClient({
    key,
    now: () => now,
    random: () => 0,
    fetcher: new ThrottledFetcher({
      minIntervalMs: 0,
      fetch: request,
      sleep: () => Promise.resolve(),
    }),
  });
  return {
    client,
    request,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('Spicy Lyrics client', () => {
  it('uses only a valid public deployment key, with an explicit override taking precedence', () => {
    vi.stubEnv('VITE_SPICY_LYRICS_PK', ' sl_pk_deployment ');
    expect(getEffectiveSpicyKey()).toBe('sl_pk_deployment');
    expect(getEffectiveSpicyKey(KEY)).toBe(KEY);
    vi.stubEnv('VITE_SPICY_LYRICS_PK', 'sl_pk_REPLACE_ME');
    expect(getEffectiveSpicyKey()).toBe('');
    vi.stubEnv('VITE_SPICY_LYRICS_PK', ['sl', 'sk', 'deployment'].join('_'));
    expect(getEffectiveSpicyKey()).toBe('');
    expect(() => validateSpicyKey('sl_pk_REPLACE_ME')).toThrow(
      expect.objectContaining({ code: 'spicyKeyInvalid' }),
    );
    expect(() => validateSpicyKey(['sl', 'sk', 'secret'].join('_'))).toThrow(
      expect.objectContaining({ code: 'spicySecretKey' }),
    );
    expect(() => validateSpicyKey('wrong')).toThrow(
      expect.objectContaining({ code: 'spicyKeyInvalid' }),
    );
  });

  it('never follows a redirect with the key attached, and caps key length', async () => {
    const { client, request } = clientWith(() => Response.json({ Body: {} }));
    await client.fetch(TRACK);
    expect(request.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
    expect(() => validateSpicyKey(`sl_pk_${'a'.repeat(201)}`)).toThrow(
      expect.objectContaining({ code: 'spicyKeyInvalid' }),
    );
  });

  it('treats an oversized response as having no lyrics', async () => {
    const declared = clientWith(
      () => new Response('{}', { headers: { 'content-length': '3000000' } }),
    );
    await expect(declared.client.fetch(TRACK)).resolves.toBeNull();

    const streamed = clientWith(() => Response.json({ pad: 'x'.repeat(2_000_001) }));
    await expect(streamed.client.fetch(TRACK)).resolves.toBeNull();
  });

  it('keeps a bounded number of responses in memory', async () => {
    const { client, request } = clientWith(() => Response.json({ Body: {} }));
    for (let n = 0; n < 201; n += 1) await client.fetch(`track-${String(n)}`);
    expect(request).toHaveBeenCalledTimes(201);
    await client.fetch('track-200'); // newest is still cached
    expect(request).toHaveBeenCalledTimes(201);
    await client.fetch('track-0'); // oldest was evicted
    expect(request).toHaveBeenCalledTimes(202);
  });

  it('deduplicates in-flight lookups and keeps responses only within the same key session', async () => {
    let key = KEY;
    const { client, request } = clientWith(
      () => Response.json({ Body: {} }),
      () => key,
    );
    await Promise.all([client.fetch(TRACK), client.fetch(TRACK)]);
    await client.fetch(TRACK);
    expect(request).toHaveBeenCalledTimes(1);
    key = 'sl_pk_other';
    await client.fetch(TRACK);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[1]?.headers).toEqual({ Authorization: 'Bearer sl_pk_other' });
  });

  it('immediately fails during exponential cooldown without retrying, and resets after success', async () => {
    let limited = true;
    const { client, request, advance } = clientWith(() =>
      Response.json({}, { status: limited ? 429 : 200 }),
    );
    await expect(client.fetch(TRACK)).rejects.toMatchObject({ code: 'wait', seconds: 1 });
    await expect(client.fetch(TRACK)).rejects.toMatchObject({ code: 'wait', seconds: 1 });
    expect(request).toHaveBeenCalledTimes(1);
    advance(1000);
    await expect(client.fetch(TRACK)).rejects.toMatchObject({ seconds: 2 });
    advance(2000);
    limited = false;
    await client.checkKey();
    limited = true;
    await expect(client.fetch(TRACK)).rejects.toMatchObject({ seconds: 1 });
  });

  it('honors Retry-After HTTP dates beyond the local backoff cap', async () => {
    const { client, advance } = clientWith(() =>
      Response.json(
        {},
        {
          status: 429,
          headers: { 'Retry-After': new Date(120_000).toUTCString() },
        },
      ),
    );
    await expect(client.fetch(TRACK)).rejects.toMatchObject({ seconds: 120 });
    advance(1000);
    await expect(client.fetch(TRACK)).rejects.toMatchObject({ seconds: 119 });
  });

  it('isolates cooldown by effective key and rejects requests queued before a rate limit', async () => {
    let key = KEY;
    const { client, request } = clientWith(
      () => Response.json({}, { status: 429 }),
      () => key,
    );
    const results = await Promise.allSettled([client.fetch(TRACK), client.fetch('A'.repeat(22))]);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    key = 'sl_pk_other';
    await expect(client.fetch(TRACK)).rejects.toMatchObject({ code: 'wait' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('shares a probe already in flight while still checking completed cached responses again', async () => {
    const { client, request } = clientWith(() => Response.json({}));
    await Promise.all([client.checkKey(), client.fetch(TRACK), client.checkKey()]);
    expect(request).toHaveBeenCalledTimes(1);
    await client.checkKey();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('caps exponential backoff plus jitter at sixty seconds', async () => {
    const { client, advance } = clientWith(() => Response.json({}, { status: 429 }));
    for (const seconds of [1, 2, 4, 8, 16, 32, 60, 60]) {
      await expect(client.fetch(TRACK)).rejects.toMatchObject({ seconds });
      advance(seconds * 1000);
    }
  });
});
