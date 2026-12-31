<script lang="ts">
  import { rail, type PartKey } from '../lib/dashboard';
  import { money } from '../lib/format';

  /** The one bar of the money screens. It is a picture: the figures beside it say the same. */
  let { parts, limit, currency }: {
    parts: { key: PartKey; label: string; minor: number }[]; limit: number; currency: string;
  } = $props();
  const drawn = $derived(rail(parts, limit));
</script>

<div class="rail-wrap" aria-hidden="true">
  <div class="rail">
    {#each drawn.fills as fill (fill.key)}
      <div class="fill f-{fill.key}" style:width="{fill.width}%" title="{fill.label}: {money(fill.minor, currency)}"></div>
    {/each}
  </div>
  {#if drawn.mark !== null}
    <!-- A mark near the left edge has its label after it, where there is room. -->
    <div class="mark" class:low={drawn.mark < 30} style:left="{drawn.mark}%"><span>{money(limit, currency)} budget</span></div>
  {/if}
</div>
