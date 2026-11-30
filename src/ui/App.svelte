<script lang="ts">
  import type { Component } from 'svelte';
  import { i18n } from './i18n.svelte';
  import { router } from './router/router.svelte';
  import type { RouteId } from './router/routes';
  import Editor from './screens/Editor.svelte';
  import Exports from './screens/Exports.svelte';
  import Home from './screens/Home.svelte';
  import Library from './screens/Library.svelte';
  import Search from './screens/Search.svelte';
  import Settings from './screens/Settings.svelte';
  import Shell from './shell/Shell.svelte';

  const SCREENS: Record<Exclude<RouteId, 'oleaje'>, Component> = {
    home: Home,
    search: Search,
    editor: Editor,
    library: Library,
    exports: Exports,
    settings: Settings,
  };

  const Screen = $derived(router.current === 'oleaje' ? null : SCREENS[router.current]);
</script>

<Shell>
  {#if Screen}
    <Screen />
  {:else}
    {#await import('./screens/Oleaje.svelte') then { default: Oleaje }}
      <Oleaje />
    {:catch}
      <p role="alert">{i18n.m.errors.unknown}</p>
    {/await}
  {/if}
</Shell>
