<script lang="ts" generics="T">
  import { tick } from 'svelte';
  import { held, type Held } from '../lib/drafts';

  /** Says when what a form was filled from has moved on under unsaved edits. */
  let { form, busy = false, set, drop, what = 'These settings' }: {
    form: Held<T>; busy?: boolean; set: (next: Held<T>) => void; drop?: () => void; what?: string;
  } = $props();

  async function take(button: EventTarget | null, then: () => void) {
    const around = (button as HTMLElement).closest('form');
    then();
    await tick();
    around?.querySelector<HTMLElement>('input, select, textarea')?.focus();
  }
</script>

<div aria-live="polite">
  {#if form.gone && drop}
    <p class="stale">Deleted elsewhere. Saving makes it again.
      <button class="btn" type="button" onclick={drop}>Discard my changes</button></p>
  {:else if form.latest !== null && !busy}
    <p class="stale">{what} changed elsewhere. Your unsaved edits are still here.
      <button class="btn" type="button" onclick={(e) => take(e.currentTarget, () => set(held(form.latest!)))}>Load the latest</button></p>
  {/if}
</div>
