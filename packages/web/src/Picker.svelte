<script lang="ts">
  import { tick } from 'svelte';
  import Icon from './Icon.svelte';

  type Choice = { value: string; label?: string };
  let { label, options, value, onChange, onInput, editable = false, disabled = false, placeholder, listId,
    name, required = false, describedBy, class: className = '' }: {
    label: string; options: Choice[]; value: string; onChange: (value: string) => void; onInput?: (value: string) => void;
    editable?: boolean; disabled?: boolean; placeholder?: string; listId?: string;
    name?: string; required?: boolean; describedBy?: string; class?: string;
  } = $props();

  const inWidget = Boolean(window.qt?.webChannelTransport);
  const id = $props.id();
  const menuId = `${id}-options`;
  let trigger = $state<HTMLButtonElement | HTMLInputElement>();
  let menu = $state<HTMLElement>();
  let open = $state(false);
  let query = $state('');
  let highlighted = $state(-1);
  let visible = $derived(query ? options.filter((option) =>
    `${option.value} ${option.label ?? ''}`.toLowerCase().includes(query.toLowerCase())) : options);

  function position() {
    if (!trigger || !menu || !open) return;
    const anchor = trigger.getBoundingClientRect();
    const margin = 5;
    const gap = 4;
    if (anchor.bottom <= 0 || anchor.top >= innerHeight) { close(); return; }
    const width = Math.min(Math.max(anchor.width, 150), innerWidth - 2 * margin);
    const below = innerHeight - anchor.bottom - gap - margin;
    const above = anchor.top - gap - margin;
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(margin, Math.min(anchor.left, innerWidth - width - margin))}px`;
    const upward = below < Math.min(menu.scrollHeight, 220) && above > below;
    menu.style.maxHeight = `${Math.max(0, Math.min(260, upward ? above : below))}px`;
    menu.style.top = `${upward ? anchor.top - gap - menu.offsetHeight : anchor.bottom + gap}px`;
  }

  function show() {
    if (disabled || !visible.length || !menu) { close(); return; }
    if (!menu.matches(':popover-open')) menu.showPopover();
    open = true;
    position();
    void tick().then(() => { if (open) position(); });
  }

  function close() {
    if (menu?.matches(':popover-open')) menu.hidePopover();
    open = false;
    highlighted = -1;
  }

  function choose(choice: Choice) {
    if (trigger instanceof HTMLInputElement) trigger.value = choice.value;
    onChange(choice.value);
    close();
  }

  function toggle() {
    if (open) { close(); return; }
    query = '';
    highlighted = options.findIndex((option) => option.value === value);
    show();
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (open && event.key === 'Escape') event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Enter' || (!editable && event.key === ' ')) {
      if (open && visible[highlighted]) {
        event.preventDefault();
        choose(visible[highlighted]);
      } else if (editable && trigger instanceof HTMLInputElement) onChange(trigger.value);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    if (editable && (event.key === 'Home' || event.key === 'End')) return;
    event.preventDefault();
    if (!open) { query = ''; show(); }
    if (!visible.length) return;
    if (event.key === 'Home') highlighted = 0;
    else if (event.key === 'End') highlighted = visible.length - 1;
    else if (event.key === 'ArrowDown') highlighted = Math.min(highlighted + 1, visible.length - 1);
    else highlighted = highlighted < 0 ? visible.length - 1 : Math.max(highlighted - 1, 0);
    menu?.children[highlighted]?.scrollIntoView({ block: 'nearest' });
  }

  $effect(() => {
    if (!open) return;
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  });
</script>

{#if !inWidget}
  {#if editable}
    <input class={className} aria-label={label} aria-describedby={describedBy} {placeholder} {value}
      {disabled} {name} {required} list={listId ?? menuId} spellcheck="false"
      oninput={(event) => onInput?.(event.currentTarget.value)}
      onchange={(event) => onChange(event.currentTarget.value)} />
    <datalist id={listId ?? menuId}>
      {#each options as option}<option value={option.value}>{option.label ?? ''}</option>{/each}
    </datalist>
  {:else}
    <select class={className} aria-label={label} aria-describedby={describedBy} {value} {disabled} {name} {required}
      onchange={(event) => onChange(event.currentTarget.value)}>
      {#each options as option}<option value={option.value}>{option.label ?? option.value}</option>{/each}
    </select>
  {/if}
{:else}
  {#if editable}
    <input bind:this={trigger} class={className} role="combobox" aria-label={label} aria-describedby={describedBy}
      aria-controls={menuId} aria-expanded={open} aria-autocomplete="list"
      aria-activedescendant={open && highlighted >= 0 ? `${menuId}-${highlighted}` : undefined}
      {placeholder} {value} {disabled} {name} {required} spellcheck="false" autocomplete="off"
      onclick={() => { if (!open) { query = ''; show(); } }}
      oninput={(event) => { query = event.currentTarget.value; onInput?.(query); highlighted = -1; show(); }}
      onchange={(event) => onChange(event.currentTarget.value)} onkeydown={keydown} />
  {:else}
    <button bind:this={trigger} type="button" class={`picker-trigger ${className}`} role="combobox"
      aria-label={label} aria-describedby={describedBy} aria-controls={menuId} aria-expanded={open}
      aria-activedescendant={open && highlighted >= 0 ? `${menuId}-${highlighted}` : undefined}
      aria-required={required || undefined} {disabled} onclick={toggle} onkeydown={keydown}>
      <span>{options.find((option) => option.value === value)?.label ?? value}</span><Icon name="down" size={13} />
    </button>
    {#if name}
      <input class="sr-only" tabindex="-1" aria-hidden="true" {name} {value} {required} {disabled}
        oninvalid={(event) => { event.preventDefault(); trigger?.focus(); show(); }} />
    {/if}
  {/if}
  <div bind:this={menu} class="picker-menu" id={menuId} popover="auto" role="listbox" aria-label={label}
    ontoggle={(event) => { open = event.newState === 'open'; }}>
    {#each visible as choice, index}
      <button type="button" role="option" id={`${menuId}-${index}`} tabindex="-1"
        aria-selected={choice.value === value} class:highlighted={index === highlighted}
        onmousedown={(event) => event.preventDefault()} onclick={() => choose(choice)}>
        {choice.label ?? choice.value}
      </button>
    {/each}
  </div>
{/if}

<style>
  :where(.picker-trigger) {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
    padding: 9px 11px;
    background: var(--surface);
    color: var(--ink);
    border: 1px solid var(--border);
    border-radius: 6px;
    font: inherit;
    text-align: start;
  }
  .picker-trigger span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .picker-menu {
    position: fixed;
    inset: auto;
    margin: 0;
    padding: 3px;
    overflow: auto;
    overscroll-behavior: contain;
    border: 1px solid var(--border);
    border-radius: 7px;
    color: var(--ink);
    background: var(--surface);
    box-shadow: 0 5px 18px #0004;
  }
  .picker-menu button {
    width: 100%;
    display: block;
    padding: 7px 9px;
    border: 0;
    border-radius: 4px;
    color: inherit;
    background: transparent;
    text-align: start;
    overflow-wrap: anywhere;
    font-size: 13px;
  }
  .picker-menu button[aria-selected="true"] { font-weight: 680; }
  .picker-menu button.highlighted, .picker-menu button:hover { color: var(--accent-ink); background: var(--accent-soft); }
</style>
