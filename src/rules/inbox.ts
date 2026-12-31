// What still needs a person: payees with unsorted money, and transfers that may
// or may not be ones. Pending rows are replaced by the next export, so they are
// never asked about.
import { transactions } from "../api/transfers";
import { accounts } from "../api/settings";
import { householdCurrencies, pairRate } from "../report/rate";
import type { Tx } from "../types";
import { cleanName } from "./payee";

export type InboxTx = Tx & { accountName: string };
export type Direction = "out" | "in";

export type InboxItem =
  | { id: string; type: "payee"; direction: Direction; payeeKey: string; name: string;
      sample: string; count: number; totalMinor: number; currency: string; txIds: number[];
      /** `totalMinor` is of `currency`, the one with most rows; this has every currency. */
      totals: { currency: string; totalMinor: number }[];
      /** Newest first. */
      transactions: InboxTx[] }
  | { id: string; type: "transfer"; transferId: number; out: InboxTx; in: InboxTx; rate: number | null };

export const directionOf = (amountMinor: number): Direction => amountMinor < 0 ? "out" : "in";

/** Each payee's rows, the payee with the newest row first. */
function payees(rows: InboxTx[]): InboxItem[] {
  const grouped = new Map<string, InboxTx[]>();
  for (const tx of rows) {
    const id = `payee:${directionOf(tx.amountMinor)}:${tx.payeeKey}`;
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id)!.push(tx);
  }
  return [...grouped].map(([id, list]) => {
    const latest = list[0]!;
    const sums = new Map<string, { count: number; totalMinor: number }>();
    for (const { currency, amountMinor } of list) {
      const sum = sums.get(currency) ?? { count: 0, totalMinor: 0 };
      sums.set(currency, { count: sum.count + 1, totalMinor: sum.totalMinor + amountMinor });
    }
    const byUse = [...sums].sort(([, a], [, b]) => b.count - a.count);
    const [currency, { totalMinor }] = byUse[0]!;
    return {
      id, type: "payee", direction: directionOf(latest.amountMinor), payeeKey: latest.payeeKey,
      name: cleanName(latest.payeeKey), sample: latest.description, count: list.length, totalMinor, currency,
      totals: byUse.map(([currency, { totalMinor }]) => ({ currency, totalMinor })),
      txIds: list.map((tx) => tx.id), transactions: list,
    };
  });
}

/** Uncertain transfers, then payees. A row is in one or the other. */
export function inboxItems(sql: SqlStorage): InboxItem[] {
  const names = new Map(accounts(sql).map(({ id, name }) => [id, name]));
  const named = (where: string, ...params: number[]): InboxTx[] =>
    transactions(sql, where, ...params).map((tx) => ({ ...tx, accountName: names.get(tx.accountId)! }));

  const currencies = householdCurrencies(sql);
  const questions = sql.exec<{ id: number; outTx: number; inTx: number }>(
    "SELECT id, out_tx AS outTx, in_tx AS inTx FROM transfers WHERE status = 'uncertain' ORDER BY id",
  ).toArray().map(({ id, outTx, inTx }): InboxItem => {
    const out = named("id = ?", outTx)[0]!, into = named("id = ?", inTx)[0]!;
    return { id: `transfer:${id}`, type: "transfer", transferId: id, out, in: into, rate: pairRate(out, into, currencies) };
  });
  // A row in an open question is asked about there, not under its payee as well.
  const unsorted = named(`kind = 'unsorted' AND pending = 0 AND id NOT IN (
    SELECT out_tx FROM transfers WHERE status = 'uncertain' UNION SELECT in_tx FROM transfers WHERE status = 'uncertain')`)
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  return [...questions, ...payees(unsorted)];
}
