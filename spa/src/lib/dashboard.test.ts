import { describe, expect, it } from 'bun:test';
import {
  attentionParts, budgetLimit, budgetNotice, categoryRows, headline, incomeGap, monthlyLine, pendingText, periodTitle, rail, shiftPeriod, trendColumns, verdict,
} from './dashboard';
import type { Dashboard } from './types';

describe('verdict', () => {
  it('says over or under in words with the amount', () => {
    expect(verdict(30_000, 25_000, 'EUR', true)).toBe('€50.00 over budget');
    expect(verdict(20_000, 25_000, 'EUR', true)).toBe('€50.00 under budget');
    expect(verdict(25_000, 25_000, 'EUR', true)).toBe('exactly on budget');
  });

  it('keeps the claim and qualifies it when amounts were left out', () => {
    expect(verdict(30_000, 25_000, 'EUR', false)).toBe('€50.00 over budget, not counting amounts left out');
    expect(verdict(25_000, 25_000, 'EUR', false)).toBe('exactly on budget, not counting amounts left out');
  });

  it('claims nothing without a budget, complete or not', () => {
    for (const complete of [true, false]) {
      expect(verdict(30_000, 0, 'EUR', complete)).toBeNull();
      expect(headline('June 2026', 30_000, 0, 'EUR', complete)).toBe('June 2026: €300.00 spent');
    }
  });

  it('keeps the minus sign, and says why, when refunds exceed spending', () => {
    expect(headline('June 2026', -2_000, 25_000, 'EUR', true))
      .toBe('June 2026: -€20.00 spent after refunds, €270.00 under budget');
  });
});

describe('the headline under each pair of flags', () => {
  const said = (budgetComplete: boolean, spendingComplete: boolean) => headline(
    'June 2026', 20_000, budgetLimit({ budgetMinor: 25_000, budgetComplete }), 'EUR', spendingComplete);

  it('claims only with a whole budget, and qualifies the claim when spending is not whole', () => {
    expect(said(true, true)).toBe('June 2026: €200.00 spent, €50.00 under budget');
    expect(said(true, false)).toBe('June 2026: €200.00 spent, €50.00 under budget, not counting amounts left out');
    expect(said(false, true)).toBe('June 2026: €200.00 spent');
    expect(said(false, false)).toBe('June 2026: €200.00 spent');
  });
});

describe('budgetNotice', () => {
  it('says which of the two reasons hides the budget', () => {
    expect(budgetNotice('no rate')).toBe('The budget cannot be shown in this currency because a rate is missing.');
    expect(budgetNotice('other currency'))
      .toBe('The budget is in a currency that is not one of the two household currencies, so it cannot be shown.');
    expect(budgetNotice(null)).toBeNull();
  });
});

describe('periodTitle', () => {
  it('names a month, and the ends of a longer period', () => {
    expect(periodTitle(['2026-06'])).toBe('June 2026');
    expect(periodTitle(['2026-04', '2026-05', '2026-06'])).toBe('April to June 2026');
  });
});

describe('shiftPeriod', () => {
  it('steps by the length of the span, and stops at the current month', () => {
    expect(shiftPeriod('2026-01', 'month', -1, '2026-12')).toBe('2025-12');
    expect(shiftPeriod('2026-05', 'quarter', -1, '2026-12')).toBe('2026-02');
    expect(shiftPeriod('2026-05', 'year', -1, '2026-12')).toBe('2025-05');
    expect(shiftPeriod('2026-11', 'quarter', 1, '2026-12')).toBe('2026-12');
  });
});

describe('rail', () => {
  const part = (key: 'rec' | 'one' | 'uns', minor: number) => ({ key, label: key, minor });

  it('scales the parts and the budget mark to the larger of the two', () => {
    const { fills, mark } = rail([part('rec', 60), part('one', 40)], 200);
    expect(fills.map((f) => f.width)).toEqual([60 / 216 * 100, 40 / 216 * 100]);
    expect(mark).toBeCloseTo(200 / 216 * 100);
  });

  it('draws no bar for a part that is zero or negative', () => {
    expect(rail([part('rec', -50), part('one', 0)], 100).fills).toEqual([]);
  });

  it('scales to the net, so a part below zero never carries the bar past a mark it is under', () => {
    const { fills, mark } = rail([part('rec', 300), part('one', -150)], 200);
    expect(fills.map((f) => [f.key, f.minor])).toEqual([['rec', 300]]);
    expect(fills[0]!.width).toBeCloseTo(150 / (200 * 1.08) * 100);
    expect(fills[0]!.width).toBeLessThan(mark!);
  });

  it('draws nothing when the net is nothing or less', () => {
    expect(rail([part('rec', 100), part('one', -150)], 200).fills).toEqual([]);
  });

  it('has no mark without a budget, and no division by zero', () => {
    expect(rail([part('rec', 0)], 0)).toEqual({ fills: [], mark: null });
  });
});

