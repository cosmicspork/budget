// A definition says how to recognise one kind of bank export and how to read
// it. It is data: docs/definitions.md is the contract.

import type { BalanceCheck } from "./balance";

export type Definition = {
  id: string; name: string;
  recognise: { headerIncludes?: string[]; textPattern?: string; filenamePattern?: string };
  table: { headerIncludes: string[]; footerPattern?: string; split: "csv" | "padded-csv" };
  columns: { date: string; description: string; amount?: string; debit?: string; credit?: string;
    flag?: string; status?: string; id?: string; reference?: string; balance?: string;
    otherAmount?: string; otherCurrency?: string; rate?: string;
    currency?: string };                // a file with rows of another currency than the account's is refused
  date: string;                       // tokens YYYY YY MM DD HH mm ss, other characters literal
  amount: { style: "signed" | "debit-credit" | "flag"; debitFlag?: string; creditFlag?: string; flip?: boolean };
  identity: "id" | "reference" | "balance" | "count";
  pending?: { pendingValue: string };  // compared with columns.status
  payeePattern?: string;               // regex; first capture group is the payee
  minorUnits: number;                  // 2 for most currencies
  checkBalance?: BalanceCheck;         // refuse a file whose balances do not add up
};

const COLUMNS = [
  "date", "description", "amount", "debit", "credit", "flag", "status",
  "id", "reference", "balance", "otherAmount", "otherCurrency", "rate", "currency",
];

const MAX_PATTERN = 200;

class Invalid extends Error {}

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Invalid(reason);
}

/** An object holding only the listed settings, so a misspelt one is not silently ignored. */
function object(value: unknown, what: string, keys: string[]): Record<string, unknown> {
  check(typeof value === "object" && value !== null && !Array.isArray(value), `${what} must be an object.`);
  for (const key of Object.keys(value)) check(keys.includes(key), `${what} has an unknown setting "${key}".`);
  return value as Record<string, unknown>;
}

function text(value: unknown, what: string): string {
  check(typeof value === "string" && value.trim() !== "", `${what} must be filled in.`);
  return value;
}

function names(value: unknown, what: string): void {
  check(Array.isArray(value) && value.length > 0, `${what} must list at least one column name.`);
  for (const name of value) text(name, `Each name in ${what}`);
}

function pattern(value: unknown, what: string): RegExp {
  const source = text(value, what);
  check(source.length <= MAX_PATTERN, `${what} must be at most ${MAX_PATTERN} characters.`);
  let made: RegExp;
  try {
    made = new RegExp(source);
  } catch {
    throw new Invalid(`${what} is not a valid regular expression.`);
  }
  const slow = slowPart(source);
  check(slow === null, `${what} ${slow}, which can take far too long to run.`);
  return made;
}

/** The most repeats without an upper limit in one pattern. Each multiplies the ways to match by the length of the text. */
const MAX_UNBOUNDED = 2;

/**
 * What in a valid pattern makes matching slow, or null. This keeps out the usual
 * ways to write one that takes minutes: a repeat within a repeat, and many open
 * ones in a row. It is no proof of speed: a long run of optional parts or of
 * ranges such as {0,99} is let through and can still be slow. The other half of
 * the bound is that no pattern is run against more than 500 characters at a time.
 */
function slowPart(source: string): string | null {
  /** For each group that is open, whether it holds a repeat or a choice. */
  const open: boolean[] = [];
  let unbounded = 0;
  const inside = () => {
    if (open.length > 0) open[open.length - 1] = true;
  };
  for (let i = 0; i < source.length; i++) {
    const rest = source.slice(i);
    if (rest[0] === "\\") {
      if (/^\\(?:[1-9]|k<)/.test(rest)) return "refers back to a group";
      i++;
    } else if (rest[0] === "[") {
      // Nothing in a set is a group, a repeat or a choice.
      i += /^\[(?:\\[^]|[^\]\\])*\]/.exec(rest)![0].length - 1;
    } else if (rest[0] === "(") {
      if (/^\(\?<[=!]/.test(rest)) return "looks behind";
      open.push(false);
      // The question mark of (?:, (?= or (?<name> is no repeat.
      if (rest[1] === "?") i++;
    } else if (rest[0] === ")") {
      const holds = open.pop()!;
      if (holds && /^\)(?:[*+]|\{\d+(?:,\d*)?\})/.test(rest)) return "repeats a group that itself holds a repeat or a choice";
      // What a group holds, the one around it holds too.
      if (holds) inside();
    } else if (rest[0] === "|") {
      inside();
    } else {
      // With the question mark that makes a repeat lazy, which is no repeat of its own.
      const repeat = /^(?:[*+?]|\{\d+(?:,\d*)?\})\??/.exec(rest)?.[0];
      if (repeat === undefined) continue;
      inside();
      if (/^(?:[*+]|\{\d+,\})/.test(repeat)) unbounded++;
      i += repeat.length - 1;
    }
  }
  return unbounded > MAX_UNBOUNDED ? "has more than two repeats without an upper limit" : null;
}

