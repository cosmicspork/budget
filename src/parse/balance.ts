import type { ParsedRow } from "../types";

/**
 * How a file's running balance behaves. "held" rises with money coming in;
 * "owed", as on a card, rises with money going out. Both are declared, never
 * worked out from the file: a wrong sign can look like the opposite order.
 */
export type BalanceCheck = {
  direction: "held" | "owed";
  order: "oldest-first" | "newest-first";
};

/**
 * Whether each balance follows from the next older one and the amounts since,
 * with the rows in file order. A row without a balance is not checked itself;
 * its amount counts towards the next comparison. `index` is the first row, in
 * time, whose balance does not follow.
 */
export function checkRunningBalance(
  rows: ParsedRow[], { direction, order }: BalanceCheck,
): { ok: true } | { ok: false; index: number } {
  const sign = direction === "held" ? 1 : -1;
  let older: number | undefined;
  let moved = 0;
  for (let i = 0; i < rows.length; i++) {
    const index = order === "oldest-first" ? i : rows.length - 1 - i;
    const { amountMinor, balanceMinor } = rows[index]!;
    moved += amountMinor;
    if (balanceMinor === undefined) continue;
    if (older !== undefined && balanceMinor - older !== sign * moved) return { ok: false, index };
    older = balanceMinor;
    moved = 0;
  }
  return { ok: true };
}
