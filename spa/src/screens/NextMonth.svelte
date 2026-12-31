<script lang="ts" module>
  /** What has been changed here. Kept while the page is open; the server is never told. */
  let unticked = $state<string[]>([]);
  /** The allowance moved to, and the month and currency it was moved for. */
  let moved = $state<{ key: string; minor: number } | null>(null);
</script>

<script lang="ts">
  import * as api from '../lib/api';
  import { attentionParts } from '../lib/dashboard';
  import { money, today } from '../lib/format';
  import { latest } from '../lib/latest';
  import { allowanceOf, emptyText, estimate, leftText, limitOf, monthsRead, nothingRead, slider } from '../lib/next';
  import { live } from '../lib/socket.svelte';
  import type { Dashboard, NextMonth, Settings } from '../lib/types';
  import { monthName, shiftMonth } from '../lib/upload';
  import { view } from '../lib/view.svelte';
  import CurrencySwitch from './CurrencySwitch.svelte';
  import Notices from './Notices.svelte';
  import Rail from './Rail.svelte';
  import Warning from './Warning.svelte';

  let household = $state.raw<Settings | null>(null);
  /** The estimate, and the dashboard of the last month it reads, which says what is unsorted. */
  let got = $state.raw<{ next: NextMonth; recent: Dashboard } | null>(null);
  let settingsFailed = $state('');
  let failed = $state('');

  const takeSettings = latest<Settings>((value) => (household = value), (reason) => (settingsFailed = reason));
  const takeData = latest<NonNullable<typeof got>>((value) => (got = value), (reason) => (failed = reason));

  const currencies = $derived(household?.settings.currencies ?? null);
  const asked = $derived(currencies && view.currency && [currencies.primary, currencies.secondary].includes(view.currency)
    ? view.currency : null);

  $effect(() => {
    void live.changes.settings;
    takeSettings(api.settings());
  });
  $effect(() => {
    void live.changes.dashboard;
    void live.changes.settings;
    if (!household) return;
    // This month is not over, so what it holds so far would pull the estimate down.
    const after = shiftMonth(today().slice(0, 7), -1);
    takeData(Promise.all([api.nextMonth(after, asked), api.dashboard('month', after, asked)])
      .then(([next, recent]) => ({ next, recent })));
  });

  // With no account, budget or currencies the server cannot name a currency to write amounts in.
  const data = $derived(got?.next.currency ? got.next : null);
  const key = $derived(data ? `${data.month} ${data.currency}` : '');
  /** Null while the saved one cannot be shown and the slider has not been moved. */
  const allowance = $derived(data ? allowanceOf(data, moved?.key === key ? moved.minor : null) : null);
  const sums = $derived(data ? estimate(data, unticked, allowance) : null);
  const range = $derived(data ? slider(data.oneOffAllowanceMinor, data.budgetMinor, data.currency) : null);
  const empty = $derived(data ? emptyText(data) : null);
  const title = $derived(data && sums && !nothingRead(data)
    ? `${monthName(data.month)}: about ${money(sums.recurringMinor, data.currency)} before one-offs` : null);

  /** Files not yet uploaded for the last month read. */
  const missing = $derived(got ? attentionParts(got.recent.attention).rest.filter((item) => item.kind === 'missing file') : []);
  /** The three months the estimate is from are the last three of the six. */
  const unsorted = $derived(got?.recent.trend.slice(-3).reduce((sum, month) => sum + month.toSortMinor, 0) ?? 0);
  const left = $derived(data && sums ? leftText(data, sums.leftMinor) : null);

  function tick(payeeKey: string, ticked: boolean) {
    unticked = ticked ? unticked.filter((each) => each !== payeeKey) : [...unticked, payeeKey];
  }
</script>

