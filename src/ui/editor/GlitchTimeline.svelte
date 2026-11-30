<script lang="ts">
  import { onMount } from 'svelte';
  import type { GlitchSpan } from '@/render/chroma/atmosphere-options';
  import { theme } from '../state/theme.svelte';

  interface Props {
    label: string;
    values: Float32Array;
    rate: number;
    detected: readonly GlitchSpan[];
    spans: readonly GlitchSpan[];
    editable: boolean;
    playhead: number;
    selected: number | null;
    onselect: (index: number | null) => void;
    onseek: (seconds: number) => void;
    onedit: (index: number, span: GlitchSpan) => void;
    onadd: (seconds: number) => void;
    onremove: (index: number) => void;
  }

  const {
    label,
    values,
    rate,
    detected,
    spans,
    editable,
    playhead,
    selected,
    onselect,
    onseek,
    onedit,
    onadd,
    onremove,
  }: Props = $props();
  const HEIGHT = 88;
  const TOP = 12;
  const BOTTOM = HEIGHT - 5;
  const MIN_LENGTH = 0.2;
  const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 120, 300];
  let canvas: HTMLCanvasElement | undefined = $state();
  let width = $state(0);
  let zoom = $state(1);
  let viewStart = $state(0);
  let draft = $state<GlitchSpan | null>(null);
  let dragging: {
    pointer: number;
    index: number | null;
    kind: 'seek' | 'move' | 'start' | 'end';
    original: GlitchSpan | null;
    grab: number;
  } | null = null;
  const duration = $derived(values.length / Math.max(rate, 1));
  const viewLength = $derived(Math.max(0.1, duration / zoom));
  const toX = (time: number) => ((time - viewStart) / viewLength) * width;
  const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, value));
  const snap = (value: number) => Math.round(value * 10) / 10;

  function timeAt(clientX: number): number {
    const box = canvas?.getBoundingClientRect();
    return box
      ? clamp(viewStart + ((clientX - box.left) / Math.max(1, box.width)) * viewLength, 0, duration)
      : 0;
  }

  function hit(time: number): { index: number; kind: 'move' | 'start' | 'end' } | null {
    if (!editable) return null;
    const edge =
      ((matchMedia('(pointer: coarse)').matches ? 10 : 5) * viewLength) / Math.max(1, width);
    const hits = spans
      .map((span, index) => ({ span, index }))
      .filter(({ span }) => time >= span[0] - edge && time <= span[1] + edge);
    for (const { span, index } of hits) {
      if (Math.abs(time - span[0]) <= edge) return { index, kind: 'start' };
      if (Math.abs(time - span[1]) <= edge) return { index, kind: 'end' };
    }
    hits.sort((a, b) => a.span[1] - a.span[0] - (b.span[1] - b.span[0]));
    return hits[0] ? { index: hits[0].index, kind: 'move' } : null;
  }

  function pointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !canvas || duration <= 0) return;
    canvas.focus({ preventScroll: true });
    const time = timeAt(event.clientX);
    const target = hit(time);
    const original = target ? (spans[target.index] ?? null) : null;
    onselect(target?.index ?? null);
    dragging = {
      pointer: event.pointerId,
      index: target?.index ?? null,
      kind: target?.kind ?? 'seek',
      original,
      grab: original ? time - original[0] : 0,
    };
    draft = original;
    canvas.setPointerCapture(event.pointerId);
    if (!target) onseek(time);
  }

  function pointerMove(event: PointerEvent): void {
    const time = timeAt(event.clientX);
    if (dragging?.pointer !== event.pointerId) {
      if (canvas) {
        const target = hit(time);
        canvas.style.cursor = target?.kind === 'move' ? 'grab' : target ? 'ew-resize' : 'crosshair';
      }
      return;
    }
    const { original, kind, grab } = dragging;
    if (!original) {
      onseek(time);
      return;
    }
    const [start, end, amount] = original;
    if (kind === 'move') {
      const length = end - start;
      const next = clamp(snap(time - grab), 0, Math.max(0, duration - length));
      draft = [next, Math.min(duration, snap(next + length)), amount];
    } else if (kind === 'start') {
      draft = [clamp(snap(time), 0, end - MIN_LENGTH), end, amount];
    } else {
      draft = [start, clamp(snap(time), start + MIN_LENGTH, duration), amount];
    }
  }

  function finish(event: PointerEvent, commit: boolean): void {
    if (dragging?.pointer !== event.pointerId) return;
    const { index, original } = dragging;
    const next = draft;
    dragging = null;
    draft = null;
    if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (
      commit &&
      index !== null &&
      next &&
      original &&
      (next[0] !== original[0] || next[1] !== original[1])
    )
      onedit(index, next);
  }

  function keydown(event: KeyboardEvent): void {
    const span = selected === null ? undefined : spans[selected];
    if ((event.key === 'Delete' || event.key === 'Backspace') && editable && selected !== null) {
      event.preventDefault();
      onremove(selected);
    } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && editable && spans.length) {
      event.preventDefault();
      onselect(
        clamp(
          (selected ?? (event.key === 'ArrowDown' ? -1 : spans.length)) +
            (event.key === 'ArrowDown' ? 1 : -1),
          0,
          spans.length - 1,
        ),
      );
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.ctrlKey ? 1 : 0.1);
      if (editable && span && selected !== null) {
        const [start, end, amount] = span;
        if (event.shiftKey)
          onedit(selected, [start, clamp(snap(end + delta), start + MIN_LENGTH, duration), amount]);
        else if (event.altKey)
          onedit(selected, [clamp(snap(start + delta), 0, end - MIN_LENGTH), end, amount]);
        else {
          const next = clamp(snap(start + delta), 0, Math.max(0, duration - (end - start)));
          onedit(selected, [next, Math.min(duration, snap(next + end - start)), amount]);
        }
      } else onseek(clamp(playhead + delta, 0, duration));
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      onseek(event.key === 'Home' ? 0 : duration);
    } else if ((event.key === 'Insert' || event.key === 'Enter') && editable) {
      event.preventDefault();
      onadd(playhead);
    }
  }

  function wheel(event: WheelEvent): void {
    if (duration <= 0) return;
    if (!event.ctrlKey && zoom === 1) return;
    event.preventDefault();
    const box = canvas?.getBoundingClientRect();
    if (!box) return;
    const fraction = clamp((event.clientX - box.left) / box.width, 0, 1);
    if (event.ctrlKey) {
      const anchor = viewStart + fraction * viewLength;
      zoom = clamp(zoom * (event.deltaY < 0 ? 1.25 : 0.8), 1, 20);
      viewStart = clamp(
        anchor - (fraction * duration) / zoom,
        0,
        Math.max(0, duration - duration / zoom),
      );
    } else {
      viewStart = clamp(
        viewStart + Math.sign(event.deltaY || event.deltaX) * viewLength * 0.1,
        0,
        Math.max(0, duration - viewLength),
      );
    }
  }

  onMount(() => {
    canvas?.addEventListener('wheel', wheel, { passive: false });
    return () => {
      canvas?.removeEventListener('wheel', wheel);
    };
  });

  $effect(() => {
    const total = duration;
    viewStart = clamp(viewStart, 0, Math.max(0, total - total / zoom));
  });

  const COLOR_NAMES = [
    '--surface-2',
    '--faint',
    '--muted',
    '--accent',
    '--accent-icon',
    '--text',
  ] as const;
  let palette: { theme: string; colors: Record<string, string> } | null = null;

  $effect(() => {
    const activeTheme = theme.resolved;
    const element = canvas;
    if (!element || width <= 0) return;
    element.dataset.theme = activeTheme;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    const bitmapWidth = Math.round(width * pixelRatio);
    const bitmapHeight = Math.round(HEIGHT * pixelRatio);
    if (element.width !== bitmapWidth) element.width = bitmapWidth;
    if (element.height !== bitmapHeight) element.height = bitmapHeight;
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    // The effect re-runs at playback rate through `playhead`; resolve theme colors only when the theme changes.
    if (palette?.theme !== activeTheme) {
      const style = getComputedStyle(element);
      palette = {
        theme: activeTheme,
        colors: Object.fromEntries(
          COLOR_NAMES.map((name) => [name, style.getPropertyValue(name).trim()]),
        ),
      };
    }
    const colors = palette.colors;
    const color = (name: (typeof COLOR_NAMES)[number]) => colors[name] ?? '';
    ctx.clearRect(0, 0, width, HEIGHT);
    ctx.fillStyle = color('--surface-2');
    ctx.fillRect(0, 0, width, HEIGHT);
    if (duration <= 0) return;
    const step = STEPS.find((value) => viewLength / value <= 12) ?? 300;
    ctx.strokeStyle = color('--faint');
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (
      let time = (Math.floor(viewStart / step) + 1) * step;
      time <= viewStart + viewLength;
      time += step
    ) {
      const x = toX(time);
      ctx.moveTo(x, TOP - 4);
      ctx.lineTo(x, TOP);
    }
    ctx.stroke();
    ctx.fillStyle = color('--faint');
    ctx.globalAlpha = 0.3;
    for (const [start, end] of detected)
      ctx.fillRect(toX(start), TOP, Math.max(1.5, toX(end) - toX(start)), BOTTOM - TOP);
    ctx.globalAlpha = 1;
    const first = Math.max(0, Math.floor(viewStart * rate) - 1);
    const last = Math.min(values.length, Math.ceil((viewStart + viewLength) * rate) + 2);
    const stride = Math.max(1, Math.floor((last - first) / Math.max(1, width)));
    ctx.beginPath();
    ctx.moveTo(toX(first / rate), BOTTOM);
    for (let i = first; i < last; i += stride)
      ctx.lineTo(toX(i / rate), BOTTOM - clamp(values[i] ?? 0, 0, 1) * (BOTTOM - TOP));
    ctx.lineTo(toX(Math.max(first, last - 1) / rate), BOTTOM);
    ctx.closePath();
    ctx.fillStyle = color('--muted');
    ctx.globalAlpha = 0.28;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color('--muted');
    ctx.stroke();
    for (const [index, saved] of spans.entries()) {
      const span = dragging?.index === index && draft ? draft : saved;
      const x = toX(span[0]);
      const spanWidth = Math.max(1.5, toX(span[1]) - x);
      ctx.fillStyle = color(editable ? '--accent' : '--faint');
      ctx.globalAlpha = (30 + 190 * span[2]) / 255;
      ctx.fillRect(x, TOP, spanWidth, BOTTOM - TOP);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color(index === selected && editable ? '--accent-icon' : '--accent');
      ctx.lineWidth = index === selected && editable ? 2.5 : 1;
      ctx.strokeRect(x, TOP, spanWidth, BOTTOM - TOP);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = color('--text');
    const x = toX(playhead);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, HEIGHT);
    ctx.stroke();
    if (zoom > 1) {
      ctx.strokeStyle = color('--faint');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo((width * viewStart) / Math.max(0.1, duration), HEIGHT - 2);
      ctx.lineTo((width * (viewStart + viewLength)) / Math.max(0.1, duration), HEIGHT - 2);
      ctx.stroke();
    }
  });
