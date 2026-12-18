<script lang="ts">
  import type { SpeechProviderInput } from '@assistant/protocol';

  let { onAdd, onCancel, suggestedName = '' }: {
    onAdd: (connection: SpeechProviderInput) => Promise<boolean>;
    onCancel?: () => void;
    suggestedName?: string;
  } = $props();

  let name = $state('');
  let stt = $state({ url: '', model: '', token: '' });
  let tts = $state({ url: '', model: '', token: '' });
  let voice = $state('');
  let saving = $state(false);
  let canSave = $derived([name.trim() || suggestedName, stt.url, stt.model, tts.url, tts.model, voice].every((value) => value.trim()));

  async function save() {
    if (!canSave || saving) return;
    saving = true;
    try {
      const endpoint = (value: typeof stt) => ({
        url: value.url.trim(), model: value.model.trim(), token: value.token.trim() || undefined
      });
      if (await onAdd({ name: name.trim() || suggestedName, stt: endpoint(stt), tts: endpoint(tts), voice: voice.trim() })) onCancel?.();
    } finally {
      saving = false;
    }
  }
</script>

<div class="instance-fields">
  {#if !suggestedName}<label class="field-label">Speech connection name<input maxlength="80" bind:value={name} /></label>{/if}
  <fieldset class="speech-endpoint">
    <legend>Speech to text</legend>
    <label class="field-label">Transcription base URL<input type="url" maxlength="600" spellcheck="false" bind:value={stt.url} placeholder="https://speech.example.com/v1" /></label>
    <label class="field-label">Transcription model ID<input maxlength="120" spellcheck="false" bind:value={stt.model} /></label>
    <label class="field-label">Transcription API key (optional)<input type="password" maxlength="4000" autocomplete="new-password" bind:value={stt.token} /></label>
  </fieldset>
  <fieldset class="speech-endpoint">
    <legend>Text to speech</legend>
    <label class="field-label">Speech base URL<input type="url" maxlength="600" spellcheck="false" bind:value={tts.url} placeholder="https://speech.example.com/v1" /></label>
    <label class="field-label">Speech model ID<input maxlength="120" spellcheck="false" bind:value={tts.model} /></label>
    <label class="field-label">Default voice ID<input maxlength="120" spellcheck="false" bind:value={voice} /></label>
    <label class="field-label">Speech API key (optional)<input type="password" maxlength="4000" autocomplete="new-password" bind:value={tts.token} /></label>
  </fieldset>
  <div class="button-row">
    <button class={suggestedName ? 'primary' : 'secondary small'} type="button" disabled={!canSave || saving} onclick={save}>{saving ? 'Adding…' : 'Add speech connection'}</button>
    {#if onCancel}<button class="text-button small" type="button" disabled={saving} onclick={onCancel}>Cancel</button>{/if}
  </div>
</div>
