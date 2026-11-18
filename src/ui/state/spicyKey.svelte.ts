import { secrets } from '@/features/storage/secrets';
import { getEffectiveSpicyKey, validateSpicyKey } from '@/features/providers/spicyLyricsClient';

// A copy of the stored key that the provider can read synchronously on every request.
let key = $state('');

function storedOverride(value: string): string {
  try {
    return validateSpicyKey(value);
  } catch {
    return '';
  }
}

function persist(value: string): boolean {
  try {
    if (value) localStorage.setItem('spicyKey', value);
    else localStorage.removeItem('spicyKey');
    return true;
  } catch {
    return false;
  }
}

async function clearLegacy(): Promise<void> {
  try {
    await secrets.set('spicyKey', '');
  } catch {
    // A failed cleanup must not discard a successfully saved override.
  }
}

export const spicyKey = {
  get value(): string {
    return key;
  },

  get available(): boolean {
    return getEffectiveSpicyKey(key) !== '';
  },

  async load(): Promise<void> {
    try {
      key = storedOverride(localStorage.getItem('spicyKey') ?? '');
      if (key) return;
    } catch {
      // A blocked store can still use a legacy override for this visit.
    }
    try {
      const legacy = storedOverride(await secrets.get('spicyKey'));
      if (legacy) {
        key = legacy;
        if (persist(key)) await clearLegacy();
      }
    } catch {
      // The deployment key remains available when browser storage is blocked.
    }
  },

  /** Keeps the key for this visit even when it cannot be stored, and reports whether it was. */
  async save(next: string): Promise<boolean> {
    key = validateSpicyKey(next);
    const saved = persist(key);
    if (saved) await clearLegacy();
    return saved;
  },
};
