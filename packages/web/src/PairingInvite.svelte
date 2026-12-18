<script lang="ts">
  import { tick } from 'svelte';
  import { pairingLink, type PairingCode } from '@assistant/protocol';

  let { invite }: { invite: PairingCode } = $props();
  let copied = $state<'link' | 'code'>();
  let manualValue = $state('');
  let copyField = $state<HTMLInputElement>();

  async function copy(kind: 'link' | 'code') {
    const value = kind === 'link' ? pairingLink(invite.url ?? location.origin, invite.code) : invite.code;
    try {
      await navigator.clipboard.writeText(value);
      copied = kind;
      manualValue = '';
    } catch {
      copied = undefined;
      manualValue = value;
      await tick();
      copyField?.focus();
      copyField?.select();
    }
  }
</script>

<div class="pairing-invite">
  <div role="status"><strong>Pairing code</strong><code>{invite.code}</code><small>Use it once within five minutes.</small></div>
  <span class="button-row">
    <button type="button" class="secondary small" onclick={() => copy('link')}>{copied === 'link' ? 'Link copied' : 'Copy pairing link'}</button>
    <button type="button" class="secondary small" onclick={() => copy('code')}>{copied === 'code' ? 'Code copied' : 'Copy code'}</button>
  </span>
  {#if manualValue}
    <label class="field-label pairing-copy">Copy manually<input bind:this={copyField} value={manualValue} readonly /></label>
  {/if}
</div>
