import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runMatching } from "../src/api/transfers";
import { handleUploads } from "../src/api/uploads";
import { findReversals, matchTransfers } from "../src/transfers/match";
import type { Tx } from "../src/types";
import {
  added, bounce, bouncedLate, later, overTheMonth, pendingCase, plain, rated, ruled, type Rows, send as sent, several,
  single, unrelated,
} from "./fixtures/transfers";
import { asMember } from "./helpers";

// ---- the pure matching -------------------------------------------------------

const CUR = { primary: "EUR", secondary: "GBP" };
const noRate = () => null;

/** A posted, unsorted transaction; accounts are numbered. */
function tx(id: number, accountId: number, date: string, amountMinor: number, more: Partial<Tx> = {}): Tx {
  return {
    id, accountId, date, amountMinor, currency: "EUR", description: "ENTRY", pending: false, payeeKey: "ENTRY", uploadId: 1,
    kind: "unsorted", category: null, oneOff: false, source: "none", ruleId: null, transferId: null, reversalOf: null,
    otherAmountMinor: null, otherCurrency: null, rate: null, ...more,
  };
}

describe("matchTransfers", () => {
  const CURRENT = 1, CARD = 2, SERVICE = 3, SAVINGS = 4;

  it("links a card payment: current account out, card in, same amount, two days apart", () => {
    const txs = [tx(1, CURRENT, "2026-12-03", -42000), tx(2, CARD, "2026-12-05", 42000)];
    expect(matchTransfers(txs, [], noRate, CUR)).toEqual([{ outTx: 1, inTx: 2, status: "linked", rate: null }]);
  });

  it("goes no further than three days, and never within one account", () => {
    expect(matchTransfers([tx(1, CURRENT, "2026-12-03", -100), tx(2, CARD, "2026-12-07", 100)], [], noRate, CUR)).toEqual([]);
    expect(matchTransfers([tx(1, CURRENT, "2026-12-03", -100), tx(2, CURRENT, "2026-12-03", 100)], [], noRate, CUR)).toEqual([]);
    expect(matchTransfers([tx(1, CURRENT, "2027-01-02", -100), tx(2, CARD, "2026-12-30", 100)], [], noRate, CUR))
      .toEqual([expect.objectContaining({ status: "linked" })]);
  });

  it("links a three-leg cross-currency transfer and leaves its fee row as spending", () => {
    const FEE = 4;
    const txs = [
      tx(1, CURRENT, "2026-12-01", -100085),
      tx(2, SERVICE, "2026-12-02", 100085),
      tx(3, SERVICE, "2026-12-02", -99525, { otherAmountMinor: 84596, otherCurrency: "GBP", rate: 0.85 }),
      tx(FEE, SERVICE, "2026-12-02", -475, { description: "SERVICE FEE" }),
      tx(5, SAVINGS, "2026-12-03", 84596, { currency: "GBP" }),
    ];
    const c = matchTransfers(txs, [], () => 0.85, CUR);
    expect(c).toEqual([
      { outTx: 1, inTx: 2, status: "linked", rate: null },
      { outTx: 3, inTx: 5, status: "linked", rate: 0.85 },
    ]);
    expect(c.some((x) => x.outTx === FEE || x.inTx === FEE)).toBe(false);
  });

  it("requires the stated other amount and currency exactly", () => {
    const out = tx(1, SERVICE, "2026-12-02", -10000, { otherAmountMinor: 8500, otherCurrency: "GBP" });
    expect(matchTransfers([out, tx(2, SAVINGS, "2026-12-02", 8501, { currency: "GBP" })], [], () => 0.85, CUR)).toEqual([]);
    expect(matchTransfers([out, tx(2, SAVINGS, "2026-12-02", 8500, { currency: "CHF" })], [], () => 0.85, CUR)).toEqual([]);
  });

  it("records the rate as secondary per primary whichever way the money went", () => {
    const txs = [
      tx(1, SAVINGS, "2026-12-02", -8600, { currency: "GBP", otherAmountMinor: 10000, otherCurrency: "EUR", rate: 1.1627907 }),
      tx(2, CURRENT, "2026-12-02", 10000),
    ];
    const [link] = matchTransfers(txs, [], noRate, CUR);
    expect(link!.rate).toBeCloseTo(0.86, 2);
    const unstated = matchTransfers([{ ...txs[0]!, rate: null }, txs[1]!], [], noRate, CUR);
    expect(unstated[0]!.rate).toBeCloseTo(0.86, 6);
  });

  it("marks two equal outflows that could pair with one inflow as uncertain", () => {
    const txs = [tx(1, CURRENT, "2026-12-03", -500), tx(2, SERVICE, "2026-12-04", -500), tx(3, CARD, "2026-12-04", 500)];
    expect(matchTransfers(txs, [], noRate, CUR)).toEqual([
      { outTx: 1, inTx: 3, status: "uncertain", rate: null },
      { outTx: 2, inTx: 3, status: "uncertain", rate: null },
    ]);
  });

  it("uses the rate window for cross-currency pairs without a stated other amount, and marks them uncertain", () => {
    const pair = (gbp: number) => [tx(1, CURRENT, "2026-12-03", -10000), tx(2, SAVINGS, "2026-12-03", gbp, { currency: "GBP" })];
    const months: string[] = [];
    const rateFor = (month: string) => { months.push(month); return 0.85; };
    expect(matchTransfers(pair(8600), [], rateFor, CUR)).toEqual([{ outTx: 1, inTx: 2, status: "uncertain", rate: 0.86 }]);
    expect(months).toEqual(["2026-12"]);
    expect(matchTransfers(pair(8770), [], rateFor, CUR)).toEqual([]); // more than 3 percent above
    expect(matchTransfers(pair(8230), [], rateFor, CUR)).toEqual([]); // more than 3 percent below
  });

  it("compares rates in major units when the currencies have different decimals", () => {
    const cur = { primary: "EUR", secondary: "JPY" };
    // 100.00 euros and 15000 yen: 150 yen to the euro.
    const out = tx(1, CURRENT, "2026-12-03", -10000);
    const into = tx(2, SAVINGS, "2026-12-03", 15000, { currency: "JPY" });
    expect(matchTransfers([out, into], [], () => 150, cur)).toEqual([{ outTx: 1, inTx: 2, status: "uncertain", rate: 150 }]);
    const back = [tx(3, SAVINGS, "2026-12-03", -15000, { currency: "JPY" }), tx(4, CURRENT, "2026-12-03", 10000)];
    expect(matchTransfers(back, [], () => 150, cur)).toEqual([{ outTx: 3, inTx: 4, status: "uncertain", rate: 150 }]);
  });

  it("skips cross-currency pairs when no rate is known", () => {
    const txs = [tx(1, CURRENT, "2026-12-03", -10000), tx(2, SAVINGS, "2026-12-03", 8500, { currency: "GBP" })];
    expect(matchTransfers(txs, [], noRate, CUR)).toEqual([]);
    // A rate between the two currencies says nothing about a third.
    expect(matchTransfers([txs[0]!, { ...txs[1]!, currency: "CHF", amountMinor: 9500 }], [], () => 0.95, CUR)).toEqual([]);
  });

  it("links the one way of pairing a group off, leaving its other pairs out", () => {
    // Converted money reaches the second balance and is paid on to savings.
    const gbp = { currency: "GBP" };
    const txs = [
      tx(1, SERVICE, "2026-12-02", -99525, { otherAmountMinor: 84596, otherCurrency: "GBP" }),
      tx(2, SAVINGS, "2026-12-03", 84596, gbp),
      tx(3, CARD, "2026-12-02", 84596, gbp),
      tx(4, CARD, "2026-12-02", -84596, gbp),
    ];
    expect(matchTransfers(txs, [], noRate, CUR).map((c) => [c.outTx, c.inTx, c.status]))
      .toEqual([[1, 3, "linked"], [4, 2, "linked"]]);
  });

  it("asks about two equal transfers on one day between the same accounts", () => {
    const txs = [tx(1, CURRENT, "2026-12-03", -500), tx(2, CURRENT, "2026-12-03", -500),
      tx(3, CARD, "2026-12-03", 500), tx(4, CARD, "2026-12-03", 500)];
    expect(matchTransfers(txs, [], noRate, CUR).map((c) => [c.outTx, c.inTx, c.status]))
      .toEqual([[1, 3, "uncertain"], [1, 4, "uncertain"], [2, 3, "uncertain"], [2, 4, "uncertain"]]);
  });

  it("asks about every pair of a group too large to work out", () => {
    // Nine separate days' worth in a chain: one way to pair them off, but too many to try.
    const txs = Array.from({ length: 9 }, (_, i) => {
      const date = `2026-12-${String(1 + i * 3).padStart(2, "0")}`;
      return [tx(2 * i + 1, CURRENT, date, -500), tx(2 * i + 2, CARD, date, 500)];
    }).flat();
    const found = matchTransfers(txs, [], noRate, CUR);
    expect(found.length).toBeGreaterThan(9);
    expect(new Set(found.map((c) => c.status))).toEqual(new Set(["uncertain"]));
    expect(matchTransfers(txs.slice(0, 16), [], noRate, CUR)).toHaveLength(22);
  });

  it("leaves out only the rejected pair, and asks about what else its rows could be", () => {
    const txs = [tx(1, CURRENT, "2026-12-03", -500), tx(2, SERVICE, "2026-12-04", -500), tx(3, CARD, "2026-12-04", 500)];
    expect(matchTransfers(txs, [{ outTx: 1, inTx: 3, status: "rejected" }], noRate, CUR))
      .toEqual([{ outTx: 2, inTx: 3, status: "uncertain", rate: null }]);
  });

  it("never relinks a pair marked rejected", () => {
    const txs = [tx(1, CURRENT, "2026-12-03", -500), tx(2, CARD, "2026-12-03", 500)];
    for (const status of ["rejected", "linked"]) {
      expect(matchTransfers(txs, [{ outTx: 1, inTx: 2, status }], noRate, CUR)).toEqual([]);
    }
    expect(matchTransfers(txs, [{ outTx: 1, inTx: 2, status: "uncertain" }], noRate, CUR)).toHaveLength(1);
  });

  it("never touches a transaction corrected by hand", () => {
    const txs = [tx(1, CURRENT, "2026-12-03", -500, { source: "hand", kind: "spend" }), tx(2, CARD, "2026-12-03", 500)];
    expect(matchTransfers(txs, [], noRate, CUR)).toEqual([]);
    expect(findReversals([txs[0]!, tx(3, CURRENT, "2026-12-04", 500)])).toEqual([]);
  });

  it("never links a pending row", () => {
    const txs = [tx(1, CURRENT, "2026-12-03", -500, { pending: true }), tx(2, CARD, "2026-12-03", 500)];
    expect(matchTransfers(txs, [], noRate, CUR)).toEqual([]);
    expect(matchTransfers([tx(1, CURRENT, "2026-12-03", -500), { ...txs[1]!, pending: true }], [], noRate, CUR)).toEqual([]);
  });
});

