<script lang="ts">
  import type { LyricsProviderLabel } from '@/features/projects/reference';
  import { toneFor } from '@/features/storage/meta';
  import Badge from '../components/Badge.svelte';
  import Button from '../components/Button.svelte';
  import ProviderPill from '../components/ProviderPill.svelte';
  import { i18n } from '../i18n.svelte';
  import Cover from '../shell/Cover.svelte';

  interface Props {
    readonly title: string;
    readonly artist: string;
    readonly coverUrl: string | null;
    readonly badgeKind: 'syllable' | 'line' | 'static' | 'none';
    readonly providerLabel?: LyricsProviderLabel | undefined;
    readonly disabled: boolean;
    readonly opening: boolean;
    readonly disabledTitle?: string | undefined;
    readonly variant?: boolean;
    readonly moreVersionsCount?: number;
    readonly expanded?: boolean;
    readonly onVisible?: (() => void) | undefined;
    readonly onToggleVersions?: (() => void) | undefined;
    readonly onCreate: () => void;
  }

  const {
    title,
    artist,
    coverUrl,
    badgeKind,
    providerLabel,
    disabled,
    opening,
    disabledTitle,
    variant = false,
    moreVersionsCount = 0,
    expanded = false,
    onVisible,
    onToggleVersions,
    onCreate,
  }: Props = $props();

  const m = $derived(i18n.m);
  let loadedUrl = $state<string | null>(null);
  let failedUrl = $state<string | null>(null);
  const loaded = $derived(Boolean(coverUrl && loadedUrl === coverUrl && failedUrl !== coverUrl));

  function observeVisibility(node: HTMLElement): () => void {
    if (!onVisible) return () => undefined;
    if (typeof IntersectionObserver === 'undefined') {
      onVisible();
      return () => undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onVisible();
          observer.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }
</script>

<div class="result" class:variant {@attach observeVisibility}>
  <div class="art">
    <Cover tone={toneFor(title, artist)} />
    {#if coverUrl && failedUrl !== coverUrl}
      <img
        src={coverUrl}
        alt=""
        crossorigin="anonymous"
        class:loaded
        onload={() => {
          loadedUrl = coverUrl;
        }}
        onerror={() => {
          failedUrl = coverUrl;
        }}
      />
    {/if}
  </div>
  <div class="text">
    <div class="title">{title}</div>
    <div class="meta-line">
      <span class="artist">{artist}</span>
      {#if moreVersionsCount > 0 && onToggleVersions}
        <button
          type="button"
          class="versions-btn"
          aria-expanded={expanded}
          aria-label={m.search.toggleVersionsAria(moreVersionsCount, expanded)}
          onclick={onToggleVersions}
        >
          {m.search.moreVersions(moreVersionsCount)}
        </button>
      {/if}
    </div>
  </div>
  <div class="status">
    {#if providerLabel}<ProviderPill provider={providerLabel} />{/if}
    <Badge kind={badgeKind} label={m.search.kind[badgeKind]} />
  </div>
  <Button {disabled} title={disabledTitle} onclick={onCreate}>
    {opening ? m.search.fetching : m.search.createClip}
  </Button>
</div>

<style>
  .result {
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) auto auto;
    gap: 14px;
    align-items: center;
    padding: var(--space-2) 10px;
    border-radius: 12px;
  }

  .result.variant {
    margin-left: var(--space-5);
    padding-left: var(--space-3);
    border-left: 2px solid var(--border);
    border-radius: 0 12px 12px 0;
  }

  .result:hover {
    background: var(--hover);
  }

  .art {
    position: relative;
    width: 48px;
    height: 48px;
    border-radius: 8px;
    overflow: hidden;
    flex: none;
  }

  .art img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    opacity: 0;
    transition: opacity 220ms ease;
    pointer-events: none;
  }

  .art img.loaded {
    opacity: 1;
  }

  @media (prefers-reduced-motion: reduce) {
    .art img {
      transition: none;
    }
  }

  .text {
    min-width: 0;
  }

  .title {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .meta-line {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }

  .artist {
    font-size: var(--fs-sm);
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .versions-btn {
    flex: none;
    font-size: var(--fs-xs);
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-pill);
    padding: 1px 8px;
    line-height: 1.5;
  }

  .versions-btn:hover {
    color: var(--text);
    background: var(--hover);
    border-color: var(--accent-icon);
  }

  .status {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
  }

  /* Narrow screens keep the provider and sync badges, on their own line under the title. */
  @media (max-width: 760px) {
    .result {
      grid-template-columns: 48px minmax(0, 1fr) auto;
      row-gap: var(--space-1);
    }

    .status {
      grid-column: 2 / -1;
      grid-row: 2;
      flex-wrap: wrap;
    }
  }
</style>
