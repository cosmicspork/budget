// What the dashboard works out from the server's numbers, apart from how it looks.
// The numbers are the server's: nothing here converts or totals money anew.
import { count, MONTHS, money } from './format';
import type { Attention, BudgetMissing, Dashboard, Money, Span } from './types';
import { monthName, shiftMonth } from './upload';

/** A claim from figures that leave something out says so in the same sentence. */
export const qualified = (claim: string, spendingComplete: boolean): string =>
  spendingComplete ? claim : `${claim}, not counting amounts left out`;

/** Over or under, in words, or null without a budget to compare with. */
export function verdict(spentMinor: number, budgetMinor: number, currency: string, spendingComplete: boolean): string | null {
  if (budgetMinor <= 0) return null;
  const gap = budgetMinor - spentMinor;
  const claim = gap === 0 ? 'exactly on budget' : `${money(Math.abs(gap), currency)} ${gap < 0 ? 'over' : 'under'} budget`;
  return qualified(claim, spendingComplete);
}

export function headline(
  title: string, spentMinor: number, budgetMinor: number, currency: string, spendingComplete: boolean,
): string {
  const against = verdict(spentMinor, budgetMinor, currency, spendingComplete);
  const spent = `${money(spentMinor, currency)} spent${spentMinor < 0 ? ' after refunds' : ''}`;
  return `${title}: ${spent}${against ? `, ${against}` : ''}`;
}

/** A month, or the first and last of the months of a quarter or year. */
export function periodTitle(months: string[]): string {
  if (months.length === 1) return monthName(months[0]!);
  return `${MONTHS[Number(months[0]!.slice(5)) - 1]} to ${monthName(months.at(-1)!)}`;
}

const SPAN_MONTHS: Record<Span, number> = { month: 1, quarter: 3, year: 12 };

/** The month to ask for one span earlier or later, never past the current one. */
export function shiftPeriod(anchor: string, span: Span, by: 1 | -1, current: string): string {
  const month = shiftMonth(anchor, by * SPAN_MONTHS[span]);
  return month > current ? current : month;
}

export type PartKey = 'rec' | 'one' | 'uns';
export type Fill = { key: PartKey; label: string; minor: number; width: number };

/**
 * The budget to compare with, or 0, which draws no mark and claims nothing: the
 * server's total is short when a month of the span has no rate.
 */
export const budgetLimit = ({ budgetMinor, budgetComplete }: Pick<Dashboard, 'budgetMinor' | 'budgetComplete'>): number =>
  budgetComplete ? budgetMinor : 0;

/**
 * How much to shrink the bars of parts above zero so that together they are as
 * long as the net of all the parts, which is what is set against the budget.
 */
function toNet(minors: number[]): number {
  const positive = minors.reduce((sum, minor) => sum + Math.max(0, minor), 0);
  const net = Math.max(0, minors.reduce((sum, minor) => sum + minor, 0));
  return positive > 0 ? net / positive : 0;
}

/** One bar against a limit. A part below zero has no bar; its number says so. */
export function rail(
  parts: { key: PartKey; label: string; minor: number }[], limitMinor: number,
): { fills: Fill[]; mark: number | null } {
  const scale = toNet(parts.map((part) => part.minor));
  const drawn = scale > 0 ? parts.filter((part) => part.minor > 0) : [];
  const max = Math.max(drawn.reduce((sum, part) => sum + part.minor * scale, 0), limitMinor) * 1.08;
  return {
    fills: drawn.map((part) => ({ ...part, width: part.minor * scale / max * 100 })),
    mark: limitMinor > 0 ? limitMinor / max * 100 : null,
  };
}

export type CategoryRow = {
  name: string; recurringMinor: number; oneOffMinor: number; toSortMinor: number; totalMinor: number;
  fills: { key: PartKey; width: number }[];
};

/** The categories as the server ordered them, then what is still to sort, on one scale. */
export function categoryRows(categories: Dashboard['categories'], toSortMinor: number): CategoryRow[] {
  const rows = categories.map(({ category, recurringMinor, oneOffMinor }) =>
    ({ name: category as string, recurringMinor, oneOffMinor, toSortMinor: 0 }));
  if (toSortMinor > 0) rows.push({ name: 'To sort', recurringMinor: 0, oneOffMinor: 0, toSortMinor });
  const parts = (row: (typeof rows)[number]) => ([
    ['rec', row.recurringMinor], ['one', row.oneOffMinor], ['uns', row.toSortMinor],
  ] as const).filter(([, minor]) => minor > 0);
  const top = Math.max(0, ...rows.map((row) => parts(row).reduce((sum, [, minor]) => sum + minor, 0)));
  return rows.map((row) => ({
    ...row,
    totalMinor: row.recurringMinor + row.oneOffMinor + row.toSortMinor,
    fills: parts(row).map(([key, minor]) => ({ key, width: minor / top * 100 })),
  }));
}

