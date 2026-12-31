// Finds money that only moved within the household: transfers between its own
// accounts, and payments that came back. Pure: it reads transactions and says
// what pairs up. Pending rows are a snapshot that the next export replaces, and
// a correction made by hand is final, so neither is ever paired.
import { currencyDecimals } from "../parse/index";
import type { Tx } from "../types";

export type TransferCandidate = { outTx: number; inTx: number; status: "linked" | "uncertain"; rate: number | null };

/** Days apart the two sides of a transfer may be. */
const TRANSFER_DAYS = 3;
/** Days after a payment within which it may come back. */
const REVERSAL_DAYS = 7;
/** How far a rate worked out from two amounts may be from the month's rate. */
const RATE_TOLERANCE = 0.03;
/** Rows a side that a group of pairs may have before it is not worked out. */
const LARGEST_GROUP = 8;

const day = (date: string): number => Date.parse(date) / 86_400_000;
const major = (amountMinor: number, currency: string): number =>
  Math.abs(amountMinor) / 10 ** currencyDecimals(currency);
const free = (tx: Tx): boolean => !tx.pending && tx.source !== "hand" && tx.kind !== "reversed";

type Currencies = { primary: string; secondary: string };
/** `exact`: the amounts themselves say so, with no rate assumed. */
type Pair = { out: Tx; into: Tx; exact: boolean };

/** The pair the two make, or null if their amounts do not fit. */
function pair(out: Tx, into: Tx, rateFor: (month: string) => number | null, { primary, secondary }: Currencies): Pair | null {
  if (out.currency === into.currency) return into.amountMinor === -out.amountMinor ? { out, into, exact: true } : null;
  if (out.otherAmountMinor !== null && out.otherCurrency !== null) {
    const stated = into.currency === out.otherCurrency && into.amountMinor === Math.abs(out.otherAmountMinor);
    return stated ? { out, into, exact: true } : null;
  }
  // A month's rate is in secondary units per primary, so it says nothing of other currencies.
  const forward = out.currency === primary && into.currency === secondary;
  if (!forward && !(out.currency === secondary && into.currency === primary)) return null;
  const rate = rateFor(out.date.slice(0, 7));
  if (rate === null) return null;
  const [first, second] = forward ? [out, into] : [into, out];
  const implied = major(second.amountMinor, secondary) / major(first.amountMinor, primary);
  return Math.abs(implied - rate) <= rate * RATE_TOLERANCE ? { out, into, exact: false } : null;
}

/**
 * The rate a cross-currency pair was made at: secondary per primary for those
 * two currencies, and otherwise what arrived per unit sent. A rate stated on a
 * row is preferred, turned round if it was written the other way.
 */
function rateOf({ out, into }: Pair, { primary, secondary }: Currencies): number | null {
  if (out.currency === into.currency) return null;
  const ratio = major(into.amountMinor, into.currency) / major(out.amountMinor, out.currency);
  const wanted = out.currency === secondary && into.currency === primary ? 1 / ratio : ratio;
  const stated = out.rate ?? into.rate;
  if (stated === null) return wanted;
  const off = (rate: number) => Math.abs(Math.log(rate / wanted));
  return off(stated) <= off(1 / stated) ? stated : 1 / stated;
}

/** The pairs in groups that share no row. */
function groups(pairs: Pair[]): Pair[][] {
  const parent = new Map<number, number>();
  const root = (id: number): number => {
    const up = parent.get(id) ?? id;
    if (up === id) return id;
    const top = root(up);
    parent.set(id, top);
    return top;
  };
  for (const { out, into } of pairs) parent.set(root(out.id), root(into.id));
  const found = new Map<number, Pair[]>();
  for (const each of pairs) {
    const key = root(each.out.id);
    if (!found.has(key)) found.set(key, []);
    found.get(key)!.push(each);
  }
  return [...found.values()];
}

/**
 * The one way to make the most pairs of a group using no row twice, or null if
 * there are several ways or the group is too large to try them all.
 */
function onlyLargestMatching(group: Pair[]): Pair[] | null {
  const byOut = new Map<number, Pair[]>();
  for (const each of group) {
    if (!byOut.has(each.out.id)) byOut.set(each.out.id, []);
    byOut.get(each.out.id)!.push(each);
  }
  if (byOut.size > LARGEST_GROUP || new Set(group.map(({ into }) => into.id)).size > LARGEST_GROUP) return null;

  const outs = [...byOut.values()];
  const used = new Set<number>();
  const chosen: Pair[] = [];
  let best: Pair[] = [], ways = 0;
  const search = (i: number): void => {
    if (chosen.length + outs.length - i < best.length) return;
    if (i === outs.length) {
      if (chosen.length > best.length) [best, ways] = [[...chosen], 1];
      else ways++;
      return;
    }
    for (const each of outs[i]!) {
      if (used.has(each.into.id)) continue;
      used.add(each.into.id);
      chosen.push(each);
      search(i + 1);
      chosen.pop();
      used.delete(each.into.id);
    }
    search(i + 1);
  };
  search(0);
  return ways === 1 ? best : null;
}

