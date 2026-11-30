<script lang="ts">
  import { lineText, wordGroups } from '@/engine/lyrics';
  import {
    DEFAULT_PARAMS,
    RANGES,
    getBuiltin,
    type Behavior,
    type KineticParams,
    type Preset,
  } from '@/engine/kinetic/params';
  import {
    allOleajePresets,
    readOleajeStore,
    writeOleajeStore,
    addOleajePreset,
    updateOleajePreset,
    deleteOleajePreset,
    importOleajePresets,
    exportOleajePresets,
    readProjectOleaje,
    writeProjectOleaje,
    type OleajeStore,
  } from '@/features/kinetic/store';
  import { loadBundledLibrary } from '@/features/wordfx/library';
  import { projectStore } from '@/features/storage/projects';
  import { decodeCoverPng } from '@/shared/imageSize';
  import ScreenHead from '../components/ScreenHead.svelte';
  import Button from '../components/Button.svelte';
  import OptionSelect from '../components/OptionSelect.svelte';
  import Switch from '../components/Switch.svelte';
  import StudioPreview from '../oleaje/StudioPreview.svelte';
  import { i18n } from '../i18n.svelte';
  import { preferences } from '../state/preferences.svelte';
  import { session } from '../state/session.svelte';
  import { downloadText } from '../files';

  let store = $state.raw(readOleajeStore());
  const presets = $derived(allOleajePresets(store));
  const initialPreset: Preset = getBuiltin('heartbeat') ?? {
    id: 'heartbeat',
    name: 'Heartbeat',
    description: '',
    builtin: true,
    params: { ...DEFAULT_PARAMS },
  };
  let selected = $state(initialPreset.id);
  const preset = $derived(presets.find((item) => item.id === selected) ?? initialPreset);
  let draft = $state<KineticParams>({ ...initialPreset.params });
  let name = $state(initialPreset.name);
  let tab = $state<'studio' | 'assign'>('studio');
  let sourceChoice = $state<'text' | 'song' | null>(null);
  let text = $state('');
  let previewText = $state('');
  let selectedLine = $state<string>();
  let status = $state('');
  let error = $state('');
  let savingAssignment = $state(false);
  let deletePending = $state(false);
  let importing = $state(false);
  let importInput = $state<HTMLInputElement>();
  const es = $derived(i18n.locale === 'es-MX');
  const enabledLabel = $derived(
    es ? 'Usar Oleaje en el editor y exportación' : 'Use Oleaje in editor and exports',
  );
  const motionToggles = $derived([
    { key: 'trails', label: es ? 'Estelas' : 'Trails' },
    { key: 'blur', label: es ? 'Desenfoque' : 'Blur' },
  ] as const);
  const project = $derived(session.project);
  const coverPngB64 = $derived(project?.coverPngB64 ?? '');
  const coverBytes = $derived(decodeCoverPng(coverPngB64));
  const lines = $derived(project?.lyrics.lines ?? []);
  const songOptions = $derived(
    lines.flatMap((item, index) =>
      item.syllables.length
        ? [{ value: String(index), label: `${String(index + 1)}. ${lineText(item)}` }]
        : [],
    ),
  );
  const source = $derived(sourceChoice === 'text' || !songOptions.length ? 'text' : 'song');
  const lineIndex = $derived(
    Number(
      songOptions.find((item) => item.value === selectedLine)?.value ?? songOptions[0]?.value ?? 0,
    ),
  );
  const line = $derived(lines[lineIndex]);
  const sourceOptions = $derived<readonly { value: 'text' | 'song'; label: string }[]>([
    ...(songOptions.length
      ? [{ value: 'song' as const, label: es ? 'Línea de la canción' : 'Song line' }]
      : []),
    { value: 'text', label: es ? 'Texto libre' : 'Free text' },
  ]);
  const overrides = $derived(readProjectOleaje(project?.editor ?? {}));
  const categories = Object.keys(loadBundledLibrary().categories).sort();
  const behaviors: Behavior[] = [
    'neutral',
    'elastic',
    'gravity',
    'fragment',
    'wave',
    'impact',
    'morph',
    'float',
    'pulse',
    'echo',
    'stretch',
    'semantic',
  ];
  type NumericKey = keyof typeof RANGES;
  const common: NumericKey[] = ['speed', 'intensity', 'size', 'spacing', 'response'];
  const specifics: Partial<Record<Behavior, NumericKey[]>> = {
    elastic: ['elasticity', 'damping'],
    gravity: ['gravity', 'bounce', 'friction', 'cycle', 'floorEm'],
    fragment: ['dispersion', 'elasticity', 'damping'],
    wave: ['amp', 'freq', 'phase'],
    impact: ['impStrength', 'recovery'],
    morph: ['morphHold'],
    float: ['drift', 'gravity', 'damping'],
    pulse: ['elasticity', 'damping'],
    echo: ['dispersion', 'releaseS'],
    stretch: ['elasticity', 'settleS'],
    semantic: ['gravity', 'bounce', 'dispersion', 'drift'],
  };
  const keys = $derived([...common, ...(specifics[draft.behavior] ?? [])]);
  const labels: Record<string, [string, string]> = {
    speed: ['Velocidad', 'Speed'],
    intensity: ['Intensidad', 'Intensity'],
    size: ['Tamaño', 'Size'],
    spacing: ['Espaciado', 'Spacing'],
    response: ['Respuesta', 'Response'],
    elasticity: ['Elasticidad', 'Elasticity'],
    damping: ['Amortiguación', 'Damping'],
    gravity: ['Gravedad', 'Gravity'],
    bounce: ['Rebote', 'Bounce'],
    friction: ['Fricción', 'Friction'],
    cycle: ['Ciclo', 'Cycle'],
    floorEm: ['Piso', 'Floor'],
    dispersion: ['Dispersión', 'Dispersion'],
    amp: ['Amplitud', 'Amplitude'],
    freq: ['Frecuencia', 'Frequency'],
    phase: ['Fase', 'Phase'],
    impStrength: ['Fuerza', 'Strength'],
    recovery: ['Recuperación', 'Recovery'],
    morphHold: ['Pausa de forma', 'Shape hold'],
    drift: ['Deriva', 'Drift'],
    releaseS: ['Salida', 'Release'],
    settleS: ['Asentamiento', 'Settle'],
    bpm: ['BPM', 'BPM'],
    beatOffsetS: ['Desfase del beat', 'Beat offset'],
    activeGain: ['Ganancia activa', 'Active gain'],
  };
  $effect(() => {
    const next = text;
    const timer = window.setTimeout(() => {
      previewText = next;
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  });

  function choose(id: string): void {
    const next = presets.find((item) => item.id === id);
    if (!next) return;
    selected = id;
    draft = { ...next.params };
    name = next.name;
    status = '';
    error = '';
    deletePending = false;
  }
  function chooseBehavior(value: Behavior): void {
    draft.behavior = value;
  }
  function chooseSource(value: 'text' | 'song'): void {
    sourceChoice = value;
  }
  function chooseLine(value: string): void {
    selectedLine = value;
  }
  function rename(): void {
    if (preset.builtin || !name.trim()) return;
    try {
      persist(updateOleajePreset(store, selected, { name: name.trim() }));
    } catch {
      error = es ? 'No se pudo renombrar el preset.' : 'Could not rename preset.';
    }
  }
  function duplicate(): void {
    try {
      const next = addOleajePreset(
        store,
        `${preset.name} ${es ? '(copia)' : '(copy)'}`,
        preset.params,
        preset.description,
      );
      persist(next);
      if (store === next) choose(next.presets.at(-1)?.id ?? selected);
    } catch {
      error = es ? 'No se pudo duplicar el preset.' : 'Could not duplicate preset.';
    }
  }
  function remove(): void {
    if (preset.builtin) return;
    try {
      const next = deleteOleajePreset(store, selected);
      persist(next);
      if (store === next) choose(initialPreset.id);
    } catch {
      error = es ? 'No se pudo eliminar el preset.' : 'Could not delete preset.';
    }
  }
  async function importFile(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    importing = true;
    try {
      if (file.size > 256 * 1024) throw new Error('Too large');
      const next = importOleajePresets(store, await file.text());
      persist(next);
      if (store === next) {
        choose(next.presets.at(-1)?.id ?? selected);
        status = es ? 'Presets importados' : 'Presets imported';
      }
    } catch {
      error = es
        ? 'No se pudo importar. Usa un archivo JSON de presets Marea válido (máximo 256 KB).'
        : 'Could not import. Use a valid Marea preset JSON file (256 KB maximum).';
    } finally {
      importing = false;
      input.value = '';
    }
  }
  function exportFile(all: boolean): void {
    try {
      downloadText(
        all ? 'marea-oleaje-presets.json' : `${preset.id}.json`,
        exportOleajePresets(store, all ? undefined : [selected]),
        'application/json',
      );
      status = es ? 'Archivo exportado' : 'File exported';
      error = '';
    } catch {
      error = es ? 'No se pudo exportar el archivo.' : 'Could not export file.';
    }
  }
  function persist(next: OleajeStore): void {
    try {
      writeOleajeStore(next);
      store = next;
      error = '';
      status = es ? 'Guardado' : 'Saved';
    } catch {
      error = es
        ? 'No se pudo guardar. Revisa el almacenamiento del navegador.'
        : 'Could not save. Check browser storage.';
    }
  }
  function save(copy: boolean): void {
    if (!name.trim()) return;
    try {
      const next =
        copy || preset.builtin
          ? addOleajePreset(store, name.trim(), draft)
          : updateOleajePreset(store, preset.id, { name: name.trim(), params: draft });
      persist(next);
      if (store === next)
        choose(copy || preset.builtin ? (next.presets.at(-1)?.id ?? selected) : selected);
    } catch {
      error = es
        ? 'No se pudo guardar el preset. Revisa el nombre y el almacenamiento.'
        : 'Could not save preset. Check its name and browser storage.';
    }
  }
  async function assign(scope: 'lines' | 'words', key: string, value: string): Promise<void> {
    if (!project || savingAssignment) return;
    const currentProject = project;
    const currentId = session.id;
    const values = assignmentValues(overrides[scope], key, value);
    const next = {
      ...project,
      editor: writeProjectOleaje(project.editor, { ...overrides, [scope]: values }),
    };
    try {
      savingAssignment = true;
      if (currentId) await projectStore.save(next, currentId);
      if (session.project !== currentProject || session.id !== currentId) return;
      session.open(next, currentId);
      error = '';
      status = es ? 'Asignación guardada' : 'Assignment saved';
    } catch {
      error = es
        ? 'No se pudo guardar la asignación. Inténtalo de nuevo.'
        : 'Could not save assignment. Try again.';
    } finally {
      savingAssignment = false;
    }
  }
  function assignmentValues(
    current: Record<string, string>,
    key: string,
    value: string,
  ): Record<string, string> {
    return value
      ? { ...current, [key]: value }
      : Object.fromEntries(Object.entries(current).filter(([item]) => item !== key));
  }
</script>

<ScreenHead
  title="Oleaje Studio"
  subtitle={es
    ? 'Diseña movimiento y asígnalo a tus letras.'
    : 'Shape motion and assign it to your lyrics.'}
/>
<div class="topbar">
  <div class="switch" role="group" aria-label={es ? 'Sección de Oleaje' : 'Oleaje section'}>
    <Button variant={tab === 'studio' ? 'primary' : 'default'} onclick={() => (tab = 'studio')}
      >{es ? 'Estudio' : 'Studio'}</Button
    >
    <Button variant={tab === 'assign' ? 'primary' : 'default'} onclick={() => (tab = 'assign')}
      >{es ? 'Asignar' : 'Assign'}</Button
    >
  </div>
  <div class="enabled">
    <span>{enabledLabel}</span>
    <Switch
      label={enabledLabel}
      checked={store.enabled}
      onchange={(enabled: boolean) => {
        persist({ ...store, enabled });
      }}
    />
  </div>
</div>
{#if error}<p role="alert" class="error">{error}</p>{/if}
<p class="status" role="status">{status}</p>
{#if store.enabled && !preferences.value.wordfxExperimental}
  <p class="hint">
    {es
      ? 'En el modo estándar, Oleaje no se aplica al editor ni al export hasta que actives WordFX experimental en Ajustes.'
      : 'In standard mode, Oleaje is not applied in the editor or exports until you turn on experimental WordFX in Settings.'}
  </p>
{/if}

{#snippet options(value: string, change: (value: string) => void, label: string)}
  <OptionSelect
    {label}
    disabled={savingAssignment}
    {value}
    options={[
      { value: '', label: es ? 'Heredar' : 'Inherit' },
      { value: 'none', label: es ? 'Sin efecto' : 'No effect' },
      ...presets.map((item) => ({ value: item.id, label: item.name })),
    ]}
    onchange={change}
  />
{/snippet}

{#if tab === 'studio'}
  <div class="studio">
    <section class="preview-panel" aria-label={es ? 'Vista previa' : 'Preview'}>
      <div class="preview-source">
        <div class="field">
          <span class="field-label">{es ? 'Probar con' : 'Preview source'}</span>
          <OptionSelect
            value={source}
            options={sourceOptions}
            label={es ? 'Probar con' : 'Preview source'}
            onchange={chooseSource}
          />
        </div>
        {#if source === 'text'}
          <div class="field">
            <label for="oleaje-text">{es ? 'Texto de prueba' : 'Preview text'}</label>
            <input
              id="oleaje-text"
              class="input"
              bind:value={text}
              placeholder="Marea de luz"
              maxlength="120"
            />
          </div>
        {:else}
          <div class="field">
            <span class="field-label">{es ? 'Línea' : 'Line'}</span>
            <OptionSelect
              value={String(lineIndex)}
              options={songOptions}
              label={es ? 'Línea de la canción' : 'Song line'}
              onchange={chooseLine}
            />
          </div>
        {/if}
      </div>
      <StudioPreview
        params={draft}
        text={previewText}
        {store}
        {coverBytes}
        line={source === 'song' ? line : undefined}
      />
    </section>
    <section class="controls" aria-label={es ? 'Parámetros del preset' : 'Preset parameters'}>
      <div class="field">
        <span class="field-label">Preset</span><OptionSelect
          value={selected}
          options={presets.map((item) => ({
            value: item.id,
            label: `${item.name}${item.builtin ? (es ? ' · Integrado' : ' · Built-in') : ''}`,
          }))}
          label="Preset"
          onchange={choose}
        />
      </div>
      <p class="hint">
        {preset.builtin
          ? es
            ? 'Los presets integrados son de solo lectura. Guarda tus cambios como una copia.'
            : 'Built-in presets are read-only. Save changes as a copy.'
          : preset.description}
      </p>
      <div class="field">
        <span class="field-label">{es ? 'Comportamiento' : 'Behavior'}</span><OptionSelect
          value={draft.behavior}
          options={behaviors.map((behavior) => ({ value: behavior, label: behavior }))}
          label={es ? 'Comportamiento' : 'Behavior'}
          onchange={chooseBehavior}
        />
      </div>
      <div class="sliders">
        {#each keys as key (key)}<label class="slider"
            ><span
              >{labels[key]?.[es ? 0 : 1] ?? key}<output
                >{draft[key].toFixed(key === 'size' ? 0 : 2)}</output
              ></span
            ><input
              type="range"
              min={RANGES[key][0]}
              max={RANGES[key][1]}
              step={key === 'size' ? 1 : 0.01}
              bind:value={draft[key]}
            /></label
          >{/each}
      </div>
      <div class="toggles">
        {#each motionToggles as { key, label } (key)}
          <div class="toggle-row">
            <span>{label}</span>
            <Switch
              {label}
              checked={draft[key]}
              onchange={(checked: boolean) => {
                draft[key] = checked;
              }}
            />
          </div>
        {/each}
      </div>
      <details>
        <summary>{es ? 'Sincronía y respuesta avanzada' : 'Advanced timing and response'}</summary
        >{#each ['bpm', 'beatOffsetS', 'settleS', 'activeGain', 'releaseS'] as raw (raw)}{@const key =
            raw as NumericKey}<label class="slider"
            ><span>{labels[key]?.[es ? 0 : 1]}<output>{draft[key].toFixed(2)}</output></span><input
              type="range"
              min={RANGES[key][0]}
              max={RANGES[key][1]}
              step="0.01"
              bind:value={draft[key]}
            /></label
          >{/each}
      </details>
      <div class="field">
        <label for="oleaje-name">{es ? 'Nombre del preset' : 'Preset name'}</label><input
          id="oleaje-name"
          class="input"
          bind:value={name}
          maxlength="80"
        />
      </div>
      <div class="actions">
        <Button
          variant="primary"
          disabled={!name.trim()}
          onclick={() => {
            save(preset.builtin);
          }}
          >{preset.builtin ? (es ? 'Guardar copia' : 'Save copy') : es ? 'Guardar' : 'Save'}</Button
        >{#if !preset.builtin}<Button
            disabled={!name.trim()}
            onclick={() => {
              save(true);
            }}>{es ? 'Guardar copia' : 'Save copy'}</Button
          >{/if}<Button
          onclick={() => {
            choose(selected);
          }}>{es ? 'Revertir' : 'Revert'}</Button
        >
      </div>
      <div class="preset-tools" aria-label={es ? 'Administrar presets' : 'Manage presets'}>
        <div class="actions">
          <Button onclick={duplicate}>{es ? 'Duplicar' : 'Duplicate'}</Button>
          <Button
            disabled={preset.builtin || !name.trim() || name.trim() === preset.name}
            onclick={rename}>{es ? 'Renombrar' : 'Rename'}</Button
          >
          <Button
            variant="danger"
            disabled={preset.builtin}
            onclick={() => {
              deletePending = !deletePending;
            }}>{es ? 'Eliminar' : 'Delete'}</Button
          >
        </div>
        {#if deletePending}
          <div class="delete-confirm">
            <p>
              {es
                ? `¿Eliminar “${preset.name}”? Esta acción no se puede deshacer.`
                : `Delete “${preset.name}”? This cannot be undone.`}
            </p>
            <div class="actions">
              <Button variant="danger" onclick={remove}
                >{es ? 'Eliminar preset' : 'Delete preset'}</Button
              ><Button
                onclick={() => {
                  deletePending = false;
                }}>{es ? 'Cancelar' : 'Cancel'}</Button
              >
            </div>
          </div>
        {/if}
        <div class="actions">
          <input
            class="file-input"
            bind:this={importInput}
            type="file"
            accept=".json,application/json"
            aria-label={es ? 'Importar presets' : 'Import presets'}
            onchange={(event) => {
              void importFile(event);
            }}
          />
          <Button
            disabled={importing}
            onclick={() => {
              importInput?.click();
            }}
            >{importing ? (es ? 'Importando…' : 'Importing…') : es ? 'Importar' : 'Import'}</Button
          >
          <Button
            onclick={() => {
              exportFile(false);
            }}>{es ? 'Exportar preset' : 'Export preset'}</Button
          >
          <Button
            disabled={!store.presets.length}
            onclick={() => {
              exportFile(true);
            }}>{es ? 'Exportar mis presets' : 'Export my presets'}</Button
          >
        </div>
        <p class="hint">
          {es
            ? 'Archivos JSON compatibles con Marea Desktop. Importar agrega copias; no reemplaza tus presets.'
            : 'JSON files compatible with Marea Desktop. Import adds copies without replacing your presets.'}
        </p>
      </div>
    </section>
  </div>
{:else}
  <div class="assign">
    <section>
      <h2>{es ? 'Categorías' : 'Categories'}</h2>
      <p class="hint">
        {es
          ? 'Se aplican a todas las canciones. Las líneas y palabras tienen prioridad.'
          : 'Apply to every song. Line and word assignments take priority.'}
      </p>
      <div class="category-list">
        {#each categories as category (category)}<div class="assignment">
            <span>{category}</span>{@render options(
              store.assignments[category] ?? '',
              (value) => {
                const assignments = assignmentValues(store.assignments, category, value);
                persist({ ...store, assignments });
              },
              category,
            )}
          </div>{/each}
      </div>
    </section>
    <section>
      <h2>{es ? 'Canción actual' : 'Current song'}</h2>
      {#if project && lines.length}<p class="hint">
          {project.title} · {es
            ? 'Heredar conserva la asignación del nivel anterior.'
            : 'Inherit keeps the assignment from the previous level.'}
        </p>
        <div class="field">
          <span class="field-label">{es ? 'Línea' : 'Line'}</span><OptionSelect
            value={String(lineIndex)}
            options={songOptions}
            label={es ? 'Línea' : 'Line'}
            onchange={chooseLine}
          />
        </div>
        <div class="assignment">
          <span>{es ? 'Toda la línea' : 'Entire line'}</span>{@render options(
            overrides.lines[String(lineIndex)] ?? '',
            (value) => void assign('lines', String(lineIndex), value),
            es ? 'Efecto de línea' : 'Line effect',
          )}
        </div>
        {#if line}<div class="words">
            {#each wordGroups(line.syllables) as group, index (index)}{@const word = group
                .map((syllable) => syllable.text)
                .join('')}{@const key = `${String(lineIndex)}:${String(index)}`}
              <div class="assignment">
                <span>{word}</span>{@render options(
                  overrides.words[key] ?? '',
                  (value) => void assign('words', key, value),
                  word,
                )}
              </div>{/each}
          </div>{/if}{:else}<p class="hint">
          {es
            ? 'Abre una canción en el editor para asignar efectos a sus líneas y palabras.'
            : 'Open a song in the editor to assign effects to its lines and words.'}
        </p>{/if}
    </section>
  </div>
{/if}

<style>
  .topbar,
  .switch,
  .enabled,
  .actions {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .topbar {
    justify-content: space-between;
    max-width: 1120px;
  }
  .enabled {
    flex-wrap: nowrap;
    font-size: var(--fs-sm);
    color: var(--muted);
  }
  .hint {
    margin: 0 0 12px;
    color: var(--muted);
    font-size: 13px;
  }
  .status {
    min-height: 18px;
    font-size: 12px;
    color: var(--ok);
    margin: 8px 0;
  }
  .error {
    color: var(--danger);
  }
  .studio {
    display: grid;
    grid-template-columns: minmax(260px, 0.95fr) minmax(280px, 1.05fr);
    gap: 24px;
    align-items: start;
    max-width: 1120px;
  }
  .preview-panel {
    position: sticky;
    top: 20px;
    display: grid;
    gap: 12px;
    min-width: 0;
    padding: 16px;
    border: 1px solid var(--border);
    border-radius: var(--r-card);
    background: var(--surface);
  }
  .preview-source {
    display: grid;
    grid-template-columns: minmax(130px, auto) minmax(0, 1fr);
    align-items: end;
    gap: var(--space-3);
  }
  .controls {
    display: grid;
    gap: 16px;
    min-width: 0;
  }
  .preset-tools {
    display: grid;
    gap: 12px;
    padding-top: 16px;
    border-top: 1px solid var(--border);
  }
  .file-input {
    display: none;
  }
  .delete-confirm {
    padding: 12px;
    background: var(--surface);
    border-radius: var(--r-ctl);
  }
  .delete-confirm p {
    font-size: 13px;
    margin: 0 0 10px;
  }
  .field {
    display: grid;
    gap: 6px;
  }
  .field label,
  .field-label {
    font-size: 13px;
    font-weight: 600;
  }
  .input {
    width: 100%;
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: var(--r-ctl);
    background: var(--surface-2);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    line-height: 1.5;
    padding: 9px 12px;
    caret-color: var(--accent-icon);
    transition: border-color 120ms ease;
  }
  .input:hover {
    border-color: var(--faint);
  }
  .input:focus {
    border-color: var(--accent-icon);
  }
  .input::placeholder {
    color: var(--muted);
  }
  .hint {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.6;
    margin: 0;
  }
  .sliders {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px 20px;
  }
  .slider {
    display: grid;
    gap: 6px;
    font-size: 13px;
  }
  .slider span {
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }
  output {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  input[type='range'] {
    width: 100%;
    accent-color: var(--accent);
  }
  .toggles {
    display: grid;
    gap: var(--space-2) var(--space-5);
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    font-size: var(--fs-sm);
  }
  details {
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }
  summary {
    cursor: pointer;
    font-size: 13px;
    margin-bottom: 12px;
  }
  details .slider {
    margin-top: 12px;
  }
  .assign {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 32px;
  }
  h2 {
    font-size: 17px;
    margin: 0 0 8px;
  }
  .category-list,
  .words {
    margin-top: 16px;
  }
  .assignment {
    display: grid;
    grid-template-columns: minmax(80px, 1fr) minmax(140px, 1.25fr);
    align-items: center;
    gap: 12px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
  }
  .assignment span {
    overflow-wrap: anywhere;
  }
  .assign .field {
    margin-top: 16px;
  }
  @media (max-width: 980px) {
    .studio,
    .assign {
      grid-template-columns: 1fr;
    }
    .preview-panel {
      position: static;
    }
    .studio {
      gap: 28px;
    }
  }
  @media (max-width: 760px) {
    .preview-source {
      grid-template-columns: minmax(0, 1fr);
    }
    .sliders {
      grid-template-columns: 1fr;
    }
    .assignment {
      grid-template-columns: 1fr;
      gap: 6px;
    }
  }
</style>
