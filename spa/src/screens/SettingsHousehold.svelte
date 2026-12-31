<script lang="ts">
  import * as api from '../lib/api';
  import { copy } from '../lib/drafts';
  import { Forms } from '../lib/sending.svelte';
  import {
    changedAmounts, currencyChanges, currencyPayload, parseAmount, parseCode, parseRate, rateParts, samePair, withPair, type CurrencyForm,
  } from '../lib/settings';
  import { page, store } from '../lib/settings.svelte';
  import type { Settings, SettingsChange } from '../lib/types';
  import Stale from './Stale.svelte';

  let { household }: { household: Settings } = $props();

  /** By email, `rate` and `budget`. */
  const forms = new Forms();
  /** Why a field was not sent, by field. */
  let wrong = $state<Record<string, string>>({});

  const currencies = $derived(household.settings.currencies);
  const rateForm = $derived(page.drafts.currencies!);
  const moneyForm = $derived(page.drafts.money!);
  const parts = $derived(rateParts(rateForm.value));

  const AMOUNTS = [
    { key: 'budget', currencyKey: 'budgetCurrency', setting: 'budget', label: 'Budget line, each month' },
    { key: 'allowance', currencyKey: 'allowanceCurrency', setting: 'oneOffAllowance', label: 'One-off allowance, each month' },
  ] as const;

  function choices(stored: string): string[] {
    const pair = currencies ? [currencies.primary, currencies.secondary] : [];
    return stored && !pair.includes(stored) ? [...pair, stored] : pair;
  }

  function saveName(event: Event, email: string) {
    event.preventDefault();
    if (forms.of(email).busy) return;
    if (!page.drafts.members[email]!.value.trim()) {
      wrong = { ...wrong, [email]: 'Enter a name.' };
      forms.clear(email);
      return;
    }
    wrong = { ...wrong, [email]: '' };
    forms.run(email, async () => {
      await store(() => page.drafts.members[email], (next) => (page.drafts.members[email] = next),
        (name) => api.saveMember(email, name));
      return 'Saved.';
    });
  }

  function typedCurrency(field: 'primary' | 'secondary', text: string) {
    const before: CurrencyForm = copy(rateForm.value);
    rateForm.value = withPair(rateForm.base, { ...before, [field]: text }, before);
    wrong = { ...wrong, [field]: '' };
  }

  function saveCurrencies(event: Event) {
    event.preventDefault();
    if (forms.of('rate').busy) return;
    const changes = currencyChanges(rateForm);
    if (!changes.rate) {
      forms.run('rate', async () => 'Nothing has changed.');
      return;
    }
    const { value } = rateForm;
    const primary = parseCode(value.primary), secondary = parseCode(value.secondary), rate = parseRate(value.rate);
    wrong = {
      ...wrong,
      primary: primary ? '' : 'Three letters, such as the code on your statements.',
      secondary: !secondary ? 'Three letters.' : secondary === primary ? 'The two currencies must differ.' : '',
      rate: rate === undefined ? 'A number above zero, with a point for decimals, or empty.' : '',
    };
    if (!primary || !secondary || rate === undefined || wrong.secondary) return forms.clear('rate');
    forms.run('rate', async () => {
      await store(() => page.drafts.currencies ?? undefined, (next) => (page.drafts.currencies = next),
        () => api.saveSettings(currencyPayload(changes, { primary, secondary, rate })));
      return 'Saved.';
    });
  }

  function saveAmounts(event: Event) {
    event.preventDefault();
    if (forms.of('budget').busy) return;
    // Only what was typed in is sent, so that an old form cannot undo the other person's change.
    const changed = changedAmounts(moneyForm);
    const sending: Pick<SettingsChange, 'budget' | 'oneOffAllowance'> = {};
    for (const { key, currencyKey, setting } of AMOUNTS) {
      wrong = { ...wrong, [key]: '' };
      if (!changed.includes(key)) continue;
      const text = moneyForm.value[key].trim();
      const currency = moneyForm.value[currencyKey] || currencies!.primary;
      const amountMinor = parseAmount(text, currency);
      // One never set may be left empty; a set one cannot be unset.
      if (!text && !household.settings[setting]) continue;
      if (amountMinor === null) wrong = { ...wrong, [key]: 'Enter an amount of zero or more, such as 2500 or 2500.50.' };
      else sending[setting] = { amountMinor, currency };
    }
    if (wrong.budget || wrong.allowance) return forms.clear('budget');
    forms.run('budget', async () => {
      if (!Object.keys(sending).length) return 'Nothing has changed.';
      await store(() => page.drafts.money ?? undefined, (next) => (page.drafts.money = next),
        () => api.saveSettings(sending));
      return 'Saved.';
    });
  }
</script>

