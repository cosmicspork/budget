// What a person says about money: answering an inbox item, taking an answer
// back, deleting a rule, and correcting one transaction by hand. Each function
// reads and writes several rows, so call it inside transactionSync.
//
// From strongest to weakest: a hand correction, a person's transfer decision, an
// automatic link or reversal, a one-off answer, a rule.
import { transactions } from "../api/transfers";
import { formatMoney } from "../report/rate";
import { CATEGORIES, type Category, type Rule, type Tx } from "../types";
import { directionOf, inboxItems, type InboxItem } from "./inbox";
import { refile } from "./refile";

export type Answer =
  | { type: "category"; name: string; category: Category; oneOff: boolean }
  | { type: "income"; name: string }
  | { type: "refund"; name: string; category: Category }
  | { type: "own money"; name: string }
  | { type: "transfer"; yes: boolean };
type TransferAnswer = Extract<Answer, { type: "transfer" }>;
type PayeeAnswer = Exclude<Answer, TransferAnswer>;
type PayeeItem = Extract<InboxItem, { type: "payee" }>;
export type AnswerResult =
  | { ok: true; answerId: number; filed: number; ruleId: number | null }
  | { ok: false; reason: "already answered"; by: string; summary: string }
  | { ok: false; reason: string };
export type Correction = { category?: Category; oneOff?: boolean; kind?: "spend" | "income" | "refund" | "transfer"; unlink?: true };
export type AnswerEntry = {
  id: number; itemId: string; by: string; byEmail: string; at: string; summary: string; canUndo: boolean;
};

type Outcome = { ok: boolean; reason?: string };
type RuleValue = Pick<Rule, "name" | "kind" | "category" | "createdBy">;
/** What an answer did, kept so that it can be taken back and no more than that. */
type Payload = { summary: string } & (
  | { type: "payee"; payeeKey: string; direction: "out" | "in";
      /** Rows that were `source = 'hand'`, and go back to being so. */
      hand: number[];
      /** The rule as the answer left it, and as it found it. */
      wrote: RuleValue | null; previous: RuleValue | null }
  | { type: "transfer"; transferId: number; yes: boolean }
);
type Stored = { id: number; itemId: string; payload: string; byEmail: string; at: string; undone: number;
  ruleId: number | null; txIds: string };

const refused = (reason: string) => ({ ok: false as const, reason });

const storedAnswers = (sql: SqlStorage, where: string, ...params: SqlStorageValue[]): Stored[] => sql.exec<Stored>(
  `SELECT id, item_id AS itemId, payload, by_email AS byEmail, at, undone, rule_id AS ruleId, tx_ids AS txIds
   FROM answers WHERE ${where}`, ...params,
).toArray();

const memberName = (sql: SqlStorage, email: string): string =>
  sql.exec<{ name: string }>("SELECT name FROM members WHERE email = ?", email).toArray()[0]?.name ?? email;

// ---- answering ---------------------------------------------------------------

/** Why this is not an answer to the item, or null if it is one. */
function wrongAnswer(item: InboxItem, answer: Answer): string | null {
  if (typeof answer !== "object" || answer === null) return "Send an answer.";
  if (item.type === "transfer") {
    return answer.type === "transfer" && typeof answer.yes === "boolean" ? null : "Answer yes or no to this transfer.";
  }
  const allowed = item.direction === "out" ? ["category", "own money"] : ["income", "refund", "own money"];
  if (answer.type === "transfer" || !allowed.includes(answer.type)) {
    return item.direction === "out"
      ? "Money going out needs a category, or is our own money."
      : "Money coming in is income, a refund or our own money.";
  }
  if (typeof answer.name !== "string" || answer.name.trim() === "") return "Give the payee a name.";
  if ((answer.type === "category" || answer.type === "refund") && !CATEGORIES.includes(answer.category)) {
    return "Choose a category from the list.";
  }
  if (answer.type === "category" && typeof answer.oneOff !== "boolean") return "Say whether this is a one-off.";
  return null;
}

