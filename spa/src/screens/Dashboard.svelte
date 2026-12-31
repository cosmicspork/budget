<script lang="ts">
  import * as api from '../lib/api';
  import {
    attentionParts, budgetLimit, categoryRows, headline, incomeGap, monthlyLine, pendingText, periodTitle, shiftPeriod, trendColumns, verdict,
  } from '../lib/dashboard';
  import { day, money, MONTHS, today } from '../lib/format';
  import { latest } from '../lib/latest';
  import { live } from '../lib/socket.svelte';
  import type { Dashboard, Settings, Span } from '../lib/types';
  import { monthName } from '../lib/upload';
  import { view } from '../lib/view.svelte';
  import CurrencySwitch from './CurrencySwitch.svelte';
  import Notices from './Notices.svelte';
  import Rail from './Rail.svelte';
  import Warning from './Warning.svelte';

  const SPANS: [Span, string][] = [['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year']];
  const thisMonth = today().slice(0, 7);

  let household = $state.raw<Settings | null>(null);
  let data = $state.raw<Dashboard | null>(null);
  let settingsFailed = $state('');
  let failed = $state('');
  let heading: HTMLHeadingElement;

  const takeSettings = latest<Settings>((value) => (household = value), (reason) => (settingsFailed = reason));
  const takeData = latest<Dashboard>((value) => (data = value), (reason) => (failed = reason));

  const currencies = $derived(household?.settings.currencies ?? null);
  /** A choice the settings no longer allow is not sent: the server would refuse it. */
  const asked = $derived(currencies && view.currency && [currencies.primary, currencies.secondary].includes(view.currency)
    ? view.currency : null);

  $effect(() => {
    void live.changes.settings;
    takeSettings(api.settings());
  });
  $effect(() => {
    void live.changes.dashboard;
    void live.changes.settings;
    // Waits for the settings, which say whether the chosen currency may be asked for.
    if (household) takeData(api.dashboard(view.span, view.month, asked));
  });

  const short = (month: string) => MONTHS[Number(month.slice(5)) - 1]!.slice(0, 3);

  const shown = $derived.by(() => {
    // With no account, budget or currencies the server cannot name a currency to write amounts in.
    if (!data?.currency) return null;
    const { currency, recurringMinor, toSortMinor, spentMinor, spendingComplete } = data;
    const limit = budgetLimit(data);
    const line = monthlyLine(household?.settings.budget, data);
    return {
      limit,
      title: headline(periodTitle(data.months), spentMinor, limit, currency, spendingComplete),
      alone: verdict(recurringMinor, limit, currency, spendingComplete),
      income: incomeGap(data),
      pending: pendingText(data),
      categories: categoryRows(data.categories, toSortMinor),
      attention: attentionParts(data.attention),
      line,
      trend: trendColumns(data.trend, line.minor),
      /** The month the six months end with. */
      anchor: data.trend.at(-1)!.month,
    };
  });

  /** To another period, or to the latest. The button pressed may then be disabled or gone, so focus moves. */
  function move(by: 1 | -1 | 0) {
    view.month = by === 0 ? null : shiftPeriod(shown!.anchor, view.span, by, thisMonth);
    heading.focus();
  }

  /** The upload screen lists the links of recent months, and is to list those counted here too. */
  function look(kind: string) {
    if (kind === 'automatic link') view.linked = data!.months.filter((month) => month <= thisMonth);
  }

  function open(month: string) {
    view.month = month;
    if (view.span === 'year') view.span = 'month';
  }
</script>