describe("findReversals", () => {
  const out = tx(1, 1, "2026-12-03", -2500, { payeeKey: "ACME" });
  const back = tx(2, 1, "2026-12-07", 2500, { payeeKey: "ACME" });

  it("finds a reversed payment: out then in, same payee, same amount, four days apart", () => {
    expect(findReversals([out, back])).toEqual([{ outTx: 1, inTx: 2 }]);
  });

  it("wants the same account, payee and amount, the outflow first, within seven days", () => {
    for (const other of [
      { accountId: 2 }, { payeeKey: "OTHER" }, { amountMinor: 2400 }, { date: "2026-12-02" }, { date: "2026-12-11" },
      { kind: "transfer" as const },
    ]) expect(findReversals([out, { ...back, ...other }]), JSON.stringify(other)).toEqual([]);
    expect(findReversals([out, { ...back, date: "2026-12-10" }])).toHaveLength(1);
  });

  it("reverses one payment per inflow, the latest first", () => {
    const earlier = { ...out, id: 3, date: "2026-12-01" };
    expect(findReversals([earlier, out, back])).toEqual([{ outTx: 1, inTx: 2 }]);
    expect(findReversals([earlier, out, back, { ...back, id: 4 }])).toEqual([{ outTx: 1, inTx: 2 }, { outTx: 3, inTx: 4 }]);
  });

  it("takes the first of two payments on the nearest day", () => {
    const earlier = { ...out, id: 3, date: "2026-12-01" };
    expect(findReversals([earlier, { ...out, id: 5 }, out, back])).toEqual([{ outTx: 1, inTx: 2 }]);
  });

  it("never reverses a pending row", () => {
    expect(findReversals([{ ...out, pending: true }, back])).toEqual([]);
    expect(findReversals([out, { ...back, pending: true }])).toEqual([]);
  });
});

