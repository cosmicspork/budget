import { describe, expect, it } from 'bun:test';
import {
  actions, categoryChoice, categoryOptions, filed, isFiltered, monthOptions, NO_FILTERS, query, refusalPlace, type Filters,
} from './transactions';
import type { ListedTx } from './types';

const tx = (fields: Partial<ListedTx>): ListedTx => ({
  id: 1, amountMinor: -100, pending: false, kind: 'spend', category: 'Health', oneOff: false, other: null, ...fields,
}) as ListedTx;

describe('query', () => {
  it('sends only the filters that are set', () => {
    expect(query(NO_FILTERS)).toBe('{}');
    expect(isFiltered({ ...NO_FILTERS, q: ' ' })).toBe(false);
    const filters: Filters = { month: '2026-06', account: '2', category: 'Eating out', kind: 'spend', pending: 'only', q: ' cafe & co ' };
    expect(JSON.parse(query(filters))).toEqual({ ...filters, q: 'cafe & co' });
    expect(isFiltered(filters)).toBe(true);
  });
});

describe('actions', () => {
  it('offers no correction on a pending row', () => {
    expect(actions(tx({ pending: true }))).toBeNull();
  });

  it('offers one-off only on spending and refunds', () => {
    expect(actions(tx({}))!.oneOff).toBe(true);
    expect(actions(tx({ kind: 'refund' }))!.oneOff).toBe(true);
    for (const kind of ['unsorted', 'income', 'transfer', 'reversed'] as const) expect(actions(tx({ kind }))!.oneOff).toBe(false);
  });

  it('offers unlink only on a linked row, and marking as transfer only otherwise', () => {
    expect(actions(tx({}))).toMatchObject({ unlink: false, transfer: true });
    expect(actions(tx({ kind: 'transfer', other: {} as ListedTx['other'] }))).toMatchObject({ unlink: true, transfer: false });
    expect(actions(tx({ kind: 'transfer' }))).toMatchObject({ unlink: false, transfer: false });
  });
});

describe('categoryChoice', () => {
  it('sends a category, or income for money coming in', () => {
    expect(categoryChoice('Health')).toEqual({ category: 'Health' });
    expect(categoryChoice('income')).toEqual({ kind: 'income' });
  });
});

describe('categoryOptions', () => {
  it('names money going out by category alone', () => {
    expect(categoryOptions(tx({}))[0]).toEqual({ value: 'Groceries', label: 'Groceries' });
    expect(categoryOptions(tx({})).map((o) => o.value)).not.toContain('income');
  });

  it('says that a category on money coming in makes it a refund', () => {
    const options = categoryOptions(tx({ amountMinor: 100 }));
    expect(options[0]).toEqual({ value: 'Groceries', label: 'Refund, Groceries' });
    expect(options.at(-1)).toEqual({ value: 'income', label: 'Income' });
  });
});

describe('refusalPlace', () => {
  const rows = [tx({ id: 1 }), tx({ id: 2 }), tx({ id: 3, pending: true })];

  it('is under its own row while that editor is open', () => {
    expect(refusalPlace(1, 1, rows)).toBe('row');
  });

  it('is above the table once the editor closed, moved on, or the row left or became pending', () => {
    expect(refusalPlace(1, null, rows)).toBe('above');
    expect(refusalPlace(1, 2, rows)).toBe('above');
    expect(refusalPlace(9, 9, rows)).toBe('above');
    expect(refusalPlace(3, 3, rows)).toBe('above');
  });
});

describe('filed', () => {
  it('says what a row counts as', () => {
    expect(filed(tx({}))).toBe('Health');
    expect(filed(tx({ oneOff: true }))).toBe('Health, one-off');
    expect(filed(tx({ kind: 'refund' }))).toBe('Health, refund');
    expect(filed(tx({ kind: 'unsorted', category: null }))).toBe('To sort');
    expect(filed(tx({ kind: 'unsorted', category: null, pending: true }))).toBe('Not sorted yet');
    expect(filed(tx({ kind: 'income', category: null }))).toBe('Income');
    expect(filed(tx({ kind: 'transfer', category: null }))).toBe('Transfer');
    expect(filed(tx({ kind: 'reversed', category: null }))).toBe('Reversed payment');
  });
});

describe('monthOptions', () => {
  it('lists three years back from now, newest first', () => {
    const months = monthOptions('2026-12-31');
    expect([months[0], months[1], months.length]).toEqual(['2026-12', '2026-11', 36]);
  });
});