/** One line for the list of answers and for whoever answered second. The answer has passed wrongAnswer. */
function summarise(item: InboxItem, answer: Answer): string {
  if (item.type === "transfer") {
    const amount = formatMoney(item.out.amountMinor, item.out.currency);
    return `${amount} is ${(answer as TransferAnswer).yes ? "a transfer" : "not a transfer"}`;
  }
  const given = answer as PayeeAnswer;
  const said = given.type === "category" ? `${given.category}${given.oneOff ? ", one-off" : ""}`
    : given.type === "refund" ? `refund in ${given.category}`
    : given.type === "own money" ? "our own money" : "income";
  return `${given.name.trim()}, ${said} (${item.count})`;
}

function ruleFor(sql: SqlStorage, payeeKey: string, direction: string): (RuleValue & { id: number }) | null {
  return sql.exec<RuleValue & { id: number }>(
    "SELECT id, name, kind, category, created_by AS createdBy FROM rules WHERE payee_key = ? AND direction = ?",
    payeeKey, direction,
  ).toArray()[0] ?? null;
}

const value = ({ name, kind, category, createdBy }: RuleValue): RuleValue => ({ name, kind, category, createdBy });
const sameRule = (a: RuleValue | null, b: RuleValue | null): boolean =>
  JSON.stringify(a && value(a)) === JSON.stringify(b && value(b));

function saveRule(sql: SqlStorage, payeeKey: string, direction: string, rule: RuleValue): number {
  return sql.exec<{ id: number }>(
    `INSERT INTO rules (payee_key, direction, name, kind, category, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (payee_key, direction) DO UPDATE SET name = excluded.name, kind = excluded.kind,
       category = excluded.category, created_by = excluded.created_by
     RETURNING id`,
    payeeKey, direction, rule.name, rule.kind, rule.category, rule.createdBy, new Date().toISOString(),
  ).one().id;
}

function fileRows(sql: SqlStorage, item: PayeeItem, answer: PayeeAnswer, by: string) {
  const category = answer.type === "category" || answer.type === "refund" ? answer.category : null;
  const oneOff = answer.type === "category" && answer.oneOff;
  const kind = { category: "spend", income: "income", refund: "refund", "own money": "transfer" }[answer.type];
  const previous = oneOff ? null : ruleFor(sql, item.payeeKey, item.direction);
  const wrote: RuleValue | null = oneOff ? null : { name: answer.name.trim(), kind: answer.type, category, createdBy: by };
  const ruleId = wrote && saveRule(sql, item.payeeKey, item.direction, wrote);
  for (const id of item.txIds) {
    sql.exec(
      "UPDATE transactions SET kind = ?, category = ?, one_off = ?, source = 'answer', rule_id = ? WHERE id = ?",
      kind, category, oneOff ? 1 : 0, ruleId, id,
    );
  }
  return {
    ruleId,
    payload: {
      type: "payee" as const, payeeKey: item.payeeKey, direction: item.direction,
      hand: item.transactions.filter((tx) => tx.source === "hand").map((tx) => tx.id),
      wrote, previous: previous && value(previous),
    },
  };
}

function decideTransfer(sql: SqlStorage, transferId: number, yes: boolean, by: string): void {
  sql.exec("UPDATE transfers SET status = ?, decided_by = ? WHERE id = ?", yes ? "linked" : "rejected", by, transferId);
  if (!yes) return; // Neither side was filed as a transfer, so there is nothing to take back.
  sql.exec(
    `UPDATE transactions SET kind = 'transfer', category = NULL, one_off = 0, source = 'answer', rule_id = NULL,
       reversal_of = NULL, transfer_id = ?1
     WHERE id IN (SELECT out_tx FROM transfers WHERE id = ?1 UNION SELECT in_tx FROM transfers WHERE id = ?1)`,
    transferId,
  );
}

