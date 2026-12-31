// The stored side of transfers and reversals: running the matching over every
// transaction, and listing what it linked. Runs inside the Household object.
import { crosses, householdCurrencies, pairRate, rateFinder, rateLink, storedLinks, type Currencies, type RateFor } from "../report/rate";
import { setting } from "../setting";
import { findReversals, matchTransfers, type TransferCandidate } from "../transfers/match";
import type { Tx } from "../types";
import { check, Refused } from "./refused";
import { accounts } from "./settings";

const TX_COLUMNS = `id, account_id AS accountId, date, amount_minor AS amountMinor, currency, description, pending,
  payee_key AS payeeKey, upload_id AS uploadId, kind, category, one_off AS oneOff, source, rule_id AS ruleId,
  transfer_id AS transferId, reversal_of AS reversalOf, other_amount_minor AS otherAmountMinor,
  other_currency AS otherCurrency, rate`;

/** The transactions the condition holds for, or all of them. */
export function transactions(sql: SqlStorage, where = "1", ...params: SqlStorageValue[]): Tx[] {
  return sql.exec<Record<string, SqlStorageValue>>(`SELECT ${TX_COLUMNS} FROM transactions WHERE ${where} ORDER BY id`, ...params)
    .toArray()
    .map((row) => ({ ...row, pending: row.pending === 1, oneOff: row.oneOff === 1 }) as Tx);
}

type Stored = { id: number; outTx: number; inTx: number; status: string; rate: number | null; decidedBy: string | null };
const stored = (sql: SqlStorage): Stored[] => sql.exec<Stored>(
  "SELECT id, out_tx AS outTx, in_tx AS inTx, status, rate, decided_by AS decidedBy FROM transfers",
).toArray();

/** A person's yes or no to a pair, which matching never changes. */
const byPerson = ({ status, decidedBy }: Stored): boolean => decidedBy !== null || status === "rejected";

const samePair = (a: { outTx: number; inTx: number }) => (b: { outTx: number; inTx: number }) =>
  a.outTx === b.outTx && a.inTx === b.inTx;

/**
 * Makes the stored transfers that no person decided match what was found. One
 * found again keeps its id. Returns the transfer of each linked transaction.
 */
function reconcile(sql: SqlStorage, found: TransferCandidate[]): Map<number, number> {
  const own = stored(sql).filter((transfer) => !byPerson(transfer));
  for (const old of own) {
    if (!found.some(samePair(old))) sql.exec("DELETE FROM transfers WHERE id = ?", old.id);
  }
  const links = new Map<number, number>();
  for (const { outTx, inTx, status, rate } of found) {
    const old = own.find(samePair({ outTx, inTx }));
    let id = old?.id;
    if (id === undefined) {
      id = sql.exec<{ id: number }>(
        "INSERT INTO transfers (out_tx, in_tx, status, rate) VALUES (?, ?, ?, ?) RETURNING id", outTx, inTx, status, rate,
      ).one().id;
    } else if (old!.status !== status || old!.rate !== rate) {
      sql.exec("UPDATE transfers SET status = ?, rate = ? WHERE id = ?", status, rate, id);
    }
    if (status === "linked") links.set(outTx, id).set(inTx, id);
  }
  return links;
}

/** Writes what matching made of a row, whatever had filed it before. */
function file(
  sql: SqlStorage, id: number, kind: "unsorted" | "transfer" | "reversed",
  transferId: number | null = null, reversalOf: number | null = null,
): void {
  sql.exec(
    `UPDATE transactions SET kind = ?, source = ?, category = NULL, one_off = 0, rule_id = NULL,
       transfer_id = ?, reversal_of = ? WHERE id = ?`,
    kind, kind === "unsorted" ? "none" : "auto", transferId, reversalOf, id,
  );
}

/**
 * The month rates to guess by. They come only from links that no rate had a part
 * in: those a person decided, and those the amounts alone make, which are found
 * here first. So the guesses of an earlier run cannot sway this one.
 */
