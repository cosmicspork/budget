import { describe, expect, it } from "vitest";
import type { Definition } from "../src/parse/definition";
import { matchDefinition, parseFile } from "../src/parse/index";
import { unzip } from "../src/parse/unzip";
import type { ParsedRow } from "../src/types";
import { all, shape1, shape2, shape3, shape4, shape5 } from "./fixtures/definitions";
import csv1 from "./fixtures/shape-1.csv?raw";
import expected1 from "./fixtures/shape-1.expected.json";
import csv2 from "./fixtures/shape-2.csv?raw";
import expected2 from "./fixtures/shape-2.expected.json";
import csv3 from "./fixtures/shape-3.csv?raw";
import expected3 from "./fixtures/shape-3.expected.json";
import txt4 from "./fixtures/shape-4.txt?raw";
import expected4 from "./fixtures/shape-4.expected.json";
import zip5 from "./fixtures/shape-5.zip?inline";

const bytes = (text: string) => new TextEncoder().encode(text);
const zipBytes = () => Uint8Array.from(atob(zip5.slice(zip5.indexOf(",") + 1)), (c) => c.charCodeAt(0));

/** For cases about reading alone, where the balances are not meant to add up. */
const unchecked = (def: Definition): Definition => ({ ...def, checkBalance: undefined });

function rows(def: Definition, text: string): ParsedRow[] {
  const result = parseFile(def, bytes(text));
  if (!result.ok) throw new Error(result.reason);
  return result.rows;
}

function reason(def: Definition, text: string): string {
  const result = parseFile(def, bytes(text));
  if (result.ok) throw new Error("expected the file to be refused");
  return result.reason;
}

const shapes = [
  { def: shape1, filename: "shape-1.csv", text: csv1, expected: expected1 },
  { def: shape2, filename: "shape-2.csv", text: csv2, expected: expected2 },
  { def: shape3, filename: "shape-3.csv", text: csv3, expected: expected3 },
  { def: shape4, filename: "shape-4.txt", text: txt4, expected: expected4 },
];

describe("fixtures", () => {
  it.each(shapes)("parses $filename to its expected rows", ({ def, text, expected }) => {
    expect(rows(def, text)).toEqual(expected);
  });

  it("matches each fixture to its own definition and to no other", () => {
    const files = [
      ...shapes.map((s) => ({ def: s.def, name: s.filename, bytes: bytes(s.text) })),
      ...unzip(zipBytes()).map((f) => ({ def: shape5, ...f })),
    ];
    for (const file of files) {
      const matching = all.filter((def) => matchDefinition([def], file.name, file.bytes));
      expect(matching.map((d) => d.id), file.name).toEqual([file.def.id]);
      expect(matchDefinition(all, file.name, file.bytes)).toBe(file.def);
    }
  });

  it("matches nothing for a file it does not know, or binary bytes", () => {
    expect(matchDefinition(all, "x.csv", bytes("a,b\n1,2\n"))).toBeNull();
    expect(matchDefinition(all, "x.zip", zipBytes())).toBeNull();
  });

  it("unzips shape 5 and parses each inner file", () => {
    const files = unzip(zipBytes());
    expect(files.map((f) => f.name)).toEqual(["balance-eur.csv", "balance-gbp.csv"]);
    const [eur, gbp] = files.map((f) => {
      expect(matchDefinition(all, f.name, f.bytes)).toBe(shape5);
      const result = parseFile(shape5, f.bytes);
      if (!result.ok) throw new Error(result.reason);
      return result.rows;
    });
    expect(eur).toEqual([
      { date: "2026-12-02", amountMinor: 50000, description: "Money added", pending: false, id: "TX-0001", balanceMinor: 50000 },
      {
        date: "2026-12-03", amountMinor: -20000, description: "Converted EUR to GBP", pending: false, id: "TX-0002",
        balanceMinor: 30000, rate: 0.85, otherAmountMinor: 17000, otherCurrency: "GBP",
      },
      { date: "2026-12-03", amountMinor: -110, description: "Conversion fee", pending: false, id: "TX-0003", balanceMinor: 29890 },
    ]);
    expect(gbp!.map((r) => r.amountMinor)).toEqual([17000, -15000]);
  });
});

