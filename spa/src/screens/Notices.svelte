<script lang="ts">
  import { budgetNotice, type AttentionItem } from '../lib/dashboard';
  import type { BudgetMissing } from '../lib/types';
  import Warning from './Warning.svelte';

  /** What makes the figures below short, above them all. */
  let { items, budgetMissing }: { items: AttentionItem[]; budgetMissing: BudgetMissing } = $props();
  const budget = $derived(budgetNotice(budgetMissing));
</script>

{#if budget}
  <p class="notice"><Warning /> {budget}
    <a class="link" href="#settings">Open settings</a></p>
{/if}
{#each items as item (item.text)}
  <p class="notice"><Warning /> {item.text}
    {#if item.link}<a class="link" href={item.link}>{item.linkText}</a>{/if}</p>
{/each}
