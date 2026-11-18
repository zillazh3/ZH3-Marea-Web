import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const legacy = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('@/features/storage/secrets', () => ({ secrets: legacy }));

let stored: Map<string, string>;
let storage: {
  getItem: ReturnType<typeof vi.fn>;
  setItem: ReturnType<typeof vi.fn>;
  removeItem: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_SPICY_LYRICS_PK', 'sl_pk_deployment');
  stored = new Map();
  storage = {
    getItem: vi.fn((key: string) => stored.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      stored.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      stored.delete(key);
    }),
  };
  vi.stubGlobal('localStorage', storage);
  legacy.get.mockReset().mockResolvedValue('');
  legacy.set.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Spicy public key override', () => {
  it('keeps the deployment default available without storing or exposing it as an override', async () => {
    const { spicyKey } = await import('./spicyKey.svelte');
    await spicyKey.load();
    expect(spicyKey.value).toBe('');
    expect(spicyKey.available).toBe(true);
    expect(stored.size).toBe(0);
  });

  it('saves only a valid public override and restores the default when cleared', async () => {
    const { spicyKey } = await import('./spicyKey.svelte');
    expect(await spicyKey.save(' sl_pk_override ')).toBe(true);
    expect(stored.get('spicyKey')).toBe('sl_pk_override');
    await expect(spicyKey.save(['sl', 'sk', 'private'].join('_'))).rejects.toMatchObject({
      code: 'spicySecretKey',
    });
    await expect(spicyKey.save('wrong')).rejects.toMatchObject({ code: 'spicyKeyInvalid' });
    expect(spicyKey.value).toBe('sl_pk_override');
    await spicyKey.save('');
    expect(spicyKey.value).toBe('');
    expect(spicyKey.available).toBe(true);
    expect(stored.has('spicyKey')).toBe(false);
  });

  it('migrates a valid legacy override and deletes the old record only after persistence', async () => {
    legacy.get.mockResolvedValue('sl_pk_legacy');
    legacy.set.mockImplementation(() => {
      expect(stored.get('spicyKey')).toBe('sl_pk_legacy');
      return Promise.resolve();
    });
    const { spicyKey } = await import('./spicyKey.svelte');
    await spicyKey.load();
    expect(spicyKey.value).toBe('sl_pk_legacy');
    expect(legacy.set).toHaveBeenCalledWith('spicyKey', '');
  });

  it('retains the session override and legacy record when storage is blocked', async () => {
    legacy.get.mockResolvedValue('sl_pk_legacy');
    storage.setItem.mockImplementation(() => {
      throw new Error('blocked');
    });
    const { spicyKey } = await import('./spicyKey.svelte');
    await spicyKey.load();
    expect(spicyKey.value).toBe('sl_pk_legacy');
    expect(legacy.set).not.toHaveBeenCalled();
    expect(await spicyKey.save('sl_pk_session')).toBe(false);
    expect(spicyKey.value).toBe('sl_pk_session');
  });

  it('ignores invalid stored and legacy values without making a key available', async () => {
    vi.stubEnv('VITE_SPICY_LYRICS_PK', '');
    stored.set('spicyKey', 'invalid');
    legacy.get.mockResolvedValue(['sl', 'sk', 'private'].join('_'));
    const { spicyKey } = await import('./spicyKey.svelte');
    await spicyKey.load();
    expect(spicyKey.value).toBe('');
    expect(spicyKey.available).toBe(false);
    expect(legacy.set).not.toHaveBeenCalled();
  });
});