describe("amounts", () => {
  it("gives signed amounts for all three styles and honours flip", () => {
    expect(rows(shape2, csv2).map((r) => Math.sign(r.amountMinor))).toEqual([1, -1, -1, -1]);
    expect(rows(shape3, csv3).map((r) => Math.sign(r.amountMinor))).toEqual([-1, 1, -1]);
    const unflipped = rows({ ...shape1, amount: { style: "signed" } }, csv1);
    expect(unflipped.map((r) => r.amountMinor)).toEqual(rows(shape1, csv1).map((r) => -r.amountMinor));
    const flipped = rows(unchecked({ ...shape2, amount: { style: "debit-credit", flip: true } }), csv2);
    expect(flipped.map((r) => Math.sign(r.amountMinor))).toEqual([-1, 1, 1, 1]);
  });

  it("honours flip with the flag style", () => {
    const flipped = rows(unchecked({ ...shape3, amount: { ...shape3.amount, flip: true } }), csv3);
    expect(flipped.map((r) => r.amountMinor)).toEqual(rows(shape3, csv3).map((r) => -r.amountMinor));
  });

  it("refuses a flag that is neither the debit nor the credit value", () => {
    expect(reason(shape3, csv3.replace('"C",', '"D.",'))).toBe('Row 15: "D." is not a debit or credit flag of this file.');
    expect(rows(shape3, csv3.replace('"C",', '"c",'))).toEqual(expected3);
  });

  it("returns ok:false when a row has both debit and credit filled", () => {
    const text = csv2.replace('"$45.00",""', '"$45.00","$1.00"');
    expect(reason(shape2, text)).toMatch(/^Row 3: .*both/i);
  });

  it("returns ok:false for an amount that cannot be read, and for an empty flag", () => {
    expect(reason(shape1, csv1.replace("31.00", '"31,00"'))).toMatch(/^Row 3: .*31,00/);
    expect(reason(shape3, csv3.replace('"D",', '"",'))).toMatch(/^Row 14: /);
  });

  // Review Focus 2
  it("skips a row whose amount is blank or zero and keeps its neighbours' reference and balance intact", () => {
    for (const blank of ["", "0.00"]) {
      const text = csv2.replace('"INTEREST ADJUSTMENT","",""', `"INTEREST ADJUSTMENT","${blank}","${blank}"`);
      expect(rows(shape2, text)).toEqual(expected2);
    }
    expect(rows(shape4, txt4)).toEqual(expected4);
    expect(rows(shape1, csv1.replace("31.00", "0.00"))).toEqual(expected1.filter((r) => r.amountMinor !== -3100));
  });
});

describe("the other side of a conversion", () => {
  const header = "ID,Date,Details,Amount,Currency,Balance,Rate,Other amount,Other currency";
  const conversion = (amount: string, other: string, code: string) =>
    `${header}\nTX-9,03-12-2026,Converted,${amount},EUR,1,,${other},${code}\n`;

  it("takes its decimals from its own currency, not the account's", () => {
    expect(rows(shape5, conversion("-100.00", "15000", "JPY"))[0]!.otherAmountMinor).toBe(15000);
    expect(rows(shape5, conversion("-100.00", "12.345", "KWD"))[0]!.otherAmountMinor).toBe(12345);
    const whole: Definition = { ...shape5, minorUnits: 0 };
    expect(rows(whole, conversion("-15000", "170.50", "GBP"))[0]).toMatchObject({ amountMinor: -15000, otherAmountMinor: 17050 });
  });

  it("ignores the currency cell when there is no other amount", () => {
    for (const code of ["-", "GBP"]) {
      const [row] = rows(shape5, conversion("-1.10", "", code));
      expect(row).toMatchObject({ amountMinor: -110 });
      expect(row).not.toHaveProperty("otherCurrency");
    }
  });

  it("leaves the amount out when no currency is given, and refuses one that is not a code", () => {
    const [row] = rows(shape5, conversion("-100.00", "170.00", ""));
    expect(row).not.toHaveProperty("otherAmountMinor");
    expect(row).not.toHaveProperty("otherCurrency");
    expect(reason(shape5, conversion("-100.00", "170.00", "pounds"))).toBe('Row 2: "pounds" is not a currency code.');
  });
});

