<script lang="ts" module>
  import type { Draft } from '../lib/inbox';
  import { live } from '../lib/socket.svelte';

  // Kept while the page is open, so that changing tabs loses nothing.
  const drafts = $state<Record<string, Draft>>({});
  let sel = $state<string | null>(null);
  /** An answer that was sent and never confirmed, until the next one is. */
  let lost = $state('');

  // A question that has left the inbox takes what was picked for it with it,
  // whichever screen is open at the time.
  live.onInbox = (items) => {
    const open = new Set(items.map(({ id }) => id));
    for (const id of Object.keys(drafts)) if (!open.has(id)) delete drafts[id];
  };
</script>

<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import * as api from '../lib/api';
  import { count, day, list, money, signed } from '../lib/format';
  import { afterwards, answerFor, confirmLabel, draftFor, itemAfter, neighbour, type Choice } from '../lib/inbox';
  import { inboxKey } from '../lib/keys';
  import { CATEGORIES, type Answer, type AnswerEntry, type Category, type InboxItem, type PayeeItem } from '../lib/types';

  const CHOICES: [Choice, string][] = [['income', 'Income'], ['refund', 'Refund'], ['own money', 'Our own money']];

  const QUESTION = '.ask h2';

  let log = $state.raw<AnswerEntry[]>([]);
  let logFailed = $state('');
  /** What happened that the person did not do here, shown in the list for a while. */
  let note = $state('');
  let said = $state('');
  let refusal = $state('');
  let busy = $state(false);
  let showMatching = $state(false);
  let root: HTMLElement;

  const item = $derived(live.inbox.find(({ id }) => id === sel) ?? null);
  const draft = $derived(item?.type === 'payee' ? draftFor(item, drafts[item.id]) : null);
  const onIt = (id: string) => live.people.filter((person) => person.itemId === id).map((person) => person.name);
  const taken = () => live.people.map((person) => person.itemId);

  let before: string[] = [];
  /** Answer keys are ignored until this time after the question changed by itself. */
  let settledAt = 0;
  let fading: ReturnType<typeof setTimeout>;
  let asked = 0;
  /** The answer already told of, so that returning to this tab does not tell it again. */
  let told = untrack(() => live.last);
  /** An item an undo is bringing back, to be opened when it arrives. */
  let returning: string | null = null;

  function notice(text: string) {
    note = said = text;
    clearTimeout(fading);
    fading = setTimeout(() => (note = ''), 8000);
  }

  function select(id: string | null) {
    if (id === sel) return;
    sel = id;
    showMatching = false;
    refusal = '';
  }

  // Each inbox from the server: say what the other person did, and never leave
  // a question on screen that is no longer there.
  $effect(() => {
    const items = live.inbox;
    if (!live.loaded) return;
    untrack(() => {
      const last = live.last === told ? null : live.last;
      told = live.last;
      const gone = sel !== null && !items.some(({ id }) => id === sel);
      if (last && !last.mine) notice(`${last.by} answered: ${last.summary}`);
      else if (gone && !last && before.includes(sel!) && !busy) notice('That question is no longer in the inbox.');
      if (gone || sel === null) {
        if (gone && !last?.mine) settledAt = Date.now() + 700;
        select(itemAfter(before, items, sel, taken()));
        // The button or key pressed belonged to the question that has gone.
        if (gone && last?.mine) void focusOn(QUESTION);
      }
      before = items.map(({ id }) => id);
      if (returning && before.includes(returning)) {
        select(returning);
        returning = null;
      }
      const mine = ++asked;
      api.answers().then(
        // Only what still stands: one taken back is no longer sorted.
        (entries) => { if (mine === asked) { log = entries.filter((entry) => entry.canUndo); logFailed = ''; } },
        (error: Error) => { if (mine === asked) logFailed = error.message; },
      );
    });
  });

  $effect(() => live.focus(sel));
  onDestroy(() => {
    live.focus(null);
    clearTimeout(fading);
  });

  async function focusOn(selector: string) {
    await tick();
    const found = root.querySelector<HTMLElement>(selector);
    found?.focus();
    found?.scrollIntoView({ block: 'nearest' });
  }

  function move(step: 1 | -1) {
    select(neighbour(live.inbox, sel, step));
    void focusOn('.q[aria-current="true"]');
  }

  function change(fields: Partial<Draft>) {
    if (item?.type !== 'payee') return;
    drafts[item.id] = { ...draft!, ...fields, txIds: item.txIds };
    refusal = '';
  }

  function pickCategory(category: Category) {
    if (item?.type !== 'payee') return;
    change({ category, choice: item.direction === 'out' ? 'category' : 'refund' });
  }

  async function send(answer: Answer) {
    if (!item || busy || !live.connected) return;
    const id = item.id;
    // As the bank gave it: what is being typed may be what is refused.
    const name = item.type === 'payee' ? item.name : 'Possible transfer';
    busy = true;
    refusal = lost = '';
    const result = await live.answer(id, answer);
    busy = false;
    if (result.ok) {
      delete drafts[id];
      said = `Filed. ${count(live.inbox.filter((each) => each.id !== id).length, 'item')} left.`;
    } else if ('by' in result && result.by) {
      notice(`${result.by} already answered: ${result.summary}`);
      if (sel === id) select(itemAfter(before, live.inbox.filter((each) => each.id !== id), id, taken()));
      void focusOn(QUESTION);
    } else if (result.lost) lost = `${name}: ${result.reason}`;
    // The list can be moved through while an answer is on its way.
    else if (sel === id) refusal = result.reason;
    else notice(`${name}: ${result.reason}`);
  }

  function confirm() {
    if (item?.type !== 'payee') return;
    const answer = answerFor(item, draft!);
    if (answer) void send(answer);
  }

  async function undo(entry: AnswerEntry) {
    refusal = '';
    // The inbox with the item back in it follows the result.
    returning = entry.itemId;
    lost = '';
    const result = await live.undo(entry.id);
    if (result.ok) {
      said = `Undone: ${entry.summary}`;
      // One that does not come back must not steal the selection later.
      setTimeout(() => (returning = null), 3000);
    } else {
      returning = null;
      if (result.lost) lost = `Undo of ${entry.summary}: ${result.reason}`;
      else notice(result.reason ?? '');
    }
  }

  function keydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    // Enter leaves the name field; nothing else is done while typing.
    if (event.key === 'Enter' && target.matches('input.text')) return target.blur();
    const key = inboxKey({
      key: event.key, target, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey,
    });
    if (!key) return;
    const answers = ['confirm', 'yes', 'no'].includes(key.action);
    if (answers && (event.repeat || Date.now() < settledAt)) return event.preventDefault();

    if (key.action === 'confirm') {
      // On a button or link Enter presses it, except on what is already picked,
      // where pressing again would do nothing.
      if (target.closest('a, button') && !target.closest('[data-enter-files]')) return;
      event.preventDefault();
      confirm();
    } else if (key.action === 'next' || key.action === 'prev') {
      // The arrows scroll the list of matching transactions while it has the keyboard.
      if (target.closest('.match') && event.key.startsWith('Arrow')) return;
      event.preventDefault();
      move(key.action === 'next' ? 1 : -1);
    } else if (key.action === 'skip') move(1);
    else if (key.action === 'category' && item?.type === 'payee') {
      pickCategory(CATEGORIES[key.index!]!);
      void focusOn(`[data-category="${key.index}"]`);
    } else if (key.action === 'oneOff' && item?.type === 'payee' && item.direction === 'out') {
      change({ oneOff: !draft!.oneOff });
    } else if ((key.action === 'yes' || key.action === 'no') && item?.type === 'transfer') {
      void send({ type: 'transfer', yes: key.action === 'yes' });
    }
  }

  const rowName = (each: InboxItem) => each.type === 'transfer' ? 'Possible transfer' : drafts[each.id]?.name ?? each.name;
  const rowAccount = (each: InboxItem) => {
    if (each.type === 'transfer') return `${each.out.accountName} to ${each.in.accountName}`;
    const names = [...new Set(each.transactions.map((tx) => tx.accountName))];
    const where = names.length === 1 ? names[0]! : `${names.length} accounts`;
    return each.direction === 'in' ? `${where}, money in` : where;
  };
  const rowAmount = (each: InboxItem) => {
    if (each.type === 'transfer') return money(Math.abs(each.out.amountMinor), each.out.currency);
    const latest = each.transactions[0]!;
    return each.direction === 'in' ? signed(latest.amountMinor, latest.currency) : money(-latest.amountMinor, latest.currency);
  };
  const totals = (payee: PayeeItem) =>
    list(payee.totals.map(({ totalMinor, currency }) => money(Math.abs(totalMinor), currency)));