// ---- through the Worker ------------------------------------------------------

const sam = asMember("sam@example.test");

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const res = await sam(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  expect(res.ok, `${method} ${path}`).toBe(true);
  return res.json();
}

async function account(name: string, currency = "EUR", kind = "current"): Promise<number> {
  const res = await sam("/api/definitions", { method: "POST", body: JSON.stringify(plain) });
  expect([201, 409]).toContain(res.status);
  await res.json();
  return (await call("POST", "/api/accounts", {
    name, ownerEmail: "sam@example.test", currency, kind, definitionId: plain.id,
  })).id;
}

const csv = (rows: Rows): string => ["Date,Description,Amount,Status,Other amount,Other currency",
  ...rows.map(([date, what, amount, status, other, currency]) =>
    [date, what, amount, status ?? "Posted", other ?? "", currency ?? ""].join(","))].join("\n");

async function upload(accountId: number, rows: Rows): Promise<any> {
  const form = new FormData();
  form.append("file", new File([csv(rows)], "a.csv"));
  form.set("account:a.csv", String(accountId));
  const res = await sam("/api/uploads", { method: "POST", body: form });
  expect(res.status).toBe(200);
  const [result] = ((await res.json()) as any).results;
  expect(result.imported).toBe(true);
  return result;
}

const household = () => env.HOUSEHOLD.getByName("household");
const query = (statement: string): Promise<Record<string, unknown>[]> =>
  runInDurableObject(household(), (_instance, state) => state.storage.sql.exec(statement).toArray());
