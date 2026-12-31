import type { Definition } from "./definition";
import { parseNumber } from "./numbers";

/**
 * A row's signed amount in minor units: negative is money leaving the account.
 * Zero when the row moves no money. `cell` reads a column of the row by name.
 * Throws with a reason when the amount cannot be told.
 */
export function signedAmount(def: Definition, cell: (column: string) => string): number {
  const read = (column: string): number => {
    const text = cell(column);
    if (text === "") return 0;
    const value = parseNumber(text, def.minorUnits);
    if (value === null) throw new Error(`"${text}" is not an amount.`);
    return value;
  };

  let value: number;
  if (def.amount.style === "debit-credit") {
    const debit = read(def.columns.debit!);
    const credit = read(def.columns.credit!);
    if (debit !== 0 && credit !== 0) throw new Error("Both the debit and the credit column are filled.");
    value = credit - debit;
  } else {
    value = read(def.columns.amount!);
    if (def.amount.style === "flag" && value !== 0) {
      const flag = cell(def.columns.flag!);
      const is = (expected: string): boolean => flag.toLowerCase() === expected.toLowerCase();
      if (is(def.amount.debitFlag!)) value = -value;
      else if (!is(def.amount.creditFlag!)) throw new Error(`"${flag}" is not a debit or credit flag of this file.`);
    }
  }
  return def.amount.flip && value !== 0 ? -value : value;
}
