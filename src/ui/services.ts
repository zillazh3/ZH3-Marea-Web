import { ChainProvider } from '@/features/providers/chain';
import { DeezerCoverProvider } from '@/features/providers/deezer';
import { LrclibProvider } from '@/features/providers/lrclib';
import { SpicyLyricsProvider } from '@/features/providers/spicy';
import { CoverCache } from '@/features/storage/coverCache';
import { idbLyricsCache } from '@/features/storage/lyricsCache';
import { spicyKey } from './state/spicyKey.svelte';
import { i18n } from './i18n.svelte';
import { notifications } from './state/toasts.svelte';

// One instance of each provider for the whole app, so throttle and cache are shared.
export const lrclib = new LrclibProvider({ cache: idbLyricsCache });
export const spicy = new SpicyLyricsProvider({ key: () => spicyKey.value });
export const coverCache = new CoverCache();
export const coverProvider = new DeezerCoverProvider();
export const lyricsChain = new ChainProvider([spicy, lrclib], {
  onFailure(error) {
    if (error.service === 'Spicy Lyrics') {
      notifications.show(
        error.code === 'wait' ? i18n.m.toast.spicyLimited : i18n.m.toast.spicyUnavailable,
      );
    }
  },
});
