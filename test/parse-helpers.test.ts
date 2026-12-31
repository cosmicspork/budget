import { describe, expect, it } from "vitest";
import { checkRunningBalance } from "../src/parse/balance";
import { parseDate } from "../src/parse/dates";
import { validateDefinition, type Definition } from "../src/parse/definition";
import { parseNumber } from "../src/parse/numbers";
import { recognises } from "../src/parse/recognise";
import { splitRows } from "../src/parse/rows";
import { findTable } from "../src/parse/table";
import { payeeKey } from "../src/rules/payee";
import docs from "../docs/definitions.md?raw";
import { all, shape1, shape2, shape3, shape5 } from "./fixtures/definitions";

describe("parseNumber", () => {
  it("reads both digit groupings, symbols and signs into minor units", () => {
    expect(parseNumber("1,00,001.00", 2)).toBe(10000100);
    expect(parseNumber("$2,003.40", 2)).toBe(200340);
    expect(parseNumber("-185.48", 2)).toBe(-18548);
    expect(parseNumber("-$5", 2)).toBe(-500);
    expect(parseNumber("1500", 0)).toBe(1500);
    expect(parseNumber("12.500", 2)).toBe(1250);
  });

  it("gives null for blank and for what it cannot read exactly", () => {
    expect(parseNumber("  ", 2)).toBeNull();
    for (const bad of ["abc", "1,5", "12,34.00", "1.005", "1.2.3", "-", "$", "1e3"]) {
      expect(parseNumber(bad, 2), bad).toBeNull();
    }
  });
});

describe("parseDate", () => {
  it("follows the named format", () => {
    expect(parseDate("29-12-2026 20:12:18", "DD-MM-YYYY HH:mm:ss")).toBe("2026-12-29");
    expect(parseDate("08/06/26", "DD/MM/YY")).toBe("2026-06-08");
    expect(parseDate("11/30/2026", "MM/DD/YYYY")).toBe("2026-11-30");
    expect(parseDate("29/02/2028", "DD/MM/YYYY")).toBe("2028-02-29");
  });

  it("refuses impossible dates and text in another shape", () => {
    expect(parseDate("31/02/2026", "DD/MM/YYYY")).toBeNull();
    expect(parseDate("2026-12-01", "DD/MM/YYYY")).toBeNull();
    expect(parseDate("01/13/2026", "DD/MM/YYYY")).toBeNull();
    expect(parseDate("01-12-2026 25:00:00", "DD-MM-YYYY HH:mm:ss")).toBeNull();
    expect(parseDate("01.12.2026x", "DD.MM.YYYY")).toBeNull();
  });
});

describe("splitRows", () => {
  it("handles quoted commas, quoted newlines and doubled quotes", () => {
    expect(splitRows('a,"b,c","d\ne"\r\n', "csv")).toEqual([["a", "b,c", "d\ne"]]);
    expect(splitRows('"say ""hi""",2', "csv")).toEqual([['say "hi"', "2"]]);
  });

  it("trims padded columns", () => {
    expect(splitRows(" 08/06/26  ,SOME TEXT      ,  20.00 \n", "padded-csv"))
      .toEqual([["08/06/26", "SOME TEXT", "20.00"]]);
  });

  it("keeps blank lines in the middle, for row numbers, and drops them at the end", () => {
    expect(splitRows("\na\n\nb\n\n  \n", "csv")).toEqual([[""], ["a"], [""], ["b"]]);
  });

  it("refuses text after a closing quote, so a stray quote cannot swallow rows", () => {
    expect(() => splitRows('2026-12-01,"A,1.00,Posted\n2026-12-02,"B,2.00,Posted\n', "csv")).toThrow(/quote/);
    expect(() => splitRows('"a"b,c\n', "csv")).toThrow(/quote/);
    expect(splitRows('"a" ,"b"\t\n"c" ', "csv").map((r) => r.map((c) => c.trim()))).toEqual([["a", "b"], ["c"]]);
  });

  it("refuses a quote that is never closed", () => {
    expect(() => splitRows('a,"b\nc,d\n', "csv")).toThrow(/quote/);
  });
});

