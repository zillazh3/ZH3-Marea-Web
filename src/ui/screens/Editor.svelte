<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { lyricsSyncQuality } from '@/features/lyrics/model';
  import { lyricsProviderLabel } from '@/features/projects/reference';
  import Badge from '../components/Badge.svelte';
  import Button from '../components/Button.svelte';
  import Empty from '../components/Empty.svelte';
  import ProviderPill from '../components/ProviderPill.svelte';
  import ScreenHead from '../components/ScreenHead.svelte';
  import AudioTab from '../editor/AudioTab.svelte';
  import BackgroundTab from '../editor/BackgroundTab.svelte';
  import { EditorController } from '../editor/editorState.svelte';
  import ExportBar from '../editor/ExportBar.svelte';
  import HooksTab from '../editor/HooksTab.svelte';
  import PreviewStage from '../editor/PreviewStage.svelte';
  import StyleTab from '../editor/StyleTab.svelte';
  import VerseList from '../editor/VerseList.svelte';
  import WatermarkTab from '../editor/WatermarkTab.svelte';
  import { i18n } from '../i18n.svelte';
  import { router } from '../router/router.svelte';
  import { preferences } from '../state/preferences.svelte';
  import { session } from '../state/session.svelte';

  const BASE_TABS = ['style', 'background', 'audio', 'watermark', 'hooks'] as const;
  type EditorTab = (typeof BASE_TABS)[number] | 'atmosphere';

  const m = $derived(i18n.m);
  const project = $derived(session.project);
  const kind = $derived(project ? lyricsSyncQuality(project.lyrics) : null);
  const providerLabel = $derived(project ? lyricsProviderLabel(project.lyrics) : undefined);
  const editor = new EditorController();
  const dimensions = $derived(editor.previewDimensions);
  const previewRatio = $derived(dimensions.width / dimensions.height);
  const chroma = $derived(editor.visualization.mode === 'chroma');
  const tabs = $derived<readonly EditorTab[]>(chroma ? [...BASE_TABS, 'atmosphere'] : BASE_TABS);

  let activeTab = $state<EditorTab>('style');
  const visibleTab = $derived(activeTab === 'atmosphere' && !chroma ? 'style' : activeTab);
  let loadedProject: typeof project = null;
  let loadedId: string | null = null;

  $effect(() => {
    const p = session.project;
    const id = session.id;
    if (p && (p !== loadedProject || id !== loadedId)) {
      loadedProject = p;
      loadedId = id;
      untrack(() => {
        editor.openProject(p, id);
      });
    } else if (!p) {
      untrack(() => {
        editor.closeProject();
      });
      loadedProject = null;
      loadedId = null;
    }
  });

  $effect(() => {
    const enabled = preferences.value.wordfxExperimental;
    untrack(() => {
      editor.refreshWordfx(enabled);
    });
  });

  onDestroy(() => {
    editor.dispose();
  });

  function onTabKeyDown(event: KeyboardEvent, idx: number): void {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = (idx + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    const tab = tabs[next];
    if (tab) activeTab = tab;
    const btn = document.getElementById(`editor-tab-${tab ?? 'style'}`);
    btn?.focus();
  }
</script>

{#if project && kind}
  <div class="workbench" style:--preview-ratio={previewRatio}>
    <ScreenHead title={m.nav.editor} />
    <div class="song-head">
      <h2>{project.title || m.editor.untitled}</h2>
      {#if project.artist}<span class="artist">{project.artist}</span>{/if}
      {#if providerLabel}<ProviderPill provider={providerLabel} />{/if}
      <Badge {kind} label={m.search.kind[kind]} />
      {#if kind === 'line'}
        <span class="sync-note">{m.editor.lineFallbackNote}</span>
      {:else if kind === 'static'}
        <span class="sync-note">{m.editor.staticFallbackNote}</span>
      {/if}
    </div>

    <div class="editor">
      <PreviewStage {editor} />

      <section class="panel" aria-label={m.editor.tablistLabel}>
        <VerseList {editor} lyrics={project.lyrics} />

        <div class="card tabs">
          <div class="tablist" role="tablist" aria-label={m.editor.tablistLabel}>
            {#each tabs as tab, idx (tab)}
              <button
                type="button"
                role="tab"
                id="editor-tab-{tab}"
                aria-selected={visibleTab === tab}
                aria-controls="editor-controls"
                tabindex={visibleTab === tab ? 0 : -1}
                onclick={() => {
                  activeTab = tab;
                }}
                onkeydown={(e) => {
                  onTabKeyDown(e, idx);
                }}
              >
                {m.editor.tabs[tab]}
              </button>
            {/each}
          </div>

          <div
            class="pane"
            role="tabpanel"
            id="editor-controls"
            aria-labelledby="editor-tab-{visibleTab}"
          >
            {#if visibleTab === 'style'}
              <StyleTab {editor} />
            {:else if visibleTab === 'background'}
              <BackgroundTab {editor} {project} />
            {:else if visibleTab === 'audio'}
              <AudioTab {editor} {project} />
            {:else if visibleTab === 'watermark'}
              <WatermarkTab {editor} />
            {:else if visibleTab === 'atmosphere'}
              {#await import('../editor/AtmosphereTab.svelte') then { default: AtmosphereTab }}
                <AtmosphereTab {editor} />
              {:catch}
                <p role="alert">{m.errors.unknown}</p>
              {/await}
            {:else}
              <HooksTab {editor} {project} />
            {/if}
          </div>
          {#if visibleTab !== 'atmosphere'}<div class="reset-row">
              <Button
                onclick={() => {
                  editor.resetLook();
                }}>{m.editor.resetLook}</Button
              >
            </div>{/if}
        </div>
      </section>
    </div>

    <ExportBar {editor} />
  </div>
{:else}
  <ScreenHead title={m.nav.editor} />
  <Empty title={m.editor.emptyTitle} hint={m.editor.emptyHint}>
    <Button
      onclick={() => {
        router.navigate('home');
      }}>{m.editor.goHome}</Button
    >
  </Empty>
{/if}

<style>
  .workbench {
    --preview-height: clamp(270px, calc(100svh - 230px), 660px);
    --preview-display-width: min(740px, calc(var(--preview-height) * var(--preview-ratio)));
    --settings-width: 400px;
    width: min(
      100%,
      calc(max(290px, var(--preview-display-width)) + var(--settings-width) + var(--space-4))
    );
    margin-inline: auto;
  }
  .song-head {
    display: flex;
    align-items: baseline;
    gap: var(--space-3);
    margin: calc(-1 * var(--space-2)) 0 var(--space-4);
    flex-wrap: wrap;
  }

  .song-head h2 {
    font-size: var(--fs-md);
    font-weight: 600;
  }

  .artist {
    font-size: var(--fs-sm);
    color: var(--muted);
  }

  .sync-note {
    font-size: var(--fs-xs);
    color: var(--faint);
  }

  .editor {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(300px, var(--settings-width));
    gap: var(--space-4);
    align-items: start;
  }

  .editor > * {
    min-width: 0;
  }

  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    align-self: stretch;
    contain: size;
    overflow: auto;
    min-height: 0;
    scrollbar-gutter: stable;
  }

  .panel > :global(*) {
    flex: none;
  }

  .tabs {
    min-width: 0;
    padding: 6px var(--space-3) var(--space-4);
  }

  .pane {
    min-width: 0;
  }

  .tablist {
    display: flex;
    gap: 2px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--border);
    margin: 0 calc(-1 * var(--space-3)) var(--space-3);
    padding: 0 var(--space-2);
  }

  .tablist button {
    padding: 10px 6px;
    color: var(--muted);
    font-weight: 500;
    font-size: var(--fs-sm);
    white-space: nowrap;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    border-radius: 0;
  }

  .tablist button:hover {
    color: var(--text);
  }

  .tablist button[aria-selected='true'] {
    color: var(--text);
    border-bottom-color: var(--accent);
  }

  .reset-row {
    display: flex;
    justify-content: flex-end;
    margin: var(--space-3) calc(-1 * var(--space-3)) 0;
    padding: var(--space-3) var(--space-3) 0;
    border-top: 1px solid var(--border);
  }

  @media (max-width: 980px) {
    .workbench {
      width: min(100%, 620px);
    }

    .editor {
      grid-template-columns: minmax(0, 1fr);
    }

    .panel {
      contain: none;
      overflow: visible;
      scrollbar-gutter: auto;
    }
  }
</style>
