<script lang="ts">
  import { onMount } from 'svelte';
  import type { VisualizationMode } from '@/render/visualization';
  import OptionSelect from '../components/OptionSelect.svelte';
  import Icon from '../icons/Icon.svelte';
  import { i18n } from '../i18n.svelte';
  import { formatTimecode, type EditorController } from './editorState.svelte';

  interface Props {
    editor: EditorController;
  }

  const SCRUB_MAX = 1000;
  const { editor }: Props = $props();
  const m = $derived(i18n.m.editor);
  const modes = ['standard', 'chroma'] as const;
  const modeOptions = $derived(modes.map((value) => ({ value, label: m.visualization[value] })));
  const dimensions = $derived(editor.previewDimensions);
  const aspect = $derived(dimensions.width / dimensions.height);

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let scrubbing = $state(false);
  let scrubValue = $state(0);

  const sliderValue = $derived(
    scrubbing
      ? scrubValue
      : Math.round((editor.offsetMs / Math.max(1, editor.durationMs)) * SCRUB_MAX),
  );

  onMount(() => {
    if (canvasEl) editor.attachCanvas(canvasEl);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== ' ' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, select, textarea, button, a')) {
        return;
      }
      event.preventDefault();
      void editor.togglePlaying();
    };
    window.addEventListener('keydown', onKeyDown);
    const onVisibility = () => {
      editor.setPreviewVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('visibilitychange', onVisibility);
      editor.detachCanvas();
    };
  });

  function onScrubInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    scrubbing = true;
    scrubValue = Number(input.value);
    editor.scrubTo((scrubValue / SCRUB_MAX) * editor.durationMs);
  }

  function onScrubCommit(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    scrubbing = false;
    editor.flushScrub((Number(input.value) / SCRUB_MAX) * editor.durationMs);
  }
</script>

<div class="stage">
  <div class="stage-controls">
    <OptionSelect
      label={m.visualization.mode}
      value={editor.visualization.mode}
      options={modeOptions}
      onchange={(mode: VisualizationMode) => {
        editor.setVisualization(mode);
      }}
    />
  </div>
  <div
    class="preview"
    class:pending={editor.previewPending}
    style:--preview-aspect={aspect}
    aria-label={m.previewLabel}
    aria-busy={editor.previewPending}
  >
    <canvas bind:this={canvasEl} width="540" height="960"></canvas>
    {#if editor.previewError}
      <div class="overlay" role="alert">{m.previewError}</div>
    {:else if editor.previewPending}
      <div class="overlay" aria-live="polite">{m.previewLoading}</div>
    {/if}
  </div>

  <div class="transport">
    <button
      type="button"
      class="play"
      aria-label={editor.playing ? m.pause : m.play}
      disabled={!editor.previewReady}
      onclick={() => void editor.togglePlaying()}
    >
      <Icon name={editor.playing ? 'pause' : 'play'} />
    </button>
    <input
      type="range"
      min="0"
      max={SCRUB_MAX}
      value={sliderValue}
      aria-label={m.scrubLabel}
      disabled={!editor.previewReady}
      oninput={onScrubInput}
      onchange={onScrubCommit}
    />
    <span class="tc">{formatTimecode(editor.offsetMs)} / {formatTimecode(editor.durationMs)}</span>
  </div>
</div>

<style>
  .stage {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
  }

  .stage-controls {
    width: min(100%, 12rem);
  }

  .preview {
    position: relative;
    width: min(100%, var(--preview-display-width, 360px));
    aspect-ratio: var(--preview-aspect);
    border-radius: var(--r-preview);
    overflow: hidden;
    background: var(--surface);
    outline: 1px solid var(--border);
    outline-offset: -1px;
    box-shadow: var(--shadow-palette);
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }

  .pending canvas {
    visibility: hidden;
  }

  .overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: var(--space-5);
    text-align: center;
    background: var(--scrim);
    color: var(--on-accent);
    font-size: var(--fs-sm);
  }

  .transport {
    display: grid;
    grid-template-columns: 40px minmax(0, 1fr) auto;
    gap: var(--space-3);
    align-items: center;
    width: min(100%, max(280px, var(--preview-display-width, 360px)));
  }

  .play {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: var(--r-pill);
    background: var(--surface);
    border: 1px solid var(--border);
    --icon-size: 18px;
  }

  .play:hover:not(:disabled) {
    background: var(--surface-2);
  }

  .play:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  input[type='range'] {
    width: 100%;
    min-width: 0;
    accent-color: var(--accent);
  }

  .tc {
    font-size: var(--fs-xs);
    color: var(--faint);
    font-variant-numeric: tabular-nums;
    min-width: 96px;
    text-align: right;
  }
</style>
