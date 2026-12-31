<script lang="ts" module>
  import type { UploadResult } from '../lib/types';

  /** One sending of files. Kept while the page is open, so that changing tabs loses nothing. */
  type Sent = {
    files: File[];
    results: UploadResult[];
    /** Accounts picked for files that fit more than one, by result name. */
    chosen: Record<string, string>;
    /** The names the server stored an upload for, once for each time it did. */
    stored: string[];
  };
  const sent = $state<Sent[]>([]);
  let reading = $state(false);
  let failed = $state('');
  let said = $state('');
  /** The month whose files are listed at the side, once it is not the current one. */
  let picked = $state<string | null>(null);
</script>

<script lang="ts">
  import * as api from '../lib/api';
  import { count, day, signed, today } from '../lib/format';
  import { live } from '../lib/socket.svelte';
  import type { Settings, Transfer, UploadMonth } from '../lib/types';
  import { accountsToSend, automatic, monthName, months, pendingLines, rateText, shiftMonth, withoutMine } from '../lib/upload';
  import { view } from '../lib/view.svelte';

  const now = today();
  const thisMonth = now.slice(0, 7);

  let household = $state.raw<Settings | null>(null);
  let stored = $state.raw<UploadMonth[]>([]);
  let links = $state.raw<Transfer[]>([]);
  let side = $state.raw<{ month: string; data: UploadMonth } | null>(null);
  let loadFailed = $state('');
  let linkFailed = $state('');
  let over = $state(false);
  let input: HTMLInputElement;

  const results = $derived(sent.flatMap((batch) => batch.results));
  const wanted = $derived([...new Set([...months(now, results), ...view.linked])].join(' '));

  /** Runs a fetch, and drops what comes back if a newer one has been asked for. */
  function latest<T>(apply: (value: T) => void) {
    let asked = 0;
    return (fetching: Promise<T>) => {
      const mine = ++asked;
      fetching.then(
        (value) => { if (mine === asked) { apply(value); loadFailed = ''; } },
        (error: Error) => { if (mine === asked) loadFailed = error.message; },
      );
    };
  }
  const takeSettings = latest<Settings>((value) => (household = value));
  const takeUploads = latest<UploadMonth[]>((value) => (stored = value));
  const takeLinks = latest<Transfer[][]>((value) => (links = automatic(value.flat())));
  const takeSide = latest<NonNullable<typeof side>>((value) => (side = value));
  const shown = $derived(picked ?? thisMonth);
  /** Nothing is shown of another month while the one asked for is on its way. */
  const listed = $derived(side?.month === shown ? side.data : null);

  $effect(() => {
    void live.changes.settings;
    takeSettings(api.settings());
  });
  $effect(() => {
    void live.changes.uploads;
    takeUploads(Promise.all(months(now, []).map(api.uploads)));
  });
  $effect(() => {
    void live.changes.uploads;
    const month = shown;
    takeSide(api.uploads(month).then((data) => ({ month, data })));
  });
  $effect(() => {
    void live.changes.transactions;
    takeLinks(Promise.all(wanted.split(' ').map(api.linked)));
  });

  const nameOf = (email: string) => household?.members.find((member) => member.email === email)?.name ?? email;
  const you = $derived(live.you ? nameOf(live.you.email) : '');

  const others = $derived.by(() => {
    const entries = new Map(stored.flatMap((month) => month.uploads).map((entry) => [entry.id, entry]));
    return withoutMine([...entries.values()], sent.flatMap((batch) => batch.stored), live.you?.email ?? '');
  });

  /** The latest date each account has a file for the month shown. */
  const reached = $derived.by(() => {
    const found = new Map<number, string>();
    for (const { accountId, imported, to } of listed?.uploads ?? []) {
      if (imported && accountId !== null && to && to > (found.get(accountId) ?? '')) found.set(accountId, to);
    }
    return found;
  });
  const missing = $derived(new Set((listed?.missingAccounts ?? []).map((account) => account.id)));

  const announce = (list: UploadResult[]) => {
    said = list.map((r) => r.imported ? `${r.accountName}: ${r.added} new`
      : r.needsAccount ? `${r.filename}: choose an account` : `${r.filename}: ${r.reason}`).join('. ');
  };
  const storedNames = (list: UploadResult[]) => list.filter((r) => !r.needsAccount).map((r) => r.filename);

  async function send(chosenFiles: FileList | null) {
    if (reading || !chosenFiles?.length) return;
    const files = [...chosenFiles];
    reading = true;
    failed = '';
    try {
      const got = await api.upload(files);
      sent.unshift({ files, results: got, chosen: {}, stored: storedNames(got) });
      announce(got);
    } catch (error) {
      failed = (error as Error).message;
    }
    reading = false;
  }

  /** Sends the file again with the accounts picked. Only the results still asking are replaced. */
  async function choose(batch: Sent, filename: string) {
    const file = batch.files.find((each) => filename === each.name || filename.startsWith(`${each.name}/`));
    if (reading || !file || !batch.chosen[filename]) return;
    reading = true;
    failed = '';
    try {
      const got = await api.upload([file], accountsToSend(batch.chosen, batch.results, filename));
      const asking = new Set(batch.results.filter((r) => r.needsAccount).map((r) => r.filename));
      batch.results = batch.results.map((r) => (asking.has(r.filename) && got.find((g) => g.filename === r.filename)) || r);
      batch.stored.push(...storedNames(got));
      announce(got.filter((r) => asking.has(r.filename)));
    } catch (error) {
      failed = (error as Error).message;
    }
    reading = false;
  }

  async function separate(transfer: Transfer) {
    linkFailed = '';
    try {
      await api.unlink(transfer.out.id);
      links = links.filter((each) => each.id !== transfer.id);
      said = 'Unlinked.';
    } catch (error) {
      linkFailed = (error as Error).message;
    }
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    over = false;
    void send(event.dataTransfer?.files ?? null);
  }
