<script lang="ts">
  import { tick } from 'svelte';
  import * as api from '../lib/api';
  import { copy, dirty, equal } from '../lib/drafts';
  import { Forms } from '../lib/sending.svelte';
  import { accountErrors, accountPayload, type AccountForm } from '../lib/settings';
  import { load, page, store } from '../lib/settings.svelte';
  import { live } from '../lib/socket.svelte';
  import { ACCOUNT_KINDS, type Settings } from '../lib/types';
  import Confirm from './Confirm.svelte';
  import Stale from './Stale.svelte';

  let { household }: { household: Settings } = $props();

  /** By account id, and `new`. */
  const forms = new Forms();
  /** Said at the top, since the deleted account's own form is gone. */
  let removed = $state('');
  let wrong = $state<Record<string, ReturnType<typeof accountErrors>>>({});
  let heading: HTMLHeadingElement;

  const blank = (): AccountForm => ({
    name: '', ownerEmail: live.you?.email ?? household.members[0]?.email ?? '',
    currency: household.settings.currencies?.primary ?? '', kind: 'current', definitionId: '',
  });
  const adding = $derived(page.newAccount ?? blank());
  const hasTransactions = (id: string) =>
    household.accounts.some((account) => String(account.id) === id && account.hasTransactions);

  const nameOf = (email: string) => household.members.find((member) => member.email === email)?.name ?? email;
  /** The members, and an owner who is not one of them, as an imported account may have. */
  const owners = (email: string) => household.members.some((member) => member.email === email) || !email
    ? household.members.map((member) => member.email) : [...household.members.map((member) => member.email), email];

  /** New accounts have no form of their own on the page until something is typed. */
  function typed(change: Partial<AccountForm>) {
    page.newAccount = { ...adding, ...change };
    delete wrong.new;
    forms.clear('new');
  }

  function check(key: string, form: AccountForm): boolean {
    const errors = accountErrors(form);
    wrong[key] = errors;
    // An earlier "Saved." must not stand beside what was not sent.
    forms.clear(key);
    return !errors.name && !errors.currency;
  }

  function save(event: Event, id: string) {
    event.preventDefault();
    if (forms.of(id).busy) return;
    const form = page.drafts.accounts[id]!;
    const fixed = hasTransactions(id);
    if (!check(id, fixed ? { ...form.value, currency: form.base.currency } : form.value)) return;
    forms.run(id, async () => {
      // A deleted one is made again, under a new number.
      if (form.gone) {
        await api.createAccount(accountPayload(copy(form.value)));
        delete page.drafts.accounts[id];
        await load();
      } else {
        await store(() => page.drafts.accounts[id], (next) => (page.drafts.accounts[id] = next),
          (value) => api.saveAccount(id, accountPayload(value, fixed ? page.drafts.accounts[id]!.base : undefined)));
      }
      return 'Saved.';
    });
  }

  function add(event: Event) {
    event.preventDefault();
    const form = copy(adding);
    if (forms.of('new').busy || !check('new', form)) return;
    forms.run('new', async () => {
      await api.createAccount(accountPayload(form));
      // Whatever has been typed since stays.
      if (page.newAccount && equal(page.newAccount, form)) page.newAccount = null;
      await load();
      return `Added ${form.name.trim()}.`;
    });
  }

  async function remove(id: string, name: string) {
    removed = '';
    const done = await forms.run(id, async () => {
      await api.deleteAccount(id);
      delete page.drafts.accounts[id];
      await load();
      return '';
    });
    if (!done) return;
    removed = `Deleted ${name}.`;
    await tick();
    heading?.focus();
  }
</script>

