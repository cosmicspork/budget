// What the transactions screen works out, apart from how it looks.
import { CATEGORIES, type Category, type Correction, type ListedTx } from './types';
import { shiftMonth } from './upload';

export type Filters = {
  month: string; account: string; category: string; kind: string; pending: 'include' | 'exclude' | 'only'; q: string;
};
export const NO_FILTERS: Filters = { month: '', account: '', category: '', kind: '', pending: 'include', q: '' };

const given = (filters: Filters): [string, string][] =>
  Object.entries({ ...filters, q: filters.q.trim() }).filter(([name, value]) => value !== NO_FILTERS[name as keyof Filters]);

/** The filters that are set, as the JSON to send. */
export const query = (filters: Filters): string => JSON.stringify(Object.fromEntries(given(filters)));
export const isFiltered = (filters: Filters): boolean => given(filters).length > 0;

/** What may be corrected on a row, or null for one the server takes no correction on. */
export function actions({ pending, kind, other }: ListedTx): { oneOff: boolean; transfer: boolean; unlink: boolean } | null {
  if (pending) return null;
  return { oneOff: kind === 'spend' || kind === 'refund', transfer: kind !== 'transfer', unlink: other !== null };
}

/** The choices to file a row as. On money coming in, a category makes it a refund, and says so. */
export function categoryOptions({ amountMinor }: ListedTx): { value: string; label: string }[] {
  const into = amountMinor > 0;
  const options = CATEGORIES.map((category) => ({ value: category as string, label: into ? `Refund, ${category}` : category }));
  return into ? [...options, { value: 'income', label: 'Income' }] : options;
}

/** Where the reason for a refused change goes: under its own row's open editor, or else above the table. */
export function refusalPlace(id: number, open: number | null, rows: ListedTx[]): 'row' | 'above' {
  const row = rows.find((each) => each.id === id);
  return open === id && row && actions(row) ? 'row' : 'above';
}

/** What a choice in the category list asks for. `income` is the one that is not a category. */
export const categoryChoice = (value: string): Correction =>
  value === 'income' ? { kind: 'income' } : { category: value as Category };

export function filed({ kind, category, oneOff, pending }: ListedTx): string {
  if (kind === 'unsorted') return pending ? 'Not sorted yet' : 'To sort';
  if (kind === 'income') return 'Income';
  if (kind === 'transfer') return 'Transfer';
  if (kind === 'reversed') return 'Reversed payment';
  return `${category}${kind === 'refund' ? ', refund' : ''}${oneOff ? ', one-off' : ''}`;
}

/** This month and the 35 before it, newest first. */
export const monthOptions = (today: string): string[] =>
  Array.from({ length: 36 }, (_, i) => shiftMonth(today.slice(0, 7), -i));
