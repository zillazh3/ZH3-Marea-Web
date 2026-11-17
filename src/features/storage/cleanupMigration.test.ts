import { describe, expect, it, vi } from 'vitest';
import { loadPreferences, PREFERENCES_KEY } from '@/features/preferences/preferences';
import {
  CURRENT_STORAGE_MIGRATION_VERSION,
  LEGACY_SPOTIFY_SECRET_KEYS,
  LEGACY_SPOTIFY_SESSION_KEY,
  runWebStorageMigrations,
  scrubLegacySpotifySecrets,
  STORAGE_MIGRATION_VERSION_KEY,
} from './cleanupMigration';
import type { AppDb } from './db';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

function fakeSecretsDb(initial: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial));
  const tx = {
    done: Promise.resolve(),
    objectStore() {
      return {
        delete: (key: string) => {
          map.delete(key);
          return Promise.resolve();
        },
      };
    },
  };
  return {
    map,
    db: { transaction: vi.fn(() => tx) } as unknown as AppDb,
  };
}

describe('one-time Spotify storage migration', () => {
  it('deletes all legacy Spotify secrets from IndexedDB while keeping unrelated keys', async () => {
    const { map, db } = fakeSecretsDb({
      spicyKey: 'sl_pk_user',
      spotifyClientId: 'old-client-id',
      spotifyRefreshToken: 'old-refresh',
      spotifyToken: '{"accessToken":"old","refreshToken":"old"}',
    });

    await scrubLegacySpotifySecrets(db);

    for (const key of LEGACY_SPOTIFY_SECRET_KEYS) {
      expect(map.has(key)).toBe(false);
    }
    expect(map.get('spicyKey')).toBe('sl_pk_user');
  });

  it('clears session/local Spotify entries once and marks the migration version', () => {
    const local = memoryStorage({
      'zh3marea.spotify.cache': 'stale',
      [PREFERENCES_KEY]: JSON.stringify({ theme: 'light', spotifyConnected: true }),
      spicyKey: 'sl_pk_user',
    });
    const session = memoryStorage({
      [LEGACY_SPOTIFY_SESSION_KEY]: '{"verifier":"v"}',
      'zh3marea.other': 'keep',
    });

    runWebStorageMigrations({ localStorage: local, sessionStorage: session });

    expect(local.getItem('zh3marea.spotify.cache')).toBeNull();
    expect(session.getItem(LEGACY_SPOTIFY_SESSION_KEY)).toBeNull();
    expect(session.getItem('zh3marea.other')).toBe('keep');
    expect(local.getItem('spicyKey')).toBe('sl_pk_user');
    expect(local.getItem(STORAGE_MIGRATION_VERSION_KEY)).toBe(
      String(CURRENT_STORAGE_MIGRATION_VERSION),
    );

    // Old preferences with removed keys still load without errors.
    expect(loadPreferences(local)).toMatchObject({ theme: 'light' });

    // Re-running after version is recorded is a no-op.
    session.setItem(LEGACY_SPOTIFY_SESSION_KEY, 'should-not-run-again');
    runWebStorageMigrations({ localStorage: local, sessionStorage: session });
    expect(session.getItem(LEGACY_SPOTIFY_SESSION_KEY)).toBe('should-not-run-again');
  });
});