export function validateDefinition(value: unknown): { ok: true; definition: Definition } | { ok: false; reason: string } {
  try {
    validate(value);
    return { ok: true, definition: value as Definition };
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, reason: error.message };
    throw error;
  }
}

function validate(value: unknown): void {
  const def = object(value, "The definition", [
    "id", "name", "recognise", "table", "columns", "date", "amount", "identity", "pending", "payeePattern", "minorUnits", "checkBalance",
  ]);
  text(def.id, "id");
  text(def.name, "name");

  const recognise = object(def.recognise, "recognise", ["headerIncludes", "textPattern", "filenamePattern"]);
  check(Object.keys(recognise).length > 0, "recognise needs at least one condition.");
  if ("headerIncludes" in recognise) names(recognise.headerIncludes, "recognise.headerIncludes");
  if ("textPattern" in recognise) pattern(recognise.textPattern, "recognise.textPattern");
  if ("filenamePattern" in recognise) pattern(recognise.filenamePattern, "recognise.filenamePattern");

  const table = object(def.table, "table", ["headerIncludes", "footerPattern", "split"]);
  names(table.headerIncludes, "table.headerIncludes");
  if (table.footerPattern !== undefined) pattern(table.footerPattern, "table.footerPattern");
  check(table.split === "csv" || table.split === "padded-csv", 'table.split must be "csv" or "padded-csv".');

  const columns = object(def.columns, "columns", COLUMNS);
  text(columns.date, "columns.date");
  text(columns.description, "columns.description");
  for (const [key, name] of Object.entries(columns)) {
    check(text(name, `columns.${key}`) === (name as string).trim(), `columns.${key} must not start or end with a space.`);
  }
  check(!columns.otherAmount === !columns.otherCurrency, "columns.otherAmount and columns.otherCurrency go together.");

  const date = text(def.date, "date");
  check(/YY/.test(date) && date.includes("MM") && date.includes("DD"), "date needs a year (YYYY or YY), a month (MM) and a day (DD).");

  const amount = object(def.amount, "amount", ["style", "debitFlag", "creditFlag", "flip"]);
  check(amount.flip === undefined || typeof amount.flip === "boolean", "amount.flip must be true or false.");
  if (amount.style === "signed") {
    check(columns.amount, "The signed style needs columns.amount.");
  } else if (amount.style === "debit-credit") {
    check(columns.debit && columns.credit, "The debit-credit style needs columns.debit and columns.credit.");
  } else if (amount.style === "flag") {
    check(columns.amount && columns.flag, "The flag style needs columns.amount and columns.flag.");
    const debit = text(amount.debitFlag, "amount.debitFlag");
    const credit = text(amount.creditFlag, "amount.creditFlag");
    check(debit.toLowerCase() !== credit.toLowerCase(), "amount.debitFlag and amount.creditFlag must differ.");
  } else {
    throw new Invalid('amount.style must be "signed", "debit-credit" or "flag".');
  }

  const identity = def.identity;
  check(identity === "id" || identity === "reference" || identity === "balance" || identity === "count",
    'identity must be "id", "reference", "balance" or "count".');
  if (identity !== "count") check(columns[identity], `Identity by ${identity} needs columns.${identity}.`);

  if (def.pending !== undefined) {
    text(object(def.pending, "pending", ["pendingValue"]).pendingValue, "pending.pendingValue");
    check(columns.status, "pending needs columns.status.");
  }

  if (def.payeePattern !== undefined) {
    const source = pattern(def.payeePattern, "payeePattern").source;
    // Matching the empty string against "pattern or nothing" counts the groups.
    check(new RegExp(`${source}|`).exec("")!.length > 1, "payeePattern needs a capture group around the payee.");
  }

  if (def.checkBalance !== undefined) {
    const balance = object(def.checkBalance, "checkBalance", ["direction", "order"]);
    check(balance.direction === "held" || balance.direction === "owed", 'checkBalance.direction must be "held" or "owed".');
    check(balance.order === "oldest-first" || balance.order === "newest-first",
      'checkBalance.order must be "oldest-first" or "newest-first".');
    check(columns.balance, "checkBalance needs columns.balance.");
  }

  const units = def.minorUnits;
  check(Number.isInteger(units) && (units as number) >= 0 && (units as number) <= 4, "minorUnits must be a whole number from 0 to 4.");
}
