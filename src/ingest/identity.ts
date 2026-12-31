// What tells two transactions of one account apart, as the format declares it.
import type { Definition } from "../parse/definition";
import type { ParsedRow } from "../types";

const FIELDS = { id: "transaction ID", reference: "reference", balance: "balance" };

function key(row: ParsedRow, kind: Definition["identity"]): string {
  // A pending row is only held until the next export, so needs no identity of
  // its own. The prefix keeps it apart from every posted row.
  if (row.pending) return `pending:${row.date}|${row.amountMinor}|${row.description}`;
  if (kind === "count") return `cnt:${row.date}|${row.amountMinor}|${row.description}`;
  const value = { id: row.id, reference: row.reference, balance: row.balanceMinor }[kind];
  // Falling back to something weaker could count a transaction twice, or drop one.
  if (value === undefined) {
    throw new Error(`A row dated ${row.date} has no ${FIELDS[kind]}, which this format uses to tell transactions apart. `
      + "Nothing was imported.");
  }
  // A fee may be listed under the ID of the payment it belongs to.
  if (kind === "id") return `id:${value}|${row.amountMinor}`;
  if (kind === "reference") return `ref:${value}|${row.date}|${row.amountMinor}`;
  return `bal:${row.date}|${row.amountMinor}|${value}`;
}

/**
 * One key per row, in order. `occurrence` counts the repeats of a key within
 * this file, from 0. Throws if a posted row lacks what its format identifies it by.
 */
export function identityKeys(rows: ParsedRow[], kind: Definition["identity"]): { key: string; occurrence: number }[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const of = key(row, kind);
    const occurrence = seen.get(of) ?? 0;
    seen.set(of, occurrence + 1);
    return { key: of, occurrence };
  });
}
