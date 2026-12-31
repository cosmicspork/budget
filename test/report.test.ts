import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runMatching } from "../src/api/transfers";
import { dashboard, type Dashboard } from "../src/report/dashboard";
import { nextMonth } from "../src/report/next-month";
import { convert, monthRate } from "../src/report/rate";
import { plain, type Rows } from "./fixtures/transfers";
import { accessToken, asMember, ORIGIN } from "./helpers";

const sam = asMember("sam@example.test");
const household = () => env.HOUSEHOLD.getByName("household");
const inside = <T>(work: (sql: SqlStorage, storage: DurableObjectStorage) => T): Promise<T> =>
  runInDurableObject(household(), (_instance, state) => work(state.storage.sql, state.storage));

// ---- seeding the database directly -------------------------------------------

const EUR_GBP = { primary: "EUR", secondary: "GBP" };

function set(sql: SqlStorage, key: string, value: unknown): void {
  sql.exec("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", key, JSON.stringify(value));
}

/** Account 1 keeps euros and account 2 the second currency. */
function accounts(sql: SqlStorage, second = "GBP"): void {
  for (const [id, name, currency] of [[1, "Everyday", "EUR"], [2, "Abroad", second]] as const) {
    sql.exec("INSERT INTO accounts (id, name, owner_email, currency, kind) VALUES (?, ?, 'sam@example.test', ?, 'current')",
      id, name, currency);
    sql.exec(
      `INSERT INTO uploads (id, account_id, filename, sha256, by_email, at, imported, from_date, to_date)
       VALUES (?, ?, ?, 'x', 'sam@example.test', '2026-12-31', 1, '2026-09-01', '2026-12-31')`, id, id, `${name}.csv`);
  }
}

type More = { kind?: string; category?: string; oneOff?: boolean; payee?: string; pending?: boolean; currency?: string };
let nextId = 0;
/** One transaction; account 2's currency is read from the account. */
function tx(sql: SqlStorage, account: number, date: string, amountMinor: number, more: More = {}): number {
  const id = ++nextId;
  const payee = more.payee ?? `PAYEE ${id}`;
  sql.exec(
    `INSERT INTO transactions (id, account_id, date, amount_minor, currency, description, pending, payee_key, upload_id,
       kind, category, one_off, identity_key, occurrence)
     VALUES (?1, ?2, ?3, ?4, COALESCE(?5, (SELECT currency FROM accounts WHERE id = ?2)), ?6, ?7, ?6, ?2, ?8, ?9, ?10, ?1, 1)`,
    id, account, date, amountMinor, more.currency ?? null, payee, more.pending ? 1 : 0,
    more.kind ?? (more.category ? "spend" : "unsorted"), more.category ?? null, more.oneOff ? 1 : 0,
  );
  return id;
}

/** A euro leg in account 1 and its other side in account 2, at this rate. */
function transfer(sql: SqlStorage, date: string, rate: number, status = "linked"): void {
  const out = tx(sql, 1, date, -10000, { kind: "transfer" });
  const into = tx(sql, 2, date, Math.round(10000 * rate), { kind: "transfer" });
  sql.exec("INSERT INTO transfers (out_tx, in_tx, status, rate) VALUES (?, ?, ?, ?)", out, into, status, rate);
}

/** Four months, September to December, in two currencies. The budget line is 2000 euros. */
function fixture(sql: SqlStorage): void {
  accounts(sql);
  set(sql, "currencies", EUR_GBP);
  set(sql, "fallbackRate", 0.83);
  set(sql, "budget", { amountMinor: 200000, currency: "EUR" });
  set(sql, "oneOffAllowance", { amountMinor: 30000, currency: "EUR" });
  transfer(sql, "2026-10-05", 0.84);
  transfer(sql, "2026-12-05", 0.84);
  transfer(sql, "2026-12-06", 0.86);

  // A steady bill, one with a jump, one seen twice, and a cafe that varies.
  for (const [month, rent, phone] of [["10", 100000, 2000], ["11", 101000, 2000], ["12", 102000, 3000]] as const) {
    tx(sql, 1, `2026-${month}-01`, -rent, { category: "Building fees", payee: "RENT" });
    tx(sql, 1, `2026-${month}-02`, -phone, { category: "Utilities", payee: "PHONE" });
  }
  tx(sql, 1, "2026-11-03", -1500, { category: "Subscriptions", payee: "PAPER" });
  tx(sql, 1, "2026-12-03", -1500, { category: "Subscriptions", payee: "PAPER" });
  tx(sql, 1, "2026-10-09", -3000, { category: "Eating out", payee: "CAFE" });
  tx(sql, 1, "2026-11-09", -1000, { category: "Eating out", payee: "CAFE" });
  tx(sql, 1, "2026-12-09", -5000, { category: "Eating out", payee: "CAFE" });

  tx(sql, 2, "2026-12-10", -4250, { category: "Shopping", payee: "MARKET HALL" });        // 50.00 at 0.85
  tx(sql, 2, "2026-12-11", -8500, { category: "Health", oneOff: true, payee: "DENTIST" }); // 100.00
  tx(sql, 1, "2026-12-12", -20000, { category: "Shopping", oneOff: true, payee: "BIKE SHOP" });
  tx(sql, 1, "2026-12-13", -700);                                                        // to sort
  tx(sql, 1, "2026-12-14", 1000, { kind: "refund", category: "Eating out", payee: "CAFE" });
  tx(sql, 1, "2026-12-15", 500000, { kind: "income" });
  tx(sql, 1, "2026-12-16", -4000, { kind: "transfer" });                                 // our own money, no partner
  tx(sql, 1, "2026-12-17", -900, { kind: "reversed" });
  tx(sql, 1, "2026-12-18", -1200, { pending: true });
  tx(sql, 2, "2026-12-19", -170, { pending: true, category: "Groceries" });
  tx(sql, 1, "2026-09-20", -6000, { category: "Transport", payee: "RAIL" });
}

const month = (of = "2026-12", currency = "EUR", span: Dashboard["span"] = "month") =>
  inside((sql) => dashboard(sql, span, of, currency));
const seeded = () => inside((sql) => fixture(sql));
const category = (d: Dashboard, name: string) => d.categories.find((c) => c.category === name);
const parts = (d: { recurringMinor: number; oneOffMinor: number; toSortMinor: number }) =>
  d.recurringMinor + d.oneOffMinor + d.toSortMinor;