const transactions = () => query(
  "SELECT id, account_id, amount_minor, kind, category, source, rule_id, transfer_id, reversal_of FROM transactions ORDER BY id");
const transfers = () => query("SELECT id, out_tx, in_tx, status, rate, decided_by FROM transfers ORDER BY id");
const rematch = () => runInDurableObject(household(), (_instance, state) =>
  state.storage.transactionSync(() => runMatching(state.storage.sql)));

describe("matching after an upload", () => {
  it("links a transfer whose second side is uploaded after the first was filed by a rule, and keeps the rule", async () => {
    const current = await account("Everyday"), savings = await account("Rainy day", "EUR", "savings");
    await call("POST", "/api/import", { rules: [
      { payeeKey: "TO RAINY DAY", direction: "out", name: "Rainy day", kind: "category", category: "Other" },
    ] });
    await upload(current, ruled.current);
    // As the rule would have filed it.
    await query("UPDATE transactions SET kind = 'spend', category = 'Other', source = 'rule', rule_id = 1");

    await upload(savings, ruled.savings);
    expect(await transactions()).toEqual([
      { id: 1, account_id: current, amount_minor: -5000, kind: "transfer", category: null, source: "auto", rule_id: null, transfer_id: 1, reversal_of: null },
      { id: 2, account_id: savings, amount_minor: 5000, kind: "transfer", category: null, source: "auto", rule_id: null, transfer_id: 1, reversal_of: null },
    ]);
    expect(await transfers()).toEqual([{ id: 1, out_tx: 1, in_tx: 2, status: "linked", rate: null, decided_by: null }]);
    expect((await call("GET", "/api/export")).rules).toHaveLength(1);
  });

  it("changes nothing when run again with nothing new", async () => {
    const current = await account("Everyday"), card = await account("Card", "EUR", "credit card");
    const third = await account("Third");
    await upload(current, several.current);
    await upload(third, several.third);
    await upload(card, several.card);

    const before = [await transactions(), await transfers()];
    expect((await transfers()).map((t) => t.status)).toEqual(["linked", "uncertain", "uncertain"]);
    await rematch();
    await rematch();
    expect([await transactions(), await transfers()]).toEqual(before);
  });

  it("marks a reversed payment on both rows, and drops any question about them", async () => {
    const current = await account("Everyday"), savings = await account("Rainy day");
    // Two places the payment might have gone, until it comes back.
    await upload(savings, bouncedLate.elsewhere);
    await upload(await account("Other"), bouncedLate.elsewhere);
    await upload(current, bouncedLate.before);
    expect((await transfers()).map((t) => t.status)).toEqual(["uncertain", "uncertain"]);

    await upload(current, bouncedLate.after);
    const rows = await transactions();
    expect(rows.slice(2)).toEqual([
      expect.objectContaining({ id: 3, kind: "reversed", source: "auto", reversal_of: null }),
      expect.objectContaining({ id: expect.any(Number), kind: "reversed", source: "auto", reversal_of: 3 }),
    ]);
    expect(await transfers()).toEqual([]);
  });

  it("replaces a guess by rate once the stated sides arrive", async () => {
    const current = await account("Everyday"), savings = await account("Home", "GBP", "savings");
    await call("PUT", "/api/settings/currencies", { primary: "EUR", secondary: "GBP" });
    await call("PUT", "/api/settings/fallbackRate", 0.85);
    await upload(current, rated.current);
    await upload(savings, rated.savings);
    expect(await transfers()).toEqual([{ id: 1, out_tx: 1, in_tx: 2, status: "uncertain", rate: 0.85, decided_by: null }]);
    expect((await transactions()).map((t) => t.kind)).toEqual(["unsorted", "unsorted"]);

    await upload(await account("Service", "EUR", "transfer service"), added);
    expect((await transfers()).map((t) => [t.out_tx, t.in_tx, t.status])).toEqual([[1, 3, "linked"]]);
  });

  it("leaves pending rows alone until they post", async () => {
    const current = await account("Everyday"), savings = await account("Rainy day");
    await upload(savings, pendingCase.savings);
    await upload(current, pendingCase.held);
    expect(await transfers()).toEqual([]);
    expect((await transactions()).map((t) => t.kind)).toEqual(Array(4).fill("unsorted"));

    await upload(current, pendingCase.posted);
    expect((await transfers()).map((t) => t.status)).toEqual(["linked"]);
    expect((await transactions()).filter((t) => t.kind === "reversed")).toHaveLength(2);
  });

  it("imports nothing of a file whose matching fails", async () => {
    const current = await account("Everyday"), savings = await account("Rainy day");
    await upload(current, single.out);
    await query("CREATE TRIGGER no_links BEFORE INSERT ON transfers BEGIN SELECT RAISE(ABORT, 'no links'); END");
    const form = new FormData();
    form.append("file", new File([csv(single.in)], "b.csv"));
    form.set("account:b.csv", String(savings));
    // Called inside the object, so the failure is caught here and not logged as uncaught.
    await runInDurableObject(household(), async (_instance, state) => {
      // Made in here, since a body cannot be read across requests.
      const request = new Request("https://x.test/api/uploads", { method: "POST", body: form });
      await expect(handleUploads(state.storage, env.BUCKET, "sam@example.test", request)).rejects.toThrow("no links");
    });
    expect(await transactions()).toHaveLength(1);
    expect(await query("SELECT * FROM uploads")).toHaveLength(1);
  });
});

