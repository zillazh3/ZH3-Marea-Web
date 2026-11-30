<script lang="ts">
  interface Props {
    checked: boolean;
    label: string;
    disabled?: boolean;
    role?: 'switch' | 'menuitemcheckbox';
    onchange: (checked: boolean) => void;
  }

  const { checked, label, disabled = false, role = 'switch', onchange }: Props = $props();
</script>

<button
  type="button"
  {role}
  aria-checked={checked}
  aria-label={label}
  {disabled}
  onclick={() => {
    if (!disabled) onchange(!checked);
  }}
></button>

<style>
  button {
    position: relative;
    width: 38px;
    height: 22px;
    border-radius: var(--r-pill);
    background: var(--surface-2);
    border: 1px solid var(--border);
    flex: none;
    transition: background var(--dur-fast);
  }

  button::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--text);
    transition: transform var(--dur-ui) var(--ease);
  }

  /* Touch: grow the hit area to 44px without changing the look. */
  @media (pointer: coarse) {
    button::before {
      content: '';
      position: absolute;
      inset: -11px -4px;
    }
  }

  button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  button[aria-checked='true'] {
    background: var(--grad);
    border-color: transparent;
  }

  button[aria-checked='true']::after {
    transform: translateX(16px);
    background: var(--on-accent);
  }
</style>