export function applyAnswer(sql: SqlStorage, itemId: string, answer: Answer, by: string): AnswerResult {
  const item = inboxItems(sql).find(({ id }) => id === itemId);
  if (!item) {
    const [earlier] = storedAnswers(sql, "item_id = ? AND undone = 0 ORDER BY id DESC LIMIT 1", itemId);
    if (!earlier) return refused("There is nothing to answer here any more.");
    const { summary } = JSON.parse(earlier.payload) as Payload;
    return { ok: false, reason: "already answered", by: memberName(sql, earlier.byEmail), summary };
  }
  const wrong = wrongAnswer(item, answer);
  if (wrong !== null) return refused(wrong);

  const summary = summarise(item, answer);
  let payload: Payload, ruleId: number | null = null, txIds: number[], filed: number;
  if (item.type === "transfer") {
    const { yes } = answer as TransferAnswer;
    decideTransfer(sql, item.transferId, yes, by);
    payload = { summary, type: "transfer", transferId: item.transferId, yes };
    txIds = [item.out.id, item.in.id];
    filed = yes ? txIds.length : 0;
  } else {
    const made = fileRows(sql, item, answer as PayeeAnswer, by);
    ruleId = made.ruleId;
    payload = { summary, ...made.payload };
    txIds = item.txIds;
    filed = txIds.length;
  }
  const { id } = sql.exec<{ id: number }>(
    "INSERT INTO answers (item_id, payload, by_email, at, rule_id, tx_ids) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    itemId, JSON.stringify(payload), by, new Date().toISOString(), ruleId, JSON.stringify(txIds),
  ).one();
  refile(sql);
  return { ok: true, answerId: id, filed, ruleId };
}

// ---- undoing -----------------------------------------------------------------

/** Whether a transfer is still as the answer left it. */
function standing(sql: SqlStorage, answer: Stored, { transferId, yes }: { transferId: number; yes: boolean }): boolean {
  return sql.exec(
    "SELECT 1 FROM transfers WHERE id = ? AND status = ? AND decided_by = ?",
    transferId, yes ? "linked" : "rejected", answer.byEmail,
  ).toArray().length > 0;
}

/** Returns a row an answer or a rule filed to unsorted. One corrected or matched since is left as it is. */
export function unfile(sql: SqlStorage, id: number, source: "none" | "hand" = "none"): void {
  sql.exec(
    `UPDATE transactions SET kind = 'unsorted', category = NULL, one_off = 0, source = ?, rule_id = NULL, transfer_id = NULL
     WHERE id = ? AND source IN ('answer', 'rule')`,
    source, id,
  );
}

export const filedByRule = (sql: SqlStorage, ruleId: number): number[] => sql.exec<{ id: number }>(
  "SELECT id FROM transactions WHERE rule_id = ? AND source IN ('answer', 'rule')", ruleId,
).toArray().map(({ id }) => id);