<section aria-labelledby="s-people">
  <h2 id="s-people">People</h2>
  <p class="quiet help">Someone is added the first time they sign in. Names can be changed here.</p>
  {#each Object.entries(page.drafts.members) as [email, form] (email)}
    <form onsubmit={(e) => saveName(e, email)} novalidate>
      <div class="fields">
        <label class="field wide"><span>Name shown for {email}</span>
          <input type="text" bind:value={form.value} aria-invalid={!!wrong[email]} aria-describedby="e-{email}"
            oninput={() => (wrong = { ...wrong, [email]: '' })}></label>
        <button class="btn" type="submit" aria-label="Save the name for {email}"
          aria-disabled={forms.of(email).busy}>Save</button>
      </div>
      <p class="bad" id="e-{email}" aria-live="polite">{wrong[email] ?? ''}</p>
      <Stale {form} busy={forms.of(email).busy} set={(next) => (page.drafts.members[email] = next)}
        drop={() => delete page.drafts.members[email]} what="This name" />
      <p role="status" class:bad={forms.of(email).bad}>{forms.of(email).said}</p>
    </form>
  {/each}
</section>

<section aria-labelledby="s-rate">
  <h2 id="s-rate">Currencies and exchange rate</h2>
  <form onsubmit={saveCurrencies} novalidate>
    <fieldset>
      <legend class="sr">The two currencies and the fallback rate, saved together</legend>
      <div class="fields">
        {#each [['primary', 'First currency'], ['secondary', 'Second currency']] as const as [field, label] (field)}
          <div>
            <label class="field code"><span>{label}</span>
              <input type="text" maxlength="3" autocapitalize="characters" autocomplete="off" spellcheck="false"
                value={rateForm.value[field]} oninput={(e) => typedCurrency(field, e.currentTarget.value)}
                aria-invalid={!!wrong[field]} aria-describedby="e-{field}"></label>
            <p class="bad error" id="e-{field}" aria-live="polite">{wrong[field] ?? ''}</p>
          </div>
        {/each}
        <div>
          <label class="field"><span>Fallback rate</span>
            <span class="rate">{parts.one}
              <input type="text" inputmode="decimal" autocomplete="off" bind:value={rateForm.value.rate}
                aria-label="Fallback rate: {parts.one} how many {parts.other}" aria-invalid={!!wrong.rate}
                aria-describedby="e-rate" oninput={() => (wrong = { ...wrong, rate: '' })}>
              {parts.other}</span></label>
          <p class="bad error" id="e-rate" aria-live="polite">{wrong.rate ?? ''}</p>
        </div>
      </div>
      <p class="quiet help">The rate is used for months with no transfer between the two currencies.</p>
      <div aria-live="polite">
        {#if currencies && !samePair(rateForm.value, rateForm.base)}
          <p class="stale">Changing a currency clears the fallback rate. Enter one for the new pair, or leave it empty.</p>
        {/if}
      </div>
    </fieldset>
    <Stale form={rateForm} busy={forms.of('rate').busy} set={(next) => (page.drafts.currencies = next)} />
    <button class="btn" type="submit" aria-disabled={forms.of('rate').busy}>Save currencies and rate</button>
    <p role="status" class:bad={forms.of('rate').bad}>{forms.of('rate').said}</p>
  </form>
</section>

<section aria-labelledby="s-budget">
  <h2 id="s-budget">Budget</h2>
  {#if !currencies}
    <p class="quiet">Set the two currencies first.</p>
  {:else}
    <form onsubmit={saveAmounts} novalidate>
      {#each AMOUNTS as { key, currencyKey, label } (key)}
        <fieldset>
          <legend>{label}</legend>
          <div class="fields">
            <label class="field"><span>Amount</span>
              <input type="text" inputmode="decimal" autocomplete="off" bind:value={moneyForm.value[key]}
                aria-invalid={!!wrong[key]} aria-describedby="e-{key}" oninput={() => (wrong = { ...wrong, [key]: '' })}></label>
            <label class="field code"><span>Currency</span>
              <select bind:value={() => moneyForm.value[currencyKey] || currencies.primary,
                (code) => (moneyForm.value[currencyKey] = code)}>
                {#each choices(moneyForm.value[currencyKey]) as code (code)}<option>{code}</option>{/each}
              </select></label>
          </div>
          <p class="bad" id="e-{key}" aria-live="polite">{wrong[key] ?? ''}</p>
        </fieldset>
      {/each}
      <Stale form={moneyForm} busy={forms.of('budget').busy} set={(next) => (page.drafts.money = next)} />
      <button class="btn" type="submit" aria-disabled={forms.of('budget').busy}>Save budget</button>
      <p role="status" class:bad={forms.of('budget').bad}>{forms.of('budget').said}</p>
    </form>
  {/if}
</section>
