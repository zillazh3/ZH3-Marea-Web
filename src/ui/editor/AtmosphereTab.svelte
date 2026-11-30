<script lang="ts">
  import type { Rgb } from '@/engine/wordfx/fxtypes';
  import { MOOD_RECIPES } from '@/render/chroma/atmosphere';
  import {
    DEFAULT_ATMOSPHERE,
    FX_IDS,
    type AtmosphereOptions,
    type GlitchSpan,
  } from '@/render/chroma/atmosphere-options';
  import { autoGlitchSpans, INTENSITY_RATE } from '@/render/chroma/intensity';
  import { MOODS } from '@/render/chroma/mood';
  import OptionSelect from '../components/OptionSelect.svelte';
  import Switch from '../components/Switch.svelte';
  import { i18n } from '../i18n.svelte';
  import GlitchTimeline from './GlitchTimeline.svelte';
  import type { EditorController } from './editorState.svelte';

  const { editor }: { editor: EditorController } = $props();
  const seedInput = $props.id();
  const m = $derived(
    i18n.locale === 'en'
      ? {
          sky: 'Semantic sky',
          enable: 'Enable the semantic sky',
          detected: 'Detected mood',
          mood: 'Mood',
          seed: 'Seed',
          autoSeed: 'Auto (from the song)',
          randomize: 'Randomize',
          density: 'Star density',
          intensity: 'Intensity',
          links: 'Connect stars into constellations',
          star: 'Star color',
          fxColor: 'Effect color',
          auto: 'Auto',
          autoFx: 'Use the mood’s effects',
          glitch: 'Lyric glitch',
          off: 'Off',
          detectedSpans: 'Auto (where the song gets intense)',
          custom: 'Custom spans',
          amount: 'Amount',
          copyDetected: 'Edit detected spans',
          detectSpans: 'Detect',
          addSpan: 'Add at playhead',
          clearSpans: 'Clear spans',
          timeline: 'Glitch timeline',
          audioIntensity: 'Intensity from the audio file',
          estimatedIntensity: 'Intensity estimated from the lyrics',
          timelineHint: 'Drag the blue spans or their edges. Double-click to add a span.',
          start: 'Start (s)',
          end: 'End (s)',
          seek: 'Go to start',
          remove: 'Remove',
          echo: 'Backing vocals',
          enableEcho: 'Show backing vocals as an echo',
          vhs: 'VHS',
          enableVhs: 'Enable the VHS look',
          reset: 'Reset atmosphere',
          moods: {
            auto: 'Automatic (detected)',
            stellar: 'Stellar',
            love: 'Love',
            fire: 'Fire',
            rain: 'Rain',
            void: 'Void',
            memory: 'Memory',
            freedom: 'Freedom',
            euphoria: 'Euphoria',
          },
          effects: {
            sparkles: 'Sparkles',
            shooting: 'Shooting stars',
            embers: 'Embers',
            rain: 'Rain',
            bokeh: 'Bokeh',
            aurora: 'Aurora',
            orbits: 'Orbits',
            wind: 'Wind',
            dust: 'Dust',
            pulse: 'Pulse',
          },
        }
      : {
          sky: 'Cielo semántico',
          enable: 'Activar el cielo semántico',
          detected: 'Ánimo detectado',
          mood: 'Ánimo',
          seed: 'Semilla',
          autoSeed: 'Auto (de la canción)',
          randomize: 'Aleatoria',
          density: 'Densidad de estrellas',
          intensity: 'Intensidad',
          links: 'Conectar estrellas en constelaciones',
          star: 'Color de estrellas',
          fxColor: 'Color de efectos',
          auto: 'Auto',
          autoFx: 'Usar los efectos del ánimo',
          glitch: 'Distorsión de letras',
          off: 'Desactivada',
          detectedSpans: 'Automática (en las partes más intensas)',
          custom: 'Tramos personalizados',
          amount: 'Cantidad',
          copyDetected: 'Editar tramos detectados',
          detectSpans: 'Detectar',
          addSpan: 'Añadir en el cursor',
          clearSpans: 'Borrar tramos',
          timeline: 'Línea de tiempo de distorsión',
          audioIntensity: 'Intensidad del archivo de audio',
          estimatedIntensity: 'Intensidad estimada a partir de la letra',
          timelineHint: 'Arrastra los tramos azules o sus bordes. Haz doble clic para añadir uno.',
          start: 'Inicio (s)',
          end: 'Fin (s)',
          seek: 'Ir al inicio',
          remove: 'Quitar',
          echo: 'Voces de fondo',
          enableEcho: 'Mostrar las voces de fondo como eco',
          vhs: 'VHS',
          enableVhs: 'Activar el aspecto VHS',
          reset: 'Restablecer atmósfera',
          moods: {
            auto: 'Automático (detectado)',
            stellar: 'Estelar',
            love: 'Amor',
            fire: 'Fuego',
            rain: 'Lluvia',
            void: 'Vacío',
            memory: 'Recuerdo',
            freedom: 'Libertad',
            euphoria: 'Euforia',
          },
          effects: {
            sparkles: 'Destellos',
            shooting: 'Estrellas fugaces',
            embers: 'Brasas',
            rain: 'Lluvia',
            bokeh: 'Bokeh',
            aurora: 'Aurora',
            orbits: 'Órbitas',
            wind: 'Viento',
            dust: 'Polvo',
            pulse: 'Pulso',
          },
        },
  );
  const options = $derived(editor.visualization.atmosphere);
  const intensity = $derived(options.glitch === 'off' ? null : editor.atmosphereIntensity);
  const detectedSpans = $derived(
    intensity ? autoGlitchSpans(intensity.values, options.glitch_amount) : [],
  );
  const timelineEnd = $derived(
    Math.min(36000, Math.floor(((intensity?.values.length ?? 0) / INTENSITY_RATE) * 10) / 10),
  );
  let selection = $state<number | null>(null);
  const selectedSpan = $derived(selection === null ? undefined : options.glitch_spans[selection]);
  const moodOptions = $derived(
    (['auto', ...MOODS] as const).map((value) => ({ value, label: m.moods[value] })),
  );
  const detectedMood = $derived(editor.detectedAtmosphereMood);
  const moodSummary = $derived.by(() => {
    const percent = new Intl.NumberFormat(i18n.locale, {
      style: 'percent',
      maximumFractionDigits: 0,
    });
    return (
      detectedMood.shares
        .slice(0, 3)
        .map(({ mood, share }) => `${m.moods[mood]} ${percent.format(share)}`)
        .join(' · ') || m.moods[detectedMood.top]
    );
  });
  const glitchOptions = $derived([
    { value: 'off', label: m.off },
    { value: 'auto', label: m.detectedSpans },
    { value: 'custom', label: m.custom },
  ] as const);
  type Amount = 'density' | 'intensity' | 'glitch_amount' | 'echo_amount' | 'vhs_amount';
  type Toggle = 'enabled' | 'links' | 'echo' | 'vhs';
  type Color = 'star_color' | 'fx_color';

  function colorHex(rgb: Rgb | null): string {
    return `#${(rgb ?? [255, 255, 255]).map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  }

  function setColor(key: Color, value: string): void {
    const rgb: Rgb = [
      Number.parseInt(value.slice(1, 3), 16),
      Number.parseInt(value.slice(3, 5), 16),
      Number.parseInt(value.slice(5, 7), 16),
    ];
    editor.setAtmosphere({ [key]: rgb });
  }

  function randomize(): void {
    const seed = ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % 999999) + 1;
    editor.setAtmosphere({ seed });
  }

  function snap(time: number): number {
    return Math.round(time * 10) / 10;
  }

  function saveSpans(spans: GlitchSpan[], focus?: GlitchSpan): void {
    editor.setAtmosphere({ glitch: 'custom', glitch_spans: spans });
    const index = focus
      ? editor.visualization.atmosphere.glitch_spans.findIndex(
          ([start, end, amount]) => start === focus[0] && end === focus[1] && amount === focus[2],
        )
      : -1;
    selection = index >= 0 ? index : null;
  }

  function addSpan(seconds: number): void {
    if (options.glitch_spans.length >= 200 || timelineEnd < 0.2) return;
    const length = Math.min(timelineEnd, 4);
    const start = Math.max(0, Math.min(snap(timelineEnd - length), snap(seconds)));
    const span: GlitchSpan = [start, snap(start + length), 0.6];
    saveSpans([...options.glitch_spans, span], span);
  }

  function copyDetected(): void {
    const spans = detectedSpans.map(([start, end, amount]): GlitchSpan => [
      start,
      end,
      Math.round(amount * 1000) / 1000,
    ]);
    saveSpans(spans, spans[0]);
  }

  function replaceSpan(index: number, span: GlitchSpan): void {
    saveSpans(
      options.glitch_spans.map((item, i) => (i === index ? span : item)),
      span,
    );
  }

  function removeSpan(index: number): void {
    saveSpans(options.glitch_spans.filter((_, i) => i !== index));
  }

  function editSpanField(field: number, value: number): void {
    if (selection === null || !selectedSpan || !Number.isFinite(value)) return;
    const [start, end, amount] = selectedSpan;
    const maxEnd = timelineEnd >= 0.2 ? timelineEnd : 36000;
    if (field === 0) {
      replaceSpan(selection, [Math.max(0, Math.min(snap(end - 0.2), snap(value))), end, amount]);
    } else if (field === 1) {
      replaceSpan(selection, [
        start,
        Math.min(maxEnd, Math.max(snap(start + 0.2), snap(value))),
        amount,
      ]);
    } else {
      replaceSpan(selection, [start, end, Math.max(0, Math.min(1, value / 100))]);
    }
  }
</script>

{#snippet toggle(key: Toggle, label: string)}
  <div class="toggle-row">
    <span>{label}</span>
    <Switch
      {label}
      checked={options[key]}
      onchange={(checked: boolean) => {
        editor.setAtmosphere({ [key]: checked });
      }}
    />
  </div>
{/snippet}

{#snippet amount(key: Amount, label: string)}
  <label class="slider"
    ><span>{label}</span><input
      type="range"
      min="0"
      max="100"
      value={Math.round(options[key] * 100)}
      oninput={(e) => {
        editor.setAtmosphere({ [key]: e.currentTarget.valueAsNumber / 100 });
      }}
    /><output>{Math.round(options[key] * 100)} %</output></label
  >
{/snippet}

{#snippet color(key: Color, label: string)}
  <div class="control color">
    <label
      ><span>{label}</span><input
        type="color"
        value={colorHex(options[key])}
        onchange={(e) => {
          setColor(key, e.currentTarget.value);
        }}
      /></label
    ><button
      type="button"
      class="quiet"
      aria-label={`${label} · ${m.auto}`}
      disabled={options[key] === null}
      onclick={() => {
        editor.setAtmosphere({ [key]: null });
      }}>{m.auto}</button
    >
  </div>
{/snippet}

<div class="atmosphere">
  <fieldset>
    <legend>{m.sky}</legend>
    {@render toggle('enabled', m.enable)}
    {#if options.enabled}
      <p class="detected">{m.detected} · {moodSummary}</p>
      <div class="control row">
        <span>{m.mood}</span><OptionSelect
          label={m.mood}
          options={moodOptions}
          value={options.mood}
          onchange={(mood: AtmosphereOptions['mood']) => {
            editor.setAtmosphere({ mood });
          }}
        />
      </div>
      <div class="control seed">
        <label for={seedInput}>{m.seed}</label><input
          id={seedInput}
          type="number"
          min="0"
          max="999999"
          step="1"
          placeholder={m.autoSeed}
          value={options.seed || ''}
          onchange={(e) => {
            editor.setAtmosphere({ seed: Number(e.currentTarget.value) });
          }}
        /><button type="button" class="quiet" onclick={randomize}>{m.randomize}</button>
      </div>
      {@render amount('density', m.density)}
      {@render amount('intensity', m.intensity)}
      {@render toggle('links', m.links)}
      {@render color('star_color', m.star)}
      {@render color('fx_color', m.fxColor)}
      <div class="toggle-row">
        <span>{m.autoFx}</span>
        <Switch
          label={m.autoFx}
          checked={options.fx === null}
          onchange={(checked: boolean) => {
            editor.setAtmosphere({
              fx: checked
                ? null
                : MOOD_RECIPES[options.mood === 'auto' ? detectedMood.top : options.mood],
            });
          }}
        />
      </div>
      {#if options.fx !== null}
        <div class="effects">
          {#each FX_IDS as effect (effect)}
            <div class="toggle-row">
              <span>{m.effects[effect]}</span>
              <Switch
                label={m.effects[effect]}
                checked={options.fx.includes(effect)}
                onchange={(checked: boolean) => {
                  const fx = options.fx ?? [];
                  editor.setAtmosphere({
                    fx: checked ? [...fx, effect] : fx.filter((id) => id !== effect),
                  });
                }}
              />
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </fieldset>

  <fieldset>
    <legend>{m.glitch}</legend>
    <OptionSelect
      label={m.glitch}
      options={glitchOptions}
      value={options.glitch}
      onchange={(glitch: AtmosphereOptions['glitch']) => {
        editor.setAtmosphere({ glitch });
        selection = null;
      }}
    />
    {#if intensity}
      {#if options.glitch === 'auto'}
        {@render amount('glitch_amount', m.amount)}
      {/if}
      <GlitchTimeline
        label={m.timeline}
        values={intensity.values}
        rate={INTENSITY_RATE}
        detected={detectedSpans}
        spans={options.glitch === 'custom' ? options.glitch_spans : []}
        editable={options.glitch === 'custom'}
        playhead={editor.songTimeSeconds}
        selected={selection}
        onselect={(index: number | null) => {
          selection = index;
        }}
        onseek={(seconds: number) => {
          editor.seekSongSeconds(seconds);
        }}
        onedit={replaceSpan}
        onadd={addSpan}
        onremove={removeSpan}
      />
      <p class="timeline-caption">
        {intensity.hasAudio ? m.audioIntensity : m.estimatedIntensity}
      </p>
      {#if options.glitch === 'auto'}
        <button
          type="button"
          class="quiet"
          onclick={copyDetected}
          disabled={detectedSpans.length === 0}>{m.copyDetected}</button
        >
      {:else}
        <p class="timeline-caption desktop-hint">{m.timelineHint}</p>
        <div class="actions">
          <button
            type="button"
            class="quiet"
            onclick={() => {
              editor.setAtmosphere({ glitch: 'auto' });
              selection = null;
            }}>{m.detectSpans}</button
          >
          <button
            type="button"
            class="quiet"
            onclick={() => {
              addSpan(editor.songTimeSeconds);
            }}
            disabled={options.glitch_spans.length >= 200}>{m.addSpan}</button
          >
          <button
            type="button"
            class="quiet"
            onclick={() => {
              saveSpans([]);
            }}
            disabled={!options.glitch_spans.length}>{m.clearSpans}</button
          >
        </div>
        {#if selection !== null && selectedSpan}
          {@const index = selection}
          {@const span = selectedSpan}
          <div class="span">
            {#each [m.start, m.end, m.amount] as label, field (label)}
              <label>
                <span>{label}</span>
                <input
                  type="number"
                  min="0"
                  max={field === 2 ? 100 : timelineEnd > 0 ? timelineEnd : 36000}
                  step={field === 2 ? 1 : 0.1}
                  value={field === 2 ? Math.round(span[2] * 100) : span[field]}
                  onchange={(e) => {
                    editSpanField(field, e.currentTarget.valueAsNumber);
                  }}
                />
              </label>
            {/each}
            <div class="actions">
              <button
                type="button"
                class="quiet"
                onclick={() => {
                  editor.seekSongSeconds(span[0]);
                }}>{m.seek}</button
              >
              <button
                type="button"
                class="quiet"
                onclick={() => {
                  removeSpan(index);
                }}>{m.remove}</button
              >
            </div>
          </div>
        {/if}
      {/if}
    {/if}
  </fieldset>

  <fieldset>
    <legend>{m.echo}</legend>
    {@render toggle('echo', m.enableEcho)}
    {#if options.echo}{@render amount('echo_amount', m.amount)}{/if}
  </fieldset>
  <fieldset>
    <legend>{m.vhs}</legend>
    {@render toggle('vhs', m.enableVhs)}
    {#if options.vhs}{@render amount('vhs_amount', m.amount)}{/if}
  </fieldset>
  <button
    type="button"
    class="quiet reset"
    onclick={() => {
      editor.setAtmosphere(DEFAULT_ATMOSPHERE);
      selection = null;
    }}>{m.reset}</button
  >
</div>

<style>
  .atmosphere {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    gap: var(--space-3);
    font-size: var(--fs-sm);
  }
  fieldset {
    min-width: 0;
    padding: var(--space-2) 0 0;
    margin: 0;
    border: 0;
    border-top: 1px solid var(--border);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-2);
  }
  legend {
    padding: 0 var(--space-2) 0 0;
    font-weight: 600;
  }
  .toggle-row,
  .control,
  .slider,
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .toggle-row {
    justify-content: space-between;
    min-height: 30px;
  }
  input {
    accent-color: var(--accent);
  }
  input[type='number'] {
    min-width: 0;
    width: 100%;
    padding: 0 var(--space-2);
    height: 34px;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--r-ctl);
  }
  input[type='color'] {
    width: 34px;
    height: 30px;
    margin: 0;
  }
  .row > span,
  .seed > label {
    flex: 0 0 4.5rem;
  }
  .control.seed {
    flex-wrap: wrap;
  }
  .seed input {
    flex: 1 1 80px;
  }
  .seed .quiet {
    flex: none;
  }
  .slider {
    display: grid;
    grid-template-columns: minmax(96px, auto) minmax(0, 1fr) 3em;
  }
  .slider input {
    width: 100%;
    min-width: 0;
  }
  .slider output,
  .detected {
    color: var(--muted);
    font-size: var(--fs-xs);
  }
  .slider output {
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  .detected {
    margin: 0;
  }
  .timeline-caption {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-xs);
  }
  @media (pointer: coarse) {
    .desktop-hint {
      display: none;
    }
  }
  .color label {
    display: flex;
    align-items: center;
    flex: 1;
    justify-content: space-between;
    gap: var(--space-2);
  }
  .quiet {
    justify-self: start;
    padding: 5px var(--space-2);
    min-height: 32px;
    border-radius: var(--r-ctl);
    border: 1px solid var(--border);
  }
  .quiet:hover:not(:disabled) {
    background: var(--pill);
  }
  .quiet:disabled {
    opacity: 0.45;
  }
  .effects,
  .span {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-2);
  }
  .span {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    padding: var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--r-ctl);
  }
  .span label {
    display: grid;
    gap: var(--space-1);
  }
  .span .actions {
    grid-column: 1 / -1;
  }
  .actions {
    flex-wrap: wrap;
  }
  .reset {
    justify-self: end;
  }
</style>