describe("findTable", () => {
  const rows = [["Title"], [""], ["Date", "What"], ["1", "x"], ["Notes"], ["more"]];

  it("skips the preamble and stops at the footer", () => {
    expect(findTable(rows, ["Date", "What"], "^Notes")).toEqual({ header: ["Date", "What"], body: [["1", "x"]] });
  });

  it("gives null when no row holds every name", () => {
    expect(findTable(rows, ["Date", "Amount"])).toBeNull();
  });
});

describe("checkRunningBalance", () => {
  const amounts = [500, -200, -100, 300];
  const row = (amountMinor: number, balanceMinor?: number) =>
    ({ date: "2026-12-01", amountMinor, description: "x", pending: balanceMinor === undefined, balanceMinor });
  /** Oldest first, starting from 1000. */
  const account = (direction: "held" | "owed") => {
    let balance = 1000;
    return amounts.map((amount) => row(amount, balance += direction === "held" ? amount : -amount));
  };

  const oldestFirst = { direction: "held", order: "oldest-first" } as const;
  const newestFirst = { direction: "held", order: "newest-first" } as const;

  it.each(["held", "owed"] as const)("accepts a %s balance only as that direction and in the declared order", (direction) => {
    const other = direction === "held" ? "owed" : "held";
    const oldest = account(direction);
    const newest = [...oldest].reverse();
    for (const [rows, order, wrong] of [[oldest, "oldest-first", "newest-first"], [newest, "newest-first", "oldest-first"]] as const) {
      expect(checkRunningBalance(rows, { direction, order })).toEqual({ ok: true });
      expect(checkRunningBalance(rows, { direction, order: wrong }).ok).toBe(false);
      expect(checkRunningBalance(rows, { direction: other, order }).ok).toBe(false);
    }
  });

  it("names the row whose balance does not follow from the next older one", () => {
    const altered = (rows: ReturnType<typeof account>) =>
      rows.map((r, i) => (i === 2 ? { ...r, amountMinor: r.amountMinor + 1 } : r));
    expect(checkRunningBalance(altered(account("held")), oldestFirst)).toEqual({ ok: false, index: 2 });
    expect(checkRunningBalance(altered(account("held").reverse()), newestFirst)).toEqual({ ok: false, index: 2 });
  });

  it("carries the amounts of rows without a balance to the next row that has one", () => {
    const oldest = [row(500, 1500), row(-200), row(-100), row(300, 1500)];
    expect(checkRunningBalance(oldest, oldestFirst)).toEqual({ ok: true });
    expect(checkRunningBalance([...oldest].reverse(), newestFirst)).toEqual({ ok: true });
    expect(checkRunningBalance([row(-50), ...oldest, row(-70)], oldestFirst)).toEqual({ ok: true });
    expect(checkRunningBalance([row(500, 1500), row(-200), row(300, 1850)], oldestFirst)).toEqual({ ok: false, index: 2 });
  });

  it("accepts fewer than two balances", () => {
    expect(checkRunningBalance([], oldestFirst)).toEqual({ ok: true });
    expect(checkRunningBalance([row(5), row(6, 1), row(7)], newestFirst)).toEqual({ ok: true });
  });
});

