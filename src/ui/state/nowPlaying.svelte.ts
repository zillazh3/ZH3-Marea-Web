import type { NowPlayingPlayback, NowPlayingProvider } from '@/features/providers/nowPlaying';

let provider: NowPlayingProvider | null = null;
let current = $state.raw<NowPlayingPlayback | null>(null);
let loading = $state(false);

export const nowPlaying = {
  get available(): boolean {
    return provider !== null;
  },
  get current(): NowPlayingPlayback | null {
    return current;
  },
  get loading(): boolean {
    return loading;
  },
  setProvider(next: NowPlayingProvider | null): void {
    provider = next;
    if (!next) current = null;
  },
  async refresh(): Promise<void> {
    if (!provider) {
      current = null;
      return;
    }
    loading = true;
    try {
      current = await provider.fetchCurrent();
    } catch {
      // Non-fatal background refresh failure leaves previous metadata intact.
    } finally {
      loading = false;
    }
  },
};
