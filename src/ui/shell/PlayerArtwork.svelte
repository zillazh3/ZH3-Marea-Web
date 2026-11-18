<script lang="ts">
  import Cover from './Cover.svelte';

  let {
    tone,
    coverPngB64 = '',
    coverUrl = null,
  }: {
    tone: number;
    coverPngB64?: string;
    coverUrl?: string | null;
  } = $props();
  let failed = $state<string[]>([]);
  let loaded = $state('');
  const embedded = $derived(coverPngB64 ? `data:image/png;base64,${coverPngB64}` : '');
  const src = $derived(
    [embedded, coverUrl].find((value) => value && !failed.includes(value)) ?? '',
  );
</script>

<div class="artwork">
  {#if !src || loaded !== src}
    <Cover {tone} />
  {/if}
  {#if src}
    {#key src}
      <img
        {src}
        alt=""
        referrerpolicy="no-referrer"
        class:loaded={loaded === src}
        onload={(event) => {
          loaded = event.currentTarget.getAttribute('src') ?? '';
        }}
        onerror={(event) => {
          const source = event.currentTarget.getAttribute('src');
          if (source) failed = [...failed, source];
        }}
      />
    {/key}
  {/if}
</div>

<style>
  .artwork {
    position: relative;
    width: 100%;
    height: 100%;
    background: var(--surface-2);
  }
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    opacity: 0;
  }
  img.loaded {
    opacity: 1;
  }
</style>