describe("recomputing", () => {
  /** Each row by its description: its kind, and what it is linked with or reverses. */
  async function outcome(): Promise<string[]> {
    const rows = await query(`SELECT t.description AS what, t.kind, t.source, t.category,
      (SELECT o.description FROM transfers x JOIN transactions o ON o.id = CASE WHEN x.out_tx = t.id THEN x.in_tx ELSE x.out_tx END
       WHERE x.id = t.transfer_id) AS partner FROM transactions t`);
    return rows.map((r) => `${r.what} | ${r.kind} | ${r.source} | ${r.partner ?? ""}`).sort();
  }

  it.each([
    ["spend", "current first"], ["spend", "savings first"], ["receipt", "current first"], ["receipt", "savings first"],
  ] as const)("reverses a bounced payment whatever else is that size: unrelated %s, %s", async (which, order) => {
    const current = await account("Everyday"), savings = await account("Rainy day");
    const files = [
      () => upload(current, bounce.slice(0, 1)),
      () => upload(savings, unrelated[which]),
    ];
    for (const file of order === "current first" ? files : files.reverse()) await file();
    await upload(current, bounce);

    const [date, what] = unrelated[which][0]!;
    expect(await outcome()).toEqual(["ACME | reversed | auto | ", "ACME | reversed | auto | ", `${what} | unsorted | none | `].sort());
    expect(await transfers(), date).toEqual([]);
  });

  const files = ["current", "serviceEur", "serviceGbp", "savings"] as const;
  const orders = (left: readonly (typeof files)[number][]): (typeof files)[number][][] =>
    left.length === 0 ? [[]] : left.flatMap((first) => orders(left.filter((f) => f !== first)).map((rest) => [first, ...rest]));

  it.each(orders(files))("ends a send through a transfer service the same way: %s, %s, %s, %s", async (...order) => {
    await call("PUT", "/api/settings/currencies", { primary: "EUR", secondary: "GBP" });
    await call("PUT", "/api/settings/fallbackRate", 0.85);
    const accounts = {
      current: await account("Everyday"),
      serviceEur: await account("Service EUR", "EUR", "transfer service"),
      serviceGbp: await account("Service GBP", "GBP", "transfer service"),
      savings: await account("Home", "GBP", "savings"),
    };
    for (const file of order) await upload(accounts[file], sent[file]);
    expect(await outcome()).toEqual([
      "CONVERTED FROM EUR | transfer | auto | CONVERTED TO GBP",
      "CONVERTED TO GBP | transfer | auto | CONVERTED FROM EUR",
      "MONEY ADDED | transfer | auto | TOP UP SERVICE",
      "RECEIVED | transfer | auto | SENT TO SAVINGS",
      "SENT TO SAVINGS | transfer | auto | RECEIVED",
      "SERVICE FEE | unsorted | none | ",
      "TOP UP SERVICE | transfer | auto | MONEY ADDED",
    ]);
    expect((await transfers()).map((t) => t.status)).toEqual(["linked", "linked", "linked"]);
  });

  it("removes a link it would no longer make, and returns both rows to unsorted", async () => {
    const current = await account("Everyday"), savings = await account("Rainy day");
    await upload(current, bounce.slice(0, 1));
    await upload(savings, unrelated.receipt);
    expect((await transfers()).map((t) => t.status)).toEqual(["linked"]);
    // As the next task's rules might, on a row matching had filed.
    await query("UPDATE transactions SET category = 'Other', one_off = 1, rule_id = 7");

    await upload(current, bounce);
    expect(await transfers()).toEqual([]);
    expect((await transactions())[1]).toEqual({
      id: 2, account_id: savings, amount_minor: 2500, kind: "unsorted", category: null, source: "none",
      rule_id: null, transfer_id: null, reversal_of: null,
    });
  });

  it("keeps the id of a link it finds again, and of a question that becomes one", async () => {
    const current = await account("Everyday"), savings = await account("Rainy day");
    await upload(current, single.out);
    await upload(savings, single.in);
    await upload(current, later.out);
    await upload(savings, later.in);
    const before = await transfers();
    expect(before.map((t) => [t.id, t.status])).toEqual([[1, "linked"], [2, "linked"]]);

    // A second place the first payment might have gone.
    await upload(await account("Third"), single.in);
    expect((await transfers()).map((t) => [t.id, t.out_tx, t.in_tx, t.status])).toEqual([
      [1, 1, 2, "uncertain"], [2, 3, 4, "linked"], [3, 1, 5, "uncertain"],
    ]);
    expect((await transactions())[0]).toMatchObject({ kind: "unsorted", source: "none", transfer_id: null });
  });

  it("still asks about the other pairing after a person rejects one", async () => {
    const current = await account("Everyday"), third = await account("Third"), savings = await account("Rainy day");
    await upload(current, single.out);
    await upload(third, single.out);
    await upload(savings, single.in);
    expect(await transfers()).toHaveLength(2);
    await query("UPDATE transfers SET status = 'rejected', decided_by = 'sam@example.test' WHERE out_tx = 1");
    await rematch();
    expect((await transfers()).map((t) => [t.out_tx, t.in_tx, t.status, t.decided_by])).toEqual([
      [1, 3, "rejected", "sam@example.test"], [2, 3, "uncertain", null],
    ]);
  });

  it("leaves a person's link and a hand correction as they are", async () => {
    const current = await account("Everyday"), savings = await account("Rainy day");
    await upload(current, bounce);
    await upload(savings, unrelated.receipt);
    await query("INSERT INTO transfers (out_tx, in_tx, status, decided_by) VALUES (1, 3, 'linked', 'sam@example.test')");
    await query("UPDATE transactions SET kind = 'transfer', source = 'answer', transfer_id = 1 WHERE id IN (1, 3)");
    await query("UPDATE transactions SET kind = 'income', source = 'hand', reversal_of = NULL WHERE id = 2");
    const before = await transactions();
    await rematch();
    expect(await transactions()).toEqual(before);
    expect((await transfers()).map((t) => [t.id, t.status])).toEqual([[1, "linked"]]);
  });

  it("works the guesses out again when the rate or the currencies change", async () => {
    const current = await account("Everyday"), savings = await account("Home", "GBP", "savings");
    await upload(current, rated.current);
    await upload(savings, rated.savings);
    const asked = async () => (await transfers()).map((t) => t.status);
    await call("PUT", "/api/settings/currencies", { primary: "EUR", secondary: "GBP" });
    expect(await asked()).toEqual([]);
    await call("PUT", "/api/settings/fallbackRate", 0.85);
    expect(await asked()).toEqual(["uncertain"]);
    await call("PUT", "/api/settings/fallbackRate", 0.95);
    expect(await asked()).toEqual([]);
    await call("POST", "/api/import", { settings: { fallbackRate: 0.85 } });
    expect(await asked()).toEqual(["uncertain"]);
    await call("PUT", "/api/settings/currencies", { primary: "EUR", secondary: "CHF" });
    expect(await asked()).toEqual([]);
  });
});

