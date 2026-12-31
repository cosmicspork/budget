// Adds one file's rows to an account. Runs inside the caller's transaction,
// after the file's uploads row has been made and before it is marked imported.
//
// Posted rows are kept for good: the account holds as many of one identity as
// the most seen in any one file. Pending rows are a snapshot, taken from the
// newest export of the account. The two are never matched with each other.
import type { Definition } from "../parse/definition";
import { payeeKey } from "../rules/payee";
import type { ParsedRow } from "../types";
import { identityKeys } from "./identity";

export type Ingested = {
  /** Posted rows newly stored, and posted rows that were already here. */
  added: number; existing: number;
  /** Pending rows stored from this file, and those ignored because it reaches no later date than an earlier export. */
  pending: number; pendingSkipped: number;
  /** Stored pending rows from before the newest export begins, which only a wider export can settle. */
  pendingBefore?: { count: number; earliest: string };
};

export function ingestRows(
  sql: SqlStorage, accountId: number, uploadId: number, def: Definition, currency: string, rows: ParsedRow[],
): Ingested {
  const keys = identityKeys(rows, def.identity);
  /** Stores the row unless its identity and occurrence are taken. Returns whether it did. */
  const insert = (row: ParsedRow, i: number): boolean => sql.exec(
    `INSERT OR IGNORE INTO transactions (account_id, date, amount_minor, currency, description, pending, payee_key,
       upload_id, other_amount_minor, other_currency, rate, identity_key, occurrence)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    accountId, row.date, row.amountMinor, currency, row.description, row.pending ? 1 : 0, payeeKey(row.description, def.payeePattern),
    uploadId, row.otherAmountMinor ?? null, row.otherCurrency ?? null, row.rate ?? null,
    keys[i]!.key, keys[i]!.occurrence,
  ).toArray().length > 0;

  const dates = rows.map((row) => row.date).sort();
  const [from, to] = [dates[0], dates.at(-1)];
  const { last } = sql.exec<{ last: string | null }>(
    "SELECT MAX(to_date) AS last FROM uploads WHERE account_id = ? AND imported = 1 AND id <> ?", accountId, uploadId,
  ).one();
  // A file is newer only if it reaches a later date than any before. On a tie there
  // is no telling which is newer, and sending a file again must change nothing.
  const newest = to !== undefined && (last === null || to > last);
  if (newest) sql.exec("DELETE FROM transactions WHERE account_id = ? AND pending = 1 AND date >= ?", accountId, from!);

  let added = 0, existing = 0, pending = 0, pendingSkipped = 0;
  rows.forEach((row, i) => {
    if (row.pending && !newest) pendingSkipped++;
    else if (insert(row, i)) row.pending ? pending++ : added++;
    else if (!row.pending) existing++;
  });
  const result: Ingested = { added, existing, pending, pendingSkipped };
  if (!newest) return result;

  const before = sql.exec<{ count: number; earliest: string | null }>(
    "SELECT COUNT(*) AS count, MIN(date) AS earliest FROM transactions WHERE account_id = ? AND pending = 1 AND date < ?",
    accountId, from!,
  ).one();
  if (before.earliest !== null) result.pendingBefore = { count: before.count, earliest: before.earliest };
  return result;
}
