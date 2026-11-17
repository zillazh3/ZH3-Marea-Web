import type { AppDb } from './db';

export const STORAGE_MIGRATION_VERSION_KEY = 'zh3marea.storageMigrationVersion';
export const CURRENT_STORAGE_MIGRATION_VERSION = 1;

export const LEGACY_SPOTIFY_SECRET_KEYS = [
  'spotifyClientId',
  'spotifyRefreshToken',
  'spotifyToken',
] as const;

export const LEGACY_SPOTIFY_SESSION_KEY = 'zh3marea.spotify.pkce';

function clearStoragePrefix(storage: Storage | undefined, prefix: string): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage access blocked (e.g. private browsing).
  }
}

/** Removes any persisted Spotify Client ID, refresh token, or legacy access token from IndexedDB `secrets`. */
export async function scrubLegacySpotifySecrets(db: AppDb): Promise<void> {
  const tx = db.transaction('secrets', 'readwrite');
  const store = tx.objectStore('secrets');
  await Promise.all(LEGACY_SPOTIFY_SECRET_KEYS.map((key) => store.delete(key)));
  await tx.done;
}

export interface WebStorageMigrationEnv {
  readonly localStorage?: Storage;
  readonly sessionStorage?: Storage;
}

/**
 * One-time versioned cleanup for browser Web Storage (`localStorage` and `sessionStorage`).
 * Safe to call repeatedly; once version 1 is recorded, it becomes a no-op.
 */
export function runWebStorageMigrations(env: WebStorageMigrationEnv = globalThis): void {
  const local = env.localStorage;
  const session = env.sessionStorage;
  let current = 0;
  try {
    const raw = local?.getItem(STORAGE_MIGRATION_VERSION_KEY) ?? '';
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) current = parsed;
  } catch {
    // Storage blocked; still attempt session cleanup safely.
  }

  if (current >= CURRENT_STORAGE_MIGRATION_VERSION) return;

  try {
    session?.removeItem(LEGACY_SPOTIFY_SESSION_KEY);
  } catch {
    // Ignore blocked sessionStorage.
  }
  clearStoragePrefix(session, 'zh3marea.spotify.');
  clearStoragePrefix(local, 'zh3marea.spotify.');

  try {
    local?.setItem(STORAGE_MIGRATION_VERSION_KEY, String(CURRENT_STORAGE_MIGRATION_VERSION));
  } catch {
    // Ignore quota/private-mode errors on version marker write.
  }
}