function undoPayee(sql: SqlStorage, answer: Stored, payload: Extract<Payload, { type: "payee" }>): void {
  const later = storedAnswers(sql, "id > ? AND undone = 0 ORDER BY id", answer.id)
    .map((row) => ({ ...row, payload: JSON.parse(row.payload) as Payload, txIds: JSON.parse(row.txIds) as number[] }));
  // A row that a later answer filed again is that answer's to take back. A "no"
  // to a transfer files nothing, so it takes no row.
  const taken = new Set(later.filter((row) => row.payload.type === "payee" || row.payload.yes).flatMap((row) => row.txIds));
  for (const id of JSON.parse(answer.txIds) as number[]) {
    if (!taken.has(id)) unfile(sql, id, payload.hand.includes(id) ? "hand" : "none");
  }

  const { payeeKey, direction, wrote, previous } = payload;
  if (wrote === null) return;
  const changed = later.find(({ payload: other }) =>
    other.type === "payee" && other.wrote !== null && other.payeeKey === payeeKey && other.direction === direction);
  const rule = ruleFor(sql, payeeKey, direction);
  if (changed) {
    // The rule is now that answer's. Undoing it must not bring this one back.
    const other = changed.payload as Extract<Payload, { type: "payee" }>;
    if (sameRule(other.previous, wrote)) {
      sql.exec("UPDATE answers SET payload = ? WHERE id = ?", JSON.stringify({ ...other, previous }), changed.id);
    }
  } else if (rule && sameRule(rule, wrote)) {
    // Not changed by an import since, so it is still this answer's to take back.
    if (previous) saveRule(sql, payeeKey, direction, previous);
    else {
      for (const id of filedByRule(sql, rule.id)) unfile(sql, id);
      sql.exec("DELETE FROM rules WHERE id = ?", rule.id);
      return;
    }
  }
  if (!rule) return;
  // Rows the rule filed since may follow what this answer said. Refiling files
  // them again under the rule as it now is.
  const followed = sql.exec<{ id: number }>("SELECT id FROM transactions WHERE rule_id = ? AND source = 'rule'", rule.id);
  for (const { id } of followed.toArray()) unfile(sql, id);
}

/** Either member may undo any answer, once. */
export function undoAnswer(sql: SqlStorage, answerId: number, _by: string): Outcome {
  const [answer] = storedAnswers(sql, "id = ?", answerId);
  if (!answer) return refused("There is no such answer.");
  if (answer.undone) return refused("This answer can no longer be undone. It was already undone, or its rule was deleted.");
  const payload = JSON.parse(answer.payload) as Payload;
  if (payload.type === "payee") {
    undoPayee(sql, answer, payload);
  } else {
    if (!standing(sql, answer, payload)) return refused("This transfer has been changed since, so the answer cannot be undone.");
    // Matching then keeps it as a question, links it or drops it, as it would have.
    sql.exec("UPDATE transfers SET status = 'uncertain', decided_by = NULL WHERE id = ?", payload.transferId);
    const rows = sql.exec<{ id: number }>(
      "SELECT id FROM transactions WHERE transfer_id = ? AND source = 'answer'", payload.transferId,
    ).toArray();
    for (const { id } of rows) unfile(sql, id);
  }
  sql.exec("UPDATE answers SET undone = 1 WHERE id = ?", answerId);
  refile(sql);
  return { ok: true };
}

/** The newest answers, for the list a screen shows. */
export function recentAnswers(sql: SqlStorage, limit: number): AnswerEntry[] {
  return storedAnswers(sql, "1 ORDER BY id DESC LIMIT ?", limit).map((answer) => {
    const payload = JSON.parse(answer.payload) as Payload;
    return {
      id: answer.id, itemId: answer.itemId, by: memberName(sql, answer.byEmail), byEmail: answer.byEmail,
      at: answer.at, summary: payload.summary,
      canUndo: !answer.undone && (payload.type === "payee" || standing(sql, answer, payload)),
    };
  });
}

// ---- rules and corrections ---------------------------------------------------

/** Returns what the rule filed to the inbox, except what was corrected by hand. */
export function deleteRule(sql: SqlStorage, ruleId: number): { returned: number } {
  const ids = filedByRule(sql, ruleId);
  // A row that was by hand when it was answered goes back to being so, as on undo.
  const hand = new Set(storedAnswers(sql, "rule_id = ? AND undone = 0", ruleId).flatMap((answer) => {
    const payload = JSON.parse(answer.payload) as Payload;
    return payload.type === "payee" ? payload.hand : [];
  }));
  for (const id of ids) unfile(sql, id, hand.has(id) ? "hand" : "none");
  // Nothing is left of these answers to undo.
  sql.exec("UPDATE answers SET undone = 1 WHERE rule_id = ?", ruleId);
  sql.exec("DELETE FROM rules WHERE id = ?", ruleId);
  refile(sql);
  return { returned: ids.length };
}

const KINDS = ["spend", "income", "refund", "transfer"];

