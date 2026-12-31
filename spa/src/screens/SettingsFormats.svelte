<script lang="ts">
  import { tick } from 'svelte';
  import { held } from '../lib/drafts';
  import { formatUse, SKELETON } from '../lib/settings';
  import { page } from '../lib/settings.svelte';
  import type { Settings } from '../lib/types';
  import FormatEditor from './FormatEditor.svelte';

  let { household }: { household: Settings } = $props();

  /** What became of a format that is no longer on the page as it was. */
  let said = $state('');
  let heading: HTMLHeadingElement;
  let section: HTMLElement;

  async function add() {
    said = '';
    page.newFormat ??= held(SKELETON);
    await tick();
    section.querySelector<HTMLElement>('textarea[data-draft]')?.focus();
  }

  async function moved(message: string) {
    said = message;
    await tick();
    heading?.focus();
  }
</script>

<section aria-labelledby="s-formats" bind:this={section}>
  <h2 id="s-formats" tabindex="-1" bind:this={heading}>Bank formats</h2>
  <p class="quiet help">A format says how to recognise one kind of bank export and how to read it. It is written as JSON.
    Test it with a real export, then compare a few rows with the bank's own page.</p>

  <details class="help-list">
    <summary>The settings a format can have</summary>
    <dl>
      <dt>id, name</dt><dd>A unique key, which cannot be changed later, and a label.</dd>
      <dt>recognise</dt><dd>How to tell this kind of file, from its first 4 KB. At least one of headerIncludes (column
        names on one line), textPattern (a regular expression) or filenamePattern (a regular expression).</dd>
      <dt>table</dt><dd>headerIncludes: the first row holding all of these is the header. split: "csv", or "padded-csv"
        for cells padded with spaces. footerPattern (optional): the table ends at the first row it matches.</dd>
      <dt>columns</dt><dd>Header names for date and description, and as needed amount, debit, credit, flag, status, id,
        reference, balance, otherAmount, otherCurrency, rate and currency. otherAmount and otherCurrency go together.
        Set currency where the file names one on each row: a file in another currency than its account's is then
        refused.</dd>
      <dt>date</dt><dd>The shape of a date, built from YYYY, YY, MM, DD, HH, mm and ss, with other characters as they
        appear.</dd>
      <dt>amount</dt><dd>style "signed" (one amount column), "debit-credit" (two columns) or "flag" (an amount and a flag
        column, with debitFlag and creditFlag). flip: true where the file shows spending as positive.</dd>
      <dt>identity</dt><dd>What tells two transactions apart: "id", "reference", "balance" or "count". The one named needs
        its column, except "count". It cannot be changed once transactions have been read.</dd>
      <dt>pending</dt><dd>Optional. pendingValue is what the status column holds for a pending row.</dd>
      <dt>payeePattern</dt><dd>Optional. A regular expression whose first capture group is the payee in the
        description. Changing it renames the payees of transactions already read, and their rules with them.</dd>
      <dt>Regular expressions</dt><dd>At most 200 characters, with no reference back to a group, no look behind, no
        repeat of a group that itself holds a repeat or a choice, and at most two of *, + and open ranges such as &#123;2,&#125;.
        Each looks at no more than 500 characters at a time.</dd>
      <dt>minorUnits</dt><dd>Decimal places of the amounts, usually 2. They must be those of the account's currency.</dd>
      <dt>checkBalance</dt><dd>Optional, and worth setting whenever there is a balance column: the file is refused unless
        the balances follow from the amounts. direction is "held" (the balance rises with money in) or "owed" (it rises
        with money out, as on a credit card). order is "oldest-first" or "newest-first". A credit card needs "owed" and
        every other kind of account "held".</dd>
    </dl>
  </details>

  <p role="status">{said}</p>

  {#each Object.keys(page.drafts.formats) as id (id)}
    {@const use = formatUse(household.accounts, id)}
    <FormatEditor {id} linked={use.linked} used={use.used} {moved} />
  {/each}
  {#if page.newFormat}
    <FormatEditor id={null} linked={false} used={false} {moved} />
  {:else}
    <p class="gap-top"><button class="btn" type="button" onclick={add}>New format</button></p>
  {/if}
</section>
