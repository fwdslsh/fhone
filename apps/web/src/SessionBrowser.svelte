<script lang="ts">
  import type { OpenCodeInstance, OpenCodeSession, OpenCodeSessionHistory, OpenCodeSessionPage, OpenCodeSessionRef } from '@assistant/protocol';
  import Icon from './Icon.svelte';
  import Picker from './Picker.svelte';

  let { instances, profiles, selected, compatible, list, history, onChoose, onNew }: {
    instances: OpenCodeInstance[];
    profiles: { value: string; label: string }[];
    selected?: OpenCodeSessionRef;
    compatible: (instanceId: string) => { value: string; label: string }[];
    list: (instanceId: string, cursor?: string) => Promise<OpenCodeSessionPage>;
    history: (session: OpenCodeSessionRef) => Promise<OpenCodeSessionHistory>;
    onChoose: (result: OpenCodeSessionHistory, profileId: string) => void;
    onNew: () => void;
  } = $props();
  const heading = $props.id();
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let dialog: HTMLDialogElement;
  let instanceId = $state('');
  let sessions = $state<OpenCodeSession[]>([]);
  let next = $state<string>();
  let loading = $state(false);
  let error = $state('');
  let unlinked = $state<OpenCodeSessionHistory>();
  let profileId = $state('');
  let request = 0;
  let profileChoices = $derived(unlinked ? compatible(unlinked.session.instanceId) : []);

  export function show(initialInstance?: string) {
    dialog.showModal();
    void load(instances.find((item) => item.id === initialInstance)?.id ?? instances[0].id);
  }

  async function load(instance: string, cursor?: string) {
    const current = ++request;
    instanceId = instance;
    unlinked = undefined;
    if (!cursor) {
      sessions = [];
      next = undefined;
    }
    error = '';
    loading = true;
    try {
      const page = await list(instance, cursor);
      if (current !== request) return;
      const seen = new Set(sessions.map((session) => session.id));
      sessions = [...sessions, ...page.sessions.filter((session) => !seen.has(session.id))];
      next = page.next;
    } catch (cause) {
      if (current === request) error = cause instanceof Error ? cause.message : 'Could not load OpenCode sessions.';
    } finally {
      if (current === request) loading = false;
    }
  }

  async function choose(session: OpenCodeSession) {
    const current = ++request;
    loading = true;
    error = '';
    unlinked = undefined;
    try {
      const result = await history(session);
      if (current !== request) return;
      if (result.session.profileId) {
        if (!profiles.some((profile) => profile.value === result.session.profileId)) {
          error = 'The assistant profile for this session is unavailable.';
          return;
        }
        open(result, result.session.profileId);
      } else {
        unlinked = result;
        const options = compatible(session.instanceId);
        profileId = options.length === 1 ? options[0].value : '';
      }
    } catch (cause) {
      if (current === request) error = cause instanceof Error ? cause.message : 'Could not open the session.';
    } finally {
      if (current === request) loading = false;
    }
  }

  function open(result: OpenCodeSessionHistory, profile: string) {
    dialog.close();
    onChoose(result, profile);
  }
</script>

<dialog class="session-dialog" aria-labelledby={heading} bind:this={dialog} onclose={() => { if (!dialog.open) request++; }}>
  <div class="session-dialog-heading">
    <h2 id={heading}>OpenCode sessions</h2>
    <button class="icon-button" aria-label="Close sessions" onclick={() => dialog.close()}><Icon name="close" size={17} /></button>
  </div>
  <div class="session-dialog-controls session-instance">
    <Picker label="OpenCode instance" value={instanceId} options={instances.map((item) => ({ value: item.id, label: item.name }))}
      onChange={(value) => void load(value)} />
  </div>
  {#if error}<p class="session-dialog-note" role="alert">{error}</p>{/if}
  <div class="session-list" aria-busy={loading}>
    {#each sessions as session (session.id)}
      <button class="session-option" class:pending={unlinked?.session.id === session.id}
        aria-current={selected?.instanceId === session.instanceId && selected.id === session.id ? true : undefined}
        disabled={loading} onclick={() => void choose(session)}>
        <span>{session.title || 'Untitled session'}</span>
        <small>
          {profiles.find((profile) => profile.value === session.profileId)?.label ?? session.agent ?? 'OpenCode'}
          · {date.format(session.updatedAt)}
        </small>
      </button>
    {:else}
      {#if loading}<p class="session-dialog-note" role="status">Loading sessions…</p>
      {:else if !error}<p class="session-dialog-note">No sessions on this instance yet.</p>{/if}
    {/each}
    {#if next}<button class="text-button small" disabled={loading} onclick={() => void load(instanceId, next)}>Load more</button>{/if}
  </div>
  {#if unlinked}
    <div class="session-dialog-controls session-link-profile">
      {#if profileChoices.length}
        <Picker class="session-profile-picker" label="Assistant for this session" value={profileId} options={[{ value: '', label: 'Choose an assistant' }, ...profileChoices]}
          onChange={(value) => profileId = value} />
        <button class="primary small" disabled={!profileId} onclick={() => unlinked && open(unlinked, profileId)}>Open session</button>
      {:else}
        <p class="session-dialog-note">Configure an assistant profile for this instance in Settings to open this session.</p>
      {/if}
    </div>
  {:else}
    <div class="session-dialog-controls session-link-profile">
      <button class="secondary small" onclick={() => { dialog.close(); onNew(); }}>New conversation</button>
    </div>
  {/if}
</dialog>
