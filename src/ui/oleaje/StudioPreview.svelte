<script lang="ts">
  import { onMount } from 'svelte';
  import type { Line } from '@/engine/lyrics';
  import { defaultParams } from '@/engine/params';
  import type { KineticParams } from '@/engine/kinetic/params';
  import { PreviewClient } from '@/render/previewClient';
  import { defaultStyle } from '@/render/style';
  import { buildFxPlan } from '@/features/wordfx/plan';
  import { buildKineticPlan } from '@/features/wordfx/kineticPlan';
  import type { OleajeStore } from '@/features/kinetic/store';
  import Button from '../components/Button.svelte';
  import { i18n } from '../i18n.svelte';

  const WIDTH = 540;
  const HEIGHT = 960;
  const {
    params,
    text,
    line,
    store,
    coverBytes,
  }: {
    params: KineticParams;
    text: string;
    line?: Line | undefined;
    store: OleajeStore;
    coverBytes: Uint8Array | null;
  } = $props();
  let canvas: HTMLCanvasElement;
  let client = $state.raw<PreviewClient | null>(null);
  let initialized = $state(false);
  let ready = $state(false);
  let error = $state(false);
  let playing = $state(false);
  let offset = $state(0);
  let revision = 0;
  let configuredSample: Line | null = null;
  const es = $derived(i18n.locale === 'es-MX');
  const sample = $derived.by((): Line => {
    if (line) return $state.snapshot(line);
    const words = (text.trim() || 'Marea de luz').split(/\s+/).slice(0, 12);
    return {
      start: 1500,
      end: 1500 + words.length * 450,
      agent: 'v1',
      bg: [],
      approx: false,
      syllables: words.map((word, i) => ({
        text: word,
        begin: 1500 + i * 450,
        end: 1950 + i * 450,
        wordEnd: true,
      })),
    };
  });
  const lyrics = $derived({ lines: [sample] });
  const fxPlan = $derived(buildFxPlan(lyrics, { trackId: 'studio' }));
  const start = $derived(Math.max(0, sample.start - 1500));
  const duration = $derived(sample.end + 2500 - start);

  function reportError(cause: unknown): void {
    console.error('Oleaje preview failed', cause);
    error = true;
    playing = false;
  }

  onMount(() => {
    try {
      client = new PreviewClient(canvas, WIDTH, HEIGHT, {
        onReady: () => {
          initialized = true;
        },
        onError: reportError,
        onPosition: (position) => {
          ready = true;
          offset = position.offsetMs;
        },
      });
    } catch (cause) {
      reportError(cause);
    }
    return () => {
      client?.dispose();
      client = null;
    };
  });
  const reduceMotion =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  $effect(() => {
    if (!initialized || !client) return;
    const active = client;
    // Read every input now so the effect tracks them; build and send once per frame, not once per slider tick.
    const draft = $state.snapshot(params);
    const current = $state.snapshot(store);
    const cover = coverBytes;
    const currentSample = sample;
    const frame = requestAnimationFrame(() => {
      const changed = currentSample !== configuredSample;
      if (changed) {
        configuredSample = currentSample;
        revision += 1;
        ready = false;
      }
      const preset = {
        id: 'studio-draft',
        name: 'Studio',
        description: '',
        builtin: false,
        params: draft,
      };
      try {
        const plan = buildKineticPlan(lyrics, fxPlan, preset.id, 'studio', {
          store: { ...current, presets: [preset, ...current.presets] },
        });
        active.configure({
          projectRevision: revision,
          width: WIDTH,
          height: HEIGHT,
          lyrics,
          fxPlan,
          coverBytes: cover,
          demoCoverLabel: !cover,
          params: { ...defaultParams(), reduce: reduceMotion?.matches ?? false },
          style: defaultStyle(),
          rangeStartMs: start,
          rangeEndMs: start + duration,
          visualization: { mode: 'standard', kinetic: plan },
        });
        if (changed) {
          active.setPlaying(true, 'solo', 0);
          playing = true;
        }
      } catch (cause) {
        reportError(cause);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  });
</script>

<svelte:document
  onvisibilitychange={() => {
    client?.setVisible(!document.hidden, offset);
  }}
/>

<div class="preview" aria-busy={!ready && !error}>
  <canvas
    bind:this={canvas}
    width={WIDTH}
    height={HEIGHT}
    aria-label={es ? 'Vista previa de Oleaje' : 'Oleaje preview'}
  ></canvas>
  {#if error}<p role="alert">
      {es
        ? 'No se pudo iniciar la vista previa. Recarga para volver a intentar.'
        : 'Preview could not start. Reload to try again.'}
    </p>
  {:else if !ready}<p>{es ? 'Preparando vista previa…' : 'Preparing preview…'}</p>{/if}
</div>
<div class="transport">
  <Button
    disabled={!ready || error}
    onclick={() => {
      playing = !playing;
      client?.setPlaying(playing, 'solo', offset);
    }}>{playing ? (es ? 'Pausar' : 'Pause') : es ? 'Reproducir' : 'Play'}</Button
  >
  <Button
    disabled={!ready || error}
    onclick={() => {
      offset = 0;
      client?.seek(0);
    }}>{es ? 'Reiniciar' : 'Restart'}</Button
  >
  <input
    type="range"
    min="0"
    max={duration}
    step="10"
    value={offset}
    disabled={!ready || error}
    aria-label={es ? 'Posición de vista previa' : 'Preview position'}
    oninput={(event) => {
      offset = Number(event.currentTarget.value);
      client?.seek(offset);
    }}
  />
</div>

<style>
  .preview {
    position: relative;
    width: 100%;
    max-width: min(360px, max(220px, 35svh));
    margin: auto;
    aspect-ratio: 9 / 16;
    background: var(--bg);
    border-radius: var(--r-card);
    overflow: hidden;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  p {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    padding: 24px;
    text-align: center;
    background: var(--bg);
    color: var(--muted);
  }
  .transport {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    flex-wrap: wrap;
  }
  input {
    flex: 1;
    min-width: 80px;
    accent-color: var(--accent);
  }
</style>
