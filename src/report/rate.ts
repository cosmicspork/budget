// Exchange rates and conversion. A rate is second-currency major units per one
// first-currency major unit. A month's rate is what the household actually got
// on its transfers between the two currencies.
import { currencyDecimals } from "../parse/index";
import { setting } from "../setting";

export type Currencies = { primary: string; secondary: string };
/** What moved between the two currencies on one transfer, in major units of each. */
export type RateLink = { month: string; primary: number; secondary: number };
export type RateFor = (month: string) => number | null;

export const householdCurrencies = (sql: SqlStorage): Currencies =>
  setting<Currencies>(sql, "currencies") ?? { primary: "", secondary: "" };

/** Whether money going from one to the other is between the two household currencies. */
export const crosses = (from: string, to: string, { primary, secondary }: Currencies): boolean =>
  (from === primary && to === secondary) || (from === secondary && to === primary);

type Leg = { amountMinor: number; currency: string };
const major = ({ amountMinor, currency }: Leg): number => Math.abs(amountMinor) / 10 ** currencyDecimals(currency);

/** What a transfer that crosses the two currencies says of the rate, in the month its money left. */
export function rateLink(month: string, out: Leg, into: Leg, { primary }: Currencies): RateLink {
  const [first, second] = out.currency === primary ? [out, into] : [into, out];
  return { month, primary: major(first), secondary: major(second) };
}

/**
 * The rate money moved at, from what left and what arrived: secondary per primary
 * between the two household currencies, and otherwise what arrived per unit sent.
 * Null within one currency. It is worked out whenever it is read, because the
 * stored column keeps the direction of the currencies set when it was written.
 */
export function pairRate(out: Leg, into: Leg, { primary, secondary }: Currencies): number | null {
  if (out.currency === into.currency) return null;
  return out.currency === secondary && into.currency === primary ? major(out) / major(into) : major(into) / major(out);
}

/** The links between the two currencies, by the month the money left. */
export function storedLinks(sql: SqlStorage, currencies: Currencies, only: "all" | "decided" = "all"): RateLink[] {
  return sql.exec<{ month: string; sent: number; from: string; got: number; to: string }>(
    `SELECT substr(o.date, 1, 7) AS month, o.amount_minor AS sent, o.currency AS "from",
       i.amount_minor AS got, i.currency AS "to" FROM transfers t
     JOIN transactions o ON o.id = t.out_tx JOIN transactions i ON i.id = t.in_tx
     WHERE t.status = 'linked' ${only === "decided" ? "AND t.decided_by IS NOT NULL" : ""}`,
  ).toArray().filter(({ from, to }) => crosses(from, to, currencies)).map(({ month, sent, from, got, to }) =>
    rateLink(month, { amountMinor: sent, currency: from }, { amountMinor: got, currency: to }, currencies));
}

/**
 * The rate of any month: all that moved on its links in one currency over all
 * that moved in the other, so that each counts by its size, else the rate of the
 * latest earlier month with a link, else the fallback, else null.
 */
export function rateFinder(links: RateLink[], fallback: number | null): RateFor {
  const sums = new Map<string, { primary: number; secondary: number }>();
  for (const { month, primary, secondary } of links) {
    const sum = sums.get(month) ?? { primary: 0, secondary: 0 };
    sums.set(month, { primary: sum.primary + primary, secondary: sum.secondary + secondary });
  }
  const months = [...sums.keys()].sort();
  return (month) => {
    const found = months.findLast((each) => each <= month);
    if (found === undefined) return fallback;
    const { primary, secondary } = sums.get(found)!;
    return secondary / primary;
  };
}

/** `monthRate` for every month, reading the database once. */
export const monthRates = (sql: SqlStorage): RateFor =>
  rateFinder(storedLinks(sql, householdCurrencies(sql)), setting<number>(sql, "fallbackRate"));

export const monthRate = (sql: SqlStorage, month: string): number | null => monthRates(sql)(month);

/** Half away from zero, and never -0. */
export const round = (value: number): number => Math.sign(value) * Math.round(Math.abs(value)) + 0;

/**
 * An amount in minor units of `from` as minor units of `to`, through major
 * units. Null if it cannot be told: no rate, or a currency that is not one of
 * the two.
 */
export function convert(
  amountMinor: number, from: string, to: string, rate: number | null, currencies: Currencies,
): number | null {
  if (from === to) return amountMinor;
  if (rate === null || !crosses(from, to, currencies)) return null;
  const converted = from === currencies.primary ? amountMinor * rate : amountMinor / rate;
  // In floating point, so what is exactly a half in decimals may round either way, by one minor unit.
  const places = currencyDecimals(to) - currencyDecimals(from);
  return round(places >= 0 ? converted * 10 ** places : converted / 10 ** -places);
}

/** As text for a person: the currency code and the amount without its sign. */
export function formatMoney(amountMinor: number, currency: string): string {
  const places = currencyDecimals(currency);
  return `${currency} ${(Math.abs(amountMinor) / 10 ** places).toFixed(places)}`;
}
