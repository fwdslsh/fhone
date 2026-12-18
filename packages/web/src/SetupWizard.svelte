<script lang="ts">
  import type { OpenCodeInstance, OpenCodeInstanceInput, PairingCode, ProviderInfo, SpeechProviderInput } from '@assistant/protocol';
  import Icon from './Icon.svelte';
  import Picker from './Picker.svelte';
  import OpenCodeConnectionForm from './OpenCodeConnectionForm.svelte';
  import SpeechProviderForm from './SpeechProviderForm.svelte';
  import PairingInvite from './PairingInvite.svelte';

  let { launchCode, paired, ready, instances, providers, instanceId, providerId, onPair, onAddInstance,
    onAddSpeech, onSave, onCode, onRetry, onFinish, connectionError }: {
    launchCode: string;
    paired: boolean;
    ready: boolean;
    instances: OpenCodeInstance[];
    providers: ProviderInfo[];
    instanceId?: string;
    providerId?: string;
    onPair: (code: string, name: string) => Promise<void>;
    onAddInstance: (connection: OpenCodeInstanceInput) => Promise<OpenCodeInstance>;
    onAddSpeech: (connection: SpeechProviderInput) => Promise<ProviderInfo>;
    onSave: (instance: string, voice: string) => Promise<void>;
    onCode: () => Promise<PairingCode>;
    onRetry: () => Promise<void>;
    onFinish: () => void;
    connectionError: string;
  } = $props();

  let step = $state<'opencode' | 'voice' | 'done'>();
  let phase = $derived(!paired ? 'device' : !ready ? 'loading' : step ?? (instanceId && providerId ? 'done' : 'opencode'));
  let title = $derived({ device: 'Pair this browser', loading: 'Connecting to fhone', opencode: 'Connect OpenCode',
    voice: 'Connect voice services', done: 'fhone is ready' }[phase]);
  let heading = $state<HTMLHeadingElement>();
  let manual = $state(false);
  let code = $state('');
  let name = $state('This browser');
  let instanceChoice = $state('');
  let voiceChoice = $state('');
  let voiceProviders = $derived(providers.filter((provider) => provider.defaults));
  let selectedInstance = $derived(instanceChoice || instanceId || instances[0]?.id || '');
  let selectedVoice = $derived(voiceChoice || providerId || voiceProviders[0]?.id || '');
  let addingInstance = $state(false);
  let addingSpeech = $state(false);
  let pending = $state(false);
  let error = $state('');
  let pairing = $state<PairingCode>();

  $effect(() => { if (phase && heading) heading.focus({ preventScroll: true }); });

  function showError(cause: unknown) { error = cause instanceof Error ? cause.message : 'Something went wrong. Try again.'; }

  async function pairDevice(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    pending = true;
    error = '';
    try { await onPair(manual || !launchCode ? code : launchCode, name); }
    catch (cause) { showError(cause); manual = true; }
    finally { pending = false; }
  }

  function showVoice() {
    error = '';
    step = 'voice';
  }

  async function addInstance(connection: OpenCodeInstanceInput) {
    pending = true;
    error = '';
    try {
      instanceChoice = (await onAddInstance(connection)).id;
      addingInstance = false;
      showVoice();
      return true;
    } catch (cause) { showError(cause); return false; }
    finally { pending = false; }
  }

  async function addSpeech(connection: SpeechProviderInput) {
    pending = true;
    error = '';
    try {
      voiceChoice = (await onAddSpeech(connection)).id;
      addingSpeech = false;
      await saveSelections();
      return true;
    } catch (cause) { showError(cause); return false; }
    finally { pending = false; }
  }

  async function finishSetup() {
    if (pending || !selectedInstance || !selectedVoice) return;
    pending = true;
    error = '';
    try { await saveSelections(); }
    catch (cause) { showError(cause); }
    finally { pending = false; }
  }

  async function saveSelections() {
    await onSave(selectedInstance, selectedVoice);
    step = 'done';
  }

  async function issueCode() {
    pending = true;
    error = '';
    try { pairing = await onCode(); }
    catch (cause) { showError(cause); }
    finally { pending = false; }
  }

</script>

