<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import { lyricsSyncQuality, type Lyrics } from '@/features/lyrics/model';
  import { lyricsProviderLabel } from '@/features/projects/reference';
  import type { CoverMatch } from '@/features/providers/cover';
  import { trackKind, type LrclibTrack } from '@/features/providers/lrclib';
  import { spicyResolvedIds } from '@/features/providers/spicy';
  import { parseTrackIdentifier, type ParsedTrackIdentifier } from '@/features/providers/trackId';
  import {
    enrichMissingTrackCover,
    fetchTrackMetadata,
    type TrackMetadata,
  } from '@/features/providers/trackMeta';
  import { cleanArtist, cleanTitle, groupTrackResults, matchKey } from '@/shared/trackNormalize';
  import { createFromIdentifier, createFromTrack } from '../actions';
  import Empty from '../components/Empty.svelte';
  import ScreenHead from '../components/ScreenHead.svelte';
  import { describeError } from '../errors';
  import { i18n } from '../i18n.svelte';
  import Icon from '../icons/Icon.svelte';
  import { coverProvider, lrclib, spicy } from '../services';
  import { coverEnricher } from '../state/coverEnricher.svelte';
  import {
    fallbackResult,
    lyricsPreview,
    SYNC_RANK,
    type LyricsPreviewResult,
  } from '../state/lyricsPreview.svelte';
  import { spicyKey } from '../state/spicyKey.svelte';
  import SearchResultRow from './SearchResultRow.svelte';

  /** Wait for a pause in typing so each keystroke does not become a request. */
  const DEBOUNCE_MS = 350;
  const MIN_QUERY_LENGTH = 2;

  interface LrclibItem {
    readonly source: 'lrclib';
    readonly key: string;
    readonly track: LrclibTrack;
    readonly title: string;
    readonly artist: string;
    readonly badgeKind: 'syllable' | 'line' | 'none';
  }

  interface LrclibGroup {
    readonly source: 'group';
    readonly key: string;
    readonly primary: LrclibItem;
    readonly variants: readonly LrclibItem[];
  }

  interface IdentifierItem {
    readonly source: 'identifier';
    readonly key: string;
    readonly identifier: ParsedTrackIdentifier;
    readonly lyrics: Lyrics;
    readonly meta: TrackMetadata | null;
    readonly badgeKind: 'syllable' | 'line' | 'static';
  }

  type SearchEntry = LrclibGroup | IdentifierItem;

  type Status =
    | { kind: 'idle' }
    | { kind: 'loading' }
    | { kind: 'done'; items: readonly SearchEntry[]; emptyHint?: string }
    | { kind: 'failed'; message: string; hint?: string };

  const m = $derived(i18n.m);
  let query = $state('');
  let status = $state.raw<Status>({ kind: 'idle' });
  /** Key of the track whose lyrics are being opened, so its button cannot be pressed twice. */
  let opening = $state<string | null>(null);
  const expandedGroups = new SvelteSet<string>();

  function pickListCover(match: CoverMatch | null | undefined): string | null {
    if (!match) return null;
    const hiDpi = typeof window !== 'undefined' && window.devicePixelRatio > 1.5;
    return hiDpi
      ? (match.coverBig ?? match.coverMedium ?? match.coverXl ?? match.coverSmall)
      : (match.coverMedium ?? match.coverBig ?? match.coverXl ?? match.coverSmall);
  }

  function buildGroups(found: readonly LrclibTrack[]): LrclibGroup[] {
    const items: LrclibItem[] = found.map((track) => ({
      source: 'lrclib',
      key: `lrc-${String(track.id)}`,
      track,
      title: cleanTitle(track.trackName, track.artistName),
      artist: cleanArtist(track.artistName),
      badgeKind: trackKind(track),
    }));
    return groupTrackResults(items, (item) => ({
      title: item.title,
      artist: item.artist,
      rank: SYNC_RANK[item.badgeKind],
    }))
      .sort((a, b) => SYNC_RANK[a.primary.badgeKind] - SYNC_RANK[b.primary.badgeKind])
      .map((group) => ({
        source: 'group',
        key: group.key,
        primary: group.primary,
        variants: group.variants,
      }));
  }

  $effect(() => {
    const text = query.trim();
    coverEnricher.resetForQuery();
    lyricsPreview.resetForQuery();
    expandedGroups.clear();

    const directId = parseTrackIdentifier(text);
    if (!directId && text.length < MIN_QUERY_LENGTH) {
      status = { kind: 'idle' };
      return;
    }
    status = { kind: 'loading' };
    let stale = false;
    const isStale = (): boolean => stale;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (directId) {
        const lyricsPromise = spicy.fetch({
          title: '',
          artist: '',
          trackId: directId.id,
          ...(directId.kind === 'spotify' ? { spotifyId: directId.id } : {}),
        });
        const initialMetaPromise =
          directId.kind === 'spotify' || directId.kind === 'apple_music'
            ? fetchTrackMetadata({ identifier: directId })
            : Promise.resolve(null);
        void Promise.all([lyricsPromise, initialMetaPromise]).then(
          async ([lyrics, initialMeta]) => {
            if (isStale()) return;
            if (!lyrics) {
              status = {
                kind: 'done',
                items: [],
                emptyHint: i18n.m.search.directNoLyrics,
              };
              return;
            }
            const resolvedIds = spicyResolvedIds(lyrics);
            const needsFollowup =
              Boolean(resolvedIds?.appleMusic && directId.kind !== 'apple_music') ||
              Boolean(resolvedIds?.spotify && directId.kind !== 'spotify') ||
              !initialMeta?.artist;
            const resolvedMeta = needsFollowup
              ? ((await fetchTrackMetadata({
                  identifier: directId,
                  lyrics,
                  ...(resolvedIds ? { resolvedIds } : {}),
                })) ?? initialMeta)
              : initialMeta;
            const meta = await enrichMissingTrackCover(
              resolvedMeta,
              coverProvider,
              controller.signal,
            );
            if (isStale()) return;
            status = {
              kind: 'done',
              items: [
                {
                  source: 'identifier',
                  key: `id-${directId.kind}-${directId.id}`,
                  identifier: directId,
                  lyrics,
                  meta,
                  badgeKind: lyricsSyncQuality(lyrics),
                },
              ],
            };
          },
          (error: unknown) => {
            if (!stale) {
              status = {
                kind: 'failed',
                message: describeError(i18n.m, error),
                hint: i18n.m.search.directFallbackHint,
              };
            }
          },
        );
        return;
      }

      lrclib.search(text).then(
        (found) => {
          if (stale) return;
          status = { kind: 'done', items: buildGroups(found) };
        },
        (error: unknown) => {
          if (!stale) status = { kind: 'failed', message: describeError(i18n.m, error) };
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      stale = true;
      controller.abort();
      clearTimeout(timer);
    };
  });

  function toggleGroup(key: string): void {
    if (expandedGroups.has(key)) expandedGroups.delete(key);
    else expandedGroups.add(key);
  }

  /** A Spicy preview is shared by every version of a song, so it only applies where it is no worse than that version's own LRCLIB timing. */
  function statusFor(
    preview: LyricsPreviewResult | undefined,
    lrcBadgeKind: LrclibItem['badgeKind'],
  ): LyricsPreviewResult {
    return preview?.provider === 'Spicy Lyrics' &&
      SYNC_RANK[preview.badgeKind] <= SYNC_RANK[lrcBadgeKind]
      ? preview
      : fallbackResult(lrcBadgeKind);
  }

  function requestRow(item: LrclibItem, groupKey: string): void {
    const coverQuery = {
      title: item.title,
      artist: item.artist,
      ...(item.track.duration > 0 ? { durationSec: Math.round(item.track.duration) } : {}),
    };
    const existingCover = coverEnricher.peek(groupKey);
    lyricsPreview.requestForRow(
      groupKey,
      { ...coverQuery, lrcBadgeKind: item.badgeKind },
      existingCover,
    );
    coverEnricher.requestVisible(coverQuery, groupKey);
  }

  async function createLrclib(item: LrclibItem, prefetchedSpicy?: Lyrics): Promise<void> {
    opening = item.key;
    await createFromTrack(item.track, prefetchedSpicy);
    opening = null;
  }

  async function createIdentifier(item: IdentifierItem): Promise<void> {
    opening = item.key;
    await createFromIdentifier(item.identifier, item.lyrics, item.meta);
    opening = null;
  }
</script>

<ScreenHead title={m.nav.search} subtitle={m.search.subtitle} />

<div class="search-box">
  <Icon name="search" />
  <input
    type="search"
    bind:value={query}
    placeholder={m.search.placeholder}
    aria-label={m.search.label}
    autocomplete="off"
  />
</div>

<div class="results" aria-live="polite">
  {#if status.kind === 'idle'}
    <p class="note">{m.search.prompt}</p>
  {:else if status.kind === 'loading'}
    <p class="note">{m.search.searching}</p>
  {:else if status.kind === 'failed'}
    <p class="note" role="alert">{status.message}</p>
    {#if status.hint}
      <p class="note">{status.hint}</p>
    {/if}
  {:else if status.items.length === 0}
    <Empty title={m.search.emptyTitle} hint={status.emptyHint ?? m.search.emptyHint} />
  {:else}
    {#each status.items as entry (entry.key)}
      {#if entry.source === 'identifier'}
        {@const title =
          entry.meta?.title ??
          m.search.directTitle(m.search.directKind[entry.identifier.kind], entry.identifier.id)}
        {@const artist =
          entry.meta?.artist ?? (entry.lyrics.credit || (entry.lyrics.attribution?.provider ?? ''))}
        <SearchResultRow
          {title}
          {artist}
          coverUrl={entry.meta?.coverUrl ?? null}
          badgeKind={entry.badgeKind}
          providerLabel={lyricsProviderLabel(entry.lyrics)}
          disabled={opening !== null}
          opening={opening === entry.key}
          onCreate={() => void createIdentifier(entry)}
        />
      {:else}
        {@const enriched = coverEnricher.peek(entry.key)}
        {@const preview = lyricsPreview.peek(entry.key)}
        {@const rowStatus = statusFor(preview, entry.primary.badgeKind)}
        {@const expanded = expandedGroups.has(entry.key)}
        <SearchResultRow
          title={entry.primary.title}
          artist={enriched?.artist ?? entry.primary.artist}
          coverUrl={pickListCover(enriched)}
          badgeKind={rowStatus.badgeKind}
          providerLabel={rowStatus.provider}
          disabled={opening !== null ||
            (rowStatus.badgeKind === 'none' &&
              (!spicyKey.available || entry.primary.track.instrumental))}
          opening={opening === entry.primary.key}
          disabledTitle={rowStatus.badgeKind === 'none' &&
          (!spicyKey.available || entry.primary.track.instrumental)
            ? m.search.noSyncedLyrics
            : undefined}
          moreVersionsCount={entry.variants.length}
          {expanded}
          onVisible={() => {
            requestRow(entry.primary, entry.key);
          }}
          onToggleVersions={() => {
            toggleGroup(entry.key);
          }}
          onCreate={() => void createLrclib(entry.primary, preview?.lyrics)}
        />
        {#if expanded}
          {#each entry.variants as variantItem (variantItem.key)}
            {@const variantKey = matchKey(variantItem.artist, variantItem.title)}
            {@const variantEnriched = coverEnricher.peek(variantKey)}
            {@const variantPreview = lyricsPreview.peek(variantKey)}
            {@const variantStatus = statusFor(variantPreview, variantItem.badgeKind)}
            <SearchResultRow
              variant
              title={variantItem.title}
              artist={variantEnriched?.artist ?? variantItem.artist}
              coverUrl={pickListCover(variantEnriched)}
              badgeKind={variantStatus.badgeKind}
              providerLabel={variantStatus.provider}
              disabled={opening !== null ||
                (variantStatus.badgeKind === 'none' &&
                  (!spicyKey.available || variantItem.track.instrumental))}
              opening={opening === variantItem.key}
              disabledTitle={variantStatus.badgeKind === 'none' &&
              (!spicyKey.available || variantItem.track.instrumental)
                ? m.search.noSyncedLyrics
                : undefined}
              onVisible={() => {
                requestRow(variantItem, variantKey);
              }}
              onCreate={() => void createLrclib(variantItem, variantPreview?.lyrics)}
            />
          {/each}
        {/if}
      {/if}
    {/each}
  {/if}
</div>

<style>
  .search-box {
    position: relative;
    max-width: 640px;
    margin-bottom: var(--space-4);
    color: var(--faint);
    --icon-size: 18px;
  }

  .search-box :global(.icon) {
    position: absolute;
    left: 14px;
    top: 50%;
    transform: translateY(-50%);
  }

  input {
    width: 100%;
    height: 46px;
    padding: 0 var(--space-3) 0 44px;
    border-radius: var(--r-card);
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--text);
    font-size: var(--fs-md);
    outline: none;
  }

  input:focus {
    border-color: var(--accent);
  }

  .results {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-width: 860px;
  }

  .note {
    color: var(--muted);
    padding: var(--space-3) 0;
  }
</style>
