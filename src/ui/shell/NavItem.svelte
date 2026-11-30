<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/icons';
  import Link from '../router/Link.svelte';
  import type { RouteId } from '../router/routes';
  import { layout } from '../state/layout.svelte';
  import { tip } from './tooltip.svelte';

  interface Props {
    route: RouteId;
    icon: IconName;
    label: string;
    /** Draws the icon on the brand gradient (the Editor in the dock). */
    featured?: boolean;
    /** Shorter label for the phone dock, where each slot is only ~44px wide. */
    dockLabel?: string;
    /** Extra content over the icon (the export ring). */
    overlay?: Snippet;
    /** Content after the label (the export count). */
    trailing?: Snippet;
  }

  const { route, icon, label, dockLabel, featured = false, overlay, trailing }: Props = $props();
</script>

<Link
  {route}
  class={['nav-item', { dock: layout.isDock, collapsed: layout.railCollapsed, featured }]}
  {@attach tip(
    () => label,
    () => layout.railCollapsed && !layout.isDock,
  )}
>
  <span class="ico">
    {@render overlay?.()}
    <Icon name={icon} />
  </span>
  <span class="label">{layout.isDock && dockLabel ? dockLabel : label}</span>
  {@render trailing?.()}
</Link>

<style>
  :global(.nav-item) {
    position: relative;
    z-index: 1;
    width: 100%;
    height: var(--nav-h);
    display: grid;
    grid-template-columns: 56px 1fr auto;
    align-items: center;
    border-radius: var(--r-nav);
    color: var(--muted);
    font-weight: 500;
    font-size: var(--fs-body);
    white-space: nowrap;
    transition:
      color var(--dur-fast),
      background var(--dur-fast);
  }

  :global(.nav-item:hover) {
    color: var(--text);
    background: var(--hover);
  }

  :global(.nav-item[aria-current='page']) {
    color: var(--text);
    font-weight: 600;
    background: none;
  }

  :global(.nav-item[aria-current='page'] .ico) {
    color: var(--accent-icon);
  }

  .ico {
    position: relative;
    justify-self: center;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
  }

  .label {
    transition: opacity var(--dur-label);
  }

  :global(.nav-item.collapsed) .label {
    opacity: 0;
    pointer-events: none;
  }

  /* Bottom dock: icon over label, equal slots. */
  :global(.nav-item.dock) {
    height: var(--nav-h-dock);
    grid-template-columns: 1fr;
    /* Content sits high so the tide wave (bottom 2px) never overlaps the label. */
    grid-template-rows: 28px auto;
    justify-items: center;
    align-content: start;
    padding-top: 4px;
    font-size: 10px;
    line-height: 1.2;
    letter-spacing: -0.01em;
  }

  /* Icons read a notch larger than their 10px label. */
  :global(.nav-item.dock) .ico {
    --icon-size: 24px;
  }

  :global(.nav-item.dock) .label {
    opacity: 1;
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* The Editor is a round gradient button; its label stays only for assistive tech. */
  :global(.nav-item.dock.featured) {
    width: 52px;
    height: 52px;
    grid-template-rows: 1fr;
    align-content: center;
    padding-top: 0;
    border-radius: 50%;
    background: var(--grad);
    color: var(--on-accent);
    box-shadow: 0 8px 18px -8px var(--accent);
  }

  :global(.nav-item.dock.featured:hover) {
    background: var(--grad-hover);
  }

  :global(.nav-item.dock.featured) .ico {
    --icon-size: 26px;
    width: 100%;
    height: 100%;
    color: var(--on-accent);
  }

  :global(.nav-item.dock.featured) .label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>
