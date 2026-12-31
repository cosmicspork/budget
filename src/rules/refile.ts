// Brings every row up to date with what is now known: first matching, then the
// rules on whatever is left unsorted. Call it inside the same transaction as
// anything that adds rows, changes what one is, or changes the rules.
import { runMatching } from "../api/transfers";

/** Files posted and pending rows by their rules. A row corrected by hand is left alone. */
function applyRules(sql: SqlStorage): void {
  sql.exec(
    `UPDATE transactions SET
       kind = CASE r.kind WHEN 'category' THEN 'spend' WHEN 'own money' THEN 'transfer' ELSE r.kind END,
       category = r.category, one_off = 0, source = 'rule', rule_id = r.id
     FROM rules r
     WHERE transactions.kind = 'unsorted' AND transactions.source <> 'hand' AND r.payee_key = transactions.payee_key
       AND r.direction = CASE WHEN transactions.amount_minor < 0 THEN 'out' ELSE 'in' END`,
  );
}

/** Running it again changes nothing. */
export function refile(sql: SqlStorage): void {
  runMatching(sql);
  applyRules(sql);
}
