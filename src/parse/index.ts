import type { ParsedRow, ParseResult } from "../types";
import { signedAmount } from "./amount";
import { checkRunningBalance } from "./balance";
import { parseDate } from "./dates";
import { decodeHead, decodeText } from "./decode";
import type { Definition } from "./definition";
import { parseNumber } from "./numbers";
import { recognises } from "./recognise";
import { paddedCells, splitRows } from "./rows";
import { findTable } from "./table";

/** A pattern is never run against more of a file than this. */
const HEAD_BYTES = 4096;

/** The first definition that recognises the file, from its name and first 4 KB. */
export function matchDefinition(defs: Definition[], filename: string, bytes: Uint8Array): Definition | null {
  return matchDefinitions(defs, filename, bytes)[0] ?? null;
}

/** Every definition that recognises the file. Two may, when one bank's exports share a header. */
export function matchDefinitions(defs: Definition[], filename: string, bytes: Uint8Array): Definition[] {
  const head = decodeHead(bytes, HEAD_BYTES);
  if (head.includes("\0")) return [];
  return defs.filter((def) => recognises(def, filename, head));
}

/** Every row of the file, or the reason none of it can be imported. */
export function parseFile(def: Definition, bytes: Uint8Array): ParseResult {
  try {
    return { ok: true, rows: readRows(def, decodeText(bytes)) };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

function readRows(def: Definition, text: string): ParsedRow[] {
  if (text.includes("\0")) throw new Error("This is not a text file.");
  const all = splitRows(text, def.table.split);
  const table = findTable(all, def.table.headerIncludes, def.table.footerPattern);
  if (!table) {
    throw new Error(`No header row with ${def.table.headerIncludes.map((n) => `"${n}"`).join(", ")} was found.`);
  }

  const header = table.header.map((name) => name.trim());
  const at = new Map<string, number>();
  for (const name of Object.values(def.columns)) {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`The file has no column named "${name}".`);
    at.set(name, index);
  }
  // Row numbers count from 1 at the top of the file, as a spreadsheet shows them.
  const first = all.indexOf(table.header) + 2;
  checkFooter(def, header, at, all.slice(first - 1 + table.body.length), first + table.body.length);
  const fit = def.table.split === "csv"
    ? fitCsv(header, at, table.body)
    : fitPadded(header, at.get(def.columns.description)!, paddedCells(text).slice(first - 1));

  const read = table.body.flatMap((split, i): ReadRow[] => {
    if (split.every((cell) => cell.trim() === "")) return [];
    try {
      const { cells, folded } = fit(split, i);
      return [{ row: readRow(def, (column) => cells[at.get(column)!]!.trim()), number: first + i, folded }];
    } catch (error) {
      throw new Error(`Row ${first + i}: ${(error as Error).message}`);
    }
  });

  checkAmounts(def, read);
  // Only now: until the check has passed, a zero may be a misread amount.
  return read.map(({ row }) => row).filter((row) => row.amountMinor !== 0);
}

/**
 * Throws if a row from the footer on reaches the last column that is read and
 * has a date where the table has one. `rest` starts at the row the pattern matched.
 */
function checkFooter(def: Definition, header: string[], at: Map<string, number>, rest: string[][], first: number): void {
  const date = at.get(def.columns.date)!;
  const needed = Math.max(...at.values()) + 1;
  const early = rest.findIndex((cells) => cells.length >= needed
    // Counted from the end too: a comma in the description may come before the date.
    && [cells[date], cells.at(date - header.length)].some((cell) => cell !== undefined && parseDate(cell.trim(), def.date) !== null));
  if (early >= 0) {
    throw new Error(`Row ${first + early} looks like a transaction, but the table had already ended. `
      + "This format's footer pattern matched too early.");
  }
}

/** `folded`: extra cells were joined into the description, which is a guess. */
type ReadRow = { row: ParsedRow; number: number; folded: boolean };

/** Throws unless the balances bear out the amounts, and every folded row's amount above all. */
function checkAmounts(def: Definition, read: ReadRow[]): void {
  const check = def.checkBalance;
  if (!check) {
    const guess = read.find(({ folded }) => folded);
    if (!guess) return;
    throw new Error(`Row ${guess.number} has a comma in its text. `
      + "Turn on the balance check for this format so the row can be read safely.");
  }

  // Before the rest, which relies on knowing which row is older.
  read.slice(1).forEach(({ row, number }, i) => {
    const above = read[i]!.row.date;
    if (check.order === "oldest-first" ? row.date >= above : row.date <= above) return;
    throw new Error(`Row ${number}: the date is ${row.date < above ? "earlier" : "later"} than the row above, `
      + `but this format is declared ${check.order}.`);
  });

  read.forEach(({ row, number, folded }, i) => {
    // A misread row often loses its balance, so only a pending row may lack one.
    if (!row.pending && row.balanceMinor === undefined) throw new Error(`Row ${number} has no balance.`);
    if (!folded) return;
    const comma = `Row ${number} has a comma in its text and`;
    if (row.pending) {
      throw new Error(`${comma} is pending, so its amount cannot be checked. Export the file again once it has posted.`);
    }
    const older = read[check.order === "oldest-first" ? i - 1 : i + 1];
    if (!older) {
      throw new Error(`${comma} is the oldest row, so its amount cannot be checked. Export a wider date range.`);
    }
    if (older.row.balanceMinor === undefined) {
      throw new Error(`${comma} the next older row has no balance, so its amount cannot be checked. `
        + "Export the file again once that row has posted.");
    }
  });

  const balance = checkRunningBalance(read.map(({ row }) => row), check);
  if (!balance.ok) {
    throw new Error(`Row ${read[balance.index]!.number}: the balance does not follow from the amounts. `
      + "An amount or a column in this row, or in a nearby row, was probably read wrongly, "
      + "or this format's balance check names the wrong direction or order.");
  }
}

/** Lines a body row up with the header, or throws; `i` is its place in the body. */
type Fit = (cells: string[], i: number) => { cells: string[]; folded: boolean };

const WRONG_WIDTH = "The row has the wrong number of columns.";

function fitCsv(header: string[], at: Map<string, number>, body: string[][]): Fit {
  const needed = Math.max(...at.values()) + 1;
  const extra = (cells: string[]): number => Math.max(0, cells.length - header.length);
  const usual = extra(body.find((cells) => cells.some((cell) => cell.trim() !== "")) ?? []);
  return (cells) => {
    // A comma that should have been quoted shifts every later column.
    if (cells.length < needed || cells.slice(header.length).some((cell) => cell.trim() !== "")) {
      throw new Error(WRONG_WIDTH);
    }
    // Empty extra cells are harmless on every row, but on one row mean a shift.
    if (extra(cells) !== usual) {
      throw new Error("the row does not end with the same number of empty cells as the first row. "
        + "A comma in its text may need quotes.");
    }
    return { cells, folded: false };
  };
}

/**
 * Padded text has no quoting, so a comma in the description makes extra cells.
 * The cells on either side are taken by position from each end and the rest is
 * rejoined as the description. Nothing at the end of a row is ever ignored,
 * beyond the empty cells that the header line itself ends with.
 */
function fitPadded(header: string[], description: number, untrimmed: string[][]): Fit {
  let width = header.length;
  while (width > 0 && header[width - 1] === "") width--;
  const commas = header.length - width;

  return (_, i) => {
    const row = [...untrimmed[i]!];
    if (commas > 0) {
      const tail = row.splice(-commas);
      if (tail.length < commas || tail.some((cell) => cell.trim() !== "")) {
        throw new Error("The row does not end with the empty columns (trailing commas) that the header line has.");
      }
    }
    if (row.length < width) throw new Error(WRONG_WIDTH);
    const surplus = row.length - width;
    if (surplus > 0 && hasGroupedNumber(row)) {
      throw new Error("a number seems to contain a thousands separator. This format cannot be read safely with grouped numbers.");
    }
    row.splice(description, surplus + 1, row.slice(description, description + surplus + 1).join(","));
    return { cells: row, folded: surplus > 0 };
  };
}

/** Whether neighbouring cells, with no padding between them, look like one number such as 1,250.00 or 1,00,001.00. */
function hasGroupedNumber(cells: string[]): boolean {
  const starts = /^\s*[+-]?\s*\p{Sc}?\s*[+-]?\d{1,3}$/u;
  const thousand = /^\d{3}(?!\d)/;
  return cells.some((cell, i) => {
    const next = cells[i + 1] ?? "";
    return starts.test(cell) && (thousand.test(next) || (/^\d{2}$/.test(next) && thousand.test(cells[i + 2] ?? "")));
  });
}

/** One row. One that moves no money has the amount 0 and only what the balance check needs. */
function readRow(def: Definition, cell: (column: string) => string): ParsedRow {
  const { columns } = def;
  const optional = (column: string | undefined): string | undefined =>
    (column === undefined ? "" : cell(column)) || undefined;
  const amountIn = (column: string | undefined, decimals = def.minorUnits): number | undefined => {
    const text = optional(column);
    if (text === undefined) return undefined;
    const value = parseNumber(text, decimals);
    if (value === null) throw new Error(`"${text}" is not an amount.`);
    return value;
  };

  const dateText = cell(columns.date);
  const date = parseDate(dateText, def.date);
  if (date === null) throw new Error(`"${dateText}" is not a date in the form ${def.date}.`);
  const amountMinor = signedAmount(def, cell);
  const row: ParsedRow = {
    date,
    amountMinor,
    description: cell(columns.description),
    pending: def.pending !== undefined
      && cell(columns.status!).toLowerCase() === def.pending.pendingValue.toLowerCase(),
  };
  if (amountMinor === 0 && !def.checkBalance) return row;
  const balanceMinor = amountIn(columns.balance);
  if (balanceMinor !== undefined) row.balanceMinor = balanceMinor;
  if (amountMinor === 0) return row;

  const currency = optional(columns.currency)?.toUpperCase();
  if (currency !== undefined) row.currency = currency;
  const id = optional(columns.id);
  const reference = optional(columns.reference);
  // Read only beside an amount, and needed to count that amount in minor units.
  const otherCurrency = optional(columns.otherAmount) === undefined ? undefined : optional(columns.otherCurrency);
  const otherAmountMinor = otherCurrency === undefined
    ? undefined
    : amountIn(columns.otherAmount, currencyDecimals(otherCurrency));
  const rateText = optional(columns.rate);
  if (id !== undefined) row.id = id;
  if (reference !== undefined) row.reference = reference;
  if (otherAmountMinor !== undefined) row.otherAmountMinor = otherAmountMinor;
  if (otherCurrency !== undefined) row.otherCurrency = otherCurrency;
  if (rateText !== undefined) row.rate = readRate(rateText);
  return row;
}

/** Decimal places of an ISO 4217 code; 2 for a well-formed code that is not known. */
export function currencyDecimals(code: string): number {
  if (!/^[A-Za-z]{3}$/.test(code)) throw new Error(`"${code}" is not a currency code.`);
  return new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
}

function readRate(text: string): number {
  const rate = /^\d[\d,]*(\.\d+)?$/.test(text) ? Number(text.replaceAll(",", "")) : 0;
  if (!(rate > 0)) throw new Error(`"${text}" is not an exchange rate.`);
  return rate;
}
