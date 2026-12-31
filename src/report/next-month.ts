// An estimate of the month after a given one, from the three months that end
// with it, which should all be over: the bills that came in each of them at a steady amount, the average
// of the other recurring spending per category, and the one-off allowance.
import { setting } from "../setting";
import type { Category } from "../types";
import { addMonths, budgetMissing, leftOut, payeeNames, rowsBetween, type Dashboard, type Money, type ReportRow } from "./dashboard";
import { convert, householdCurrencies, monthRates, round } from "./rate";

export type NextMonth = {
  month: string; currency: string; budgetMinor: number;
  /** The three months the estimate is from, oldest first. */
  months: string[];
  /** Those of the three with no posted transaction, which make the estimate too low. */
  emptyMonths: string[];
  bills: { payeeKey: string; name: string; category: Category | null; amountMinor: number }[];
  everyday: { category: Category; averageMinor: number }[];
  oneOffAllowanceMinor: number; totalMinor: number;
  /** False when the target month has no rate to show the budget line at. */
  budgetComplete: boolean;
  /** What is left out for want of a rate, of the amounts shown here, as the dashboard words it. */
  attention: Dashboard["attention"];
  /** False when the stored allowance could not be converted, so `oneOffAllowanceMinor` is not it. */
  allowanceComplete: boolean;
  /** False when a row of the three months could not be converted. */
  spendingComplete: boolean;
  budgetMissing: Dashboard["budgetMissing"];
};

/** How far, in percent, each payment of a bill may be from their mean. */
const BILL_TOLERANCE = 15;

export function nextMonth(sql: SqlStorage, afterMonth: string, currency: string): NextMonth {
  const month = addMonths(afterMonth, 1);
  const months = [addMonths(afterMonth, -2), addMonths(afterMonth, -1), afterMonth];
  const rateFor = monthRates(sql);
  const currencies = householdCurrencies(sql);
  const to = (amountMinor: number, from: string, target: string, of: string): number | null =>
    convert(amountMinor, from, target, rateFor(of), currencies);

  const missing = leftOut(currencies);
  let spendingComplete = true;
  /** In the display currency at the month's rate, or null, which is noted. */
  const shown = (amountMinor: number, from: string, of: string): number | null => {
    const value = to(amountMinor, from, currency, of);
    if (value === null && amountMinor !== 0) missing.note(from);
    return value;
  };
  /** The same of a payment made in one of the three months. */
  const spentIn = (row: ReportRow): number | null => {
    const value = shown(-row.amountMinor, row.currency, row.month);
    if (value === null) spendingComplete = false;
    return value;
  };

  /** Asked of every row, as those of an open transfer question are not among the rows read below. */
  const posted = new Set(sql.exec<{ month: string }>(
    "SELECT DISTINCT substr(date, 1, 7) AS month FROM transactions WHERE pending = 0 AND substr(date, 1, 7) BETWEEN ? AND ?",
    months[0]!, afterMonth,
  ).toArray().map((row) => row.month));

  // Recurring spending: posted, filed as spend and not a one-off.
  const payees = new Map<string, ReportRow[]>();
  for (const row of rowsBetween(sql, months[0]!, afterMonth)) {
    // What is still to sort is not estimated, but the screen says how much of it there is.
    if (!row.pending && row.kind === "unsorted" && row.amountMinor < 0) spentIn(row);
    if (row.pending || row.oneOff || row.kind !== "spend" || row.amountMinor >= 0) continue;
    if (!payees.has(row.payeeKey)) payees.set(row.payeeKey, []);
    payees.get(row.payeeKey)!.push(row);
  }

  /**
   * What is expected of the payee, in the display currency, if it was paid in all
   * three months and every payment was about as large: the latest payment, as
   * many times as the middle month of the three had one. Payments are compared in
   * the currency of the latest, so that a moving rate does not unsteady them.
   */
  const bill = (rows: ReportRow[]): number | null => {
    const latest = rows.at(-1)!;
    const counts = months.map((each) => rows.filter((row) => row.month === each).length).sort((a, b) => a - b);
    if (counts[0] === 0) return null;
    const paid: number[] = [];
    for (const row of rows) {
      const value = to(-row.amountMinor, row.currency, latest.currency, row.month);
      if (value === null) return null;
      paid.push(value);
    }
    const all = paid.reduce((a, b) => a + b, 0);
    // In whole numbers: each is within the tolerance of their mean.
    const steady = paid.every((each) => Math.abs(each * paid.length - all) * 100 <= all * BILL_TOLERANCE);
    return steady ? to(paid.at(-1)! * counts[1]!, latest.currency, currency, latest.month) : null;
  };

  const nameOf = payeeNames(sql);
  const bills: NextMonth["bills"] = [];
  const spent = new Map<Category, number>();
  for (const [payeeKey, rows] of payees) {
    const amountMinor = bill(rows);
    if (amountMinor !== null) {
      bills.push({ payeeKey, name: nameOf(payeeKey), category: rows.at(-1)!.category, amountMinor });
      continue;
    }
    for (const row of rows) {
      const value = spentIn(row);
      if (value !== null && row.category !== null) spent.set(row.category, (spent.get(row.category) ?? 0) + value);
    }
  }
  bills.sort((a, b) => b.amountMinor - a.amountMinor || a.payeeKey.localeCompare(b.payeeKey));
  const everyday = [...spent].map(([category, sum]) => ({ category, averageMinor: round(sum / months.length) }))
    .sort((a, b) => Number(a.category === "Other") - Number(b.category === "Other")
      || b.averageMinor - a.averageMinor || a.category.localeCompare(b.category));

  const line = (key: "budget" | "oneOffAllowance"): number => {
    const value = setting<Money>(sql, key);
    return value ? shown(value.amountMinor, value.currency, month) ?? 0 : 0;
  };
  /** Whether there is nothing to show of this setting, or it can be shown in the display currency. */
  const shows = (value: Money | null): boolean =>
    !value || value.amountMinor === 0 || to(value.amountMinor, value.currency, currency, month) !== null;
  const budget = setting<Money>(sql, "budget");
  const budgetMinor = line("budget");
  const oneOffAllowanceMinor = line("oneOffAllowance");
  const budgetComplete = shows(budget);
  return {
    month, months, emptyMonths: months.filter((each) => !posted.has(each)), currency, budgetMinor, bills, everyday, oneOffAllowanceMinor,
    totalMinor: oneOffAllowanceMinor + bills.reduce((sum, each) => sum + each.amountMinor, 0)
      + everyday.reduce((sum, each) => sum + each.averageMinor, 0),
    budgetComplete, attention: missing.attention(),
    allowanceComplete: shows(setting<Money>(sql, "oneOffAllowance")),
    spendingComplete,
    budgetMissing: budgetMissing(budgetComplete, budget, currencies),
  };
}