describe('categoryRows', () => {
  it('keeps a negative total, clamps its bar and puts money to sort last', () => {
    const rows = categoryRows([
      { category: 'Shopping', recurringMinor: 50, oneOffMinor: 50 },
      { category: 'Health', recurringMinor: -30, oneOffMinor: 0 },
    ], 25);
    expect(rows.map((r) => [r.name, r.totalMinor])).toEqual([['Shopping', 100], ['Health', -30], ['To sort', 25]]);
    expect(rows[0]!.fills.map((f) => [f.key, f.width])).toEqual([['rec', 50], ['one', 50]]);
    expect(rows[1]!.fills).toEqual([]);
    expect(rows[2]!.fills.map((f) => [f.key, f.width])).toEqual([['uns', 25]]);
  });

  it('is empty when nothing was spent', () => {
    expect(categoryRows([], 0)).toEqual([]);
  });
});

describe('trendColumns', () => {
  const month = (m: string, rec: number, one = 0, uns = 0) =>
    ({ month: m, recurringMinor: rec, oneOffMinor: one, toSortMinor: uns });

  it('stacks to sort over one-off over recurring against the line', () => {
    const { columns, line } = trendColumns([month('2026-01', 50, 25, 25)], 200);
    expect(columns[0]!.totalMinor).toBe(100);
    expect(columns[0]!.fills.map((f) => f.key)).toEqual(['uns', 'one', 'rec']);
    expect(columns[0]!.fills[2]!.height).toBeCloseTo(50 / 212 * 100);
    expect(line).toBeCloseTo(200 / 212 * 100);
  });

  it('scales a column to its net when a part is below zero', () => {
    const { columns, line } = trendColumns([month('2026-01', 300, -150)], 200);
    expect(columns[0]!.fills.map((f) => f.key)).toEqual(['rec']);
    expect(columns[0]!.fills[0]!.height).toBeLessThan(line!);
  });

  it('survives months with nothing in them', () => {
    expect(trendColumns([month('2026-01', 0)], 0)).toEqual({
      columns: [{ ...month('2026-01', 0), totalMinor: 0, fills: [] }], line: null,
    });
  });
});

describe('budgetLimit', () => {
  it('is nothing to compare with when a rate is missing', () => {
    expect(budgetLimit({ budgetMinor: 300, budgetComplete: true })).toBe(300);
    expect(budgetLimit({ budgetMinor: 300, budgetComplete: false })).toBe(0);
  });
});

describe('monthlyLine', () => {
  const budget = { amountMinor: 100, currency: 'EUR' };

  it('is the line itself in its own currency', () => {
    expect(monthlyLine(budget, { currency: 'EUR', budgetMinor: 300, months: ['a', 'b', 'c'], budgetComplete: true }))
      .toEqual({ minor: 100, approximate: false });
  });

  it('draws no line from a total that some months are missing from', () => {
    expect(monthlyLine(budget, { currency: 'GBP', budgetMinor: 255, months: ['a', 'b', 'c'], budgetComplete: false }).minor)
      .toBe(0);
  });

  it('is what the server converted, averaged over the months, in the other one', () => {
    expect(monthlyLine(budget, { currency: 'GBP', budgetMinor: 256, months: ['a', 'b', 'c'], budgetComplete: true }))
      .toEqual({ minor: 85, approximate: true });
    expect(monthlyLine(null, { currency: 'GBP', budgetMinor: 0, months: ['a'], budgetComplete: true })).toEqual({ minor: 0, approximate: true });
  });
});

describe('incomeGap', () => {
  const gap = (incomeMinor: number, spentMinor: number, spendingComplete = true, incomeComplete = true) =>
    incomeGap({ incomeMinor, spentMinor, spendingComplete, incomeComplete });

  it('names the direction of the difference', () => {
    expect(gap(500, 300)).toEqual({ label: 'Income left after spending', minor: 200 });
    expect(gap(300, 500)).toEqual({ label: 'Spending above income', minor: 200 });
  });

  it('is qualified when something of either side was left out', () => {
    for (const [spending, income] of [[false, true], [true, false], [false, false]] as const) {
      expect(gap(500, 300, spending, income).label).toBe('Income left after spending, not counting amounts left out');
    }
  });
});

describe('pendingText', () => {
  const said = (pendingCount: number, pendingLeftOut: number) =>
    pendingText({ currency: 'EUR', pendingMinor: pendingCount * 1000, pendingCount, pendingLeftOut });

  it('says what is pending and what could not be converted', () => {
    expect(said(0, 0)).toBeNull();
    expect(said(2, 0)).toBe('Pending, not counted yet: €20.00 in 2 transactions.');
    expect(said(1, 2)).toBe('Pending, not counted yet: €10.00 in 1 transaction, leaving out 2 transactions that cannot be converted.');
    expect(said(0, 1)).toBe('Pending, not counted yet: 1 transaction that cannot be converted.');
  });
});

describe('attentionParts', () => {
  it('takes missing rates out of the list and names each link', () => {
    const attention: Dashboard['attention'] = [
      { kind: 'to sort', text: 'a', link: '#inbox' },
      { kind: 'no rate', text: 'b', link: '#settings' },
      { kind: 'reversed payment', text: 'c' },
      { kind: 'automatic link', text: 'd', link: '#upload' },
      { kind: 'missing file', text: 'e', link: '#upload' },
    ];
    const { rates, rest } = attentionParts(attention);
    expect(rates).toEqual([{ kind: 'no rate', text: 'b', link: '#settings', linkText: 'Open settings' }]);
    expect(rest.map((item) => item.linkText)).toEqual(['Open inbox', undefined, 'See the list', 'Upload']);
  });
});