<main class="setup-page">
  <section class="setup-card" aria-labelledby="setup-title">
    <header class="setup-heading">
      <div class="brand-symbol"><Icon name="wave" size={24} /></div>
      <div><p>fhone by fwdslsh</p><h1 id="setup-title" bind:this={heading} tabindex="-1">{title}</h1></div>
    </header>

    {#if phase === 'device' || phase === 'opencode' || phase === 'voice'}
      <ol class="setup-steps" aria-label="Setup progress">
        <li aria-current={phase === 'device' ? 'step' : undefined}>Device</li>
        <li aria-current={phase === 'opencode' ? 'step' : undefined}>OpenCode</li>
        <li aria-current={phase === 'voice' ? 'step' : undefined}>Voice</li>
      </ol>
    {/if}
    {#if error || (phase === 'loading' && connectionError)}
      <p role="alert" class="error setup-error">{error || connectionError}</p>
    {/if}

    {#if phase === 'device'}
      <form class="setup-fields" onsubmit={pairDevice}>
        {#if launchCode && !manual}
          <p class="field-help">A paired browser can manage assistant settings and add other devices.</p>
        {:else}
          <p class="field-help">Enter a code from your setup launcher or a paired device.</p>
          <label class="field-label">Pairing code<input bind:value={code} required maxlength="10" spellcheck="false" autocomplete="one-time-code" /></label>
        {/if}
        <label class="field-label">Device name<input bind:value={name} required maxlength="80" /></label>
        <button class="primary" disabled={pending}>{pending ? 'Pairing…' : 'Pair this browser'}</button>
      </form>
    {:else if phase === 'loading'}
      {#if connectionError}<button class="secondary" onclick={() => void onRetry()}>Reconnect</button>
      {:else}<p role="status" class="field-help">Loading your assistant profiles…</p>{/if}
    {:else if phase === 'opencode'}
      <p class="field-help">Enter the URL of your OpenCode server and its credentials if required.</p>
      {#if selectedInstance && !addingInstance}
        <label class="field-label">OpenCode instance
          <Picker label="OpenCode instance" value={selectedInstance} options={instances.map(({ id, name }) => ({ value: id, label: name }))}
            onChange={(id) => instanceChoice = id} />
        </label>
        <div class="button-row">
          <button class="primary" onclick={showVoice}>Continue</button>
          <button class="text-button" onclick={() => addingInstance = true}>Add another server</button>
        </div>
      {:else}
        <OpenCodeConnectionForm suggestedName="OpenCode" onAdd={addInstance}
          onCancel={selectedInstance ? () => { addingInstance = false; error = ''; } : undefined} />
      {/if}
    {:else if phase === 'voice'}
      <p class="field-help">Add the services that turn speech into text and read replies aloud.</p>
      {#if selectedVoice && !addingSpeech}
        <label class="field-label">Speech connection
          <Picker label="Speech connection" value={selectedVoice} options={voiceProviders.map(({ id, name }) => ({ value: id, label: name ?? id }))}
            onChange={(id) => voiceChoice = id} />
        </label>
        <div class="button-row">
          <button class="primary" disabled={pending} onclick={finishSetup}>{pending ? 'Saving…' : 'Finish setup'}</button>
          <button class="text-button" disabled={pending} onclick={() => addingSpeech = true}>Add another connection</button>
        </div>
      {:else}
        <SpeechProviderForm suggestedName="Speech services" onAdd={addSpeech}
          onCancel={selectedVoice ? () => { addingSpeech = false; error = ''; } : undefined} />
      {/if}
    {:else}
      <p class="field-help">This browser is paired. You can also get a code for a phone or another device.</p>
      {#if pairing}
        {#key pairing.code}<PairingInvite invite={pairing} />{/key}
      {/if}
      <div class="button-row">
        <button class="primary" onclick={onFinish}>Open fhone <Icon name="chevron" size={16} /></button>
        <button class="secondary" disabled={pending} onclick={issueCode}>{pairing ? 'Get a new code' : 'Get a pairing code'}</button>
      </div>
    {/if}

    {#if phase === 'opencode' || phase === 'voice'}
      <footer class="setup-footer">
        {#if phase === 'voice'}<button class="text-button" disabled={pending} onclick={() => { step = 'opencode'; error = ''; }}>Back</button>{/if}
        <button class="text-button" disabled={pending} onclick={onFinish}>Finish later</button>
      </footer>
    {/if}
  </section>
</main>
