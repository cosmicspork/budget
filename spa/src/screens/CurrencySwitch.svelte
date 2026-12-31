<script lang="ts">
  import { symbol } from '../lib/format';
  import type { Currencies } from '../lib/types';
  import { view } from '../lib/view.svelte';

  /** `shown` is the currency of the numbers on the screen. */
  let { currencies, shown }: { currencies: Currencies; shown: string | undefined } = $props();
</script>

<div class="seg" role="group" aria-label="Currency">
  {#each [currencies.primary, currencies.secondary] as code (code)}
    <button type="button" aria-pressed={shown === code} aria-label={code} title={code}
      onclick={() => (view.currency = code)}>{symbol(code)}</button>
  {/each}
</div>