describe("validateDefinition", () => {
  it("accepts every fixture definition", () => {
    for (const def of all) expect(validateDefinition(def)).toEqual({ ok: true, definition: def });
  });

  it("accepts the worked example in the docs, which is the shape 1 definition", () => {
    const json = docs.match(/```json\n([\s\S]*?)```/)?.[1];
    expect(JSON.parse(json!)).toEqual(shape1);
  });

  it.each<[string, unknown]>([
    ["not an object", null],
    ["a missing name", { ...shape1, name: "" }],
    ["nothing to recognise it by", { ...shape1, recognise: {} }],
    ["a bad pattern", { ...shape1, recognise: { textPattern: "(" } }],
    ["a payee pattern with no group", { ...shape3, payeePattern: "^PAY" }],
    ["an unknown split", { ...shape1, table: { headerIncludes: ["Date"], split: "tabs" } }],
    ["a date format without a year", { ...shape1, date: "DD/MM" }],
    ["a signed amount with no amount column", { ...shape1, columns: { date: "Date", description: "Description", status: "Status" } }],
    ["debit and credit without both columns", { ...shape2, columns: { date: "Date", description: "Description", debit: "Withdrawals", balance: "Balance" } }],
    ["a flag style with no debit flag", { ...shape3, amount: { style: "flag" } }],
    ["a flag style with no credit flag", { ...shape3, amount: { style: "flag", debitFlag: "D" } }],
    ["the same flag for both directions", { ...shape3, amount: { style: "flag", debitFlag: "D", creditFlag: "d" } }],
    ["a column name with a space around it", { ...shape1, columns: { ...shape1.columns, date: "Date " } }],
    ["another amount with no currency column", { ...shape5, columns: { id: "ID", date: "Date", description: "Details", amount: "Amount", otherAmount: "Other amount" } }],
    ["a balance check with no balance column", { ...shape1, checkBalance: { direction: "held", order: "oldest-first" } }],
    ["a balance check that is not an object", { ...shape2, checkBalance: "held" }],
    ["a balance check with no order", { ...shape2, checkBalance: { direction: "held" } }],
    ["a balance check with an unknown direction", { ...shape2, checkBalance: { direction: "up", order: "oldest-first" } }],
    ["a balance check with an unknown order", { ...shape2, checkBalance: { direction: "held", order: "either" } }],
    ["a balance check with an unknown setting", { ...shape2, checkBalance: { direction: "held", order: "oldest-first", strict: true } }],
    ["another currency with no amount column", { ...shape5, columns: { id: "ID", date: "Date", description: "Details", amount: "Amount", balance: "Balance", otherCurrency: "Other currency" } }],
    ["identity by a column it does not name", { ...shape1, identity: "reference" }],
    ["pending without a status column", { ...shape2, pending: { pendingValue: "Pending" } }],
    ["a misspelt setting", { ...shape1, amount: { style: "signed", flipped: true } }],
    ["a currency column with no name", { ...shape1, columns: { ...shape1.columns, currency: "" } }],
    ["fractional minor units", { ...shape1, minorUnits: 1.5 }],
  ])("refuses %s with a reason", (_label, value) => {
    const result = validateDefinition(value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toBe("");
  });
});

describe("the bounds on a pattern", () => {
  const reason = (source: string, make = (textPattern: string): unknown => ({ ...shape1, recognise: { textPattern } })) => {
    const result = validateDefinition(make(source));
    return result.ok ? null : result.reason;
  };

  it("accepts the patterns a format needs", () => {
    for (const source of [
      "^Account statement$", "(?:POS|CARD) PAYMENT", "^PAY/([^/]+)/", "\\d{4}-\\d{2}", "\\d{2}/\\d{2}/\\d{4}", "(?:abc)+", "(?:abc){3}", "(?<n>ab)+", "(?:x[*+?]y)+",
      "^Total,.*,", "^REF ?\\d+ .*$", "a+?b+?", "(?=ab){2}", "x{,3}{",
      "[(+*|]+", "\\(a+\\)+", "(a|b)?", "(\\w+) x", "a{2,}", "([)+]x)+", "\\\\1", "x".repeat(200),
    ]) expect(reason(source), source).toBeNull();
    expect(validateDefinition({ ...shape1, payeePattern: "^(?:CARD|POS) (.+?) \\d+$" }).ok).toBe(true);
  });

  it("refuses one longer than 200 characters", () => {
    expect(reason("x".repeat(201))).toBe("recognise.textPattern must be at most 200 characters.");
  });

  it("refuses a reference back to a group, and a look behind", () => {
    for (const source of ["(a)\\1", "(a)(b)\\2x", "(?<n>a)\\k<n>"]) expect(reason(source), source).toMatch(/refers back to a group/);
    for (const source of ["(?<=a)b", "(?<!a)b"]) expect(reason(source), source).toMatch(/looks behind/);
  });

  it("refuses a repeated group that holds a repeat or a choice", () => {
    for (const source of ["(a+)+", "(a|aa)*", "(a*)*$", "(?:a+b)+", "((a+)b)+", "(x(a|b)y)*", "(a{2})+", "(a+){2,}", "(?:[)]a+)+", "(a+)+?",
      "(a+){9}x", "(a+){9}$", "^(a|a){1,50}$", "^(aa?)+$", "(aa?)+$", "(a?){20}", "((?:ab)?)+", "(?:\\d{2}/){2}\\d{4}", "(?:a??b)*"]) {
      expect(reason(source), source).toMatch(/repeats a group that itself holds a repeat or a choice/);
    }
  });

  it("refuses more than two repeats without an end", () => {
    for (const source of [".*.*.*x", "(.+)/(.+)/(.+)/x", "a+b*c{2,}", "(a+)(b+)(c+)", "a*?b*?c*?"]) {
      expect(reason(source), source).toMatch(/more than two repeats without an upper limit/);
    }
  });

  it("holds for all four patterns", () => {
    expect(reason("(a+)+", (filenamePattern) => ({ ...shape1, recognise: { filenamePattern } }))).toMatch(/^recognise\.filenamePattern/);
    expect(reason("(a+)+", (footerPattern) => ({ ...shape1, table: { ...shape1.table, footerPattern } }))).toMatch(/^table\.footerPattern/);
    expect(reason("(a+)+", (payeePattern) => ({ ...shape1, payeePattern }))).toMatch(/^payeePattern/);
  });

  // The slowest of what is accepted, on the longest text that a pattern is given.
  it.each([".*x", ".*.*x", "(.+)/(.+)/x", "^.*.*x$", "a+a+$", "(?:aa)*a*b"])("runs %s quickly on the worst text", (source) => {
    const def: Definition = {
      ...shape1, recognise: { textPattern: source, filenamePattern: source }, table: { ...shape1.table, footerPattern: source },
      payeePattern: `(${source})`,
    };
    expect(validateDefinition(def)).toMatchObject({ ok: true });
    for (const text of ["a".repeat(4096), "/".repeat(4096)]) {
      const timed = (work: () => unknown) => {
        const from = performance.now();
        work();
        expect(performance.now() - from).toBeLessThan(1000);
      };
      timed(() => recognises({ ...def, recognise: { textPattern: source } }, "a.csv", text));
      timed(() => recognises({ ...def, recognise: { filenamePattern: source } }, text.replaceAll("/", "-"), ""));
      timed(() => findTable([shape1.table.headerIncludes, [text]], shape1.table.headerIncludes, source));
      timed(() => payeeKey(text, def.payeePattern));
    }
  });
});

describe("the text pattern", () => {
  const holds = (textPattern: string, head: string) => recognises({ ...shape1, recognise: { textPattern } }, "a.csv", head);

  it("is held against one line at a time", () => {
    expect(holds("^Account statement$", "Bank\r\nAccount statement\r\nDate")).toBe(true);
    expect(holds("^statement", "Account statement\n")).toBe(false);
    expect(holds("Bank[^x]*Date", "Bank\nAccount\nDate")).toBe(false);
  });

  it("sees the first 500 characters of each line", () => {
    expect(holds("END", `${" ".repeat(497)}END`)).toBe(true);
    expect(holds("END", `${" ".repeat(498)}END`)).toBe(false);
    expect(holds("END", `${" ".repeat(498)}END\nEND`)).toBe(true);
  });
});