const header = "Date,Details,Debit,Credit,Reference,Balance";
const withOrder = (def: Definition, order: "oldest-first" | "newest-first"): Definition =>
  ({ ...def, checkBalance: { ...def.checkBalance!, order } });

describe("commas in a padded description", () => {
  /** The row read after an older one that leaves `opening`, so its amount can be checked. */
  const read = (opening: string, row: string, commas = "") => {
    const text = `${header}${commas}\n31/05/26,BEFORE,1.00,0.00,R0,${opening}${commas}\n${row}\n`;
    return rows(shape4, text).slice(1);
  };

  it("folds the surplus cells into the description, keeping the text between them", () => {
    expect(read("15.00", "01/06/26 ,A, B, C ,5.00 ,0.00 ,R1 ,10.00")).toEqual([
      { date: "2026-06-01", amountMinor: -500, description: "A, B, C", pending: false, reference: "R1", balanceMinor: 1000 },
    ]);
  });

  it("reads a blank last cell as the last column's value, with no shift", () => {
    expect(rows(unchecked(shape4), `${header}\n01/06/26,SHOP,250.00,0.00,0000611,\n`)).toEqual([
      { date: "2026-06-01", amountMinor: -25000, description: "SHOP", pending: false, reference: "0000611" },
    ]);
  });

  it("takes the header's trailing commas off the header and every row", () => {
    expect(read("4100.00", "01/06/26,REFUND FLAT, 4,0.00,900.00,0000611,5000.00,", ",")).toEqual([
      { date: "2026-06-01", amountMinor: 90000, description: "REFUND FLAT, 4", pending: false, reference: "0000611", balanceMinor: 500000 },
    ]);
    // Exactly the header's trailing cells are not a fold, so no check is needed.
    expect(rows(unchecked(shape4), `${header},,\n01/06/26,SHOP,5.00,0.00,R1,10.00,  , \n`)[0])
      .toMatchObject({ amountMinor: -500, balanceMinor: 1000 });
  });

  it("refuses a row without the trailing commas its header has", () => {
    const text = `${header},\n01/06/26,REFUND FLAT, 4,0.00,900.00,0000611,5000.00\n`;
    expect(reason(shape4, text)).toMatch(/^Row 2: .*comma/);
  });

  it("refuses a row with fewer cells than the header, even if the missing column is not read", () => {
    expect(reason(shape4, `${header}\n01/06/26,SHOP,5.00,0.00,R1\n`)).toMatch(/^Row 2: .*columns/);
    expect(reason(shape4, `${header},Note\n01/06/26,SHOP,5.00,0.00,R1,10.00\n`)).toMatch(/^Row 2: .*columns/);
  });

  it("refuses them without the balance check, even where the amount reads as zero", () => {
    const why = "Row 3 has a comma in its text. Turn on the balance check for this format so the row can be read safely.";
    for (const row of ["01/06/26,SHOP, UNIT 4,5.00,0.00,R1,10.00", "01/06/26,SHOP,1, 000.00,0.00,R1,10.00"]) {
      expect(reason(unchecked(shape4), `${header}\n01/06/26,BEFORE,1.00,0.00,R0,15.00\n${row}\n`)).toBe(why);
    }
  });

  it("refuses them on the oldest row, where no earlier balance confirms the amount", () => {
    const oldest = "01/06/26,SHOP, UNIT 4,1250.00,0.00,R1,8750.00";
    const next = "02/06/26,AFTER,10.00,0.00,R2,8740.00";
    const why = (row: number) =>
      `Row ${row} has a comma in its text and is the oldest row, so its amount cannot be checked. Export a wider date range.`;
    expect(reason(shape4, [header, oldest, next].join("\n"))).toBe(why(2));
    expect(reason(withOrder(shape4, "newest-first"), [header, next, oldest].join("\n"))).toBe(why(3));
    expect(reason(shape4, [header, oldest].join("\n"))).toBe(why(2));
  });

  it("refuses them when two cells look like one number with a thousands separator", () => {
    const why = "Row 3: a number seems to contain a thousands separator. This format cannot be read safely with grouped numbers.";
    const second = (row: string) => `${header}\n01/06/26,BEFORE,5.00,0.00,R0,234.56\n${row}\n`;
    for (const row of [
      "02/06/26,PAY,,2,000.00,,2,234.56",
      "02/06/26,SHOP,1,250.00,0.00,R1,8750.00",
      "02/06/26,SHOP,  -$1,250.00  ,0.00,R1,8750.00",
      "02/06/26,SHOP,1,00,001.00,0.00,R1,8750.00",
    ]) {
      expect(reason(shape4, second(row)), row).toBe(why);
      expect(reason(unchecked(shape4), second(row)), row).toBe(why);
    }
    const signed: Definition = {
      ...shape4, amount: { style: "signed" }, identity: "count",
      columns: { date: "Date", description: "Details", amount: "Amount", balance: "Balance" },
    };
    expect(reason(signed, "Date,Details,Amount,Balance\n01/06/26,BEFORE,-5.00,234.56\n02/06/26,PAY,2,002.00,2,236.56\n")).toBe(why);
    // Padding between the cells, or a longer run of digits, is not a separator.
    expect(read("15.00", "01/06/26,SHOP 4, 250,5.00,0.00,12,10.00")).toHaveLength(1);
    expect(read("15.00", "01/06/26,SHOP,4,2500,5.00,0.00,R1,10.00")).toHaveLength(1);
  });

  it("refuses them on a pending row, and next to an older row with no balance", () => {
    const def: Definition = { ...shape4, columns: { ...shape4.columns, status: "Status" }, pending: { pendingValue: "Pending" } };
    const text = (held: string, after: string) => [
      `${header},Status`,
      "01/06/26,BEFORE,100.00,0.00,R0,900.00,Posted",
      `01/06/26,${held},50.00,0.00,R1,,Pending`,
      `02/06/26,${after},10.00,0.00,R2,840.00,Posted`,
    ].join("\n");
    expect(rows(def, text("HELD", "AFTER"))).toHaveLength(3);
    expect(reason(def, text("HELD, UNIT 4", "AFTER"))).toMatch(/^Row 3 has a comma in its text and is pending/);
    expect(reason(def, text("HELD, UNIT 4", "AFTER").replace(",,Pending", ",850.00,Pending"))).toMatch(/^Row 3 .* is pending/);
    expect(reason(def, text("HELD", "AFTER, UNIT 4"))).toMatch(/^Row 4 has a comma in its text and the next older row has no balance/);
  });
});

