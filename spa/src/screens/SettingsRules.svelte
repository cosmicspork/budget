<script lang="ts">
  import { tick } from 'svelte';
  import * as api from '../lib/api';
  import { count, day } from '../lib/format';
  import { localDate, ruleFiled } from '../lib/settings';
  import { Forms } from '../lib/sending.svelte';
  import { load } from '../lib/settings.svelte';
  import type { RuleRow, Settings } from '../lib/types';

  let { household }: { household: Settings } = $props();

  const forms = new Forms();
  const sending = $derived(forms.of('delete'));
  /** The rule whose deletion is being asked about. */
  let asking = $state<number | null>(null);
  let heading: HTMLHeadingElement;

  const nameOf = (email: string) => household.members.find((member) => member.email === email)?.name ?? email;
  const rules = $derived([...household.rules].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id));

  async function ask(id: number | null) {
    if (sending.busy) return;
    const last = asking;
    asking = id;
    await tick();
    document.getElementById(id === null ? `delete-rule-${last}` : `keep-rule-${id}`)?.focus();
  }

  async function remove(rule: RuleRow) {
    if (sending.busy) return;
    await forms.run('delete', async () => {
      const { returned } = await api.deleteRule(rule.id);
      await load();
      return `Deleted the rule for ${rule.name}. ${count(returned, 'transaction')} returned to the inbox.`;
    });
    asking = null;
    await tick();
    heading?.focus();
  }
</script>

<section aria-labelledby="s-rules">
  <h2 id="s-rules" tabindex="-1" bind:this={heading}>Rules</h2>
  <p role="status" class:bad={sending.bad}>{sending.said}</p>
  {#if !rules.length}
    <p class="quiet">No rules yet. Each answer in the inbox makes one.</p>
  {:else}
    <div class="scroll">
      <table>
        <thead><tr><th scope="col">Payee</th><th scope="col">Money</th><th scope="col">Filed as</th><th scope="col">Made by</th><th scope="col">When</th>
          <th scope="col"><span class="sr">Delete</span></th></tr></thead>
        <tbody>
          {#each rules as rule (rule.id)}
            <tr>
              <td class="payee">{rule.name}<br><span class="raw quiet">{rule.payeeKey}</span></td>
              <td>{rule.direction === 'out' ? 'Going out' : 'Coming in'}</td>
              <td>{ruleFiled(rule)}</td>
              <td class="payee">{nameOf(rule.createdBy)}</td>
              <td class="when">{day(localDate(rule.createdAt))}</td>
              <td class="num">
                <button class="link" id="delete-rule-{rule.id}" type="button" aria-expanded={asking === rule.id} aria-disabled={sending.busy}
                  aria-label="Delete the rule for {rule.name}, money {rule.direction === 'out' ? 'going out' : 'coming in'}"
                  onclick={() => ask(asking === rule.id ? null : rule.id)}>Delete</button>
              </td>
            </tr>
            {#if asking === rule.id}
              <tr>
                <td colspan="6">
                  <div class="confirm">
                    <span>Delete this rule? The transactions it filed go back to the inbox, except any changed by hand.</span>
                    <button class="btn" type="button" aria-disabled={sending.busy} onclick={() => remove(rule)}>Delete rule</button>
                    <button class="btn" type="button" id="keep-rule-{rule.id}" onclick={() => ask(null)}>Keep it</button>
                  </div>
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>
