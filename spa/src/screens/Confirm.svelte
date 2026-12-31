<script lang="ts">
  import { tick } from 'svelte';

  /** A button that asks again, in place, before it does anything. */
  let { label, name, question, yes, confirm, busy = false }: {
    label: string; name?: string; question: string; yes: string; confirm: () => void; busy?: boolean;
  } = $props();

  let asking = $state(false);
  let opener = $state<HTMLButtonElement>();
  let keep = $state<HTMLButtonElement>();

  async function set(value: boolean) {
    asking = value;
    await tick();
    (value ? keep : opener)?.focus();
  }
</script>

{#if asking}
  <span class="confirm" role="group" aria-label={name ?? label}>
    <span>{question}</span>
    <button class="btn" type="button" aria-disabled={busy}
      onclick={() => { if (!busy) { asking = false; confirm(); } }}>{yes}</button>
    <button class="btn" type="button" bind:this={keep} onclick={() => set(false)}>Keep it</button>
  </span>
{:else}
  <button class="btn" type="button" aria-label={name} aria-disabled={busy} bind:this={opener}
    onclick={() => !busy && set(true)}>{label}</button>
{/if}