/** What the row becomes, or why it cannot. */
function corrected(tx: Tx, change: Correction): Pick<Tx, "kind" | "category" | "oneOff"> | { reason: string } {
  if (typeof change !== "object" || change === null) return { reason: "Say what to change." };
  const { category, oneOff, unlink } = change;
  if (category === undefined && oneOff === undefined && change.kind === undefined && unlink === undefined) {
    return { reason: "Say what to change." };
  }
  if (category !== undefined && !CATEGORIES.includes(category)) return { reason: "Choose a category from the list." };
  if (change.kind !== undefined && !KINDS.includes(change.kind)) return { reason: `The kind must be one of: ${KINDS.join(", ")}.` };
  if (oneOff !== undefined && typeof oneOff !== "boolean") return { reason: "Say whether this is a one-off." };
  if (unlink !== undefined && unlink !== true) return { reason: "unlink must be true or left out." };

  const out = directionOf(tx.amountMinor) === "out";
  const kind = change.kind ?? (category !== undefined ? (out ? "spend" : "refund") : unlink ? "unsorted" : tx.kind);
  if (kind === "spend" && !out) return { reason: "Money coming in cannot be spending. Choose a refund or income." };
  if ((kind === "income" || kind === "refund") && out) return { reason: "Money going out cannot be income or a refund." };
  const filed = kind === "spend" || kind === "refund";
  if (!filed && category !== undefined) return { reason: "Only spending and refunds have a category." };
  const chosen = filed ? category ?? tx.category : null;
  if (filed && chosen === null) return { reason: "Choose a category." };
  if (!filed && oneOff !== undefined) return { reason: "Choose a category first. Only spending and refunds can be one-off." };
  return { kind, category: chosen, oneOff: filed && (oneOff ?? tx.oneOff) };
}

/**
 * Changes one transaction, which nothing automatic changes again. A linked row
 * that is made anything but a transfer is unlinked, and the pair is not linked
 * again. `by` is recorded on the transfer this decides.
 */
export function correctTransaction(sql: SqlStorage, txId: number, change: Correction, by = "hand"): Outcome {
  const [tx] = transactions(sql, "id = ?", txId);
  if (!tx) return refused("There is no such transaction.");
  // A newer export deletes it and stores it again, which would lose the correction.
  if (tx.pending) return refused("This transaction is still pending. You can correct it once the bank has posted it.");
  const next = corrected(tx, change);
  if ("reason" in next) return refused(next.reason);
  const [link] = sql.exec<{ id: number }>(
    "SELECT id FROM transfers WHERE status = 'linked' AND (out_tx = ?1 OR in_tx = ?1)", txId,
  ).toArray();
  if (change.unlink && !link) return refused("This transaction is not linked to another.");

  let transferId: number | null = null;
  if (link && (change.unlink || next.kind !== "transfer")) {
    sql.exec("UPDATE transfers SET status = 'rejected', decided_by = ? WHERE id = ?", by, link.id);
    // The other side is no longer a transfer either, unless someone said so by hand.
    sql.exec(
      `UPDATE transactions SET kind = 'unsorted', category = NULL, one_off = 0, source = 'none', transfer_id = NULL
       WHERE transfer_id = ? AND id <> ? AND source <> 'hand'`,
      link.id, txId,
    );
  } else if (link) {
    // A person's decision now, so matching keeps the link though this row is by hand.
    sql.exec("UPDATE transfers SET decided_by = COALESCE(decided_by, ?) WHERE id = ?", by, link.id);
    transferId = link.id;
  }
  sql.exec(
    `UPDATE transactions SET kind = ?, category = ?, one_off = ?, source = 'hand', rule_id = NULL, reversal_of = NULL,
       transfer_id = ? WHERE id = ?`,
    next.kind, next.category, next.oneOff ? 1 : 0, transferId, txId,
  );
  refile(sql);
  return { ok: true };
}