// ---- rates and conversion ----------------------------------------------------

describe("monthRate", () => {
  it("uses the rate of the month's linked transfers, then the previous month, then the fallback", async () => {
    await seeded();
    await inside((sql) => {
      transfer(sql, "2026-12-07", 0.5, "uncertain");
      transfer(sql, "2026-12-08", 0.5, "rejected");
      // What the column says does not matter: the two amounts do.
      sql.exec("UPDATE transfers SET rate = 0.01 WHERE status = 'linked'");
      expect(monthRate(sql, "2026-12")).toBe(0.85);
      expect(monthRate(sql, "2026-11")).toBe(0.84);
      expect(monthRate(sql, "2027-03")).toBe(0.85);
      expect(monthRate(sql, "2026-09")).toBe(0.83);
      set(sql, "fallbackRate", null);
      expect(monthRate(sql, "2026-09")).toBeNull();
    });
  });

  it("weighs each transfer by its size, whichever way it went", async () => {
    await inside((sql) => {
      accounts(sql);
      set(sql, "currencies", EUR_GBP);
      const link = (out: number, into: number) =>
        sql.exec("INSERT INTO transfers (out_tx, in_tx, status) VALUES (?, ?, 'linked')", out, into);
      // 1,000.00 at 0.90, a top-up of 10.00 at 0.50, and 45.00 pounds sent back for 50.00 euros.
      link(tx(sql, 1, "2026-12-01", -100000), tx(sql, 2, "2026-12-01", 90000));
      link(tx(sql, 1, "2026-12-02", -1000), tx(sql, 2, "2026-12-02", 500));
      link(tx(sql, 2, "2026-12-03", -4500), tx(sql, 1, "2026-12-03", 5000));
      expect(monthRate(sql, "2026-12")).toBeCloseTo((900 + 5 + 45) / (1000 + 10 + 50), 12);
    });
  });

  it("takes no rate from a link that does not cross the two currencies", async () => {
    await inside((sql) => {
      accounts(sql, "CHF");
      set(sql, "currencies", EUR_GBP);
      transfer(sql, "2026-12-05", 0.9);
      expect(monthRate(sql, "2026-12")).toBeNull();
    });
  });
});

describe("convert", () => {
  const yen = { primary: "EUR", secondary: "JPY" };
  const dinar = { primary: "JPY", secondary: "KWD" };

  it("goes through major units when the two have different decimals, both ways", () => {
    expect(convert(10000, "EUR", "JPY", 150, yen)).toBe(15000); // 100.00 euros
    expect(convert(15000, "JPY", "EUR", 150, yen)).toBe(10000);
    expect(convert(1000, "JPY", "KWD", 0.002, dinar)).toBe(2000); // 2.000 dinars
    expect(convert(2000, "KWD", "JPY", 0.002, dinar)).toBe(1000);
  });

  it("rounds half away from zero to the target's minor unit", () => {
    expect(convert(1, "EUR", "JPY", 150, yen)).toBe(2); // 1.5 yen
    expect(convert(-1, "EUR", "JPY", 150, yen)).toBe(-2);
    expect(convert(3, "JPY", "EUR", 200, yen)).toBe(2); // 1.5 cents
    expect(convert(-3, "JPY", "EUR", 200, yen)).toBe(-2);
    expect(Object.is(convert(-1, "JPY", "EUR", 1000, yen), 0)).toBe(true);
  });

  it("cannot tell without a rate, or of a third currency", () => {
    expect(convert(5, "EUR", "EUR", null, yen)).toBe(5);
    expect(convert(5, "EUR", "JPY", null, yen)).toBeNull();
    expect(convert(5, "CHF", "EUR", 150, yen)).toBeNull();
  });
});

// ---- matching by month rate --------------------------------------------------