<p class="sr" aria-live="polite">{title ?? empty ?? ''}{left ? `. ${left.label}: ${left.amount}` : ''}</p>
<div class="head">
  <h1 tabindex="-1">{title ?? 'Next month'}</h1>
  <div class="controls">
    {#if currencies}<CurrencySwitch {currencies} shown={data?.currency} />{/if}
  </div>
</div>

{#if settingsFailed}<p class="bad gap" role="alert">{settingsFailed}</p>{/if}
{#if failed}<p class="bad gap" role="alert">{failed}</p>{/if}

{#if got && !data}
  <p>Nothing to show yet. <a class="link" href="#settings">Open settings</a></p>
{:else if data && nothingRead(data)}
  <p>{empty} <a class="link" href="#upload">Upload</a></p>
  <Notices items={missing} budgetMissing={null} />
{:else if data && sums && range}
  <Notices items={attentionParts(data.attention).rates} budgetMissing={data.budgetMissing} />
  {#if !data.allowanceComplete}
    <p class="notice"><Warning /> The one-off allowance cannot be shown in this currency.
      <a class="link" href="#settings">Open settings</a></p>
  {/if}

  <section>
    <Rail currency={data.currency} limit={limitOf(data)} parts={[
      { key: 'rec', label: 'Recurring', minor: sums.recurringMinor },
      { key: 'one', label: 'One-off allowance', minor: allowance ?? 0 },
    ]} />
    <div class="split">
      <div><span class="key f-rec"></span>Recurring<b>{money(sums.recurringMinor, data.currency)}</b></div>
      {#if allowance !== null}
        <div><span class="key f-one"></span>One-off allowance<b>{money(allowance, data.currency)}</b></div>
      {/if}
      {#if left}<div>{left.label}<b>{left.amount}</b></div>{/if}
      <label class="allow">
        <span class="small quiet">Try {data.allowanceComplete ? 'another' : 'a'} one-off allowance</span>
        <input type="range" min="0" max={range.max} step={range.step} value={allowance ?? 0}
          aria-valuetext={allowance === null ? 'None chosen' : money(allowance, data.currency)}
          oninput={(event) => (moved = { key, minor: Number(event.currentTarget.value) })}>
      </label>
    </div>
    <p class="gap-top">{monthsRead(data.months)}</p>
    {#if empty}<p class="notice"><Warning /> {empty}</p>{/if}
    <Notices items={missing} budgetMissing={null} />
    <p class="small quiet gap-top">Ticks and the slider change this view only. Nothing is saved.</p>
  </section>

  <div class="next">
    <section>
      <h2>Known bills</h2>
      {#if data.bills.length}
        <table class="tight">
          <thead class="sr"><tr><th scope="col">Bill</th><th scope="col">Category</th><th scope="col">Amount</th></tr></thead>
          <tbody>
            {#each data.bills as bill (bill.payeeKey)}
              {@const off = unticked.includes(bill.payeeKey)}
              <tr class:off>
                <td class="file"><label><input type="checkbox" checked={!off}
                  onchange={(event) => tick(bill.payeeKey, event.currentTarget.checked)}>{bill.name}</label></td>
                <td class="quiet">{bill.category ?? ''}</td>
                <td class="num">{money(bill.amountMinor, data.currency)}</td>
              </tr>
            {/each}
            <tr class="sum"><td colspan="2">Total</td><td class="num">{money(sums.billsMinor, data.currency)}</td></tr>
          </tbody>
        </table>
      {:else}
        <p class="quiet">No payee has been paid a similar amount in each of the three months.</p>
      {/if}
    </section>
    <section>
      <h2>Everyday spending</h2>
      {#if data.everyday.length}
        <table class="tight">
          <thead><tr><th scope="col">Category</th><th scope="col" class="num">Average of the three months</th></tr></thead>
          <tbody>
            {#each data.everyday as each (each.category)}
              <tr><td>{each.category}</td><td class="num">{money(each.averageMinor, data.currency)}</td></tr>
            {/each}
            <tr class="sum"><td>Total</td><td class="num">{money(sums.everydayMinor, data.currency)}</td></tr>
          </tbody>
        </table>
      {:else}
        <p class="quiet">No other recurring spending in the three months.</p>
      {/if}
      {#if unsorted > 0}
        <p class="gap-top">Leaves out {money(unsorted, data.currency)} still to sort.
          <a class="link" href="#inbox">Open inbox</a></p>
      {/if}
    </section>
  </div>
{/if}