describe("the running balance", () => {
  /** A padded row between two good ones; the balances are what the meant amounts give. */
  const between = (before: string, row: string, after: string) =>
    `${header}\n01/06/26,BEFORE,100.00,0.00,R0,${before}\n${row}\n02/06/26,AFTER,10.00,0.00,R2,${after}\n`;

  it("accepts a consistent file, with or without a comma in the middle row", () => {
    for (const details of ["SHOP", "SHOP, UNIT 4"]) {
      const text = between("10000.00", `01/06/26,${details},1250.00,0.00,R1,8750.00`, "8740.00");
      expect(rows(shape4, text).map((r) => [r.description, r.amountMinor]))
        .toEqual([["BEFORE", -10000], [details, -125000], ["AFTER", -1000]]);
    }
  });

  it("refuses an amount that was folded into the description", () => {
    const text = between("10000.00", "01/06/26,SHOP,1, 250.00,0.00,R1,8750.00", "8740.00");
    expect(reason(shape4, text)).toMatch(/^Row 3: the balance does not follow/);
  });

  it("refuses a split amount that reads as zero, on the newest row", () => {
    const lines = ["01/06/26,BEFORE,100.00,0.00,R0,10000.00", "02/06/26,SHOP,1, 000.00,0.00,R1,9000.00"];
    expect(reason(shape4, [header, ...lines].join("\n"))).toMatch(/^Row 3: the balance does not follow/);
    expect(reason(withOrder(shape4, "newest-first"), [header, ...lines.reverse()].join("\n")))
      .toMatch(/^Row 2: the balance does not follow/);
  });

  it("refuses a stray trailing comma, which leaves the row without a balance", () => {
    for (const reference of ["0000611", ""]) {
      const stray = `01/06/26,SHOP,5.00,0.00,${reference},10.00,`;
      expect(reason(shape4, between("15.00", stray, "0.00"))).toBe("Row 3 has no balance.");
      const last = `${header}\n01/06/26,BEFORE,100.00,0.00,R0,15.00\n${stray}\n`;
      expect(reason(shape4, last)).toBe("Row 3 has no balance.");
    }
  });

  it("lets a pending row go without a balance", () => {
    const def: Definition = { ...shape4, columns: { ...shape4.columns, status: "Status" }, pending: { pendingValue: "Pending" } };
    const text = [
      `${header},Status`,
      "01/06/26,BEFORE,100.00,0.00,R0,900.00,Posted",
      "01/06/26,HELD,50.00,0.00,R1,,Pending",
      "02/06/26,AFTER,10.00,0.00,R2,840.00,Posted",
    ].join("\n");
    expect(rows(def, text).map((r) => r.pending)).toEqual([false, true, false]);
    expect(reason(def, text.replace(",,Pending", ",,Posted"))).toBe("Row 3 has no balance.");
  });

  it("checks a posted row that moves no money, then leaves it out", () => {
    for (const zero of ["", "0.00"]) {
      const notice = (balance: string) => between("500.00", `01/06/26,NOTICE,${zero},${zero},R1,${balance}`, "490.00");
      expect(rows(shape4, notice("500.00")).map((r) => r.description)).toEqual(["BEFORE", "AFTER"]);
      expect(reason(shape4, notice("400.00"))).toMatch(/^Row 3: the balance does not follow/);
      expect(reason(shape4, notice(""))).toBe("Row 3 has no balance.");
      expect(rows(unchecked(shape4), notice(""))).toHaveLength(2);
    }
  });

  it("reads a card balance, which rises with spending, in the declared order only", () => {
    const card: Definition = { ...shape4, checkBalance: { direction: "owed", order: "oldest-first" } };
    const lines = ["01/06/26,SHOP,100.00,0.00,R0,600.00", "01/06/26,PAYMENT,0.00,250.00,R1,350.00"];
    const oldestFirst = [header, ...lines].join("\n");
    const newestFirst = [header, ...lines.reverse()].join("\n");
    expect(rows(card, oldestFirst)).toHaveLength(2);
    expect(rows(withOrder(card, "newest-first"), newestFirst)).toHaveLength(2);
    for (const [def, text] of [[card, newestFirst], [withOrder(card, "newest-first"), oldestFirst], [shape4, oldestFirst]] as const) {
      expect(reason(def, text)).toMatch(/balance does not follow/);
    }
  });

  it("refuses dates that run against the declared order, even where the balances fit", () => {
    const equal = [header, "01/06/26,A,5.00,0.00,R0,100.00", "02/06/26,B,5.00,0.00,R1,95.00"].join("\n");
    const swapped: Definition = { ...shape4, columns: { ...shape4.columns, debit: "Credit", credit: "Debit" } };
    expect(reason(withOrder(swapped, "newest-first"), equal)).toMatch(/^Row 3: the date is later than the row above.*newest-first/);
    const oneBack = [
      header, "01/06/26,A,5.00,0.00,R0,100.00", "03/06/26,B,5.00,0.00,R1,95.00",
      "02/06/26,C,5.00,0.00,R2,90.00", "04/06/26,D,5.00,0.00,R3,85.00",
    ].join("\n");
    expect(reason(shape4, oneBack)).toMatch(/^Row 4: the date is earlier than the row above.*oldest-first/);
    expect(rows(unchecked(shape4), oneBack)).toHaveLength(4);
  });

  it("counts rows from the top of the file when earlier rows were skipped", () => {
    expect(reason(shape2, csv2.replace('"$3,863.15"', '"$3,863.00"'))).toMatch(/^Row 6: /);
    expect(reason(shape3, csv3.replace('"1,00,001.00"', '"1,00,000.00"'))).toMatch(/^Row 15: /);
  });

  it("refuses debit and credit swapped, or a wrong flip", () => {
    const swapped: Definition = { ...shape4, columns: { ...shape4.columns, debit: "Credit", credit: "Debit" } };
    expect(reason(swapped, txt4)).toMatch(/balance does not follow/);
    const equal = `${header}\n01/06/26,SHOP,5.00,0.00,R0,100.00\n02/06/26,SHOP,5.00,0.00,R1,95.00\n`;
    expect(rows(shape4, equal)).toHaveLength(2);
    expect(reason(swapped, equal)).toMatch(/balance does not follow/);
    const flipped: Definition = { ...shape2, amount: { style: "debit-credit", flip: true } };
    expect(reason(flipped, csv2)).toMatch(/balance does not follow/);
  });
});