</script>

<div class="timeline" bind:clientWidth={width}>
  <canvas
    bind:this={canvas}
    role="slider"
    tabindex="0"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={duration}
    aria-valuenow={clamp(playhead, 0, duration)}
    aria-valuetext={`${playhead.toFixed(1)} / ${duration.toFixed(1)} s`}
    data-editable={editable}
    data-selected={selected ?? ''}
    data-zoom={zoom}
    onpointerdown={pointerDown}
    onpointermove={pointerMove}
    onpointerup={(event) => {
      finish(event, true);
    }}
    onpointercancel={(event) => {
      finish(event, false);
    }}
    onlostpointercapture={(event) => {
      finish(event, false);
    }}
    ondblclick={(event) => {
      if (editable && !hit(timeAt(event.clientX))) onadd(snap(timeAt(event.clientX)));
    }}
    oncontextmenu={(event) => {
      if (!editable) return;
      const target = hit(timeAt(event.clientX));
      if (!target) return;
      event.preventDefault();
      onremove(target.index);
    }}
    onkeydown={keydown}
  ></canvas>
</div>

<style>
  .timeline {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--r-ctl);
  }
  canvas {
    display: block;
    width: 100%;
    max-width: 100%;
    height: 88px;
    touch-action: pan-y;
    cursor: crosshair;
  }
  .timeline:focus-within {
    outline: 2px solid var(--accent-icon);
    outline-offset: 2px;
  }
</style>
