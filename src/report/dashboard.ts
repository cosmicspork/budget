// The numbers of a month, quarter or year. Each amount is converted at the rate
// of its own month before it is added, so the parts always add up to the total.
// Pending rows are a snapshot that may repeat posted ones, so they are only
// reported apart. A row of an open transfer question counts nowhere until it is
// answered.
import { missingAccounts } from "../api/uploads";
import { cleanName } from "../rules/payee";
import { setting } from "../setting";
import { CATEGORIES, type Category, type TxKind } from "../types";
import { convert, formatMoney, householdCurrencies, monthRates, type Currencies } from "./rate";

export type Span = "month" | "quarter" | "year";
export type Money = { amountMinor: number; currency: string };
type Parts = { recurringMinor: number; oneOffMinor: number; toSortMinor: number };
export type Dashboard = {
  span: Span; months: string[]; currency: string; rate: number | null;
  budgetMinor: number; spentMinor: number; recurringMinor: number; oneOffMinor: number; toSortMinor: number;
  incomeMinor: number; pendingMinor: number; pendingCount: number;
  /** Pending payments that no rate could convert, which are in neither of the two before. */
  pendingLeftOut: number;
  categories: { category: Category; recurringMinor: number; oneOffMinor: number }[];
  oneOffs: { txId: number; name: string; category: Category; date: string; amountMinor: number }[];
  trend: ({ month: string } & Parts)[];
  attention: {
    kind: "to sort" | "uncertain transfer" | "automatic link" | "missing file" | "reversed payment" | "no rate";
    text: string; link?: string;
  }[];
  /** False when a month of the span has no rate to show the budget line at, so `budgetMinor` is short. */
  budgetComplete: boolean;
  /** False when spending in the span was left out for want of a rate, so a claim resting on it is qualified. */
  spendingComplete: boolean;
  /** The same of income in the span. */
  incomeComplete: boolean;
  /** Why the budget line cannot be shown, when it cannot. */
  budgetMissing: BudgetMissing;
};
export type BudgetMissing = "no rate" | "other currency" | null;

export type ReportRow = {
  id: number; date: string; month: string; amountMinor: number; currency: string; kind: TxKind;
  category: Category | null; oneOff: number; payeeKey: string; pending: number;
};

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December"];