const call = async (method: string, path: string, body?: unknown): Promise<any> => {
  const res = await sam(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const sent = await res.json();
  expect(res.status, `${method} ${path} ${JSON.stringify(sent)}`).toBeLessThan(300);
  return sent;
};

async function upload(accountId: number, rows: string[][]): Promise<void> {
  const csv = ["Date,Description,Amount,Status,Other amount,Other currency",
    ...rows.map(([date, what, amount, status, other, currency]) =>
      [date, what, amount, status ?? "Posted", other ?? "", currency ?? ""].join(","))].join("\n");
  const form = new FormData();
  const name = `${accountId}-${rows[0]![0]}.csv`;
  form.append("file", new File([csv], name));
  form.set(`account:${name}`, String(accountId));
  const res = await sam("/api/uploads", { method: "POST", body: form });
  expect(((await res.json()) as any).results[0].imported).toBe(true);
}

async function open(currencies = [["Everyday", "EUR"], ["Abroad", "GBP"]]): Promise<number[]> {
  await call("POST", "/api/definitions", plain);
  await call("PUT", "/api/settings/currencies", EUR_GBP);
  const ids: number[] = [];
  for (const [name, currency] of currencies) {
    ids.push((await call("POST", "/api/accounts",
      { name, ownerEmail: "sam@example.test", currency, kind: "current", definitionId: plain.id })).id);
  }
  return ids;
}

describe("matching by the month's rate", () => {
  const conversion: Rows = [["2026-12-02", "CONVERTED", "-100.00", "Posted", "86.00", "GBP"]];
  const arrived: Rows = [["2026-12-02", "RECEIVED", "86.00"]];
  // No side of this pair says what the other is, so it is a guess by rate.
  const sent: Rows = [["2026-12-20", "SENT", "-50.00"]];
  const got: Rows = [["2026-12-20", "GOT", "43.00"]];
  const stored = () => inside((sql) =>
    sql.exec("SELECT id, out_tx, in_tx, status, rate FROM transfers ORDER BY id").toArray());

  it("guesses by the rate of the sure links, the same in any order and again on a second run", async () => {
    const [eur, gbp] = await open();
    await call("PUT", "/api/settings/fallbackRate", 0.8);
    // The guess arrives before the link that gives the month its rate.
    await upload(eur!, sent);
    await upload(gbp!, got);
    expect(await stored()).toEqual([]);
    await upload(eur!, conversion);
    await upload(gbp!, arrived);
    const before = await stored();
    expect(before.map((t) => [t.status, t.rate])).toEqual([["uncertain", 0.86], ["linked", 0.86]]);
    for (let run = 0; run < 2; run++) {
      await inside((sql, storage) => storage.transactionSync(() => runMatching(sql)));
      expect(await stored()).toEqual(before);
    }
    expect(await inside((sql) => monthRate(sql, "2026-12"))).toBe(0.86);
  });
});

describe("the rate of a pair a person decided", () => {
  const month12 = () => inside((sql) => monthRate(sql, "2026-12"));
  const listed = async () => (await call("GET", "/api/transfers?month=2026-12&status=linked")).map((t: any) => t.rate);

  /** A conversion that could have arrived in either of two accounts, answered as the first. */
  async function decided(from: string, to: string, sent: string, got: string): Promise<void> {
    await call("POST", "/api/definitions", plain);
    const ids: number[] = [];
    for (const [name, currency] of [["From", from], ["To", to], ["Other", to]]) {
      ids.push((await call("POST", "/api/accounts",
        { name, ownerEmail: "sam@example.test", currency, kind: "current", definitionId: plain.id })).id);
    }
    await upload(ids[0]!, [["2026-12-02", "CONVERTED", `-${sent}`, "Posted", got, to]]);
    await upload(ids[1]!, [["2026-12-02", "RECEIVED", got]]);
    await upload(ids[2]!, [["2026-12-02", "ARRIVED", got]]);
    const [question] = await call("GET", "/api/inbox");
    await call("POST", "/api/inbox/answer", { itemId: question.id, answer: { type: "transfer", yes: true } });
  }

  it("is right when it was decided before the currencies were set", async () => {
    await decided("GBP", "EUR", "86.00", "100.00");
    await call("PUT", "/api/settings/currencies", EUR_GBP);
    expect(await month12()).toBe(0.86);
    expect(convert(8600, "GBP", "EUR", await month12(), EUR_GBP)).toBe(10000);
    expect(await listed()).toEqual([0.86]);
  });

  it("turns round with the two currencies", async () => {
    await call("PUT", "/api/settings/currencies", EUR_GBP);
    await decided("EUR", "GBP", "100.00", "86.00");
    expect(await month12()).toBe(0.86);
    const swapped = { primary: "GBP", secondary: "EUR" };
    await call("PUT", "/api/settings/currencies", swapped);
    expect(await month12()).toBe(100 / 86);
    expect(convert(10000, "EUR", "GBP", await month12(), swapped)).toBe(8600);
    expect(await listed()).toEqual([100 / 86]);
    await call("PUT", "/api/settings/currencies", EUR_GBP);
    expect(await month12()).toBe(0.86);
  });

  it("clears the fallback rate when the currencies change, unless a new one comes with them", async () => {
    const fallback = async () => (await call("GET", "/api/settings")).settings.fallbackRate;
    await call("PUT", "/api/settings/fallbackRate", 0.85);
    // The first time they are set, and setting the same again, change nothing.
    await call("PUT", "/api/settings/currencies", EUR_GBP);
    await call("PUT", "/api/settings/currencies", EUR_GBP);
    expect(await fallback()).toBe(0.85);
    await call("PUT", "/api/settings/currencies", { primary: "GBP", secondary: "EUR" });
    expect(await fallback()).toBeNull();

    await call("POST", "/api/import", { settings: { fallbackRate: 0.86, currencies: EUR_GBP } });
    expect(await fallback()).toBe(0.86);
    await call("POST", "/api/import", { settings: { currencies: { primary: "EUR", secondary: "CHF" }, fallbackRate: null } });
    expect(await fallback()).toBeNull();
  });
});

// ---- the dashboard -----------------------------------------------------------

describe("dashboard", () => {
  it("counts unsorted outflows immediately and excludes transfers, reversals and income", async () => {
    await seeded();
    const d = await month();
    expect(d.toSortMinor).toBe(700);
    expect(d.incomeMinor).toBe(500000);
    // Rent, phone, paper, cafe less its refund, market hall, dentist, bike and the unsorted row.
    expect(d.spentMinor).toBe(102000 + 3000 + 1500 + 4000 + 5000 + 10000 + 20000 + 700);
    expect(d.rate).toBe(0.85);
    expect(d.budgetMinor).toBe(200000);
  });

  it("leaves pending rows out of every total and reports them apart", async () => {
    await seeded();
    const d = await month();
    expect(d).toMatchObject({ pendingCount: 2, pendingMinor: 1200 + 200 });
    expect(category(d, "Groceries")).toBeUndefined();
    expect(d.trend.at(-1)!.toSortMinor).toBe(700);
  });

  it("counts as pending only what it sums: not own money, and not what no rate can convert", async () => {
    await inside((sql) => {
      accounts(sql);
      set(sql, "currencies", EUR_GBP);
      tx(sql, 1, "2026-12-01", -1000, { pending: true });
      tx(sql, 1, "2026-12-02", -4000, { pending: true, kind: "transfer" });
      tx(sql, 1, "2026-12-03", 9000, { pending: true });
      tx(sql, 2, "2026-12-04", -5000, { pending: true });
    });
    const d = await month();
    expect(d).toMatchObject({ pendingMinor: 1000, pendingCount: 1, pendingLeftOut: 1, spendingComplete: true });
    expect(d.attention.filter((a) => a.kind === "no rate")).toEqual([]);
  });

  it("does not call a third currency a missing rate", async () => {
    await inside((sql) => {
      accounts(sql, "CHF");
      set(sql, "currencies", EUR_GBP);
      set(sql, "fallbackRate", 0.85);
      tx(sql, 2, "2026-12-01", -1000, { category: "Other" });
    });
    const d = await month();
    expect(d.spentMinor).toBe(0);
    expect(d.attention.filter((a) => a.kind === "no rate").map((a) => a.text)).toEqual([
      "Amounts in CHF are left out of the totals, because it is not one of the two household currencies.",
    ]);
  });

  it("leaves out both sides of an open question, however they are filed, and counts a rejected pair", async () => {
    await seeded();
    const before = (await month()).spentMinor;
    await inside((sql) => {
      const out = tx(sql, 1, "2026-12-21", -5000, { category: "Other" });
      const into = tx(sql, 2, "2026-12-21", 4250, { kind: "income" });
      sql.exec("INSERT INTO transfers (out_tx, in_tx, status) VALUES (?, ?, 'uncertain')", out, into);
    });
    const d = await month();
    expect([d.spentMinor, d.incomeMinor]).toEqual([before, 500000]);
    expect(d.attention.filter((a) => a.kind === "uncertain transfer")).toEqual([{
      kind: "uncertain transfer", link: "#inbox",
      text: "EUR 50.00 on 2026-12-21 may be a transfer. It is not counted until you answer.",
    }]);
    await inside((sql) => sql.exec("UPDATE transfers SET status = 'rejected' WHERE status = 'uncertain'"));
    expect((await month()).spentMinor).toBe(before + 5000);
  });

  it("a refund reduces its category in the month it arrived, below zero if need be", async () => {
    await seeded();
    expect(category(await month(), "Eating out")).toMatchObject({ recurringMinor: 4000 });
    expect(category(await month("2026-11"), "Eating out")).toMatchObject({ recurringMinor: 1000 });
    await inside((sql) => tx(sql, 1, "2027-01-02", 2500, { kind: "refund", category: "Transport" }));
    const d = await month("2027-01");
    expect(category(d, "Transport")).toMatchObject({ recurringMinor: -2500 });
    expect(d.spentMinor).toBe(-2500);
  });

  it("splits recurring from one-off and lists the one-offs, largest first", async () => {
    await seeded();
    const d = await month();
    expect(d.oneOffMinor).toBe(30000);
    expect(d.recurringMinor).toBe(115500);
    expect(d.oneOffs).toEqual([
      { txId: expect.any(Number), name: "Bike Shop", category: "Shopping", date: "2026-12-12", amountMinor: 20000 },
      { txId: expect.any(Number), name: "Dentist", category: "Health", date: "2026-12-11", amountMinor: 10000 },
    ]);
    expect(category(d, "Shopping")).toEqual({ category: "Shopping", recurringMinor: 5000, oneOffMinor: 20000 });
  });

  it("a quarter's budget is three times the monthly line, and a year's twelve", async () => {
    await seeded();
    const quarter = await month("2026-11", "EUR", "quarter");
    expect(quarter.months).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(quarter.budgetMinor).toBe(600000);
    const each = await Promise.all(quarter.months.map((m) => month(m)));
    expect(quarter.spentMinor).toBe(each.reduce((sum, d) => sum + d.spentMinor, 0));
    const year = await month("2026-12", "EUR", "year");
    expect(year.months).toHaveLength(12);
    expect([year.months[0], year.months.at(-1)]).toEqual(["2026-01", "2026-12"]);
    expect(year.budgetMinor).toBe(2400000);
  });

  it("converts the budget of a quarter month by month, so the anchor does not matter", async () => {
    await inside((sql) => {
      accounts(sql);
      set(sql, "currencies", EUR_GBP);
      set(sql, "budget", { amountMinor: 200000, currency: "EUR" });
      for (const [m, rate] of [["10", 0.8], ["11", 0.85], ["12", 0.9]] as const) {
        transfer(sql, `2026-${m}-05`, rate);
        tx(sql, 1, `2026-${m}-10`, -206000, { category: "Other" }); // 3 percent over each month
      }
    });
    const over = (d: Dashboard) => d.spentMinor / d.budgetMinor - 1;
    for (const anchor of ["2026-10", "2026-11", "2026-12"]) {
      for (const currency of ["EUR", "GBP"]) {
        expect(over(await month(anchor, currency, "quarter")), `${anchor} ${currency}`).toBeCloseTo(0.03, 10);
      }
      expect((await month(anchor, "GBP", "quarter")).budgetMinor).toBe(160000 + 170000 + 180000);
    }
  });

  it("adds nothing to the budget for a month with no rate, and says so", async () => {
    await inside((sql) => {
      accounts(sql);
      set(sql, "currencies", EUR_GBP);
      set(sql, "budget", { amountMinor: 200000, currency: "EUR" });
      transfer(sql, "2026-12-05", 0.85);
    });
    const d = await month("2026-12", "GBP", "quarter");
    expect(d.budgetMinor).toBe(170000);
    expect(d.attention.map((a) => a.kind)).toContain("no rate");
  });

  it("shows six months ending at the anchor", async () => {
    await seeded();
    const { trend } = await month("2026-10");
    expect(trend.map((m) => m.month)).toEqual(["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"]);
    expect(trend.map(parts)).toEqual([0, 0, 0, 0, 6000, 105000]);
  });

  it("switching currency converts every figure and keeps the split consistent", async () => {
    await seeded();
    const eur = await month("2026-12", "EUR", "quarter");
    const gbp = await month("2026-12", "GBP", "quarter");
    for (const d of [eur, gbp]) {
      expect(parts(d)).toBe(d.spentMinor);
      expect(d.categories.reduce((sum, c) => sum + c.recurringMinor + c.oneOffMinor, 0) + d.toSortMinor).toBe(d.spentMinor);
    }
    // Each month at its own rate: 0.84 in October and November, 0.85 in December.
    expect(gbp.budgetMinor).toBe(168000 + 168000 + 170000);
    expect(gbp.incomeMinor).toBe(425000);
    expect(gbp.oneOffMinor).toBe(25500);
    expect((await month("2026-11", "GBP")).spentMinor).toBe(88620); // of 1,055.00 euros;
  });

  it("converts between currencies with different decimals", async () => {
    await inside((sql) => {
      accounts(sql, "JPY");
      set(sql, "currencies", { primary: "EUR", secondary: "JPY" });
      set(sql, "fallbackRate", 150);
      tx(sql, 1, "2026-12-01", -1000, { category: "Other" });
      tx(sql, 2, "2026-12-02", -3000, { category: "Other" });
    });
    expect((await month("2026-12", "EUR")).spentMinor).toBe(1000 + 2000);
    expect((await month("2026-12", "JPY")).spentMinor).toBe(1500 + 3000);
  });

  it("asks for attention to money to sort, missing files and reversed payments", async () => {
    await seeded();
    await inside((sql) => {
      const paid = tx(sql, 1, "2026-12-22", -2500, { kind: "reversed", payee: "ACME" });
      const back = tx(sql, 1, "2026-12-24", 2500, { kind: "reversed", payee: "ACME" });
      sql.exec("UPDATE transactions SET reversal_of = ? WHERE id = ?", paid, back);
      sql.exec("INSERT INTO accounts (id, name, owner_email, currency, kind) VALUES (3, 'Card', 'sam@example.test', 'EUR', 'credit card')");
    });
    expect((await month()).attention).toEqual([
      { kind: "to sort", text: "1 transaction still to sort.", link: "#inbox" },
      { kind: "missing file", text: "No file from Card for December 2026.", link: "#upload" },
      { kind: "reversed payment", text: "The payment of EUR 25.00 to Acme on 2026-12-22 was reversed." },
    ]);
  });

  it("counts the transfers linked without asking in the period, and not one a person decided", async () => {
    const [eur, gbp] = await open();
    await upload(eur!, [["2026-12-02", "CONVERTED", "-100.00", "Posted", "90.00", "GBP"], ["2026-12-30", "CONVERTED", "-10.00", "Posted", "9.00", "GBP"]]);
    await upload(gbp!, [["2026-12-02", "RECEIVED", "90.00"], ["2027-01-01", "RECEIVED", "9.00"]]);
    const links = async (of: string, span?: Dashboard["span"]) =>
      (await month(of, "EUR", span)).attention.filter((a) => a.kind === "automatic link");
    const says = (text: string) => [{ kind: "automatic link", text, link: "#upload" }];
    expect(await links("2026-12")).toEqual(says("2 transfers were linked without asking."));
    // One side is in January.
    expect(await links("2027-01")).toEqual(says("1 transfer was linked without asking."));
    expect(await links("2026-12", "quarter")).toEqual(says("2 transfers were linked without asking."));
    expect(await links("2026-11")).toEqual([]);
    await inside((sql) => sql.exec("UPDATE transfers SET decided_by = 'sam@example.test'"));
    expect(await links("2026-12")).toEqual([]);
  });

  // Review Focus 5
  it("an empty month returns zeros and an empty trend entry, with no NaN anywhere", async () => {
    await seeded();
    const d = await month("2031-01");
    expect(JSON.stringify(d)).not.toMatch(/NaN/);
    expect(d).toMatchObject({ spentMinor: 0, incomeMinor: 0, pendingMinor: 0, categories: [], oneOffs: [] });
    expect(d.trend.at(-1)).toEqual({ month: "2031-01", recurringMinor: 0, oneOffMinor: 0, toSortMinor: 0 });
  });

  it("with no rate known, other-currency amounts are left out and attention says no rate is set", async () => {
    await inside((sql) => {
      accounts(sql);
      set(sql, "currencies", EUR_GBP);
      set(sql, "budget", { amountMinor: 170000, currency: "GBP" });
      tx(sql, 1, "2026-12-01", -1000, { category: "Other" });
      tx(sql, 2, "2026-12-02", -3000, { category: "Groceries" });
      tx(sql, 2, "2026-12-03", -3000);
    });
    const d = await month();
    expect(d).toMatchObject({ rate: null, spentMinor: 1000, toSortMinor: 0, budgetMinor: 0 });
    expect(d.categories).toEqual([{ category: "Other", recurringMinor: 1000, oneOffMinor: 0 }]);
    expect(d.attention.filter((a) => a.kind === "no rate")).toEqual([
      { kind: "no rate", text: "No exchange rate is set, so some amounts are left out of the totals.", link: "#settings" },
    ]);
    expect(await inside((sql) => nextMonth(sql, "2026-12", "EUR"))).toMatchObject({ budgetMinor: 0, totalMinor: 333 });
  });
});

describe("whether the budget line could be converted", () => {
  const NO_RATE = { kind: "no rate", text: "No exchange rate is set, so some amounts are left out of the totals.", link: "#settings" };
  const gbp = (span: Dashboard["span"] = "month") => month("2026-12", "GBP", span);
  const next = (currency: string) => inside((sql) => nextMonth(sql, "2026-12", currency));
  const household = (budget: number, work: (sql: SqlStorage) => void = () => {}) => inside((sql) => {
    accounts(sql);
    set(sql, "currencies", EUR_GBP);
    set(sql, "budget", { amountMinor: budget, currency: "EUR" });
    work(sql);
  });

  it("is so in the budget's own currency with no rate at all", async () => {
    await household(200000);
    expect(await month()).toMatchObject({ budgetMinor: 200000, budgetComplete: true });
    expect(await next("EUR")).toMatchObject({ budgetMinor: 200000, budgetComplete: true, attention: [] });
  });

  it("is not so in the other currency with no rate, in any span or next month", async () => {
    await household(200000);
    for (const span of ["month", "quarter", "year"] as const) {
      expect(await gbp(span)).toMatchObject({ budgetMinor: 0, budgetComplete: false });
    }
    expect(await next("GBP")).toMatchObject({ budgetMinor: 0, budgetComplete: false, attention: [NO_RATE] });
  });

  it("is not so for a span where only some months have a rate", async () => {
    await household(200000, (sql) => transfer(sql, "2026-11-05", 0.85));
    expect(await gbp()).toMatchObject({ budgetMinor: 170000, budgetComplete: true });
    expect(await gbp("quarter")).toMatchObject({ budgetMinor: 2 * 170000, budgetComplete: false });
    expect(await next("GBP")).toMatchObject({ budgetMinor: 170000, budgetComplete: true, attention: [] });
  });

  it("is so when the line is zero", async () => {
    await household(0);
    expect(await gbp("year")).toMatchObject({ budgetMinor: 0, budgetComplete: true });
    expect(await next("GBP")).toMatchObject({ budgetComplete: true, attention: [] });
  });

  it("next month says which amounts of the months it reads are left out, as the dashboard does", async () => {
    await household(0, (sql) => {
      set(sql, "fallbackRate", 0.85);
      tx(sql, 1, "2026-12-04", -1000, { category: "Other", currency: "CHF" });
      tx(sql, 1, "2026-10-04", -1000, { currency: "SEK" });
      // Neither a month it does not read nor a row it does not count.
      tx(sql, 1, "2026-09-04", -1000, { category: "Other", currency: "NOK" });
      tx(sql, 1, "2026-12-05", -1000, { category: "Other", currency: "JPY", oneOff: true });
    });
    const foreign = (code: string) => ({
      kind: "no rate",
      text: `Amounts in ${code} are left out of the totals, because it is not one of the two household currencies.`,
    });
    expect((await next("EUR")).attention).toEqual([foreign("CHF"), foreign("SEK")]);
  });

  it("next month says a rate is missing when a payment or the allowance cannot be converted", async () => {
    await household(0, (sql) => tx(sql, 2, "2026-12-04", -1000, { category: "Other" }));
    expect((await next("EUR")).attention).toEqual([NO_RATE]);
    await inside((sql) => {
      sql.exec("DELETE FROM transactions");
      set(sql, "oneOffAllowance", { amountMinor: 100, currency: "GBP" });
    });
    expect((await next("EUR")).attention).toEqual([NO_RATE]);
  });
});

describe("what a claim against the budget can rest on", () => {
  const next = (currency = "EUR") => inside((sql) => nextMonth(sql, "2026-12", currency));
  const household = (work: (sql: SqlStorage) => void = () => {}) => inside((sql) => {
    accounts(sql);
    set(sql, "currencies", EUR_GBP);
    set(sql, "budget", { amountMinor: 200000, currency: "EUR" });
    work(sql);
  });
  const allowance = (amountMinor: number, currency: string) => (sql: SqlStorage) =>
    set(sql, "oneOffAllowance", { amountMinor, currency });

  it("the allowance is complete when unset, zero, or in the currency shown", async () => {
    await household();
    expect(await next()).toMatchObject({ allowanceComplete: true, spendingComplete: true });
    await inside((sql) => allowance(0, "GBP")(sql));
    expect(await next()).toMatchObject({ allowanceComplete: true, spendingComplete: true, attention: [] });
    await inside((sql) => allowance(300, "EUR")(sql));
    expect(await next()).toMatchObject({ allowanceComplete: true, oneOffAllowanceMinor: 300 });
  });

  it("the allowance is not complete without a rate, though the budget is, and is complete with one", async () => {
    await household(allowance(8500, "GBP"));
    expect(await next()).toMatchObject(
      { allowanceComplete: false, budgetComplete: true, spendingComplete: true, oneOffAllowanceMinor: 0 });
    await inside((sql) => set(sql, "fallbackRate", 0.85));
    expect(await next()).toMatchObject({ allowanceComplete: true, spendingComplete: true, oneOffAllowanceMinor: 10000 });
  });

  it("an allowance in neither household currency is not complete, rate or no rate", async () => {
    await household((sql) => {
      allowance(9000, "CHF")(sql);
      set(sql, "fallbackRate", 0.85);
    });
    expect(await next()).toMatchObject({ allowanceComplete: false, budgetComplete: true, spendingComplete: true });
  });

  it("spending is not complete when a row has no rate, in any span and next month", async () => {
    await household((sql) => tx(sql, 2, "2026-12-04", -1000, { category: "Other" }));
    for (const span of ["month", "quarter", "year"] as const) {
      expect(await month("2026-12", "EUR", span)).toMatchObject({ budgetComplete: true, spendingComplete: false });
    }
    expect(await next()).toMatchObject({ budgetComplete: true, spendingComplete: false });
  });

  it("spending is not complete with a third currency though a rate is set", async () => {
    await household((sql) => {
      set(sql, "fallbackRate", 0.85);
      tx(sql, 1, "2026-12-04", -1000, { category: "Other", currency: "CHF" });
    });
    expect(await month()).toMatchObject({ budgetComplete: true, spendingComplete: false, budgetMissing: null });
    expect(await next()).toMatchObject({ spendingComplete: false, budgetMissing: null });
  });

  it("spending in the span is complete whatever is missing of the budget, of income or of other months", async () => {
    await household((sql) => {
      set(sql, "budget", { amountMinor: 200000, currency: "GBP" });
      tx(sql, 2, "2026-11-04", -1000, { category: "Other" });
      tx(sql, 2, "2026-12-05", 5000, { kind: "income" });
      tx(sql, 1, "2026-12-06", -1000, { category: "Other" });
    });
    expect(await month()).toMatchObject({ budgetComplete: false, spendingComplete: true, incomeComplete: false });
    expect(await month("2026-11")).toMatchObject({ spendingComplete: false, incomeComplete: true });
    expect(await month("2026-12", "EUR", "quarter")).toMatchObject({ spendingComplete: false, incomeComplete: false });
    // What is left out is still said, wherever in the six months it is.
    expect((await month()).attention.map((a) => a.kind)).toContain("no rate");
    // Next month reads October to December, and income is no part of it.
    expect(await next()).toMatchObject({ spendingComplete: false });
    await inside((sql) => sql.exec("UPDATE transactions SET date = '2026-09-04' WHERE date = '2026-11-04'"));
    expect(await next()).toMatchObject({ spendingComplete: true, budgetComplete: false });
  });

  it("spending is complete when every amount converted", async () => {
    await seeded();
    expect(await month("2026-12", "GBP", "year")).toMatchObject({ spendingComplete: true, budgetMissing: null });
    expect(await next("GBP")).toMatchObject({ spendingComplete: true, allowanceComplete: true, budgetMissing: null });
  });

  it("says whether the budget is missing for want of a rate or for being in another currency", async () => {
    await household();
    expect(await month("2026-12", "GBP")).toMatchObject({ budgetComplete: false, budgetMissing: "no rate" });
    expect(await next("GBP")).toMatchObject({ budgetComplete: false, budgetMissing: "no rate" });
    await inside((sql) => {
      set(sql, "budget", { amountMinor: 200000, currency: "CHF" });
      set(sql, "fallbackRate", 0.85);
    });
    expect(await month()).toMatchObject({ budgetComplete: false, budgetMissing: "other currency" });
    expect(await next()).toMatchObject({ budgetComplete: false, budgetMissing: "other currency" });
  });
});

// ---- next month --------------------------------------------------------------

describe("next month", () => {
  const next = (currency = "EUR") => inside((sql) => nextMonth(sql, "2026-12", currency));

  it("lists a payee seen three months running at a steady amount as a bill, and not one seen twice", async () => {
    await seeded();
    const n = await next();
    expect(n.month).toBe("2027-01");
    // The phone jumped by half, and the paper was paid only twice.
    expect(n.bills).toEqual([{ payeeKey: "RENT", name: "Rent", category: "Building fees", amountMinor: 102000 }]);
  });

  it("everyday averages exclude known bills, one-offs, refunds and pending rows", async () => {
    await seeded();
    const n = await next();
    expect(n.everyday).toEqual([
      { category: "Eating out", averageMinor: 3000 },
      { category: "Utilities", averageMinor: 2333 },
      { category: "Shopping", averageMinor: 1667 },
      { category: "Subscriptions", averageMinor: 1000 },
    ]);
    expect(n).toMatchObject({ budgetMinor: 200000, oneOffAllowanceMinor: 30000, totalMinor: 102000 + 8000 + 30000 });
    expect((await next("GBP")).bills[0]!.amountMinor).toBe(86700);
  });

  /** Payments of one payee: for October, November and December, the amounts of each. */
  const paid = (months: number[][]) => inside((sql) => {
    accounts(sql);
    months.forEach((amounts, m) => amounts.forEach((amount, i) =>
      tx(sql, 1, `2026-${10 + m}-${String(1 + i * 7).padStart(2, "0")}`, -amount, { category: "Groceries", payee: "MARKET" })));
  });

  it("expects one payment of a bill that was paid twice in one of the months", async () => {
    await paid([[10000], [10000, 10000], [10000]]);
    expect(await next()).toMatchObject({ bills: [{ payeeKey: "MARKET", amountMinor: 10000 }], everyday: [] });
  });

  it("takes irregular shopping for everyday spending, however alike the months are", async () => {
    await paid([[300, 8000, 3400], [5600, 5500], [8000, 2600]]);
    expect(await next()).toMatchObject({ bills: [], everyday: [{ category: "Groceries", averageMinor: 11133 }] });
  });

  it("expects as many payments as the middle month had", async () => {
    await paid([[1000, 1000, 1000, 1000], [1000, 1000, 1000, 1000], [1000, 1000, 1000, 1000]]);
    expect(await next()).toMatchObject({ bills: [{ payeeKey: "MARKET", amountMinor: 4000 }], everyday: [], totalMinor: 4000 });
  });

  it("takes a payment missing from one of the three months for no bill", async () => {
    await paid([[10000, 10000], [], [10000]]);
    expect(await next()).toMatchObject({ bills: [], everyday: [{ category: "Groceries", averageMinor: 10000 }] });
  });

  /** Three full months of two bills and four trips to the market, up to the month given. */
  const lived = (...months: string[]) => inside((sql) => {
    accounts(sql);
    for (const m of months) {
      tx(sql, 1, `${m}-01`, -100000, { category: "Building fees", payee: "RENT" });
      tx(sql, 1, `${m}-03`, -5000, { category: "Utilities", payee: "PHONE" });
      for (const [day, amount] of [["05", 4000], ["12", 13000], ["19", 9000], ["26", 30200]] as const) {
        tx(sql, 1, `${m}-${day}`, -amount, { category: "Groceries", payee: "MARKET" });
      }
    }
  });
  const estimated = async (query = "") => (await get(`/api/next-month${query}`)).body;

  it("reads complete months only, so the first row of a new month changes nothing", async () => {
    await lived("2026-10", "2026-11", "2026-12");
    const whole = await estimated("?after=2026-12");
    expect(whole).toMatchObject({ month: "2027-01", months: ["2026-10", "2026-11", "2026-12"], totalMinor: 161200 });
    expect(whole.bills.map((bill: any) => bill.payeeKey)).toEqual(["RENT", "PHONE"]);

    await inside((sql) => tx(sql, 1, "2027-01-02", -1300, { category: "Groceries", payee: "MARKET" }));
    expect(await estimated()).toEqual(whole);
    expect(await estimated("?after=2026-12")).toEqual(whole);
    // Asked for by name, a part month is read.
    expect(await estimated("?after=2027-01")).toMatchObject({ month: "2027-02", bills: [] });
  });

  it("knows no bill with fewer than three complete months, and says which it read", async () => {
    await lived("2026-11", "2026-12");
    await inside((sql) => tx(sql, 1, "2027-01-02", -1300, { category: "Groceries", payee: "MARKET" }));
    const n = await estimated();
    expect(n).toMatchObject({ month: "2027-01", months: ["2026-10", "2026-11", "2026-12"], bills: [] });
    expect(n.totalMinor).toBe(Math.round(200000 / 3) + Math.round(10000 / 3) + Math.round(112400 / 3));
  });

  it("names the months it read that hold no posted transaction", async () => {
    const empty = async () => (await next()).emptyMonths;
    await inside((sql) => {
      accounts(sql);
      // Neither a held payment nor a month it does not read counts.
      tx(sql, 1, "2026-10-04", -1000, { pending: true });
      tx(sql, 1, "2026-09-04", -1000);
      tx(sql, 1, "2027-01-04", -1000);
    });
    expect(await empty()).toEqual(["2026-10", "2026-11", "2026-12"]);
    await inside((sql) => tx(sql, 1, "2026-12-04", -1000, { category: "Other" }));
    expect(await empty()).toEqual(["2026-10", "2026-11"]);
    // Any posted row shows that a file was there, whatever it is filed as.
    await inside((sql) => tx(sql, 1, "2026-10-05", 5000, { kind: "income" }));
    expect(await empty()).toEqual(["2026-11"]);
    await inside((sql) => {
      const out = tx(sql, 1, "2026-11-21", -5000), into = tx(sql, 2, "2026-11-21", 4250);
      sql.exec("INSERT INTO transfers (out_tx, in_tx, status) VALUES (?, ?, 'uncertain')", out, into);
    });
    expect(await empty()).toEqual([]);
  });

  it("estimates nothing from a part month alone", async () => {
    await inside((sql) => {
      accounts(sql);
      tx(sql, 1, "2027-01-02", -1300, { category: "Groceries" });
    });
    expect(await estimated()).toMatchObject({ month: "2027-01", bills: [], everyday: [], totalMinor: 0 });
  });

  it("judges a bill in the currency it is paid in, whatever the rate did", async () => {
    await inside((sql) => {
      accounts(sql);
      set(sql, "currencies", EUR_GBP);
      transfer(sql, "2026-10-05", 0.7);
      transfer(sql, "2026-12-05", 0.9);
      for (const m of ["10", "11", "12"]) tx(sql, 2, `2026-${m}-01`, -5400, { category: "Utilities", payee: "POWER" });
    });
    expect((await next()).bills).toMatchObject([{ payeeKey: "POWER", amountMinor: 6000 }]);
  });
});

// ---- over HTTP ---------------------------------------------------------------

const get = async (path: string): Promise<{ status: number; body: any }> => {
  const res = await exports.default.fetch(ORIGIN + path, {
    headers: { "Cf-Access-Jwt-Assertion": await accessToken({ claims: { email: "sam@example.test" } }) },
  });
  return { status: res.status, body: await res.json() };
};

/** The list, asked for in the body, as what is searched for must not be in an address, which is logged. */
const search = async (filters: unknown): Promise<{ status: number; body: any }> => {
  const res = await asMember("sam@example.test")("/api/transactions/search", { method: "POST", body: JSON.stringify(filters) });
  return { status: res.status, body: await res.json() };
};

describe("the report routes", () => {
  it("give an empty household zeros and empty lists", async () => {
    const d = (await get("/api/dashboard")).body;
    expect(d).toMatchObject({
      span: "month", currency: "", rate: null, budgetMinor: 0, spentMinor: 0, recurringMinor: 0, oneOffMinor: 0,
      toSortMinor: 0, incomeMinor: 0, pendingMinor: 0, pendingCount: 0, categories: [], oneOffs: [], attention: [],
      budgetComplete: true, spendingComplete: true, incomeComplete: true, pendingLeftOut: 0, budgetMissing: null,
    });
    expect(d.trend).toHaveLength(6);
    expect(JSON.stringify(d)).not.toMatch(/NaN/);
    for (const span of ["quarter", "year"]) {
      expect((await get(`/api/dashboard?span=${span}&currency=EUR`)).body).toMatchObject({ spentMinor: 0, budgetMinor: 0 });
    }
    const [year, now] = new Date().toISOString().split("-").map(Number) as [number, number];
    const month = (back: number) => new Date(Date.UTC(year, now - 1 - back)).toISOString().slice(0, 7);
    expect((await get("/api/next-month")).body).toMatchObject(
      { month: month(0), months: [month(3), month(2), month(1)], emptyMonths: [month(3), month(2), month(1)], budgetMinor: 0, bills: [], everyday: [], oneOffAllowanceMinor: 0, totalMinor: 0, budgetComplete: true, attention: [],
        allowanceComplete: true, spendingComplete: true, budgetMissing: null });
    expect((await search({})).body).toEqual({ transactions: [], truncated: false });
  });

  it("anchor on the latest month with a posted transaction", async () => {
    await seeded();
    await inside((sql) => tx(sql, 1, "2027-02-01", -100, { pending: true }));
    expect((await get("/api/dashboard")).body).toMatchObject({ months: ["2026-12"], currency: "EUR" });
    // December is not known to be complete, so the estimate is of it.
    expect((await get("/api/next-month")).body.month).toBe("2026-12");
    expect((await get("/api/dashboard?month=2026-10&currency=GBP")).body).toMatchObject({ months: ["2026-10"], currency: "GBP" });
    expect((await get("/api/next-month?after=2026-11")).body.month).toBe("2026-12");
  });

  it("refuse what they cannot read", async () => {
    for (const path of ["/api/dashboard?span=week", "/api/dashboard?month=2026-13", "/api/dashboard?currency=eur",
      "/api/next-month?after=soon"]) {
      const res = await get(path);
      expect(res.status, path).toBe(400);
      expect(res.body.reason, path).toEqual(expect.any(String));
    }
    for (const filters of [{ month: "12" }, { account: "one" }, { category: "Toys" }, { kind: "gift" }, { pending: "maybe" }, { q: 1 }, []]) {
      const res = await search(filters);
      expect(res.status, JSON.stringify(filters)).toBe(400);
      expect(res.body.reason).toEqual(expect.any(String));
    }
  });

  it("refuse a currency that is not one of the household's two", async () => {
    await seeded();
    for (const path of ["/api/dashboard?currency=CHF", "/api/next-month?currency=CHF"]) {
      expect(await get(path), path).toEqual({ status: 400, body: { reason: "currency must be EUR or GBP." } });
    }
  });

  it("list transactions with their account, file and other side, newest first", async () => {
    const [eur, gbp] = await open();
    await upload(eur!, [["2026-12-02", "CONVERTED", "-100.00", "Posted", "86.00", "GBP"], ["2026-12-09", "Corner Cafe", "-4.50"],
      ["2026-12-10", "KIOSK", "-1.00", "Pending"]]);
    await upload(gbp!, [["2026-12-03", "RECEIVED", "86.00"]]);
    const all = (await search({})).body;
    expect(all.truncated).toBe(false);
    expect(all.transactions.map((t: any) => t.description)).toEqual(["KIOSK", "Corner Cafe", "RECEIVED", "CONVERTED"]);
    expect(all.transactions[3]).toMatchObject({
      accountName: "Everyday", currency: "EUR", filename: `${eur}-2026-12-02.csv`,
      other: { description: "RECEIVED", accountName: "Abroad", currency: "GBP", amountMinor: 8600 },
    });
    expect(all.transactions[1]).toMatchObject({ other: null, pending: false });
    const named = async (filters: object) =>
      (await search(filters)).body.transactions.map((t: any) => t.description);
    expect(await named({ pending: "only" })).toEqual(["KIOSK"]);
    expect(await named({ pending: "exclude", q: " cafe" })).toEqual(["Corner Cafe"]);
    expect(await named({ account: String(gbp), kind: "transfer", month: "2026-12" })).toEqual(["RECEIVED"]);
    expect(await named({ month: "2026-11" })).toEqual([]);
    expect(await named({ category: "Groceries" })).toEqual([]);
  });

  it("cut the list at 500 and say so", async () => {
    await inside((sql) => {
      accounts(sql);
      for (let i = 0; i < 501; i++) tx(sql, 1, "2026-12-01", -100);
    });
    const { body } = await search({});
    expect(body.transactions).toHaveLength(500);
    expect(body.truncated).toBe(true);
  });
});
