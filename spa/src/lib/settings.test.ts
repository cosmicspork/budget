import { describe, expect, it } from 'bun:test';
import { held } from './drafts';
import {
  accountErrors, accountForm, accountPayload, amountText, changedAmounts, checkText, currencyChanges, currencyForm, currencyPayload,
  formatUse, importSummary, localDate, moneyForm, noDrafts, parseAmount, parseCode, parseRate, rateParts, ruleFiled,
  sameJson, SKELETON, takeHousehold, testAmount, withPair,
} from './settings';
import type { Settings } from './types';

const household: Settings = {
  members: [{ email: 'a@example.test', name: 'Ash' }],
  accounts: [{ id: 3, name: 'Daily', ownerEmail: 'a@example.test', currency: 'EUR', kind: 'current', definitionId: null, hasTransactions: false }],
  definitions: [JSON.parse(SKELETON)],
  rules: [],
  settings: {
    currencies: { primary: 'EUR', secondary: 'GBP' }, fallbackRate: 0.85,
    budget: { amountMinor: 250000, currency: 'EUR' }, oneOffAllowance: null,
  },
};

describe('amounts', () => {
  it('are read in the minor unit of their currency', () => {
    expect(parseAmount('2500', 'EUR')).toBe(250000);
    expect(parseAmount(' 2,500.5 ', 'EUR')).toBe(250050);
    expect(parseAmount('1,50,000.25', 'GBP')).toBe(15000025);
    expect(parseAmount('900', 'JPY')).toBe(900);
  });

  it('refuse what could be read two ways, or is not an amount', () => {
    for (const bad of ['', '12,5', '1.234', '-5', '1e3', 'ten', '1,00']) expect(parseAmount(bad, 'EUR')).toBeNull();
    expect(parseAmount('1.5', 'JPY')).toBeNull();
    expect(parseAmount('99999999999999999999', 'EUR')).toBeNull();
  });

  it('are written back without grouping', () => {
    expect(amountText({ amountMinor: 250050, currency: 'EUR' })).toBe('2500.50');
    expect(amountText({ amountMinor: 900, currency: 'JPY' })).toBe('900');
    expect(amountText(null)).toBe('');
  });
});

describe('currencies and the fallback rate', () => {
  it('reads a code in capitals', () => {
    expect(parseCode(' eur ')).toBe('EUR');
    expect(parseCode('us')).toBeNull();
  });

  it('reads a rate above zero, and an empty field as none', () => {
    expect(parseRate('0.8525')).toBe(0.8525);
    expect(parseRate('  ')).toBeNull();
    for (const bad of ['0', '-1', '1,5', 'x']) expect(parseRate(bad)).toBeUndefined();
  });

  it('names the two sides of the rate the right way up', () => {
    expect(rateParts({ primary: 'aaa', secondary: 'BBB', rate: '' })).toEqual({ one: '1 AAA =', other: 'BBB' });
    expect(rateParts({ primary: '', secondary: '', rate: '' })).toEqual({ one: '1 first currency =', other: 'second currency' });
  });

  it('empties the rate when the pair changes, and brings it back when the change is undone', () => {
    const base = currencyForm(household);
    const changed = withPair(base, { ...base, primary: 'CHF' });
    expect(changed).toEqual({ primary: 'CHF', secondary: 'GBP', rate: '' });
    expect(withPair(base, { ...changed, primary: 'eur' })).toEqual({ primary: 'eur', secondary: 'GBP', rate: '0.85' });
  });

  it('leaves a rate typed for the new pair alone', () => {
    const base = currencyForm(household);
    expect(withPair(base, { primary: 'CHF', secondary: 'GBP', rate: '0.88' }, { primary: 'CHF', secondary: 'GBP', rate: '' }).rate)
      .toBe('0.88');
  });

  it('fills the forms from what is stored', () => {
    expect(currencyForm(household)).toEqual({ primary: 'EUR', secondary: 'GBP', rate: '0.85' });
    expect(moneyForm(household)).toEqual({ budget: '2500.00', budgetCurrency: 'EUR', allowance: '', allowanceCurrency: '' });
  });
});

describe('accounts', () => {
  const [account] = household.accounts;

  it('round trips, with no format as null', () => {
    expect(accountPayload(accountForm(account!))).toEqual({
      name: 'Daily', ownerEmail: 'a@example.test', currency: 'EUR', kind: 'current', definitionId: null,
    });
  });

  it('sends the stored currency and format for an account with transactions', () => {
    const base = accountForm(account!);
    expect(accountPayload({ ...base, currency: 'GBP', definitionId: 'x', name: 'New' }, base))
      .toMatchObject({ name: 'New', currency: 'EUR', definitionId: null });
  });
});

describe('definition text', () => {
  it('starts from a skeleton the validator accepts', () => {
    expect(checkText(SKELETON)).toEqual({ ok: true, definition: JSON.parse(SKELETON) });
  });

  it('gives the validator reason, or says it is not JSON', () => {
    expect(checkText('{')).toEqual({ ok: false, reason: 'The definition is not valid JSON.' });
    expect(checkText('{}')).toMatchObject({ ok: false, reason: 'id must be filled in.' });
  });

  it('refuses a change of id to a stored format', () => {
    expect(checkText(SKELETON, 'other')).toEqual({ ok: false, reason: 'The id of a format cannot be changed.' });
  });

  it('compares by meaning, not by layout', () => {
    expect(sameJson('{"a": 1}', '{\n  "a": 1\n}')).toBe(true);
    expect(sameJson('{', '{ ')).toBe(false);
  });

  it('writes a tested amount with the decimal places of the format', () => {
    expect(testAmount(-4215, 2)).toBe('-42.15');
    expect(testAmount(900, 0)).toBe('+900');
  });
});