</script>

<!-- A file dropped beside the drop zone must not replace the page. -->
<svelte:window ondragover={(e) => e.preventDefault()} ondrop={(e) => e.preventDefault()} />

<div class="head">
  <h1 tabindex="-1">Upload</h1>
  {#if live.inbox.length}
    <a class="btn main" href="#inbox">Sort {count(live.inbox.length, 'item')}</a>
  {/if}
</div>
<p class="sr" aria-live="polite">{said}</p>

<div class="up-grid">
  <div>
    <button class="drop" class:over type="button" aria-busy={reading} onclick={() => input.click()}
      ondragover={(e) => { e.preventDefault(); over = true; }} ondragleave={() => (over = false)} ondrop={drop}>
      <strong>{reading ? 'Reading files...' : 'Drop bank exports or click to choose'}</strong>
      <span class="quiet">CSV, TXT or zip. Overlapping dates are fine.</span>
    </button>
    <input bind:this={input} type="file" multiple accept=".csv,.txt,.zip" hidden
      onchange={() => send(input.files).finally(() => (input.value = ''))}>
    {#if failed}<p class="bad gap" role="alert">{failed}</p>{/if}
    {#if loadFailed}<p class="bad gap" role="alert">{loadFailed}</p>{/if}

    {#if results.length || others.length}
      <section>
        <h2>Files</h2>
        <div class="scroll">
          <table>
            <thead><tr><th scope="col">Account</th><th scope="col">Uploaded by</th><th scope="col">Dates</th><th scope="col">Transactions</th></tr></thead>
            <tbody>
              {#each sent as batch}
                {#each batch.results as result (result.filename)}
                  <tr>
                    <td>{result.accountName ?? 'Unknown'}<br><span class="small quiet file">{result.filename}</span></td>
                    <td>{you}</td>
                    {#if result.needsAccount}
                      <td colspan="2">
                        <label>Which account is this file from?
                          <select bind:value={() => batch.chosen[result.filename] ?? '', (id) => (batch.chosen[result.filename] = id)}>
                            <option value="">Choose an account</option>
                            {#each result.needsAccount as account (account.id)}
                              <option value={String(account.id)}>{account.name}</option>
                            {/each}
                          </select>
                        </label>
                        <button class="btn" type="button" disabled={reading || !batch.chosen[result.filename]}
                          onclick={() => choose(batch, result.filename)}>Import</button>
                      </td>
                    {:else if !result.imported}
                      <td colspan="2"><span class="bad">{result.reason}</span></td>
                    {:else}
                      <td>{result.from && result.to ? `${day(result.from)} to ${day(result.to)}` : 'No dates'}</td>
                      <td>
                        {(result.added ?? 0) + (result.existing ?? 0)}: {result.added} new, {result.existing} already here
                        {#each pendingLines(result) as line}<br><span class="small quiet">{line}</span>{/each}
                      </td>
                    {/if}
                  </tr>
                {/each}
              {/each}
              {#each others as entry (entry.id)}
                <tr>
                  <td>{entry.accountName ?? 'Unknown'}<br><span class="small quiet file">{entry.filename}</span></td>
                  <td>{nameOf(entry.byEmail)}</td>
                  {#if entry.imported}
                    <td>{entry.from && entry.to ? `${day(entry.from)} to ${day(entry.to)}` : 'No dates'}</td>
                    <td>{(entry.added ?? 0) + (entry.existing ?? 0)}: {entry.added} new, {entry.existing} already here</td>
                  {:else}
                    <td colspan="2"><span class="bad">{entry.reason}</span></td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}

    {#if links.length}
      <section>
        <h2>Linked without asking</h2>
        <div class="scroll">
          <table>
            <thead><tr><th scope="col">Date</th><th scope="col">Account</th><th scope="col">Bank text</th><th scope="col" class="num">Amount</th></tr></thead>
            {#each links as transfer (transfer.id)}
              <tbody class="link-pair">
                {#each [transfer.out, transfer.in] as tx (tx.id)}
                  <tr><td class="when">{day(tx.date)}</td><td>{tx.accountName}</td><td class="raw">{tx.description}</td>
                    <td class="num">{signed(tx.amountMinor, tx.currency)}</td></tr>
                {/each}
                <tr><td colspan="4" class="small quiet">
                  {rateText(transfer, household?.settings.currencies ?? null) ?? ''}
                  <button class="link" type="button" onclick={() => separate(transfer)}
                    aria-label="Unlink {signed(transfer.out.amountMinor, transfer.out.currency)} from {transfer.out.accountName} on {day(transfer.out.date)}">Unlink</button>
                </td></tr>
              </tbody>
            {/each}
          </table>
        </div>
        {#if linkFailed}<p class="bad" role="alert">{linkFailed}</p>{/if}
        <p class="small quiet">Not counted as spending.</p>
      </section>
    {/if}
  </div>

  <section>
    <h2 aria-live="polite">Files for {monthName(shown)}</h2>
    <div class="months">
      <button class="btn" type="button" aria-label="Previous month"
        onclick={() => (picked = shiftMonth(shown, -1))}>Previous</button>
      <button class="btn" type="button" aria-label="Next month" disabled={shown >= thisMonth}
        onclick={() => (picked = shiftMonth(shown, 1) === thisMonth ? null : shiftMonth(shown, 1))}>Next</button>
    </div>
    {#if household && !household.accounts.length}
      <p class="quiet">No accounts yet. <a class="link" href="#settings">Open settings</a></p>
    {:else if household && listed}
      <table class="tight">
        <tbody>
          {#each household.accounts as account (account.id)}
            {@const date = reached.get(account.id)}
            <tr><td>{account.name}</td>
              <td class="num" class:quiet={!missing.has(account.id)}>
                {#if missing.has(account.id)}<b>No file</b>{:else if date}to {day(date)}{/if}
              </td></tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </section>
</div>
