// What follows from changing the payee pattern of a format in use: the rows it
// read get new payee keys, and the rules and answers about them go along. Call it
// inside transactionSync, after the format is saved and before a refile.
import { check } from "../api/refused";
import type { Definition } from "../parse/definition";
import type { Category, RuleKind } from "../types";
import { unfile } from "./answer";
import { directionOf, type Direction } from "./inbox";
import { payeeKey } from "./payee";

type Row = { id: number; description: string; amountMinor: number; payeeKey: string; reads: number };
type StoredRule = { id: number; payeeKey: string; direction: Direction; name: string; kind: RuleKind; category: Category | null };

/** A payee is asked about apart for money out and money in. */
const place = (direction: Direction, key: string): string => `${direction}:${key}`;

/**
 * Names the rows of this format's accounts afresh. A rule moves when all the rows
 * under its key now have one other key; one whose rows went several ways, or that
 * another format's rows still need, stays, and what it filed stays filed. Two
 * rules that meet are joined if they say the same, and otherwise it is refused.
 */
export function rekey(sql: SqlStorage, definition: Definition): void {
  const rows = sql.exec<Row>(
    `SELECT t.id, t.description, t.amount_minor AS amountMinor, t.payee_key AS payeeKey,
       a.definition_id IS ? AS reads
     FROM transactions t JOIN accounts a ON a.id = t.account_id ORDER BY t.id`, definition.id,
  ).toArray().map((row) => ({
    ...row, direction: directionOf(row.amountMinor),
    next: row.reads ? payeeKey(row.description, definition.payeePattern) : row.payeeKey,
  }));
  const changed = rows.filter((row) => row.next !== row.payeeKey);
  if (changed.length === 0) return;

  /** Every key that the rows once under a key have now. */
  const targets = new Map<string, Set<string>>();
  for (const { direction, payeeKey: old, next } of rows) {
    const from = place(direction, old);
    if (!targets.has(from)) targets.set(from, new Set());
    targets.get(from)!.add(next);
  }
  const moved = (direction: Direction, key: string): string => {
    const [only, another] = targets.get(place(direction, key)) ?? [];
    return only !== undefined && another === undefined ? only : key;
  };

  const meeting = new Map<string, StoredRule[]>();
  for (const rule of sql.exec<StoredRule>("SELECT id, payee_key AS payeeKey, direction, name, kind, category FROM rules ORDER BY id")) {
    const to = place(rule.direction, moved(rule.direction, rule.payeeKey));
    meeting.set(to, [...(meeting.get(to) ?? []), rule]);
  }
  const moving: { id: number; key: string }[] = [];
  /** The rule that each key now has. */
  const ruleAt = new Map<string, number>();
  for (const [to, [kept, ...joined]] of meeting) {
    const key = to.slice(to.indexOf(":") + 1);
    for (const rule of joined) {
      check(rule.kind === kept!.kind && rule.category === kept!.category,
        `With this payeePattern "${kept!.name}" and "${rule.name}" would become one payee, "${key}", but their rules differ. `
        + "Delete one of the two rules first, or change the pattern. Nothing was changed.", 409);
      sql.exec("UPDATE transactions SET rule_id = ? WHERE rule_id = ?", kept!.id, rule.id);
      sql.exec("UPDATE answers SET rule_id = ? WHERE rule_id = ?", kept!.id, rule.id);
      sql.exec("DELETE FROM rules WHERE id = ?", rule.id);
    }
    ruleAt.set(to, kept!.id);
    if (kept!.payeeKey !== key) moving.push({ id: kept!.id, key });
  }
  // By way of keys that nothing has, since one rule may take the key that another is leaving.
  for (const { id } of moving) sql.exec("UPDATE rules SET payee_key = char(0) || id WHERE id = ?", id);
  for (const { id, key } of moving) sql.exec("UPDATE rules SET payee_key = ? WHERE id = ?", key, id);

  // An answer is taken back, and found when its item is answered again, by the key it was about.
  for (const { id, payload } of sql.exec<{ id: number; payload: string }>("SELECT id, payload FROM answers").toArray()) {
    const about = JSON.parse(payload) as { type: string; payeeKey: string; direction: Direction };
    const key = about.type === "payee" ? moved(about.direction, about.payeeKey) : about.payeeKey;
    if (key === about.payeeKey) continue;
    sql.exec("UPDATE answers SET payload = ?, item_id = ? WHERE id = ?",
      JSON.stringify({ ...about, payeeKey: key }), `payee:${place(about.direction, key)}`, id);
  }

  for (const { id, direction, next } of changed) {
    sql.exec("UPDATE transactions SET payee_key = ? WHERE id = ?", next, id);
    // Filed by a rule that its new key does not have, but which has another: that one files it now.
    const [filed] = sql.exec<{ ruleId: number | null }>("SELECT rule_id AS ruleId FROM transactions WHERE id = ?", id).toArray();
    const rule = ruleAt.get(place(direction, next));
    if (filed!.ruleId !== null && rule !== undefined && rule !== filed!.ruleId) unfile(sql, id);
  }
}
