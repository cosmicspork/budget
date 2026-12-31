import { describe, expect, it } from 'bun:test';
import { afterwards, answerFor, confirmLabel, draftFor, itemAfter, neighbour, newDraft, retryDelay, type Draft } from './inbox';
import type { PayeeItem } from './types';

const item = (direction: 'out' | 'in', txIds = [1, 2]) => ({ type: 'payee', direction, name: 'Paper Kite', count: 2, txIds }) as PayeeItem;
const draft = (change: Partial<Draft>): Draft => ({ ...newDraft(item('out')), ...change });
const ids = (...all: string[]) => all.map((id) => ({ id }));

describe('answerFor', () => {
  it('has no answer until something is chosen', () => {
    expect(answerFor(item('out'), newDraft(item('out')))).toBeNull();
  });

  it('files money going out under a category, or as our own money', () => {
    expect(answerFor(item('out'), draft({ choice: 'category', category: 'Health', oneOff: true })))
      .toEqual({ type: 'category', name: 'Paper Kite', category: 'Health', oneOff: true });
    expect(answerFor(item('out'), draft({ choice: 'own money' }))).toEqual({ type: 'own money', name: 'Paper Kite' });
  });

  it('offers money coming in as income, a refund with a category, or our own money', () => {
    expect(answerFor(item('in'), draft({ choice: 'income' }))).toEqual({ type: 'income', name: 'Paper Kite' });
    expect(answerFor(item('in'), draft({ choice: 'refund' }))).toBeNull();
    expect(answerFor(item('in'), draft({ choice: 'refund', category: 'Shopping' })))
      .toEqual({ type: 'refund', name: 'Paper Kite', category: 'Shopping' });
    expect(answerFor(item('in'), draft({ choice: 'category', category: 'Shopping' }))).toBeNull();
  });

  it('never sends what the direction does not take', () => {
    expect(answerFor(item('out'), draft({ choice: 'income' }))).toBeNull();
  });
});

describe('draftFor', () => {
  const picked = draft({ choice: 'category', category: 'Health' });

  it('keeps what was picked while any of its transactions are still being asked about', () => {
    expect(draftFor(item('out', [2, 3]), picked)).toBe(picked);
  });

  it('starts again for a payee that has come back with other transactions', () => {
    expect(draftFor(item('out', [7]), picked)).toEqual(newDraft(item('out', [7])));
    expect(draftFor(item('out'), undefined)).toEqual(newDraft(item('out')));
  });
});

describe('labels', () => {
  it('says what confirming files', () => {
    expect(confirmLabel(item('out'), newDraft(item('out')))).toBe('File');
    expect(confirmLabel(item('out'), draft({ choice: 'category', category: 'Health' }))).toBe('File 2 as Health');
    expect(confirmLabel(item('in'), draft({ choice: 'refund', category: 'Health' }))).toBe('File 2 as a refund in Health');
  });

  it('says what happens to later payments', () => {
    expect(afterwards(item('out'), newDraft(item('out')))).toBe('');
    expect(afterwards(item('out'), draft({ choice: 'category', category: 'Health' })))
      .toBe('Later payments to Paper Kite go here too.');
    expect(afterwards(item('out'), draft({ choice: 'category', category: 'Health', oneOff: true })))
      .toBe('You will be asked about the next payment.');
    expect(afterwards(item('in'), draft({ choice: 'income' }))).toBe('Later payments from Paper Kite go here too.');
  });
});

describe('moving through the list', () => {
  it('steps and wraps', () => {
    expect(neighbour(ids('a', 'b', 'c'), 'c', 1)).toBe('a');
    expect(neighbour(ids('a', 'b', 'c'), 'a', -1)).toBe('c');
    expect(neighbour([], 'a', 1)).toBeNull();
  });

  it('takes the next one that was after the item that went', () => {
    expect(itemAfter(['a', 'b', 'c'], ids('a', 'c'), 'b', [])).toBe('c');
    expect(itemAfter(['a', 'b', 'c'], ids('a', 'b'), 'c', [])).toBe('a');
    expect(itemAfter(['a', 'b'], ids(), 'a', [])).toBeNull();
  });

  it('passes over an item the other person is on, unless it is the only one', () => {
    expect(itemAfter(['a', 'b', 'c'], ids('b', 'c'), 'a', ['b'])).toBe('c');
    expect(itemAfter(['a', 'b'], ids('b'), 'a', ['b'])).toBe('b');
  });

  it('starts at the top with nothing to go from', () => {
    expect(itemAfter([], ids('a', 'b'), null, ['a'])).toBe('b');
  });
});

describe('retryDelay', () => {
  it('starts at a second and doubles up to thirty', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(retryDelay)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });
});
