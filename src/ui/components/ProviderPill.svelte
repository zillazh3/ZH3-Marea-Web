<script lang="ts">
  import type { LyricsProviderLabel } from '@/features/projects/reference';
  import { i18n } from '../i18n.svelte';

  interface Props {
    provider: LyricsProviderLabel;
  }

  const { provider }: Props = $props();

  const m = $derived(i18n.m);
  const spicy = $derived(provider === 'Spicy Lyrics');
</script>

<span class="provider" class:spicy>
  {provider}
  <span class="role">{spicy ? m.search.providerRole.primary : m.search.providerRole.fallback}</span>
</span>

<style>
  .provider {
    font-size: var(--fs-xs);
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-pill);
    padding: 1px 8px;
    line-height: 1.5;
    white-space: nowrap;
  }

  .provider.spicy {
    color: var(--ok);
    border-color: var(--ok);
  }

  .role {
    color: var(--faint);
  }
</style>
