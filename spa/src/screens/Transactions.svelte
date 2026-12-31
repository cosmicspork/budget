<script lang="ts" module>
  import { NO_FILTERS, type Filters } from '../lib/transactions';

  /** Kept while the page is open, so that changing tabs loses nothing. */
  const filters = $state<Filters>({ ...NO_FILTERS });
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import * as api from '../lib/api';
  import { count, day, signed, today } from '../lib/format';
  import { latest } from '../lib/latest';
  import { live } from '../lib/socket.svelte';
  import {
    actions, categoryChoice, categoryOptions, filed, isFiltered, monthOptions, query, refusalPlace,
  } from '../lib/transactions';
  import { CATEGORIES, type Correction, type ListedTx, type Settings, type TxList } from '../lib/types';
  import { monthName } from '../lib/upload';

  const KINDS = [
    ['unsorted', 'To sort'], ['spend', 'Spending'], ['income', 'Income'], ['refund', 'Refunds'],
    ['transfer', 'Transfers'], ['reversed', 'Reversed payments'],
  ] as const;
  const months = monthOptions(today());

  let household = $state.raw<Settings | null>(null);
  let data = $state.raw<(TxList & { query: string }) | null>(null);
  let settingsFailed = $state('');
  let failed = $state('');
  let said = $state('');
  /** The row being corrected, what is picked in its category list, and the last change the server refused. */
  let open = $state<number | null>(null);
  let picked = $state('');
  let refusal = $state<{ id: number; named: string; reason: string } | null>(null);
  let sending = false;
  let heading: HTMLHeadingElement;

  const takeSettings = latest<Settings>((value) => (household = value), (reason) => (settingsFailed = reason));
  const takeData = latest<NonNullable<typeof data>>((value) => {
    // The same filters with other rows: something changed while this was open.
    if (data?.query === value.query && JSON.stringify(data) !== JSON.stringify(value)) said = 'The list was updated.';
    else if (data?.query !== value.query) said = count(value.transactions.length, 'transaction');
    data = value;
  }, (reason) => (failed = reason));

  const load = (wanted: string) => takeData(api.transactions(wanted).then((list) => ({ ...list, query: wanted })));

  $effect(() => {
    void live.changes.settings;
    takeSettings(api.settings());
  });
  $effect(() => {
    void live.changes.transactions;
    void live.changes.settings;
    load(query(filters));
  });

  const filtered = $derived(isFiltered(filters));
  const place = $derived(refusal && refusalPlace(refusal.id, open, data?.transactions ?? []));

  function edit(tx: ListedTx) {
    open = open === tx.id ? null : tx.id;
    picked = tx.kind === 'income' ? 'income' : tx.category ?? '';
  }

  /** Sends one change. The row shows it once the server has answered and the list is fetched again. */
  async function correct(tx: ListedTx, change: Correction) {
    if (sending) return;
    sending = true;
    refusal = null;
    said = '';
    let saved = false;
    try {
      await api.correct(tx.id, change);
      saved = true;
    } catch (error) {
      const named = `${tx.description}, ${signed(tx.amountMinor, tx.currency)} on ${day(tx.date)}`;
      refusal = { id: tx.id, named, reason: (error as Error).message };
    }
    await load(query(filters));
    sending = false;
    await tick();
    const gone = !data?.transactions.some((each) => each.id === tx.id);
    if (saved) said = gone ? 'Saved. It no longer matches the filters.' : 'Saved.';
    // The button pressed may have gone with the change.
    if (document.activeElement === document.body) (document.getElementById(`change-${tx.id}`) ?? heading)?.focus();
  }
</script>

<div class="head">
  <h1 bind:this={heading} tabindex="-1">
    {filters.month ? `${monthName(filters.month)} transactions` : 'Transactions'}
  </h1>
</div>
<p class="sr" aria-live="polite">{said}</p>

