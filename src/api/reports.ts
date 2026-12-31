// The numbers the screens show: the dashboard, next month and the list of
// transactions. Handlers run inside the Household object and write nothing.
import { addMonths, dashboard, latestMonth, type Money, type Span } from "../report/dashboard";
import { nextMonth } from "../report/next-month";
import { householdCurrencies } from "../report/rate";
import { setting } from "../setting";
import { CATEGORIES, type Tx } from "../types";
import { check, Refused } from "./refused";
import { accounts } from "./settings";
import { transactions } from "./transfers";

/** The most transactions one answer holds. */
export const LIST_LIMIT = 500;

export type ListedTx = Tx & {
  accountName: string; filename: string;
  /** The other side of a linked transfer. */
  other: (Tx & { accountName: string }) | null;
};
/** Newest first. `truncated` says that older ones that match were left out. */
export type TxList = { transactions: ListedTx[]; truncated: boolean };

const KINDS = ["unsorted", "spend", "income", "refund", "transfer", "reversed"];
const PENDING = ["include", "exclude", "only"];

/** The response to one of these requests, or null if the path is not one of them. */
export async function handleReports(storage: DurableObjectStorage, request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const { sql } = storage;
  const query = (name: string): string => url.searchParams.get(name) ?? "";

  try {
    switch (`${request.method} ${url.pathname}`) {
      case "GET /api/dashboard": {
        const span = query("span") || "month";
        check(span === "month" || span === "quarter" || span === "year", "span must be month, quarter or year.");
        return Response.json(dashboard(sql, span as Span, anchor(sql, query("month")), currencyFrom(sql, query("currency"))));
      }
      case "GET /api/next-month":
        return Response.json(nextMonth(sql, completeMonth(sql, query("after")), currencyFrom(sql, query("currency"))));
      // The filters come in the body, as they may hold bank text and addresses are logged.
      case "POST /api/transactions/search":
        return Response.json(list(sql, filtersFrom(await request.json().catch(() => null))));
      default:
        return null;
    }
  } catch (error) {
    if (error instanceof Refused) return Response.json({ reason: error.message }, { status: error.status });
    throw error;
  }
}

function monthOf(value: string, name: string): string {
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(value), `${name} must be given as YYYY-MM.`);
  return value;
}

/**
 * The latest month with a posted transaction. Only a household with none at all
 * is shown the month of the server's clock.
 */
const latest = (sql: SqlStorage): string => latestMonth(sql) ?? new Date().toISOString().slice(0, 7);

const anchor = (sql: SqlStorage, asked: string): string => asked === "" ? latest(sql) : monthOf(asked, "month");

/**
 * The month for an estimate to follow: the one asked for, or the one before the
 * latest, which may have only its first days in it.
 */
const completeMonth = (sql: SqlStorage, asked: string): string =>
  asked === "" ? addMonths(latest(sql), -1) : monthOf(asked, "after");

/**
 * The currency asked for, which must be one of the household's two once they are
 * set, or else the first of them. Empty if nothing says which that is.
 */
function currencyFrom(sql: SqlStorage, asked: string): string {
  if (asked !== "") {
    check(/^[A-Z]{3}$/.test(asked), "currency must be a three-letter currency code in capitals.");
    const { primary, secondary } = householdCurrencies(sql);
    check(primary === "" || asked === primary || asked === secondary, `currency must be ${primary} or ${secondary}.`);
    return asked;
  }
  return householdCurrencies(sql).primary || (setting<Money>(sql, "budget")?.currency ?? accounts(sql)[0]?.currency ?? "");
}

/** Each filter by its name. One left out, or empty, filters nothing. */
function filtersFrom(value: unknown): Record<string, string | undefined> {
  check(typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.values(value).every((filter) => typeof filter === "string"), "Send the filters as an object of texts.");
  return value as Record<string, string>;
}

/** The transactions that every filter given holds for. */
function list(sql: SqlStorage, { month, account, category, kind, pending = "include", q = "" }: Record<string, string | undefined>): TxList {
  const where = ["1"];
  const values: SqlStorageValue[] = [];
  const filter = (condition: string, value: SqlStorageValue) => {
    where.push(condition);
    values.push(value);
  };
  if (month) filter("substr(date, 1, 7) = ?", monthOf(month, "month"));
  if (account) {
    check(/^\d+$/.test(account), "account must be the id of an account.");
    filter("account_id = ?", Number(account));
  }
  if (category) {
    check((CATEGORIES as readonly string[]).includes(category), `category must be one of: ${CATEGORIES.join(", ")}.`);
    filter("category = ?", category);
  }
  if (kind) {
    check(KINDS.includes(kind), `kind must be one of: ${KINDS.join(", ")}.`);
    filter("kind = ?", kind);
  }
  check(PENDING.includes(pending), `pending must be one of: ${PENDING.join(", ")}.`);
  if (pending !== "include") filter("pending = ?", pending === "only" ? 1 : 0);

  // Matched here rather than in SQL, which folds the case of ASCII letters only.
  const search = q.trim().toLowerCase();
  const found = transactions(sql, where.join(" AND "), ...values)
    .filter((tx) => tx.description.toLowerCase().includes(search))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

  const names = new Map(accounts(sql).map(({ id, name }) => [id, name]));
  const files = new Map(sql.exec<{ id: number; filename: string }>("SELECT id, filename FROM uploads").toArray()
    .map(({ id, filename }) => [id, filename]));
  const named = (tx: Tx) => ({ ...tx, accountName: names.get(tx.accountId)! });
  const otherSide = (tx: Tx): ListedTx["other"] => {
    if (tx.transferId === null) return null;
    const [other] = transactions(sql, `id IN (SELECT CASE out_tx WHEN ?1 THEN in_tx ELSE out_tx END FROM transfers
      WHERE id = ?2 AND status = 'linked')`, tx.id, tx.transferId);
    return other ? named(other) : null;
  };
  return {
    transactions: found.slice(0, LIST_LIMIT)
      .map((tx) => ({ ...named(tx), filename: files.get(tx.uploadId)!, other: otherSide(tx) })),
    truncated: found.length > LIST_LIMIT,
  };
}