function guessRates(sql: SqlStorage, txs: Tx[], decided: Stored[], currencies: Currencies): RateFor {
  const byId = new Map(txs.map((tx) => [tx.id, tx]));
  const sure = matchTransfers(txs, decided, () => null, currencies).flatMap(({ outTx, inTx, status }) => {
    const out = byId.get(outTx)!, into = byId.get(inTx)!;
    const counts = status === "linked" && crosses(out.currency, into.currency, currencies);
    return counts ? [rateLink(out.date.slice(0, 7), out, into, currencies)] : [];
  });
  return rateFinder([...storedLinks(sql, currencies, "decided"), ...sure], setting<number>(sql, "fallbackRate"));
}

/**
 * Works out reversals and then transfers afresh over everything posted, keeping
 * only what a person decided or corrected by hand, so the order things arrived
 * in does not matter. Call it, inside the same transaction, after anything that
 * adds transactions or changes what one is: an upload, an answer, or a change of
 * the currencies or rate. A row that matching no longer explains goes back to
 * unsorted. Running it again changes nothing.
 */
export function runMatching(sql: SqlStorage): void {
  const currencies = householdCurrencies(sql);
  const decided = stored(sql).filter(byPerson);
  const byHand = new Set(decided.filter(({ status }) => status === "linked").flatMap(({ outTx, inTx }) => [outTx, inTx]));

  const all = transactions(sql).filter((tx) => !byHand.has(tx.id));
  // What matching filed last time counts for nothing now. Nor does a rule or an
  // answer that called a row our own money: a payment that came back still did.
  const fresh = all.map((tx): Tx => tx.source === "auto" ? { ...tx, kind: "unsorted", source: "none" }
    : tx.source !== "hand" && tx.kind === "transfer" ? { ...tx, kind: "unsorted" } : tx);
  const reversals = findReversals(fresh);
  const reversed = new Map<number, number | null>();
  for (const { outTx, inTx } of reversals) reversed.set(outTx, null).set(inTx, outTx);
  const open = fresh.filter((tx) => !reversed.has(tx.id));
  const rateFor = guessRates(sql, open, decided, currencies);
  const links = reconcile(sql, matchTransfers(open, decided, rateFor, currencies));

  for (const tx of all) {
    const transferId = links.get(tx.id);
    if (transferId !== undefined) file(sql, tx.id, "transfer", transferId);
    else if (reversed.has(tx.id)) file(sql, tx.id, "reversed", null, reversed.get(tx.id));
    else if (tx.source === "auto") file(sql, tx.id, "unsorted");
  }
  // A row corrected by hand keeps what was said of it, but not a link that is gone.
  sql.exec(
    `UPDATE transactions SET transfer_id = NULL
     WHERE transfer_id NOT IN (SELECT id FROM transfers WHERE status = 'linked')`,
  );
}

/** The response to a transfers request, or null if the path is not this one. */
export function handleTransfers(storage: DurableObjectStorage, request: Request): Response | null {
  const url = new URL(request.url);
  if (url.pathname !== "/api/transfers" || request.method !== "GET") return null;
  try {
    return Response.json(list(storage.sql, url.searchParams.get("month") ?? "", url.searchParams.get("status") ?? ""));
  } catch (error) {
    if (error instanceof Refused) return Response.json({ reason: error.message }, { status: error.status });
    throw error;
  }
}

/** The transfers of one status with either side in the month. */
function list(sql: SqlStorage, month: string, status: string) {
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(month), "month must be given as YYYY-MM.");
  check(status === "linked" || status === "uncertain", "status must be linked or uncertain.");
  const names = new Map(accounts(sql).map(({ id, name }) => [id, name]));
  const side = (id: number) => {
    const [tx] = transactions(sql, "id = ?", id);
    return { ...tx!, accountName: names.get(tx!.accountId)! };
  };
  const currencies = householdCurrencies(sql);
  return sql.exec<{ id: number; status: string; outTx: number; inTx: number }>(
    `SELECT t.id, t.status, t.out_tx AS outTx, t.in_tx AS inTx FROM transfers t
     JOIN transactions o ON o.id = t.out_tx JOIN transactions i ON i.id = t.in_tx
     WHERE t.status = ?1 AND (substr(o.date, 1, 7) = ?2 OR substr(i.date, 1, 7) = ?2)
     ORDER BY o.date, t.id`, status, month,
  ).toArray().map(({ outTx, inTx, ...transfer }) => {
    const [out, into] = [side(outTx), side(inTx)];
    return { ...transfer, rate: pairRate(out, into, currencies), out, in: into };
  });
}
