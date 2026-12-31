// What the settings screen works out, apart from how it looks.
import { validateDefinition, type Definition } from '../../../src/parse/definition';
import { held, receive, receiveParts, reconcile, type Held } from './drafts';
import { count, list, scale } from './format';
import type { Account, AccountFields, Currencies, ListedAccount, Money, RuleRow, Settings, SettingsChange } from './types';

// ---- amounts, codes and the rate ---------------------------------------------

const decimals = (currency: string): number => Math.round(Math.log10(scale(currency)));

/**
 * An amount as typed, in the minor unit of its currency, or null if it is not
 * one. A comma is taken for grouping only where it can be nothing else.
 */
export function parseAmount(text: string, currency: string): number | null {
  const match = /^(\d+|\d{1,3}(?:,\d{2,3})*,\d{3})(?:\.(\d+))?$/.exec(text.trim());
  const places = decimals(currency);
  if (!match || (match[2]?.length ?? 0) > places) return null;
  const minor = Number(match[1]!.replaceAll(',', '') + (match[2] ?? '').padEnd(places, '0'));
  return Number.isSafeInteger(minor) ? minor : null;
}

export const amountText = (money: Money | null | undefined): string =>
  money ? (money.amountMinor / scale(money.currency)).toFixed(decimals(money.currency)) : '';

export function parseCode(text: string): string | null {
  const code = text.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** Null for an empty field, which is no rate; undefined for what is not one. */
export function parseRate(text: string): number | null | undefined {
  const typed = text.trim();
  if (typed === '') return null;
  const rate = /^\d+(\.\d+)?$/.test(typed) ? Number(typed) : 0;
  return rate > 0 && Number.isFinite(rate) ? rate : undefined;
}

export type CurrencyForm = { primary: string; secondary: string; rate: string };

export const currencyForm = ({ settings }: Settings): CurrencyForm => ({
  primary: settings.currencies?.primary ?? '',
  secondary: settings.currencies?.secondary ?? '',
  rate: settings.fallbackRate == null ? '' : String(settings.fallbackRate),
});

/** The words on either side of the rate field: second-currency units per one of the first. */
export const rateParts = ({ primary, secondary }: CurrencyForm) => ({
  one: `1 ${primary.trim().toUpperCase() || 'first currency'} =`,
  other: secondary.trim().toUpperCase() || 'second currency',
});

export const samePair = (a: CurrencyForm, b: CurrencyForm): boolean =>
  a.primary.trim().toUpperCase() === b.primary.trim().toUpperCase()
  && a.secondary.trim().toUpperCase() === b.secondary.trim().toUpperCase();

/**
 * The form after a currency has been typed over. A rate belongs to one pair, so
 * the one that was there is emptied when the pair stops being the stored one,
 * and brought back if it becomes it again. One typed since is left.
 */
export function withPair(base: CurrencyForm, next: CurrencyForm, before: CurrencyForm = base): CurrencyForm {
  if (samePair(next, base)) return { ...next, rate: next.rate || base.rate };
  return samePair(before, base) && next.rate === base.rate ? { ...next, rate: '' } : next;
}

/** What of the currencies form was changed. A rate belongs to a pair, so a changed pair takes the rate field with it. */
export function currencyChanges({ base, value }: Held<CurrencyForm>): { pair: boolean; rate: boolean } {
  const pair = !samePair(value, base);
  return { pair, rate: pair || value.rate.trim() !== base.rate.trim() };
}

/**
 * The one request that saves the form. A rate alone names the pair it was typed
 * for, and the server refuses it if the pair is another by now.
 */
export function currencyPayload(
  { pair }: { pair: boolean; rate: boolean }, { primary, secondary, rate }: Currencies & { rate: number | null },
): SettingsChange {
  const two = { primary, secondary };
  return pair ? { currencies: two, fallbackRate: rate } : { fallbackRate: rate, ratePair: two };
}

export type MoneyForm = { budget: string; budgetCurrency: string; allowance: string; allowanceCurrency: string };

/** The two amounts, each saved with its own currency. */
const MONEY_PARTS: (keyof MoneyForm)[][] = [['budget', 'budgetCurrency'], ['allowance', 'allowanceCurrency']];

/** The amounts that were typed in since the form was filled, and so the ones to send. */
export const changedAmounts = ({ base, value }: Held<MoneyForm>): ('budget' | 'allowance')[] =>
  MONEY_PARTS.filter((keys) => keys.some((key) => value[key] !== base[key])).map((keys) => keys[0] as 'budget' | 'allowance');

/** An empty currency stands for the first of the household's two. */
export const moneyForm = ({ settings }: Settings): MoneyForm => ({
  budget: amountText(settings.budget),
  budgetCurrency: settings.budget?.currency ?? '',
  allowance: amountText(settings.oneOffAllowance),
  allowanceCurrency: settings.oneOffAllowance?.currency ?? '',
});

// ---- accounts ----------------------------------------------------------------

export type AccountForm = { name: string; ownerEmail: string; currency: string; kind: Account['kind']; definitionId: string };

export const accountForm = ({ name, ownerEmail, currency, kind, definitionId }: Account): AccountForm =>
  ({ name, ownerEmail, currency, kind, definitionId: definitionId ?? '' });

/**
 * What to send. `stored` is given for an account with transactions, whose
 * currency and format cannot change, so what the form may still hold is dropped.
 */
export function accountPayload(form: AccountForm, stored?: AccountForm): AccountFields {
  const fixed = stored ?? form;
  return {
    name: form.name, ownerEmail: form.ownerEmail, kind: form.kind,
    currency: fixed.currency.trim().toUpperCase(), definitionId: fixed.definitionId || null,
  };
}

/** Why each field of an account would not be sent, empty where it would be. */
export const accountErrors = ({ name, currency }: AccountForm) => ({
  name: name.trim() ? '' : 'Enter a name for the account.',
  currency: parseCode(currency) ? '' : 'The currency is three letters.',
});

// ---- formats -----------------------------------------------------------------

/** Whether an account reads with a format, and whether any transactions have been read with it. */
export function formatUse(accounts: ListedAccount[], id: string): { linked: boolean; used: boolean } {
  const reading = accounts.filter((account) => account.definitionId === id);
  return { linked: reading.length > 0, used: reading.some((account) => account.hasTransactions) };
}

/** Where a new format starts. Every name in it is made up and has to be replaced. */
export const SKELETON = JSON.stringify({
  id: 'my-format',
  name: 'My format',
  recognise: { headerIncludes: ['Date column', 'Text column', 'Amount column'] },
  table: { headerIncludes: ['Date column', 'Text column', 'Amount column'], split: 'csv' },
  columns: { date: 'Date column', description: 'Text column', amount: 'Amount column' },
  date: 'YYYY-MM-DD',
  amount: { style: 'signed' },
  identity: 'count',
  minorUnits: 2,
}, null, 2);

export type Checked = { ok: true; definition: Definition } | { ok: false; reason: string };

/** The server's own validator, run on the text. `storedId` is that of a format already saved. */
export function checkText(text: string, storedId?: string): Checked {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'The definition is not valid JSON.' };
  }
  const result = validateDefinition(value);
  if (result.ok && storedId !== undefined && result.definition.id !== storedId) {
    return { ok: false, reason: 'The id of a format cannot be changed.' };
  }
  return result;
}

