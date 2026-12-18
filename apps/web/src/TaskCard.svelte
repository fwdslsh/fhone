<script lang="ts">
  import { isTerminal, type ApprovalReply, type Task } from '@assistant/protocol';
  import ApprovalCard from './ApprovalCard.svelte';
  import Icon from './Icon.svelte';
  let { task, onCancel, onAmend, onAnswer, onOpen }: {
    task: Task; onCancel: (id: string) => void; onAmend: (id: string, text: string) => void;
    onAnswer: (id: string, approval: string, reply: ApprovalReply) => void;
    onOpen: (id: string, url: string) => void;
  } = $props();
  let correction = $state('');
  let editing = $state(false);
  let details = $state(false);
  const statuses = { starting: 'Starting', running: 'In progress', awaiting: 'Needs approval', completed: 'Completed', cancelled: 'Cancelled', failed: 'Failed' };

</script>
<article class="task-card">
  <div class="task-top">
    <div class="task-icon" class:finished={task.status === 'completed'}><Icon name={task.status === 'completed' ? 'check' : task.status === 'awaiting' ? 'alert' : 'tasks'} size={16}/></div>
    <div class="task-status {task.status}">{statuses[task.status]}</div>
  </div>
  <h3>{task.request}</h3>
  <div class="task-meta">{task.project} <span>·</span> {task.agent}{#if task.model} <span>·</span> {task.model.providerID}/{task.model.id}{/if}</div>
  {#if task.correction}<p class="task-detail">Correction · {task.correction}</p>{/if}
  {#if task.progress}<p class="task-detail">{task.progress}</p>{/if}
  {#each task.approvals as approval (approval.id)}
    <ApprovalCard {approval} onAnswer={(id, reply) => onAnswer(task.id, id, reply)} />
  {/each}
  {#if task.result}
    <p class="task-detail">{task.result.spoken}</p>
    {#if details}<p class="full-result">{task.result.detail}</p>{/if}
    <div class="button-row">
      <button class="text-button small" aria-expanded={details} onclick={() => details = !details}>{details ? 'Hide details' : 'View details'}</button>
      {#each task.result.links as url (url)}
        <button class="secondary small" title={url} onclick={() => onOpen(task.id, url)}><Icon name="link" size={15}/>{url.includes('/issues/') ? 'Open issue' : 'Open link'}</button>
      {/each}
    </div>
  {:else if !isTerminal(task.status)}
    <div class="button-row">
      <button class="text-button small" aria-expanded={editing} disabled={task.status === 'starting'} onclick={() => editing = !editing}>Amend</button>
      <button class="text-button small" onclick={() => onCancel(task.id)}>Cancel task</button>
    </div>
    {#if editing}
      <form class="inline-form" onsubmit={(event) => { event.preventDefault(); if (correction.trim()) { onAmend(task.id, correction.trim()); editing = false; correction = ''; } }}>
        <input bind:value={correction} aria-label="Correction" placeholder="Describe the correction" required />
        <button class="primary small">Send</button>
      </form>
    {/if}
  {/if}
</article>