<div class="filters" role="search">
  <label>Month
    <select bind:value={filters.month}>
      <option value="">All months</option>
      {#each months as month (month)}<option value={month}>{monthName(month)}</option>{/each}
    </select>
  </label>
  <label>Account
    <select bind:value={filters.account}>
      <option value="">All accounts</option>
      {#each household?.accounts ?? [] as account (account.id)}<option value={String(account.id)}>{account.name}</option>{/each}
    </select>
  </label>
  <label>Category
    <select bind:value={filters.category}>
      <option value="">All categories</option>
      {#each CATEGORIES as category (category)}<option>{category}</option>{/each}
    </select>
  </label>
  <label>Kind
    <select bind:value={filters.kind}>
      <option value="">All kinds</option>
      {#each KINDS as [value, name] (value)}<option {value}>{name}</option>{/each}
    </select>
  </label>
  <label>Pending
    <select bind:value={filters.pending}>
      <option value="include">Included</option>
      <option value="exclude">Left out</option>
      <option value="only">Only pending</option>
    </select>
  </label>
  <label>Bank text <input type="search" bind:value={filters.q}></label>
  {#if filtered}
    <button class="btn" type="button" onclick={() => { Object.assign(filters, NO_FILTERS); heading.focus(); }}>Clear filters</button>
  {/if}
</div>

{#if settingsFailed}<p class="bad" role="alert">{settingsFailed}</p>{/if}
{#if failed}<p class="bad" role="alert">{failed}</p>{/if}

{#if refusal && place === 'above'}
  <p class="bad gap-bottom file" role="alert">Not saved: {refusal.named}. {refusal.reason}
    <button class="link" type="button" onclick={() => { refusal = null; heading.focus(); }}>Dismiss</button></p>
{/if}

{#if data}
  {#if data.truncated}
    <p class="notice">Only the newest {data.transactions.length} are shown. A filter will narrow the list.</p>
  {/if}
  {#if !data.transactions.length}
    <p>{filtered ? 'No transactions match these filters.' : 'No transactions yet.'}
      {#if !filtered}<a class="link" href="#upload">Upload</a>{/if}</p>
  {:else}
    <div class="scroll">
      <table class="ledger">
        <thead><tr><th scope="col">Date</th><th scope="col">Bank text</th><th scope="col">Account</th><th scope="col">Category</th><th scope="col" class="num">Amount</th>
          <th scope="col"><span class="sr">Correct</span></th></tr></thead>
        <tbody>
          {#each data.transactions as tx (tx.id)}
            {@const can = actions(tx)}
            <tr class:editing={open === tx.id && can}>
              <td class="when">{day(tx.date)}</td>
              <td class="text-col"><span class="raw">{tx.description}</span><br><span class="small quiet file">{tx.filename}</span></td>
              <td class="file">{tx.accountName}</td>
              <td>
                {#if tx.oneOff}<span class="key f-one" aria-hidden="true"></span>{/if}{filed(tx)}
                {#if tx.pending}<br><b class="small">Pending, not counted</b>{/if}
                {#if tx.other}
                  <br><span class="small quiet file">Linked with {tx.other.accountName},
                    {signed(tx.other.amountMinor, tx.other.currency)} on {day(tx.other.date)}</span>
                {/if}
              </td>
              <td class="num">{signed(tx.amountMinor, tx.currency)}</td>
              <td class="num">
                {#if can}
                  <button class="link" id="change-{tx.id}" type="button" aria-expanded={open === tx.id}
                    aria-label="Change {tx.description}, {signed(tx.amountMinor, tx.currency)} on {day(tx.date)}"
                    onclick={() => edit(tx)}>Change</button>
                {/if}
              </td>
            </tr>
            {#if open === tx.id && can}
              <tr class="editor">
                <td colspan="6">
                  <div class="acts">
                    <label>{tx.amountMinor > 0 ? 'File as' : 'Category'}
                      <select bind:value={picked}>
                        <option value="" disabled>{tx.amountMinor > 0 ? 'Choose what it is' : 'Choose a category'}</option>
                        {#each categoryOptions(tx) as option (option.value)}
                          <option value={option.value}>{option.label}</option>
                        {/each}
                      </select>
                    </label>
                    <button class="btn" type="button" disabled={!picked}
                      onclick={() => correct(tx, categoryChoice(picked))}>Save</button>
                    {#if can.oneOff}
                      <button class="btn" type="button" onclick={() => correct(tx, { oneOff: !tx.oneOff })}>
                        {tx.oneOff ? 'Not a one-off' : 'Mark as one-off'}</button>
                    {/if}
                    {#if can.transfer}
                      <button class="btn" type="button" onclick={() => correct(tx, { kind: 'transfer' })}>Mark as transfer</button>
                    {/if}
                    {#if can.unlink}
                      <button class="btn" type="button" onclick={() => correct(tx, { unlink: true })}>Unlink</button>
                    {/if}
                  </div>
                  {#if can.unlink}<p class="small quiet">Saving a choice here unlinks the transfer too.</p>{/if}
                  {#if refusal && place === 'row' && refusal.id === tx.id}<p class="bad" role="alert">{refusal.reason}</p>{/if}
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
{/if}