describe("listing transfers", () => {
  it("gives the month's transfers with both sides and their account names", async () => {
    const current = await account("Everyday"), savings = await account("Rainy day");
    await upload(current, overTheMonth.out);
    await upload(savings, overTheMonth.in);

    for (const month of ["2026-12", "2027-01"]) {
      expect(await call("GET", `/api/transfers?month=${month}&status=linked`)).toEqual([{
        id: 1, status: "linked", rate: null,
        out: expect.objectContaining({ id: 1, accountId: current, accountName: "Everyday", amountMinor: -5000,
          currency: "EUR", date: "2026-12-31", kind: "transfer", transferId: 1, pending: false, oneOff: false }),
        in: expect.objectContaining({ id: 2, accountId: savings, accountName: "Rainy day", amountMinor: 5000 }),
      }]);
    }
    expect(await call("GET", "/api/transfers?month=2026-11&status=linked")).toEqual([]);
    expect(await call("GET", "/api/transfers?month=2026-12&status=uncertain")).toEqual([]);
  });

  it("rejects a month or status that is not one", async () => {
    for (const search of ["status=linked", "month=2026-13&status=linked", "month=2026-12", "month=2026-12&status=rejected"]) {
      const res = await sam(`/api/transfers?${search}`);
      expect(res.status, search).toBe(400);
      await res.json();
    }
  });
});