describe('what the page is editing', () => {
  it('holds a form for everything stored', () => {
    const drafts = takeHousehold(noDrafts(), household);
    expect(Object.keys(drafts.members)).toEqual(['a@example.test']);
    expect(Object.keys(drafts.accounts)).toEqual(['3']);
    expect(Object.keys(drafts.formats)).toEqual(['my-format']);
    expect(drafts.currencies).toEqual(held(currencyForm(household)));
  });

  it('keeps typing through a refetch and marks only what changed elsewhere', () => {
    const drafts = takeHousehold(noDrafts(), household);
    drafts.members['a@example.test']!.value = 'Typed';
    drafts.formats['my-format']!.value = '{ unfinished';
    const next = takeHousehold(drafts, { ...household, members: [{ email: 'a@example.test', name: 'Ashley' }] });
    expect(next.members['a@example.test']).toMatchObject({ value: 'Typed', latest: 'Ashley' });
    expect(next.formats['my-format']).toMatchObject({ value: '{ unfinished', latest: null });
  });
});

describe('rules and import', () => {
  it('says what a rule files its payee as', () => {
    expect(ruleFiled({ kind: 'category', category: 'Health' })).toBe('Health');
    expect(ruleFiled({ kind: 'refund', category: 'Health' })).toBe('Health, refund');
    expect(ruleFiled({ kind: 'income', category: null })).toBe('Income');
    expect(ruleFiled({ kind: 'own money', category: null })).toBe('Our own money (a transfer)');
  });

  it('reads the date of a time where the person is', () => {
    const at = new Date(2026, 0, 5, 23, 30);
    expect(localDate(at.toISOString())).toBe('2026-01-05');
  });

  it('says what an import replaced', () => {
    expect(importSummary(JSON.stringify({ definitions: [1], rules: [1, 2], accounts: [], settings: { budget: null } })))
      .toBe('Imported. Added or replaced 1 format and 2 rules. Nothing was deleted.');
    expect(importSummary(JSON.stringify({ accounts: [1], settings: { fallbackRate: 2 } })))
      .toBe('Imported. Added or replaced 1 account and the settings. Nothing was deleted.');
    expect(importSummary('{}')).toBe('Imported. The file held nothing to change.');
  });
});

describe('what a save sends', () => {
  const base = { budget: '10.00', budgetCurrency: 'EUR', allowance: '2.00', allowanceCurrency: 'EUR' };

  it('is only the amounts that were changed', () => {
    expect(changedAmounts(held(base))).toEqual([]);
    expect(changedAmounts({ ...held(base), value: { ...base, allowance: '3' } })).toEqual(['allowance']);
    expect(changedAmounts({ ...held(base), value: { ...base, budgetCurrency: 'GBP' } })).toEqual(['budget']);
  });

  it('leaves an untouched amount that changed elsewhere as the other person left it', () => {
    const drafts = takeHousehold(noDrafts(), household);
    drafts.money!.value.allowance = '5';
    const next = takeHousehold(drafts, {
      ...household, settings: { ...household.settings, budget: { amountMinor: 100, currency: 'EUR' } },
    });
    expect(next.money!.value).toMatchObject({ budget: '1.00', allowance: '5' });
    expect(changedAmounts(next.money!)).toEqual(['allowance']);
  });

  const pair = { primary: 'EUR', secondary: 'GBP', rate: '0.85' };

  it('is the rate alone when only the rate was changed', () => {
    expect(currencyChanges({ ...held(pair), value: { ...pair, rate: '0.86' } })).toEqual({ pair: false, rate: true });
    expect(currencyChanges(held(pair))).toEqual({ pair: false, rate: false });
  });

  it('takes the rate field with a changed currency, even where it reads as before', () => {
    expect(currencyChanges({ ...held(pair), value: { ...pair, primary: 'CHF' } })).toEqual({ pair: true, rate: true });
  });

  it('is one request: a pair with its rate, or a rate with the pair it was typed for', () => {
    const next = { primary: 'EUR', secondary: 'CHF', rate: 0.95 };
    expect(currencyPayload({ pair: true, rate: true }, next))
      .toEqual({ currencies: { primary: 'EUR', secondary: 'CHF' }, fallbackRate: 0.95 });
    expect(currencyPayload({ pair: false, rate: true }, next))
      .toEqual({ fallbackRate: 0.95, ratePair: { primary: 'EUR', secondary: 'CHF' } });
  });
});

describe('accounts and formats in use', () => {
  it('gives each account field its own error', () => {
    const form = accountForm(household.accounts[0]!);
    expect(accountErrors(form)).toEqual({ name: '', currency: '' });
    expect(accountErrors({ ...form, currency: 'US' })).toEqual({ name: '', currency: 'The currency is three letters.' });
    expect(accountErrors({ ...form, name: ' ' })).toEqual({ name: 'Enter a name for the account.', currency: '' });
  });

  it('reads whether a format is used from its accounts', () => {
    const [account] = household.accounts;
    const linked = { ...account!, definitionId: 'my-format' };
    expect(formatUse([account!], 'my-format')).toEqual({ linked: false, used: false });
    expect(formatUse([linked], 'my-format')).toEqual({ linked: true, used: false });
    expect(formatUse([{ ...linked, hasTransactions: true }], 'my-format')).toEqual({ linked: true, used: true });
  });

  it('does not call an edit stale because the account has had a first upload', () => {
    const drafts = takeHousehold(noDrafts(), household);
    drafts.accounts['3']!.value.name = 'Typed';
    const next = takeHousehold(drafts, { ...household, accounts: [{ ...household.accounts[0]!, hasTransactions: true }] });
    expect(next.accounts['3']).toMatchObject({ value: { name: 'Typed' }, latest: null });
  });
});
