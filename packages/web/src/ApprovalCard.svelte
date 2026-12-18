<script lang="ts">
  import Picker from './Picker.svelte';
  import type { Approval, ApprovalReply } from '@assistant/protocol';
  let { approval, onAnswer }: { approval: Approval; onAnswer: (id: string, reply: ApprovalReply) => void } = $props();

  let selections = $state<Record<string, string>>({});

  function submitForm(event: SubmitEvent, approval: Approval) {
    event.preventDefault();
    const data = new FormData(event.currentTarget as HTMLFormElement);
    const values: Record<string, string | string[] | boolean> = {};
    for (const field of approval.fields ?? []) {
      const entries = data.getAll(field.key).map(String);
      if (field.kind === 'boolean') values[field.key] = data.has(field.key);
      else if (field.kind === 'multiselect') values[field.key] = entries;
      else if (entries[0]) values[field.key] = entries[0];
    }
    onAnswer(approval.id, values);
  }
</script>
<section class="approval-box" aria-label="Agent approval">
  <p>{approval.text}</p>
  {#if approval.fields}
    <form onsubmit={(event) => submitForm(event, approval)}>
      {#each approval.fields as field (field.key)}
        <label class="field-label">
          {field.label}
          {#if field.description}<small>{field.description}</small>{/if}
          {#if field.options && field.kind === 'select'}
            <Picker label={field.label} name={field.key} required={field.required} value={selections[field.key] ?? ''}
              options={[{ value: '', label: 'Choose an option' }, ...field.options]} onChange={(value) => selections[field.key] = value} />
          {:else if field.options && field.kind === 'multiselect'}
            <select name={field.key} required={field.required} multiple>
              {#each field.options as option}<option value={option.value}>{option.label}</option>{/each}
            </select>
          {:else if field.kind === 'boolean'}
            <input type="checkbox" name={field.key} />
          {:else}
            <input name={field.key} required={field.required} />
          {/if}
        </label>
      {/each}
      <div class="button-row"><button class="primary small" type="submit">Send answer</button><button class="secondary small" type="button" onclick={() => onAnswer(approval.id, 'no')}>Decline</button></div>
    </form>
  {:else}
    <div class="button-row">
      {#if approval.decisions?.includes('yes') ?? true}<button class="primary small" onclick={() => onAnswer(approval.id, 'yes')}>Allow once</button>{/if}
      {#if approval.decisions?.includes('no') ?? true}<button class="secondary small" onclick={() => onAnswer(approval.id, 'no')}>Deny</button>{/if}
      {#if approval.decisions?.includes('always') ?? true}<button class="text-button small" onclick={() => onAnswer(approval.id, 'always')}>Always allow</button>{/if}
    </div>
  {/if}
</section>