export const definitionText = (definition: Definition): string => JSON.stringify(definition, null, 2);

/** Whether two texts hold the same JSON, however it is laid out. */
export function sameJson(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));
  } catch {
    return false;
  }
}

/** An amount read by a format not yet linked to any currency. */
export const testAmount = (minor: number, places: number): string =>
  `${minor > 0 ? '+' : ''}${(minor / 10 ** places).toFixed(places)}`;

// ---- what the page is editing ------------------------------------------------

export type Drafts = {
  members: Record<string, Held<string>>;
  currencies: Held<CurrencyForm> | null;
  money: Held<MoneyForm> | null;
  accounts: Record<string, Held<AccountForm>>;
  /** Keyed by the id of the format; each holds its JSON text. */
  formats: Record<string, Held<string>>;
};

export const noDrafts = (): Drafts => ({ members: {}, currencies: null, money: null, accounts: {}, formats: {} });

/** Every form brought up to date with what the server now holds. */
export function takeHousehold(drafts: Drafts, household: Settings): Drafts {
  const currencies = currencyForm(household);
  const money = moneyForm(household);
  return {
    members: reconcile(drafts.members, household.members.map(({ email, name }) => [email, name])),
    currencies: drafts.currencies ? receive(drafts.currencies, currencies) : held(currencies),
    money: drafts.money ? receiveParts(drafts.money, money, MONEY_PARTS) : held(money),
    accounts: reconcile(drafts.accounts, household.accounts.map((account) => [String(account.id), accountForm(account)])),
    formats: reconcile(drafts.formats,
      household.definitions.map((definition) => [definition.id, definitionText(definition)]), sameJson),
  };
}

// ---- rules and import --------------------------------------------------------

export function ruleFiled({ kind, category }: Pick<RuleRow, 'kind' | 'category'>): string {
  if (kind === 'income') return 'Income';
  if (kind === 'own money') return 'Our own money (a transfer)';
  return kind === 'refund' ? `${category}, refund` : category!;
}

/** The date of a time, where the person is, as `YYYY-MM-DD`. */
export function localDate(time: string): string {
  const at = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** What an accepted import file held, and so what was added or replaced. */
export function importSummary(file: string): string {
  const { definitions, accounts, rules, settings } = JSON.parse(file) as Record<string, object | undefined>;
  const parts = ([[definitions, 'format'], [accounts, 'account'], [rules, 'rule']] as const)
    .flatMap(([part, noun]) => {
      const n = Object.keys(part ?? {}).length;
      return n ? [count(n, noun)] : [];
    });
  if (Object.values(settings ?? {}).some((value) => value !== null)) parts.push('the settings');
  return parts.length
    ? `Imported. Added or replaced ${list(parts)}. Nothing was deleted.`
    : 'Imported. The file held nothing to change.';
}