export function addMonths(month: string, count: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 + count;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String(index % 12 + 1).padStart(2, "0")}`;
}

const monthsFrom = (first: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => addMonths(first, i));

function monthsOf(span: Span, anchor: string): string[] {
  if (span === "month") return [anchor];
  const size = span === "quarter" ? 3 : 12;
  const month = Number(anchor.slice(5)) - 1;
  return monthsFrom(addMonths(anchor, -(month % size)), size);
}

/** The latest month with a posted transaction, or null if there is none. */
export function latestMonth(sql: SqlStorage): string | null {
  return sql.exec<{ month: string | null }>(
    "SELECT MAX(substr(date, 1, 7)) AS month FROM transactions WHERE pending = 0",
  ).one().month;
}

/** The rows dated in these months, without those of an open transfer question. */
export function rowsBetween(sql: SqlStorage, first: string, last: string): ReportRow[] {
  return sql.exec<ReportRow>(
    `SELECT id, date, substr(date, 1, 7) AS month, amount_minor AS amountMinor, currency, kind, category,
       one_off AS oneOff, payee_key AS payeeKey, pending
     FROM transactions WHERE substr(date, 1, 7) BETWEEN ? AND ? AND id NOT IN (
       SELECT out_tx FROM transfers WHERE status = 'uncertain' UNION SELECT in_tx FROM transfers WHERE status = 'uncertain')
     ORDER BY date, id`, first, last,
  ).toArray();
}

/** The name a payee was given when a rule was made for it, or else its key in title case. */
export function payeeNames(sql: SqlStorage): (payeeKey: string) => string {
  const names = new Map(sql.exec<{ payeeKey: string; name: string }>(
    "SELECT payee_key AS payeeKey, name FROM rules WHERE direction = 'out'",
  ).toArray().map(({ payeeKey, name }) => [payeeKey, name]));
  return (payeeKey) => names.get(payeeKey) ?? cleanName(payeeKey);
}

/** Gathers the currencies that could not be converted, and words what is missing because of them. */
export function leftOut({ primary, secondary }: Currencies) {
  let noRate = false;
  /** Currencies met that are neither of the household's two, so no rate would help. */
  const foreign = new Set<string>();
  return {
    note(from: string): void {
      if (primary === "" || from === primary || from === secondary) noRate = true;
      else foreign.add(from);
    },
    attention(): Dashboard["attention"] {
      const items: Dashboard["attention"] = [];
      if (noRate) {
        items.push({
          kind: "no rate", text: "No exchange rate is set, so some amounts are left out of the totals.", link: "#settings",
        });
      }
      for (const other of [...foreign].sort()) {
        items.push({
          kind: "no rate",
          text: `Amounts in ${other} are left out of the totals, because it is not one of the two household currencies.`,
        });
      }
      return items;
    },
  };
}

/** A budget in neither of the household's two currencies is one that no rate would bring. */
export function budgetMissing(complete: boolean, budget: Money | null, { primary, secondary }: Currencies): BudgetMissing {
  if (complete || !budget) return null;
  return primary !== "" && budget.currency !== primary && budget.currency !== secondary ? "other currency" : "no rate";
}

/** What a row adds to spending, as a signed part, or null if it is not spending. */
function spending({ kind, amountMinor, oneOff }: ReportRow): [keyof Parts, number] | null {
  if (kind === "unsorted") return amountMinor < 0 ? ["toSortMinor", -amountMinor] : null;
  // A refund is money coming in, so this makes it negative.
  if (kind !== "spend" && kind !== "refund") return null;
  return [oneOff ? "oneOffMinor" : "recurringMinor", -amountMinor];
}

export function dashboard(sql: SqlStorage, span: Span, anchorMonth: string, currency: string): Dashboard {
  const months = monthsOf(span, anchorMonth);
  const trendMonths = monthsFrom(addMonths(anchorMonth, -5), 6);
  const rateFor = monthRates(sql);
  const currencies = householdCurrencies(sql);
  const missing = leftOut(currencies);
  const converted = (amountMinor: number, from: string, month: string): number | null =>
    convert(amountMinor, from, currency, rateFor(month), currencies);
  /** In the display currency at the month's rate, or null, which is noted. */
  const shown = (amountMinor: number, from: string, month: string): number | null => {
    const value = converted(amountMinor, from, month);
    if (value === null) missing.note(from);
    return value;
  };

  const nothing = (): Parts => ({ recurringMinor: 0, oneOffMinor: 0, toSortMinor: 0 });
  const total = nothing();
  const trend = new Map(trendMonths.map((month) => [month, nothing()]));
  const categories = new Map<Category, { recurringMinor: number; oneOffMinor: number }>();
  const oneOffs: Dashboard["oneOffs"] = [];
  const nameOf = payeeNames(sql);
  let incomeMinor = 0, pendingMinor = 0, pendingCount = 0, pendingLeftOut = 0, unsorted = 0;
  let spendingComplete = true, incomeComplete = true;

  const first = [months[0]!, trendMonths[0]!].sort()[0]!;
  const last = [months.at(-1)!, anchorMonth].sort().at(-1)!;
  for (const row of rowsBetween(sql, first, last)) {
    const inSpan = months.includes(row.month);
    const trended = trend.get(row.month);
    if (!inSpan && !trended) continue;
    if (row.pending) {
      // Money going out, other than to ourselves.
      if (!inSpan || row.amountMinor >= 0 || row.kind === "transfer") continue;
      const value = converted(-row.amountMinor, row.currency, row.month);
      if (value === null) {
        pendingLeftOut++;
        continue;
      }
      pendingCount++;
      pendingMinor += value;
      continue;
    }
    if (inSpan && row.kind === "unsorted") unsorted++;
    if (row.kind === "income") {
      if (!inSpan) continue;
      const value = shown(row.amountMinor, row.currency, row.month);
      if (value === null) incomeComplete = false;
      else incomeMinor += value;
      continue;
    }
    const part = spending(row);
    if (!part) continue;
    const [name, amount] = part;
    const value = shown(amount, row.currency, row.month);
    if (value === null) {
      if (inSpan) spendingComplete = false;
      continue;
    }
    if (trended) trended[name] += value;
    if (!inSpan) continue;
    total[name] += value;
    if (name === "toSortMinor" || row.category === null) continue;
    const category = categories.get(row.category) ?? { recurringMinor: 0, oneOffMinor: 0 };
    category[name] += value;
    categories.set(row.category, category);
    if (row.kind === "spend" && row.oneOff) {
      oneOffs.push({ txId: row.id, name: nameOf(row.payeeKey), category: row.category, date: row.date, amountMinor: value });
    }
  }

  const budget = setting<Money>(sql, "budget");
  // Each month of the line at that month's rate, as its spending is.
  const budgetMinor = budget && budget.amountMinor !== 0
    ? months.reduce((sum, month) => sum + (shown(budget.amountMinor, budget.currency, month) ?? 0), 0) : 0;
  const budgetComplete = !budget || budget.amountMinor === 0
    || months.every((month) => converted(budget.amountMinor, budget.currency, month) !== null);
  const attention = [...attentionFor(sql, months, anchorMonth, unsorted), ...missing.attention()];

  const sum = ({ recurringMinor, oneOffMinor }: { recurringMinor: number; oneOffMinor: number }) => recurringMinor + oneOffMinor;
  return {
    span, months, currency, rate: rateFor(anchorMonth),
    budgetMinor,
    spentMinor: total.recurringMinor + total.oneOffMinor + total.toSortMinor,
    ...total, incomeMinor, pendingMinor, pendingCount, pendingLeftOut,
    // Largest first, with Other at the end.
    categories: [...categories].map(([category, parts]) => ({ category, ...parts })).sort((a, b) =>
      Number(a.category === "Other") - Number(b.category === "Other") || sum(b) - sum(a)
      || CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)),
    oneOffs: oneOffs.sort((a, b) => b.amountMinor - a.amountMinor || a.txId - b.txId),
    trend: [...trend].map(([month, parts]) => ({ month, ...parts })),
    attention,
    budgetComplete,
    spendingComplete,
    incomeComplete,
    budgetMissing: budgetMissing(budgetComplete, budget, currencies),
  };
}

/** What a person might act on: money to sort, open questions, links to look over, missing files and payments that came back. */
function attentionFor(sql: SqlStorage, months: string[], anchor: string, unsorted: number): Dashboard["attention"] {
  const attention: Dashboard["attention"] = [];
  const [first, last] = [months[0]!, months.at(-1)!];
  if (unsorted > 0) {
    attention.push({
      kind: "to sort", text: `${unsorted} ${unsorted === 1 ? "transaction" : "transactions"} still to sort.`, link: "#inbox",
    });
  }

  const questions = sql.exec<{ date: string; amountMinor: number; currency: string }>(
    `SELECT o.date, o.amount_minor AS amountMinor, o.currency FROM transfers t
     JOIN transactions o ON o.id = t.out_tx JOIN transactions i ON i.id = t.in_tx
     WHERE t.status = 'uncertain' AND (substr(o.date, 1, 7) BETWEEN ?1 AND ?2 OR substr(i.date, 1, 7) BETWEEN ?1 AND ?2)
     ORDER BY o.date, t.id`, first, last,
  ).toArray();
  for (const { date, amountMinor, currency } of questions) {
    attention.push({
      kind: "uncertain transfer",
      text: `${formatMoney(amountMinor, currency)} on ${date} may be a transfer. It is not counted until you answer.`,
      link: "#inbox",
    });
  }

  // A purchase and an unrelated deposit of the same size are linked too, and then count as neither.
  const { links } = sql.exec<{ links: number }>(
    `SELECT COUNT(*) AS links FROM transfers t
     JOIN transactions o ON o.id = t.out_tx JOIN transactions i ON i.id = t.in_tx
     WHERE t.status = 'linked' AND o.source = 'auto' AND i.source = 'auto' AND t.decided_by IS NULL
       AND (substr(o.date, 1, 7) BETWEEN ?1 AND ?2 OR substr(i.date, 1, 7) BETWEEN ?1 AND ?2)`, first, last,
  ).one();
  if (links > 0) {
    attention.push({
      kind: "automatic link", text: `${links} ${links === 1 ? "transfer was" : "transfers were"} linked without asking.`, link: "#upload",
    });
  }

  // Of the anchor month only: the later months of a quarter or year have no files yet.
  const of = `${MONTH_NAMES[Number(anchor.slice(5)) - 1]} ${anchor.slice(0, 4)}`;
  for (const { name } of missingAccounts(sql, anchor)) {
    attention.push({ kind: "missing file", text: `No file from ${name} for ${of}.`, link: "#upload" });
  }

  const nameOf = payeeNames(sql);
  const reversed = sql.exec<{ date: string; amountMinor: number; currency: string; payeeKey: string }>(
    `SELECT o.date, o.amount_minor AS amountMinor, o.currency, o.payee_key AS payeeKey
     FROM transactions i JOIN transactions o ON o.id = i.reversal_of
     WHERE i.kind = 'reversed' AND (substr(i.date, 1, 7) BETWEEN ?1 AND ?2 OR substr(o.date, 1, 7) BETWEEN ?1 AND ?2)
     ORDER BY o.date, o.id`, first, last,
  ).toArray();
  for (const { date, amountMinor, currency, payeeKey } of reversed) {
    attention.push({
      kind: "reversed payment",
      text: `The payment of ${formatMoney(amountMinor, currency)} to ${nameOf(payeeKey)} on ${date} was reversed.`,
    });
  }
  return attention;
}
