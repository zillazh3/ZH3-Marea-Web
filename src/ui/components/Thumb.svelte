<script lang="ts">
  import { rgbToHex } from '@/features/presets/schema';
  import { projectMeta, type ProjectMeta } from '@/features/storage/meta';
  import { projectStore } from '@/features/storage/projects';
  import type { Rgb } from '@/render/style';
  import { decodeCoverPng } from '@/shared/imageSize';
  import { i18n } from '../i18n.svelte';
  import Cover from '../shell/Cover.svelte';

  interface Props {
    item: ProjectMeta;
  }

  const { item }: Props = $props();
  const projectId = $derived(item.id);
  const revision = $derived(item.updatedAt);
  const needsLook = $derived(!item.previewLook);
  const needsArtwork = $derived(item.previewLook?.hasArtwork ?? true);
  let visible = $state(false);
  let local = $state.raw<{
    id: string;
    revision: number;
    artwork: string | null;
    meta: ProjectMeta | null;
  } | null>(null);
  let loadedArtwork = $state<string | null>(null);
  const current = $derived(local?.id === projectId && local.revision === revision ? local : null);
  const artwork = $derived(current?.artwork);
  const look = $derived(current?.meta?.previewLook ?? item.previewLook);
  const lines = $derived(
    (current?.meta?.preview ?? item.preview).filter((line) => line.trim()).slice(0, 3),
  );
  const active = $derived(lines.length === 3 ? 1 : 0);
  const title = $derived(item.title.trim() || i18n.m.editor.untitled);
  const ink: Rgb = $derived(look?.textRgb ?? [255, 255, 255]);
  const coverVeil = $derived(look?.veil ?? 0.22);
  const focalVeil = $derived(contrastVeil(ink, coverVeil));

  function observeVisibility(node: HTMLElement): (() => void) | undefined {
    if (typeof IntersectionObserver === 'undefined') {
      visible = true;
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        visible = true;
        observer.disconnect();
      },
      { rootMargin: '120px' },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }

  $effect(() => {
    if (!visible || (!needsLook && !needsArtwork)) return;
    const id = projectId;
    const updatedAt = revision;
    const deriveLook = needsLook;
    let cancelled = false;
    let url: string | null = null;
    void projectStore
      .load(id)
      .then((project) => {
        if (cancelled || !project) return;
        const meta = deriveLook ? projectMeta(project, id, updatedAt) : null;
        const bytes = decodeCoverPng(project.coverPngB64);
        if (bytes) url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
        local = { id, revision: updatedAt, artwork: url, meta };
      })
      .catch(() => {
        // The light record still renders if its project file is missing or unreadable.
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  });

  /** Keep the saved ink readable even over a white or black cover. */
  function contrastVeil(rgb: Rgb, coverVeil: number): string {
    const linear = (channel: number) => {
      const srgb = channel / 255;
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    };
    const luminance = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
    const dark = luminance >= 0.179;
    const limit = dark ? (luminance + 0.05) / 4.5 - 0.05 : (luminance + 0.05) * 4.5 - 0.05;
    const srgb = limit <= 0.0031308 ? limit * 12.92 : 1.055 * limit ** (1 / 2.4) - 0.055;
    const brightest = 1 - Math.min(coverVeil, 0.45);
    const opacity = Math.min(1, Math.max(0.25, (dark ? 1 - srgb / brightest : srgb) + 0.03));
    const token = dark ? '--thumb-veil-dark' : '--thumb-veil-light';
    return `color-mix(in srgb, var(${token}) ${String(opacity * 100)}%, transparent)`;
  }
</script>

<span
  class="thumb"
  style:--ink={rgbToHex(ink)}
  style:--focal-veil={focalVeil}
  style:--anchor={`${String((look?.align ?? 0.35) * 100)}%`}
  style:--font-size={`${String((look?.fontFrac ?? 0.066) * 150)}cqw`}
  style:--cover-blur={`${String(Math.min(8, (look?.blur ?? 1) * 2))}px`}
  style:--cover-veil={`${String(coverVeil * 100)}%`}
  style:--cover-saturation={look?.saturation ?? 1.3}
  {@attach needsLook || needsArtwork ? observeVisibility : null}
>
  <span class="bg" aria-hidden="true"><Cover tone={item.tone} /></span>
  {#if artwork}
    {#key artwork}
      <img
        class="artwork"
        class:loaded={loadedArtwork === artwork}
        src={artwork}
        alt=""
        decoding="async"
        onload={(event) => {
          const src = event.currentTarget.getAttribute('src');
          if (src && local?.artwork === src) loadedArtwork = src;
        }}
      />
    {/key}
  {/if}
  <span class="veil" aria-hidden="true"></span>
  <span class="lines" class:fallback={!lines.length}>
    {#each lines as line, index (index)}
      {#if index === active}
        <b dir="auto">{line}</b>
      {:else}
        <span class="context" dir="auto">{line}</span>
      {/if}
    {:else}
      <b dir="auto">{title}</b>
    {/each}
  </span>
</span>

<style>
  .thumb {
    position: relative;
    isolation: isolate;
    display: block;
    width: 100%;
    aspect-ratio: 9 / 16;
    container-type: inline-size;
    border-radius: var(--r-ctl);
    overflow: hidden;
    font-family: var(--font);
    text-align: start;
  }

  .bg {
    position: absolute;
    inset: -20%;
    filter: blur(14px) saturate(120%);
    opacity: 0.85;
  }

  .artwork {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    filter: blur(var(--cover-blur)) saturate(var(--cover-saturation));
    opacity: 0;
  }

  .artwork.loaded {
    opacity: 0.85;
  }

  .veil {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--thumb-veil-dark) var(--cover-veil), transparent),
      var(--thumb-veil-bottom)
    );
  }

  .lines {
    position: absolute;
    inset-inline: 10%;
    top: clamp(30%, var(--anchor), 70%);
    translate: 0 -50%;
    display: flex;
    flex-direction: column;
    gap: 0.35em;
    font-size: clamp(0.875rem, var(--font-size), 1.75rem);
    line-height: 1.14;
    color: var(--ink);
    isolation: isolate;
  }

  .lines::before {
    position: absolute;
    z-index: -1;
    inset: -95% -13%;
    content: '';
    background: linear-gradient(transparent, var(--focal-veil) 31% 69%, transparent);
  }

  .lines b {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow-wrap: anywhere;
    font-weight: 760;
    letter-spacing: -0.02em;
  }

  .context {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.76em;
    font-weight: 500;
  }

  .fallback {
    top: 72%;
  }
</style>