describe("rows that would be lost or shifted", () => {
  const csv: Definition = { ...shape4, table: { ...shape4.table, split: "csv" } };
  const head = "Date,Details,Debit,Credit,Balance,Reference";

  it("allows extra empty cells in a csv only when every row has the same number", () => {
    const before = "01/06/26,BEFORE,,1000.00,2000.00,";
    const same = `${head}\n${before},\n\n02/06/26,PAY,,2000.00,4000.00,,\n,,,\n`;
    expect(rows(csv, same).map((r) => r.amountMinor)).toEqual([100000, 200000]);
    expect(reason(csv, `${head}\n${before}\n02/06/26,PAY,,,2000.00,4000.00,\n`)).toMatch(/^Row 3: .*empty cells/);
    expect(reason(csv, `${head}\n${before},\n02/06/26,PAY,,2000.00,4000.00,\n`)).toMatch(/^Row 3: .*empty cells/);
  });

  it("refuses a file whose footer pattern matched a transaction", () => {
    const def: Definition = { ...shape4, table: { ...shape4.table, footerPattern: "TOTAL" } };
    const top = "Date,Details,Debit,Credit,Reference,Balance\n01/06/26,A,5.00,0.00,R0,100.00\n";
    const matched = `${top}02/06/26,TOTAL FUEL,5.00,0.00,R1,95.00\n`;
    expect(reason(def, matched)).toMatch(/^Row 3 .*footer pattern matched too early/);
    expect(reason(unchecked(def), matched)).toMatch(/^Row 3 .*footer pattern matched too early/);
    expect(reason(def, `${top}TOTAL\n02/06/26,B, C,5.00,0.00,R1,95.00\n`)).toMatch(/^Row 4 .*footer pattern matched too early/);
    expect(rows(def, `${top}TOTAL,,5.00,0.00,,95.00\nPrinted\n03/06/26\n`)).toHaveLength(1);
  });
});