/**
 * The transfers among the rows no person has linked. Where the amounts match and
 * there is one way to pair a group of rows off, those pairs are linked; where
 * there are several, each possible pair is a question. A guess by rate is made
 * only between two rows that nothing matches by amount, and is only a question.
 * A pair a person rejected is left out, and a row of it is asked about rather
 * than linked to another by the same amount.
 */
export function matchTransfers(
  txs: Tx[],
  existing: { outTx: number; inTx: number; status: string }[],
  rateFor: (month: string) => number | null,
  currencies: Currencies,
): TransferCandidate[] {
  const linked = new Set(existing.filter(({ status }) => status === "linked").flatMap(({ outTx, inTx }) => [outTx, inTx]));
  const rejected = new Set(existing.filter(({ status }) => status === "rejected").map(({ outTx, inTx }) => `${outTx} ${inTx}`));
  const open = txs.filter((tx) => free(tx) && !linked.has(tx.id));
  const inflows = new Map<number, Tx[]>();
  for (const tx of open) {
    if (tx.amountMinor <= 0) continue;
    const on = day(tx.date);
    if (!inflows.has(on)) inflows.set(on, []);
    inflows.get(on)!.push(tx);
  }

  const exact: Pair[] = [], guessed: Pair[] = [];
  /** Rows of a rejected pair whose amounts matched. */
  const refused = new Set<number>();
  for (const out of open) {
    if (out.amountMinor >= 0) continue;
    for (let on = day(out.date) - TRANSFER_DAYS; on <= day(out.date) + TRANSFER_DAYS; on++) {
      for (const into of inflows.get(on) ?? []) {
        const found = into.accountId === out.accountId ? null : pair(out, into, rateFor, currencies);
        if (!found) continue;
        if (!rejected.has(`${out.id} ${into.id}`)) (found.exact ? exact : guessed).push(found);
        else if (found.exact) refused.add(out.id).add(into.id);
      }
    }
  }

  const candidate = (found: Pair, status: TransferCandidate["status"]): TransferCandidate =>
    ({ outTx: found.out.id, inTx: found.into.id, status, rate: rateOf(found, currencies) });
  const matched = new Set(exact.flatMap(({ out, into }) => [out.id, into.id]));
  return [
    ...groups(exact).flatMap((group) => {
      const only = onlyLargestMatching(group);
      if (!only) return group.map((found) => candidate(found, "uncertain"));
      return only.map((found) =>
        candidate(found, refused.has(found.out.id) || refused.has(found.into.id) ? "uncertain" : "linked"));
    }),
    ...guessed.filter(({ out, into }) => !matched.has(out.id) && !matched.has(into.id))
      .map((found) => candidate(found, "uncertain")),
  ].sort((a, b) => a.outTx - b.outTx || a.inTx - b.inTx);
}

/**
 * Payments that came back: an inflow as large as an earlier outflow to the same
 * payee from the same account. Each takes the nearest such payment not yet taken.
 */
export function findReversals(txs: Tx[]): { outTx: number; inTx: number }[] {
  const open = txs.filter((tx) => free(tx) && tx.kind !== "transfer")
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const key = (tx: Tx) => JSON.stringify([tx.accountId, tx.payeeKey, Math.abs(tx.amountMinor)]);
  const payments = new Map<string, Tx[]>();
  for (const tx of open) {
    if (tx.amountMinor >= 0) continue;
    if (!payments.has(key(tx))) payments.set(key(tx), []);
    payments.get(key(tx))!.push(tx);
  }

  const found: { outTx: number; inTx: number }[] = [];
  for (const into of open) {
    if (into.amountMinor <= 0) continue;
    const earlier = payments.get(key(into)) ?? [];
    const within = (out: Tx) => {
      const days = day(into.date) - day(out.date);
      return days >= 0 && days <= REVERSAL_DAYS;
    };
    // Sorted by date and then id: the latest date that will do, and the first row of it.
    const last = earlier.findLast(within);
    if (!last) continue;
    const at = earlier.findIndex((out) => out.date === last.date);
    found.push({ outTx: earlier[at]!.id, inTx: into.id });
    earlier.splice(at, 1);
  }
  return found;
}