</script>

<svelte:window onkeydown={keydown} />

<div bind:this={root}>
  <p class="sr" aria-live="polite">{said}</p>
  <h1 class="sr" tabindex="-1">Inbox</h1>
  {#if !live.loaded}
    <p class="quiet">{live.failed ? 'Cannot connect. Trying again.' : 'Loading'}</p>
  {:else}
    {#if lost}
      <p class="bad lost" role="alert">
        <span class="clamp" title={lost}>{lost}</span>
        <button class="link" type="button" onclick={() => (lost = '')}>Dismiss</button>
      </p>
    {/if}
    <div class="in-grid">
      <div>
        {#if !live.inbox.length && !note}
          <p class="quiet">Nothing to sort.</p>
        {/if}
        {#if note}<p class="ghost"><span class="clamp" title={note}>{note}</span></p>{/if}
        <ul class="queue" aria-label="To sort">
          {#each live.inbox as each (each.id)}
            <li>
              <button class="q" type="button" aria-current={sel === each.id} data-enter-files={sel === each.id ? true : undefined}
                onclick={() => select(each.id)}>
                <span class="name">{rowName(each)}</span>
                <span class="num">{rowAmount(each)}</span>
                <span class="small quiet">{rowAccount(each)}</span>
                <span class="small quiet num">
                  {each.type === 'transfer' ? day(each.out.date) : each.count > 1 ? `${each.count} matching` : ''}
                </span>
                {#if onIt(each.id).length}
                  <span class="ph">{list(onIt(each.id))} {onIt(each.id).length === 1 ? 'is' : 'are'} on this</span>
                {/if}
              </button>
            </li>
          {/each}
        </ul>
        {#if log.length || logFailed}
          <section class="log">
            <h2>Recently sorted</h2>
            {#if logFailed}<p class="bad" role="alert">{logFailed}</p>{/if}
            <ul>
              {#each log as entry (entry.id)}
                <li>
                  <span class="clamp" title="{entry.by}: {entry.summary}">{entry.by}: {entry.summary}</span>
                  <button class="link" type="button" disabled={!live.connected} aria-label="Undo {entry.summary}"
                    onclick={() => undo(entry)}>Undo</button>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
      </div>

      <div class="ask">
        {#if !item}
          <h2 tabindex="-1">Everything is sorted</h2>
          <a class="btn main" href="#dashboard">Open dashboard</a>
        {:else}
          {#key item.id}
            {#if onIt(item.id).length}
              <p class="with">{list(onIt(item.id))} {onIt(item.id).length === 1 ? 'is' : 'are'} on this</p>
            {/if}
            {#if item.type === 'transfer'}
              <h2 tabindex="-1">Is this a transfer between your own accounts?</h2>
              <div class="scroll">
                <table class="pair">
                  <thead><tr><th scope="col">Date</th><th scope="col">Account</th><th scope="col">Bank text</th><th scope="col" class="num">Amount</th></tr></thead>
                  <tbody>
                    {#each [item.out, item.in] as tx (tx.id)}
                      <tr><td class="when">{day(tx.date)}</td><td>{tx.accountName}</td><td class="raw">{tx.description}</td>
                        <td class="num"><b>{signed(tx.amountMinor, tx.currency)}</b></td></tr>
                    {/each}
                  </tbody>
                </table>
              </div>
              <div class="acts">
                <button class="btn main" type="button" disabled={busy || !live.connected}
                  onclick={() => send({ type: 'transfer', yes: true })}>Yes, a transfer</button>
                <button class="btn" type="button" disabled={busy || !live.connected}
                  onclick={() => send({ type: 'transfer', yes: false })}>No, not a transfer</button>
                <button class="btn" type="button" onclick={() => move(1)}>Skip</button>
              </div>
              {#if refusal}<p class="bad gap-top" role="alert">{refusal}</p>{/if}
              <p class="keys">Keys: arrows to move, Y for yes, N for no, S to skip</p>
            {:else if draft}
              {@const latest = item.transactions[0]!}
              {@const out = item.direction === 'out'}
              {@const question = out ? `What was ${draft.name} for?` : `What was the money from ${draft.name}?`}
              <h2 class="clamp" tabindex="-1" title={question}>{question}</h2>
              <dl class="facts">
                <dt>Direction</dt><dd>{out ? 'Money going out' : 'Money coming in'}</dd>
                <dt>Bank text</dt><dd class="raw">{item.sample}</dd>
                <dt><label for="payee-name">Name</label></dt>
                <dd><input class="text" type="text" id="payee-name" autocomplete="off" value={draft.name}
                  oninput={(e) => change({ name: e.currentTarget.value })}></dd>
                <dt>Latest</dt>
                <dd><b>{money(Math.abs(latest.amountMinor), latest.currency)}</b> on {day(latest.date)}
                  {out ? 'from' : 'into'} {latest.accountName}</dd>
                {#if item.count > 1}
                  <dt>Matching</dt>
                  <dd>{count(item.count, 'transaction')}, {totals(item)} in total.
                    <button class="link" type="button" aria-expanded={showMatching}
                      onclick={() => (showMatching = !showMatching)}>{showMatching ? 'Hide' : 'Show'}</button>
                    {#if showMatching}
                      <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrolling region needs the keyboard) -->
                      <div class="match" tabindex="0" role="group" aria-label="Matching transactions">
                        <table class="tight"><tbody>
                          {#each item.transactions as tx (tx.id)}
                            <tr><td>{day(tx.date)}</td><td class="quiet">{tx.accountName}</td>
                              <td class="num">{money(Math.abs(tx.amountMinor), tx.currency)}</td></tr>
                          {/each}
                        </tbody></table>
                      </div>
                    {/if}
                  </dd>
                {/if}
              </dl>

              {#if !out}
                <div class="choices" role="group" aria-label="What kind of money">
                  {#each CHOICES as [choice, label] (choice)}
                    <button class="cat" type="button" aria-pressed={draft.choice === choice}
                      data-enter-files={draft.choice === choice ? true : undefined}
                      onclick={() => change({ choice })}>{label}</button>
                  {/each}
                </div>
              {/if}
              {#if out || draft.choice === 'refund'}
                <div class="cats" role="group" aria-label={out ? 'Category' : 'Category the refund belongs to'}>
                  {#each CATEGORIES as category, i (category)}
                    {@const picked = draft.category === category && draft.choice !== 'own money'}
                    <button class="cat" type="button" aria-pressed={picked} data-category={i}
                      data-enter-files={picked ? true : undefined} onclick={() => pickCategory(category)}>
                      <span class="n" aria-hidden="true">{(i + 1) % 10}</span>{category}
                    </button>
                  {/each}
                </div>
              {/if}
              {#if out}
                <button class="cat own" type="button" aria-pressed={draft.choice === 'own money'}
                  data-enter-files={draft.choice === 'own money' ? true : undefined}
                  onclick={() => change({ choice: 'own money' })}>Our own money</button>
                <button class="one" type="button" role="checkbox" aria-checked={draft.oneOff} data-enter-files
                  disabled={draft.choice === 'own money'} onclick={() => change({ oneOff: !draft.oneOff })}>
                  <span class="box" aria-hidden="true">{draft.oneOff ? '✓' : ''}</span>One-off, not normal monthly spending
                </button>
              {/if}

              <p class="after quiet clamp" title={afterwards(item, draft)}>{afterwards(item, draft)}</p>
              <div class="acts">
                <button class="btn main" type="button" disabled={busy || !live.connected || !answerFor(item, draft)}
                  onclick={confirm}>{confirmLabel(item, draft)}</button>
                <button class="btn" type="button" onclick={() => move(1)}>Skip</button>
              </div>
              {#if refusal}<p class="bad gap-top" role="alert">{refusal}</p>{/if}
              <p class="keys">
                {out ? 'Keys: arrows to move, 1 to 0 for category, O for one-off, Enter to file, S to skip'
                  : 'Keys: arrows to move, 1 to 0 for a refund category, Enter to file, S to skip'}
              </p>
            {/if}
          {/key}
        {/if}
      </div>
    </div>
  {/if}
</div>
