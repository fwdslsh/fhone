<script lang="ts">
  import type { OpenCodeInstanceInput } from '@assistant/protocol';
  import Picker from './Picker.svelte';

  let { onAdd, onCancel, suggestedName = '' }: {
    onAdd: (connection: OpenCodeInstanceInput) => Promise<boolean>;
    onCancel?: () => void;
    suggestedName?: string;
  } = $props();

  let name = $state('');
  let url = $state('');
  let authType = $state<OpenCodeInstanceInput['auth']['type']>('none');
  let username = $state('opencode');
  let secret = $state('');
  let connecting = $state(false);
  let canConnect = $derived(Boolean((name.trim() || suggestedName) && url.trim() &&
    (authType === 'none' || (secret.trim() && (authType !== 'basic' || username.trim())))));

  async function add() {
    if (!canConnect || connecting) return;
    connecting = true;
    try {
      const auth: OpenCodeInstanceInput['auth'] = authType === 'basic' ? { type: 'basic', username, password: secret }
        : authType === 'bearer' ? { type: 'bearer', token: secret } : { type: 'none' };
      if (await onAdd({ name: name.trim() || suggestedName, url: url.trim(), auth })) onCancel?.();
    } finally { connecting = false; }
  }
</script>

<div class="instance-fields">
  {#if !suggestedName}
    <label class="field-label">Instance name<input maxlength="80" bind:value={name} placeholder="Lab OpenCode" /></label>
  {/if}
  <label class="field-label">OpenCode URL<input type="url" maxlength="600" spellcheck="false" bind:value={url} placeholder="https://opencode.example.com" /></label>
  <label class="field-label">Authentication
    <Picker label="Authentication" value={authType} onChange={(value) => { authType = value as typeof authType; secret = ''; }}
      options={[{ value: 'none', label: 'None' }, { value: 'basic', label: 'Username and password' }, { value: 'bearer', label: 'Bearer token' }]} />
  </label>
  {#if authType === 'basic'}
    <label class="field-label">Username<input bind:value={username} autocomplete="off" /></label>
  {/if}
  {#if authType !== 'none'}
    <label class="field-label">{authType === 'basic' ? 'Password' : 'Token'}<input type="password" bind:value={secret} autocomplete="new-password" /></label>
  {/if}
  <div class="button-row">
    <button class={suggestedName ? 'primary' : 'secondary small'} type="button" disabled={!canConnect || connecting} onclick={add}>{connecting ? 'Connecting…' : 'Connect instance'}</button>
    {#if onCancel}<button class="text-button small" type="button" disabled={connecting} onclick={onCancel}>Cancel</button>{/if}
  </div>
</div>
