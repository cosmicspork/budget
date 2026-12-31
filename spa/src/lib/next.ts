// What the next month screen works out again in the browser, from the response it
// already has: which bills are ticked and how large the one-off allowance is.
// Nothing of this is sent to the server.
import { budgetLimit, qualified } from './dashboard';
import { list, money, MONTHS, scale } from './format';
import type { NextMonth } from './types';
import { monthName } from './upload';

/** Months in a sentence, with the year once unless they span two. */
function named(months: string[], word: 'and' | 'or'): string {
  const last = months.at(-1)!;
  const oneYear = months.every((month) => month.slice(0, 4) === last.slice(0, 4));
  return list(months.map((month) =>
    month === last || !oneYear ? monthName(month) : MONTHS[Number(month.slice(5)) - 1]!), word);
}

/** The months the estimate rests on, in one line. */
export const monthsRead = (months: string[]): string => `Estimated from ${named(months, 'and')}.`;

/** Whether none of the three months has a transaction, so that there is no estimate to show. */
export const nothingRead = ({ months, emptyMonths }: NextMonth): boolean => emptyMonths.length === months.length;

/** Which of the months read have nothing in them and what that means, or null when all have something. */
export function emptyText(data: NextMonth): string | null {
  if (data.emptyMonths.length === 0) return null;
  const months = named(data.emptyMonths, 'or');
  return nothingRead(data)
    ? `There is nothing to estimate from yet: no transactions from ${months}.`
    : `No transactions from ${months}, so this estimate is low.`;
}

/** The budget to hold the estimate against, or 0 for none: one that is known to be low says nothing about it. */
export const limitOf = (data: NextMonth): number => (data.emptyMonths.length > 0 ? 0 : budgetLimit(data));

/**
 * The one-off allowance to reckon with: the one moved to on the slider, else the
 * saved one, or null when that cannot be shown in this currency.
 */
export const allowanceOf = ({ allowanceComplete, oneOffAllowanceMinor }: NextMonth, moved: number | null): number | null =>
  moved ?? (allowanceComplete ? oneOffAllowanceMinor : null);

/** Without an allowance there is no telling what is left. */
export function estimate(data: NextMonth, unticked: string[], allowanceMinor: number | null) {
  const billsMinor = data.bills.filter((bill) => !unticked.includes(bill.payeeKey))
    .reduce((sum, bill) => sum + bill.amountMinor, 0);
  const everydayMinor = data.everyday.reduce((sum, each) => sum + each.averageMinor, 0);
  const recurringMinor = billsMinor + everydayMinor;
  const leftMinor = allowanceMinor === null ? null : data.budgetMinor - recurringMinor - allowanceMinor;
  return { billsMinor, everydayMinor, recurringMinor, leftMinor };
}

/** What is left of the budget or gone over it, or null without the two to compare. */
export function leftText(
  data: NextMonth, leftMinor: number | null,
): { label: string; amount: string } | null {
  if (leftMinor === null || limitOf(data) <= 0) return null;
  const label = qualified(leftMinor < 0 ? 'Over budget' : 'Left over', data.spendingComplete);
  return { label, amount: money(Math.abs(leftMinor), data.currency) };
}

/** The range of the allowance control: up to the budget or twice the allowance, in round steps. */
export function slider(allowanceMinor: number, budgetMinor: number, currency: string): { max: number; step: number } {
  const reach = Math.max(allowanceMinor * 2, budgetMinor) || 1000 * scale(currency);
  const step = Math.max(1, 10 ** Math.floor(Math.log10(reach / 100)));
  return { max: Math.ceil(reach / step) * step, step };
}
