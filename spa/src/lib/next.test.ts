import { describe, expect, it } from 'bun:test';
import { allowanceOf, emptyText, estimate, leftText, monthsRead, slider } from './next';
import type { NextMonth } from './types';

const data: NextMonth = {
  month: '2026-07', months: ['2026-04', '2026-05', '2026-06'], emptyMonths: [], currency: 'EUR', budgetMinor: 100_000, oneOffAllowanceMinor: 10_000, totalMinor: 75_000,
  bills: [
    { payeeKey: 'A', name: 'A', category: 'Utilities', amountMinor: 30_000 },
    { payeeKey: 'B', name: 'B', category: null, amountMinor: 15_000 },
  ],
  everyday: [{ category: 'Groceries', averageMinor: 20_000 }], budgetComplete: true, attention: [],
  allowanceComplete: true, spendingComplete: true, budgetMissing: null,
};

describe('estimate', () => {
  it('agrees with the server with everything ticked', () => {
    const sums = estimate(data, [], 10_000);
    expect(sums).toEqual({ billsMinor: 45_000, everydayMinor: 20_000, recurringMinor: 65_000, leftMinor: 25_000 });
    expect(sums.recurringMinor + 10_000).toBe(data.totalMinor);
  });

  it('leaves an unticked bill out and can go over budget', () => {
    expect(estimate(data, ['A'], 10_000).billsMinor).toBe(15_000);
    expect(estimate(data, [], 50_000).leftMinor).toBe(-15_000);
  });
});

describe('monthsRead', () => {
  it('names the months in one line, with the year once unless they span two', () => {
    expect(monthsRead(['2026-04', '2026-05', '2026-06'])).toBe('Estimated from April, May and June 2026.');
    expect(monthsRead(['2026-11', '2026-12', '2027-01'])).toBe('Estimated from November 2026, December 2026 and January 2027.');
  });
});

describe('leftText', () => {
  it('says which side of the budget the estimate falls, and nothing without a line', () => {
    expect(leftText(data, 25_000)).toEqual({ label: 'Left over', amount: '€250.00' });
    expect(leftText(data, -15_000)).toEqual({ label: 'Over budget', amount: '€150.00' });
    expect(leftText({ ...data, budgetMinor: 0 }, -15_000)).toBeNull();
    expect(leftText(data, null)).toBeNull();
  });
});

describe('months with nothing in them', () => {
  const from = (emptyMonths: string[], months = data.months): NextMonth => ({ ...data, months, emptyMonths });

  it('are named beside the months read, one or two of them', () => {
    expect(emptyText(from([]))).toBeNull();
    expect(emptyText(from(['2026-04']))).toBe('No transactions from April 2026, so this estimate is low.');
    expect(emptyText(from(['2026-04', '2026-05']))).toBe('No transactions from April or May 2026, so this estimate is low.');
    expect(emptyText(from(['2026-12', '2027-01'], ['2026-11', '2026-12', '2027-01'])))
      .toBe('No transactions from December 2026 or January 2027, so this estimate is low.');
  });

  it('leave nothing to estimate from when it is all three', () => {
    expect(emptyText(from(data.months)))
      .toBe('There is nothing to estimate from yet: no transactions from April, May or June 2026.');
  });

  it('allow no claim against the budget, whichever side of it', () => {
    for (const empty of [['2026-05'], ['2026-04', '2026-05'], data.months]) {
      expect(leftText(from(empty), 25_000)).toBeNull();
      expect(leftText(from(empty), -15_000)).toBeNull();
    }
  });
});

describe('allowanceOf', () => {
  it('is the saved one, or none when that cannot be shown, until the slider gives one', () => {
    expect(allowanceOf(data, null)).toBe(10_000);
    expect(allowanceOf(data, 0)).toBe(0);
    const unknown = { ...data, allowanceComplete: false, oneOffAllowanceMinor: 0 };
    expect(allowanceOf(unknown, null)).toBeNull();
    expect(allowanceOf(unknown, 500)).toBe(500);
    expect(estimate(unknown, [], null)).toMatchObject({ recurringMinor: 65_000, leftMinor: null });
  });
});

describe('the claim under each set of flags', () => {
  const claim = (budgetComplete: boolean, allowanceComplete: boolean, spendingComplete: boolean, moved: number | null) => {
    const given = { ...data, budgetComplete, allowanceComplete, spendingComplete };
    return leftText(given, estimate(given, [], allowanceOf(given, moved)).leftMinor)?.label ?? null;
  };
  const QUALIFIED = 'Left over, not counting amounts left out';

  it('needs a whole budget, then an allowance saved or tried, and is qualified when spending is not whole', () => {
    for (const allowance of [true, false]) for (const spending of [true, false]) {
      expect(claim(false, allowance, spending, null)).toBeNull();
      expect(claim(false, allowance, spending, 500)).toBeNull();
    }
    expect(claim(true, true, true, null)).toBe('Left over');
    expect(claim(true, true, false, null)).toBe(QUALIFIED);
    expect(claim(true, false, true, null)).toBeNull();
    expect(claim(true, false, false, null)).toBeNull();
    expect(claim(true, false, true, 500)).toBe('Left over');
    expect(claim(true, false, false, 500)).toBe(QUALIFIED);
  });

  it('qualifies going over too', () => {
    expect(leftText({ ...data, spendingComplete: false }, -1)!.label).toBe('Over budget, not counting amounts left out');
  });
});

describe('slider', () => {
  it('reaches the larger of the budget and twice the allowance, in round steps', () => {
    expect(slider(10_000, 100_000, 'EUR')).toEqual({ max: 100_000, step: 1_000 });
    expect(slider(80_000, 100_000, 'EUR')).toEqual({ max: 160_000, step: 1_000 });
  });

  it('still moves with no budget and no allowance', () => {
    expect(slider(0, 0, 'EUR')).toEqual({ max: 100_000, step: 1_000 });
  });
});