{#snippet fields(key: string, value: AccountForm, set: (change: Partial<AccountForm>) => void, fixed: AccountForm | null)}
  <div class="fields">
    <div class="field wide">
      <label class="field"><span>Name</span>
        <input type="text" value={value.name} oninput={(e) => set({ name: e.currentTarget.value })}
          aria-invalid={!!wrong[key]?.name} aria-describedby="e-name-{key}"></label>
      <p class="bad" id="e-name-{key}" aria-live="polite">{wrong[key]?.name ?? ''}</p>
    </div>
    <label class="field"><span>Owner</span>
      <select bind:value={() => value.ownerEmail, (ownerEmail) => set({ ownerEmail })}>
        {#each owners(value.ownerEmail) as email (email)}<option value={email}>{nameOf(email)}</option>{/each}
      </select></label>
    <div class="field code">
      <label class="field"><span>Currency</span>
        <input type="text" maxlength="3" autocapitalize="characters" autocomplete="off" spellcheck="false"
          list="currency-codes" value={fixed?.currency ?? value.currency} disabled={!!fixed}
          aria-invalid={!!wrong[key]?.currency} aria-describedby={fixed ? `fixed-${key}` : `e-currency-${key}`}
          oninput={(e) => set({ currency: e.currentTarget.value })}></label>
      <p class="bad error" id="e-currency-{key}" aria-live="polite">{wrong[key]?.currency ?? ''}</p>
    </div>
    <label class="field"><span>Kind</span>
      <select bind:value={() => value.kind, (kind) => set({ kind })}>
        {#each ACCOUNT_KINDS as kind (kind)}<option>{kind}</option>{/each}
      </select></label>
    <label class="field wide"><span>Bank format</span>
      <select bind:value={() => fixed?.definitionId ?? value.definitionId, (definitionId) => set({ definitionId })}
        disabled={!!fixed} aria-describedby={fixed ? `fixed-${key}` : undefined}>
        <option value="">No format yet</option>
        {#each household.definitions as definition (definition.id)}
          <option value={definition.id}>{definition.name}</option>
        {/each}
      </select></label>
  </div>
{/snippet}

<section aria-labelledby="s-accounts">
  <h2 id="s-accounts" tabindex="-1" bind:this={heading}>Accounts</h2>
  <datalist id="currency-codes">
    {#if household.settings.currencies}
      <option value={household.settings.currencies.primary}></option>
      <option value={household.settings.currencies.secondary}></option>
    {/if}
  </datalist>
  <p role="status">{removed}</p>

  {#each Object.entries(page.drafts.accounts) as [id, form] (id)}
    {@const fixed = hasTransactions(id) && !form.gone}
    {@const sent = forms.of(id)}
    <form onsubmit={(e) => save(e, id)} novalidate>
      <fieldset>
        <legend>{form.base.name}</legend>
        {@render fields(id, form.value, (change) => { Object.assign(form.value, change); delete wrong[id]; forms.clear(id); },
          fixed ? form.base : null)}
        {#if fixed}
          <p class="quiet help" id="fixed-{id}">This account has transactions, so its currency and format cannot be
            changed and it cannot be deleted.</p>
        {/if}
        <Stale {form} busy={sent.busy} set={(next) => (page.drafts.accounts[id] = next)}
          drop={() => delete page.drafts.accounts[id]} what="This account" />
        <div class="acts">
          <button class="btn" type="submit" aria-label="Save {form.base.name}" aria-disabled={sent.busy}>{dirty(form) ? 'Save changes' : 'Save'}</button>
          {#if !fixed && !form.gone}
            <Confirm label="Delete" name="Delete {form.base.name}" question="Delete the account {form.base.name}?"
              yes="Delete account" busy={sent.busy} confirm={() => remove(id, form.base.name)} />
          {/if}
        </div>
        <p role="status" class:bad={sent.bad}>{sent.said}</p>
      </fieldset>
    </form>
  {/each}

  <form onsubmit={add} novalidate>
    <fieldset>
      <legend>New account</legend>
      {@render fields('new', adding, typed, null)}
      <button class="btn" type="submit" aria-disabled={forms.of('new').busy}>Add account</button>
      <p role="status" class:bad={forms.of('new').bad}>{forms.of('new').said}</p>
    </fieldset>
  </form>
</section>