<p class="sr" aria-live="polite">{shown?.title ?? ''}</p>
<div class="head">
  <h1 bind:this={heading} tabindex="-1">{shown?.title ?? 'Dashboard'}</h1>
  <div class="controls">
    {#if data && shown}
      <div class="seg" role="group" aria-label="Move">
        <button type="button" onclick={() => move(-1)}>Previous</button>
        <button type="button" disabled={data.months.at(-1)! >= thisMonth} onclick={() => move(1)}>Next</button>
        {#if view.month !== null}<button type="button" onclick={() => move(0)}>Latest</button>{/if}
      </div>
    {/if}
    <div class="seg" role="group" aria-label="Period">
      {#each SPANS as [span, name] (span)}
        <button type="button" aria-pressed={view.span === span} onclick={() => (view.span = span)}>{name}</button>
      {/each}
    </div>
    {#if currencies}<CurrencySwitch {currencies} shown={data?.currency} />{/if}
  </div>
</div>

{#if settingsFailed}<p class="bad gap" role="alert">{settingsFailed}</p>{/if}
{#if failed}<p class="bad gap" role="alert">{failed}</p>{/if}

{#if data && !data.currency}
  <p>Nothing to show yet. <a class="link" href="#settings">Open settings</a></p>
{:else if data && shown}
  <Notices items={shown.attention.rates} budgetMissing={data.budgetMissing} />

  <section>
    <Rail currency={data.currency} limit={shown.limit} parts={[
      { key: 'rec', label: 'Recurring', minor: data.recurringMinor },
      { key: 'one', label: 'One-off', minor: data.oneOffMinor },
      { key: 'uns', label: 'To sort', minor: data.toSortMinor },
    ]} />
    <div class="split">
      <div><span class="key f-rec"></span>Recurring<b>{money(data.recurringMinor, data.currency)}</b>
        {#if data.recurringMinor < 0}<span class="small quiet">refunded</span>{/if}</div>
      <div><span class="key f-one"></span>One-off<b>{money(data.oneOffMinor, data.currency)}</b>
        {#if data.oneOffMinor < 0}<span class="small quiet">refunded</span>{/if}</div>
      {#if data.toSortMinor}
        <div><span class="key f-uns"></span>To sort<b>{money(data.toSortMinor, data.currency)}</b></div>
      {/if}
      <div class="apart">Income<b>{money(data.incomeMinor, data.currency)}</b></div>
      <div>{shown.income.label}<b>{money(shown.income.minor, data.currency)}</b></div>
      {#if shown.alone}
        <p class="say">Without one-offs{data.toSortMinor ? ' and unsorted items' : ''}: {shown.alone}</p>
      {/if}
    </div>
    {#if shown.pending}<p class="quiet gap-top">{shown.pending}</p>{/if}
  </section>

  <div class="dash">
    <div>
      <section>
        <h2>Categories</h2>
        {#if !shown.categories.length}<p class="quiet">Nothing spent.</p>{/if}
        <ul>
          {#each shown.categories as row (row.name)}
            <li class="bar-row">
              <span>{row.name}</span>
              <span class="t" aria-hidden="true">
                {#each row.fills as fill (fill.key)}
                  <span class="fill f-{fill.key}" style:width="calc({fill.width}% - 2px)"></span>
                {/each}
              </span>
              <span class="num">{money(row.totalMinor, data.currency)}
                {#if row.totalMinor < 0}<span class="small quiet under">refunded</span>{/if}
                {#if row.oneOffMinor}
                  <span class="sr">, of which one-off {money(row.oneOffMinor, data.currency)}</span>
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      </section>
      {#if data.oneOffs.length}
        <section>
          <h2>One-off purchases</h2>
          <div class="scroll">
            <table class="tight">
              <thead class="sr"><tr><th scope="col">Name</th><th scope="col">Category</th><th scope="col">Date</th><th scope="col">Amount</th></tr></thead>
              <tbody>
                {#each data.oneOffs as one (one.txId)}
                  <tr><td class="file">{one.name}</td><td class="quiet">{one.category}</td>
                    <td class="quiet when">{day(one.date)}</td><td class="num">{money(one.amountMinor, data.currency)}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </section>
      {/if}
    </div>

    <div>
      <section>
        <h2>Needs attention</h2>
        {#if !shown.attention.rest.length}<p class="quiet">Nothing needs attention.</p>{/if}
        <ul class="att">
          {#each shown.attention.rest as item}
            <li class="file">
              {#if item.kind === 'reversed payment'}<Warning />{/if}
              {item.text}
              {#if item.link}<a class="link" href={item.link} onclick={() => look(item.kind)}>{item.linkText}</a>{/if}
            </li>
          {/each}
        </ul>
      </section>

      <section>
        <h2>Last six months</h2>
        <div class="trend">
          {#if shown.trend.line !== null}<div class="lim" style:bottom="{shown.trend.line}%"></div>{/if}
          {#each shown.trend.columns as column (column.month)}
            <button class="col" class:dim={!data.months.includes(column.month)} type="button"
              aria-label="Open {monthName(column.month)}, {money(column.totalMinor, data.currency)} spent"
              title="{monthName(column.month)}: {money(column.totalMinor, data.currency)}"
              onclick={() => open(column.month)}>
              {#each column.fills as fill (fill.key)}
                <span class="fill f-{fill.key}" style:height="calc({fill.height}% - 2px)"></span>
              {/each}
            </button>
          {/each}
        </div>
        <div class="col-names" aria-hidden="true">
          {#each shown.trend.columns as column (column.month)}
            <span class:on={data.months.includes(column.month)}>{short(column.month)}</span>
          {/each}
        </div>
        <details>
          <summary>Table</summary>
          <div class="scroll">
            <table class="tight figures">
              <thead><tr><th scope="col">Month</th><th scope="col" class="num">Recurring</th><th scope="col" class="num">One-off</th>
                <th scope="col" class="num">To sort</th><th scope="col" class="num">Total</th></tr></thead>
              <tbody>
                {#each shown.trend.columns as column (column.month)}
                  <tr><th scope="row">{short(column.month)} {column.month.slice(0, 4)}</th>
                    <td class="num">{money(column.recurringMinor, data.currency)}</td>
                    <td class="num">{money(column.oneOffMinor, data.currency)}</td>
                    <td class="num">{money(column.toSortMinor, data.currency)}</td>
                    <td class="num">{money(column.totalMinor, data.currency)}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </details>
        <p class="small quiet gap-top">
          {#if shown.line.minor > 0}
            Line: {shown.line.approximate ? 'about ' : ''}{money(shown.line.minor, data.currency)} budget a month.
          {:else if !household?.settings.budget?.amountMinor}
            No budget line is set.
          {/if}
          {#if data.rate !== null && currencies}
            1 {currencies.primary} = {Number(data.rate.toFixed(4))} {currencies.secondary}.
          {/if}
        </p>
      </section>
    </div>
  </div>
{/if}
