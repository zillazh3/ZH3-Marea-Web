<script lang="ts" generics="Value extends string">
  import Icon from '../icons/Icon.svelte';

  interface Props {
    value: Value;
    options: readonly { value: Value; label: string }[];
    label: string;
    onchange: (value: Value) => void;
    disabled?: boolean;
  }

  const { value, options, label, onchange, disabled = false }: Props = $props();
  const id = $props.id();
  let trigger: HTMLButtonElement | undefined = $state();
  let list: HTMLDivElement | undefined = $state();
  let open = $state(false);
  let above = $state(false);
  let left = $state(0);
  let edge = $state(0);
  let width = $state(0);
  let height = $state(0);
  let typed = '';
  let typedAt = 0;
  const selected = $derived(options.find((option) => option.value === value));

  function position(): void {
    if (!trigger) return;
    const bounds = trigger.getBoundingClientRect();
    const below = window.innerHeight - bounds.bottom - 12;
    const roomAbove = bounds.top - 12;
    above = below < 184 && roomAbove > below;
    width = Math.min(window.innerWidth - 16, Math.max(164, bounds.width));
    left = Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8));
    edge = above ? window.innerHeight - bounds.top + 4 : bounds.bottom + 4;
    height = Math.max(64, above ? roomAbove : below);
  }

  function focusOption(index: number): void {
    const buttons = list?.querySelectorAll<HTMLButtonElement>('[role="option"]');
    buttons?.[index]?.focus();
  }

  function show(index = options.findIndex((option) => option.value === value)): void {
    if (disabled || !list || options.length === 0) return;
    position();
    open = true;
    if (typeof list.showPopover === 'function') list.showPopover();
    queueMicrotask(() => {
      focusOption(Math.max(0, index));
    });
  }

  function close(restoreFocus = true): void {
    if (!open) return;
    open = false;
    if (list && typeof list.hidePopover === 'function' && list.matches(':popover-open'))
      list.hidePopover();
    if (restoreFocus) trigger?.focus({ preventScroll: true });
  }

  function choose(option: Value): void {
    close();
    if (option !== value) onchange(option);
  }

  function handleTrigger(event: KeyboardEvent): void {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : undefined;
    if (open)
      focusOption(
        index ??
          Math.max(
            0,
            options.findIndex((option) => option.value === value),
          ),
      );
    else show(index);
  }

  function handleOption(event: KeyboardEvent, index: number): void {
    const key = event.key;
    if (key === 'Escape' || key === 'Tab') {
      if (key === 'Escape') event.preventDefault();
      close();
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault();
      const last = options.length - 1;
      focusOption(
        key === 'Home'
          ? 0
          : key === 'End'
            ? last
            : Math.max(0, Math.min(last, index + (key === 'ArrowDown' ? 1 : -1))),
      );
    } else if (
      key.length === 1 &&
      key !== ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const now = performance.now();
      typed = `${now - typedAt > 500 ? '' : typed}${key.toLocaleLowerCase()}`;
      typedAt = now;
      const match = options.findIndex((option) =>
        option.label.toLocaleLowerCase().startsWith(typed),
      );
      if (match >= 0) focusOption(match);
    }
  }

  function dismissOutside(event: PointerEvent): void {
    if (
      open &&
      event.target instanceof Node &&
      !list?.contains(event.target) &&
      !trigger?.contains(event.target)
    )
      close(false);
  }

  function reposition(): void {
    if (open) position();
  }
</script>

<svelte:window onresize={reposition} onscrollcapture={reposition} />
<svelte:document onpointerdowncapture={dismissOutside} />

<button
  bind:this={trigger}
  type="button"
  role="combobox"
  aria-label={label}
  aria-haspopup="listbox"
  aria-controls={id}
  aria-expanded={open}
  data-value={value}
  {disabled}
  onkeydown={handleTrigger}
  onclick={() => {
    if (open) close();
    else show();
  }}
>
  <span>{selected?.label ?? label}</span>
  <Icon name="chevron-down" />
</button>

<div
  bind:this={list}
  {id}
  role="listbox"
  aria-label={label}
  popover="manual"
  class="options"
  class:open
  class:above
  style:--menu-left={`${String(left)}px`}
  style:--menu-edge={`${String(edge)}px`}
  style:--menu-width={`${String(width)}px`}
  style:--menu-height={`${String(height)}px`}
>
  {#each options as option, index (option.value)}
    <button
      type="button"
      role="option"
      tabindex="-1"
      aria-selected={option.value === value}
      onkeydown={(event) => {
        handleOption(event, index);
      }}
      onclick={() => {
        choose(option.value);
      }}>{option.label}</button
    >
  {/each}
</div>

<style>
  button[role='combobox'] {
    width: 100%;
    min-width: 0;
    min-height: 36px;
    padding-inline: var(--space-3) var(--space-2);
    display: flex;
    gap: var(--space-2);
    justify-content: space-between;
    align-items: center;
    text-align: start;
    font-size: var(--fs-sm);
    border: 1px solid var(--border);
    border-radius: var(--r-ctl);
    background: var(--surface);
    color: var(--text);
    --icon-size: 14px;
  }
  button[role='combobox'] > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button[role='combobox']:hover:not(:disabled),
  button[aria-expanded='true'] {
    background: var(--surface-2);
  }
  button[role='combobox']:disabled {
    opacity: 0.55;
  }
  .options {
    position: fixed;
    z-index: 40;
    display: none;
    inset: var(--menu-edge) auto auto var(--menu-left);
    width: var(--menu-width);
    max-height: min(360px, var(--menu-height));
    margin: 0;
    padding: 4px;
    overflow: auto;
    overscroll-behavior: contain;
    border: 1px solid var(--border);
    border-radius: var(--r-nav);
    background: var(--pop-bg);
    color: var(--text);
    box-shadow: var(--shadow-menu);
  }
  .options.open {
    display: block;
  }
  .options.above {
    inset: auto auto var(--menu-edge) var(--menu-left);
  }
  button[role='option'] {
    position: relative;
    display: block;
    width: 100%;
    min-height: 34px;
    padding: 5px var(--space-3);
    border-radius: var(--r-ctl);
    font-size: var(--fs-sm);
    text-align: start;
  }
  button[role='option']:is(:hover, :focus-visible, [aria-selected='true']) {
    background: var(--pill);
  }
  button[aria-selected='true']::before {
    content: '';
    position: absolute;
    inset: 8px auto 8px 2px;
    width: 2px;
    border-radius: 2px;
    background: var(--accent);
  }
  @media (pointer: coarse) {
    button[role='combobox'],
    button[role='option'] {
      min-height: 44px;
    }
  }
</style>