describe("pending", () => {
  it("marks pending rows from the status column", () => {
    expect(rows(shape1, csv1).map((r) => r.pending)).toEqual([true, false, false, false, false]);
  });
});

describe("the encoding of a file", () => {
  // "CAFÉ OLÉ" and an amount with a pound or euro sign.
  const text = (sign: string) => ["Date,Description,Amount,Status", `2026-12-01,CAF\u00c9 OL\u00c9,${sign}4.50,Posted`].join("\n");
  const expected = [{ date: "2026-12-01", amountMinor: -450, description: "CAF\u00c9 OL\u00c9", pending: false }];

  it("is read as UTF-8 where it is that", () => {
    expect(matchDefinition(all, "a.csv", bytes(text("\u20ac")))).toBe(shape1);
    expect(rows(shape1, text("\u20ac"))).toEqual(expected);
  });

  it("is read as windows-1252 where it is not UTF-8", () => {
    for (const [sign, byte] of [["\u20ac", 0x80], ["\u00a3", 0xa3]] as const) {
      const single = Uint8Array.from(text(sign), (c) => (c === sign ? byte : c.charCodeAt(0)));
      expect(matchDefinition(all, "a.csv", single), sign).toBe(shape1);
      expect(parseFile(shape1, single), sign).toEqual({ ok: true, rows: expected });
    }
  });

  it("recognises a UTF-8 file though its first 4 KB end inside a character", () => {
    const marked: Definition = { ...shape1, recognise: { textPattern: "\u00c9" } };
    for (const padding of [0, 1]) {
      const long = `\u00c9${"x".repeat(padding)}${"\u20ac".repeat(3000)}`;
      expect(matchDefinition([marked], "a.csv", bytes(long)), String(padding)).toBe(marked);
    }
  });
});