export type TrendColumn = Dashboard['trend'][number] & { totalMinor: number; fills: { key: PartKey; height: number }[] };

/** The six months on one scale, and where the line of one month's budget falls. */
export function trendColumns(trend: Dashboard['trend'], lineMinor: number): { columns: TrendColumn[]; line: number | null } {
  const stacks = trend.map((month) => {
    const parts = [['uns', month.toSortMinor], ['one', month.oneOffMinor], ['rec', month.recurringMinor]] as const;
    const scale = toNet(parts.map(([, minor]) => minor));
    return scale > 0 ? parts.filter(([, minor]) => minor > 0).map(([key, minor]) => [key, minor * scale] as const) : [];
  });
  const max = Math.max(lineMinor, ...stacks.map((stack) => stack.reduce((sum, [, minor]) => sum + minor, 0))) * 1.06;
  return {
    columns: trend.map((month, i) => ({
      ...month,
      totalMinor: month.recurringMinor + month.oneOffMinor + month.toSortMinor,
      fills: stacks[i]!.map(([key, minor]) => ({ key, height: minor / max * 100 })),
    })),
    line: lineMinor > 0 ? lineMinor / max * 100 : null,
  };
}

/**
 * The budget of one month in the currency shown. In the budget's own currency it
 * is the line itself; in the other, only the server's converted total is known,
 * so it is that total spread over its months.
 */
export function monthlyLine(
  budget: Money | null | undefined,
  { currency, budgetMinor, months, budgetComplete }: Pick<Dashboard, 'currency' | 'budgetMinor' | 'months' | 'budgetComplete'>,
): { minor: number; approximate: boolean } {
  if (!budgetComplete) return { minor: 0, approximate: true };
  return budget?.currency === currency
    ? { minor: budget.amountMinor, approximate: false }
    : { minor: Math.round(budgetMinor / months.length), approximate: true };
}

export function incomeGap(
  { incomeMinor, spentMinor, incomeComplete, spendingComplete }:
    Pick<Dashboard, 'incomeMinor' | 'spentMinor' | 'incomeComplete' | 'spendingComplete'>,
): { label: string; minor: number } {
  const claim = incomeMinor >= spentMinor ? 'Income left after spending' : 'Spending above income';
  return {
    label: qualified(claim, incomeComplete && spendingComplete),
    minor: Math.abs(incomeMinor - spentMinor),
  };
}

/** What is pending, with what could not be converted said apart, or null when nothing is. */
export function pendingText(
  { currency, pendingMinor, pendingCount, pendingLeftOut }:
    Pick<Dashboard, 'currency' | 'pendingMinor' | 'pendingCount' | 'pendingLeftOut'>,
): string | null {
  if (!pendingCount && !pendingLeftOut) return null;
  const known = pendingCount ? `${money(pendingMinor, currency)} in ${count(pendingCount, 'transaction')}` : '';
  const left = pendingLeftOut ? `${count(pendingLeftOut, 'transaction')} that cannot be converted` : '';
  return `Pending, not counted yet: ${[known, left].filter(Boolean).join(', leaving out ')}.`;
}

export function budgetNotice(missing: BudgetMissing): string | null {
  if (missing === null) return null;
  return missing === 'no rate' ? 'The budget cannot be shown in this currency because a rate is missing.'
    : 'The budget is in a currency that is not one of the two household currencies, so it cannot be shown.';
}

const LINKS: Record<string, string> = { '#inbox': 'Open inbox', '#upload': 'Upload', '#settings': 'Open settings' };

export type AttentionItem = Attention & { linkText: string | undefined };

/** Missing rates go above everything, because they mean the totals are short. */
export function attentionParts(attention: Attention[]): { rates: AttentionItem[]; rest: AttentionItem[] } {
  const items = attention.map((item) => ({
    ...item, linkText: item.kind === 'automatic link' ? 'See the list' : item.link && LINKS[item.link],
  }));
  return { rates: items.filter((i) => i.kind === 'no rate'), rest: items.filter((i) => i.kind !== 'no rate') };
}