describe("what a pattern is run against", () => {
  const head = "Date,Description,Amount,Status";

  it("is the first 500 characters of a row for the footer", () => {
    const def = (footerPattern: string): Definition => ({ ...shape1, table: { ...shape1.table, footerPattern } });
    const file = (length: number) => `${head}\n2026-12-01,SHOP,1.00,Posted\n${"x".repeat(length)}END`;
    expect(rows(def("END"), file(497))).toHaveLength(1);
    expect(reason(def("END"), file(498))).toMatch(/^Row 3/);
  });

  it("is the last 255 characters of a file name, which keeps its ending", () => {
    const named: Definition = { ...shape1, recognise: { filenamePattern: "^START|\\.csv$" } };
    expect(matchDefinition([named], `${"x".repeat(300)}.csv`, bytes(head))).toBe(named);
    expect(matchDefinition([named], `START${"x".repeat(300)}.txt`, bytes(head))).toBeNull();
  });
});

describe("refusals", () => {
  it("returns ok:false with the row number when a date does not parse", () => {
    const text = csv1.replace("2026-12-20", "2026-12-40");
    expect(reason(shape1, text)).toBe('Row 4: "2026-12-40" is not a date in the form YYYY-MM-DD.');
  });

  it("says which column is missing", () => {
    expect(reason(shape2, csv2.replace('"Balance"', '"Total"'))).toContain('"Balance"');
  });

  it("refuses a file without the table, a binary file and an unclosed quote", () => {
    expect(reason(shape1, "a,b\n1,2\n")).toMatch(/header/);
    expect(reason(shape1, "PK\u0003\u0004\u0000\u0000")).toMatch(/not a text file/);
    expect(reason(shape1, csv1.replace('TABLE 6",', "TABLE 6,"))).toMatch(/quote/);
    const strays = 'Date,Description,Amount,Status\n2026-12-01,"A,1.00,Posted\n2026-12-02,"B,2.00,Posted\n';
    expect(reason(shape1, strays)).toMatch(/quote/);
  });

  it("refuses a row with too few or too many columns", () => {
    expect(reason(shape1, csv1 + "2026-12-01,CUT OFF\n")).toMatch(/^Row 7: .*columns/);
    expect(reason(shape1, csv1 + "2026-12-01,A,B,4.00,Posted\n")).toMatch(/^Row 7: .*columns/);
  });
});

// Review Focus 1
describe("untidy files", () => {
  it.each(shapes)("parses the same rows from $filename with a byte-order mark, CRLF endings and trailing blank lines", (s) => {
    const untidy = "\uFEFF" + s.text.replace(/\n/g, "\r\n") + "\r\n\r\n   \r\n,,,\r\n\r\n";
    expect(rows(s.def, untidy)).toEqual(s.expected);
    expect(matchDefinition(all, s.filename, bytes(untidy))).toBe(s.def);
  });

  it("keeps a quoted newline the same with either line ending", () => {
    const text = csv1.replace("TABLE 6", "TABLE\n6");
    expect(rows(shape1, text.replace(/\n/g, "\r\n"))).toEqual(rows(shape1, text));
    expect(rows(shape1, text)[1]!.description).toBe("LANTERN NOODLE HOUSE, TABLE\n6");
  });
});
