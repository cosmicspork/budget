import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { refile } from "../src/rules/refile";
import { plain, type Rows } from "./fixtures/transfers";
import { asMember } from "./helpers";

const sam = asMember("sam@example.test");
const nina = asMember("nina@example.test");

async function send(method: string, path: string, body?: unknown, who = sam): Promise<{ status: number; body: any }> {
  const res = await who(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: await res.json() };
}
async function call(method: string, path: string, body?: unknown, who = sam): Promise<any> {
  const res = await send(method, path, body, who);
  expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
}

async function account(name: string, currency = "EUR"): Promise<number> {
  const res = await send("POST", "/api/definitions", plain);
  expect([201, 409]).toContain(res.status);
  return (await call("POST", "/api/accounts", {
    name, ownerEmail: "sam@example.test", currency, kind: "current", definitionId: plain.id,
  })).id;
}

async function upload(accountId: number, rows: Rows): Promise<void> {
  const csv = ["Date,Description,Amount,Status,Other amount,Other currency",
    ...rows.map(([date, what, amount, status]) => [date, what, amount, status ?? "Posted", "", ""].join(","))].join("\n");
  const form = new FormData();
  form.append("file", new File([csv], "a.csv"));
  form.set("account:a.csv", String(accountId));
  const res = await sam("/api/uploads", { method: "POST", body: form });
  expect(((await res.json()) as any).results[0].imported).toBe(true);
}

const household = () => env.HOUSEHOLD.getByName("household");
const query = (statement: string): Promise<Record<string, unknown>[]> =>
  runInDurableObject(household(), (_instance, state) => state.storage.sql.exec(statement).toArray());
const rows = () => query(
  "SELECT description, pending, kind, category, one_off, source, rule_id, transfer_id FROM transactions ORDER BY id");
const filed = async () => (await rows()).map((r) => [r.kind, r.category, r.source]);
const ruleList = async () => (await call("GET", "/api/export")).rules;
const inbox = () => call("GET", "/api/inbox");
const answer = (item: string, body: unknown, who = sam) =>
  send("POST", "/api/inbox/answer", { itemId: item, answer: body }, who);
const undo = (id: number, who = sam) => send("POST", `/api/answers/${id}/undo`, undefined, who);
const correct = (id: number, change: unknown) => send("PATCH", `/api/transactions/${id}`, change);
const eatingOut = { type: "category", name: "Corner Cafe", category: "Eating out", oneOff: false };
const CAFE = "payee:out:CORNER CAFE";
const cafe: Rows = [["2026-12-01", "CORNER CAFE 111111", "-4.50"], ["2026-12-05", "Corner Cafe 222222", "-6.00"]];
const moreCafe: Rows = [["2026-12-09", "CORNER CAFE 333333", "-3.00"]];
const BLANK = ["unsorted", null, "none"];
const none = { status: 200, body: { ok: true } };

describe("the inbox", () => {
  it("groups unsorted outflows by payee and reports count and total", async () => {
    const id = await account("Everyday");
    await upload(id, [...cafe, ["2026-12-02", "KIOSK", "-1.00"], ["2026-12-03", "EMPLOYER", "900.00"],
      ["2026-12-06", "CORNER CAFE", "-2.00", "Pending"]]);
    const items = await inbox();
    expect(items.map((i: any) => i.id)).toEqual([CAFE, "payee:in:EMPLOYER", "payee:out:KIOSK"]);
    expect(items[0]).toMatchObject({
      type: "payee", direction: "out", payeeKey: "CORNER CAFE", name: "Corner Cafe", sample: "Corner Cafe 222222",
      count: 2, totalMinor: -1050, currency: "EUR", totals: [{ currency: "EUR", totalMinor: -1050 }], txIds: [2, 1],
    });
    expect(items[0].transactions[0]).toMatchObject({ id: 2, accountName: "Everyday", currency: "EUR", amountMinor: -600 });
  });

  it("totals each currency apart when a payee was paid in two", async () => {
    await upload(await account("Everyday"), cafe);
    await upload(await account("Abroad", "GBP"), moreCafe);
    expect((await inbox())[0]).toMatchObject({
      count: 3, currency: "EUR", totalMinor: -1050,
      totals: [{ currency: "EUR", totalMinor: -1050 }, { currency: "GBP", totalMinor: -300 }],
    });
  });
});

describe("answering", () => {
  it("a category answer files every matching transaction and makes a rule that files the next upload", async () => {
    const id = await account("Everyday");
    await upload(id, [...cafe, ["2026-12-06", "CORNER CAFE", "-2.00", "Pending"]]);
    // The pending row is filed by the rule, but is no part of the answer.
    expect((await answer(CAFE, eatingOut)).body).toEqual({ ok: true, answerId: 1, filed: 2, ruleId: 1 });
    expect(await filed()).toEqual([
      ["spend", "Eating out", "answer"], ["spend", "Eating out", "answer"], ["spend", "Eating out", "rule"],
    ]);
    expect(await query("SELECT tx_ids FROM answers")).toEqual([{ tx_ids: "[2,1]" }]);
    expect(await ruleList()).toEqual([{ id: 1, payeeKey: "CORNER CAFE", direction: "out", name: "Corner Cafe",
      kind: "category", category: "Eating out", createdBy: "sam@example.test", createdAt: expect.any(String) }]);
    await upload(id, moreCafe);
    expect((await rows()).at(-1)).toMatchObject({ kind: "spend", category: "Eating out", source: "rule", rule_id: 1 });
    expect(await inbox()).toEqual([]);
  });

  it("a one-off answer files only these transactions and makes no rule, so the payee is asked again", async () => {
    const id = await account("Everyday");
    await upload(id, cafe);
    expect((await answer(CAFE, { ...eatingOut, oneOff: true })).body).toMatchObject({ ok: true, filed: 2, ruleId: null });
    expect((await rows()).map((r) => [r.one_off, r.source])).toEqual([[1, "answer"], [1, "answer"]]);
    expect(await ruleList()).toEqual([]);
    await upload(id, moreCafe);
    expect((await inbox())[0]).toMatchObject({ id: CAFE, count: 1 });
  });

  it("an income answer keeps the money out of spending", async () => {
    await upload(await account("Everyday"), [["2026-12-03", "EMPLOYER", "900.00"]]);
    await call("POST", "/api/inbox/answer", { itemId: "payee:in:EMPLOYER", answer: { type: "income", name: "Work" } });
    expect(await filed()).toEqual([["income", null, "answer"]]);
    expect(await ruleList()).toEqual([expect.objectContaining({ kind: "income", direction: "in", category: null })]);
  });

  it("a refund answer files the money under a category", async () => {
    await upload(await account("Everyday"), [["2026-12-03", "SHOE SHOP", "30.00"]]);
    await answer("payee:in:SHOE SHOP", { type: "refund", name: "Shoe Shop", category: "Shopping" });
    expect(await filed()).toEqual([["refund", "Shopping", "answer"]]);
  });

  it("an own money answer marks transfers and makes a rule of that kind", async () => {
    const id = await account("Everyday");
    await upload(id, [["2026-12-03", "OLD SAVINGS", "-50.00"]]);
    await answer("payee:out:OLD SAVINGS", { type: "own money", name: "Old savings" });
    await upload(id, [["2026-12-09", "OLD SAVINGS", "-60.00"]]);
    expect(await filed()).toEqual([["transfer", null, "answer"], ["transfer", null, "rule"]]);
    expect(await ruleList()).toEqual([expect.objectContaining({ kind: "own money", category: null })]);
  });

  it("refuses an answer that does not suit the item", async () => {
    await upload(await account("Everyday"), [...cafe, ["2026-12-03", "EMPLOYER", "900.00"]]);
    for (const [item, body] of [
      [CAFE, { type: "income", name: "x" }], [CAFE, { ...eatingOut, category: "Sweets" }], [CAFE, { ...eatingOut, name: " " }],
      [CAFE, { ...eatingOut, oneOff: "yes" }], [CAFE, { type: "transfer", yes: true }], [CAFE, null],
      ["payee:in:EMPLOYER", eatingOut],
    ] as const) {
      const res = await answer(item, body);
      expect(res, JSON.stringify(body)).toMatchObject({ status: 400, body: { ok: false, reason: expect.any(String) } });
    }
    expect(await query("SELECT * FROM answers")).toEqual([]);
    expect((await answer("payee:out:NOBODY", eatingOut)).body).toEqual({ ok: false, reason: "There is nothing to answer here any more." });
  });

  it("answering an item twice is refused and says who answered and what they chose", async () => {
    await upload(await account("Everyday"), cafe);
    await call("PUT", "/api/members", { email: "nina@example.test", name: "Nina" });
    await answer(CAFE, eatingOut, nina);
    expect(await answer(CAFE, { ...eatingOut, category: "Groceries" })).toEqual({
      status: 409, body: { ok: false, reason: "already answered", by: "Nina", summary: "Corner Cafe, Eating out (2)" },
    });
  });

  it("two people answering at the same moment get one answer and one already answered", async () => {
    await upload(await account("Everyday"), cafe);
    const both = await Promise.all([answer(CAFE, eatingOut, sam), answer(CAFE, { ...eatingOut, category: "Groceries" }, nina)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = both[0]!.status === 200 ? { who: "sam", category: "Eating out" } : { who: "nina", category: "Groceries" };
    expect(both.find((r) => r.status === 409)!.body).toEqual(
      { ok: false, reason: "already answered", by: won.who, summary: `Corner Cafe, ${won.category} (2)` });
    expect((await filed()).map((f) => f[1])).toEqual([won.category, won.category]);
    expect(await query("SELECT * FROM answers")).toHaveLength(1);
    expect(await ruleList()).toHaveLength(1);
  });

  it("updates a rule that already exists for the payee and direction", async () => {
    await upload(await account("Everyday"), cafe);
    await answer(CAFE, eatingOut);
    await correct(1, { kind: "transfer" });
    await correct(2, { kind: "transfer" });
    // As an unlink would leave it: unsorted, and no rule may file it.
    await query("UPDATE transactions SET kind = 'unsorted', category = NULL WHERE id = 1");
    expect((await answer(CAFE, { ...eatingOut, category: "Groceries" })).body).toMatchObject({ ok: true, ruleId: 1 });
    expect(await ruleList()).toEqual([expect.objectContaining({ id: 1, category: "Groceries" })]);
  });
});

describe("undoing", () => {
  it("undo by the other member restores the item and removes the rule", async () => {
    const id = await account("Everyday");
    await upload(id, cafe);
    const before = await inbox();
    await answer(CAFE, eatingOut);
    // A row the rule filed goes back with it.
    await upload(id, moreCafe);
    expect(await undo(1, nina)).toEqual(none);
    expect(await ruleList()).toEqual([]);
    expect(await filed()).toEqual([BLANK, BLANK, BLANK]);
    expect((await inbox())[0]).toMatchObject({ id: before[0].id, count: 3 });
    expect(await undo(1)).toMatchObject({ status: 409, body: { ok: false, reason: expect.stringMatching(/already/) } });
    expect(await undo(99)).toMatchObject({ status: 409, body: { ok: false } });
  });

  it("leaves a hand correction alone", async () => {
    await upload(await account("Everyday"), cafe);
    await answer(CAFE, eatingOut);
    await correct(1, { category: "Health" });
    await undo(1);
    expect(await filed()).toEqual([["spend", "Health", "hand"], BLANK]);
  });

  it("puts back a rule that the answer changed", async () => {
    await upload(await account("Everyday"), cafe);
    await correct(1, { kind: "transfer" });
    await query("UPDATE transactions SET kind = 'unsorted' WHERE id = 1");
    await call("POST", "/api/import", { rules: [
      { payeeKey: "corner  cafe", direction: "out", name: "Cafe", kind: "category", category: "Health" },
    ] });
    await answer(CAFE, eatingOut);
    await undo(1);
    expect(await ruleList()).toEqual([expect.objectContaining({ name: "Cafe", category: "Health" })]);
    // The hand row is by hand again; the other is filed by the rule that came back.
    expect(await filed()).toEqual([["unsorted", null, "hand"], ["spend", "Health", "rule"]]);
  });

  /** Two answers about one payee, the second changing the rule the first made. */
  async function twoAnswers(): Promise<void> {
    await upload(await account("Everyday"), cafe);
    await answer(CAFE, eatingOut);
    await query("UPDATE transactions SET kind = 'unsorted', category = NULL, source = 'hand', rule_id = NULL WHERE id = 1");
    await answer(CAFE, { ...eatingOut, category: "Groceries" });
  }

  it("does not delete a rule that a later answer changed", async () => {
    await twoAnswers();
    await undo(1);
    expect(await ruleList()).toEqual([expect.objectContaining({ category: "Groceries" })]);
    expect(await filed()).toEqual([["spend", "Groceries", "answer"], ["spend", "Groceries", "rule"]]);
    // With both undone, no rule is left, whichever was undone first.
    await undo(2);
    expect(await ruleList()).toEqual([]);
  });

  it("puts the first rule back when the later answer is undone", async () => {
    await twoAnswers();
    await undo(2);
    expect(await ruleList()).toEqual([expect.objectContaining({ category: "Eating out" })]);
    await undo(1);
    expect(await ruleList()).toEqual([]);
  });

  it("does not delete a rule that an import has since changed", async () => {
    await upload(await account("Everyday"), cafe);
    await answer(CAFE, eatingOut);
    await call("POST", "/api/import", { rules: [
      { payeeKey: "CORNER CAFE", direction: "out", name: "Cafe", kind: "category", category: "Health" },
    ] });
    await undo(1);
    expect(await ruleList()).toEqual([expect.objectContaining({ category: "Health" })]);
  });

  const importCafe = (category: string) => call("POST", "/api/import", { rules: [
    { payeeKey: "CORNER CAFE", direction: "out", name: "Cafe", kind: "category", category },
  ] });

  it.each([
    ["a one-off", true, BLANK],
    ["an answer whose rule an import has since changed", false, ["spend", "Health", "rule"]],
  ])("takes back %s though a transfer was answered no in between", async (_, oneOff, after) => {
    const id = await account("Everyday"), third = await account("Third"), savings = await account("Rainy day");
    await upload(id, [cafe[0]!]);
    await upload(third, [cafe[0]!]);
    await answer(CAFE, { ...eatingOut, oneOff });
    if (!oneOff) await importCafe("Health");
    // Either payment might be the one that arrived, so each is asked about.
    await upload(savings, [["2026-12-01", "IN", "4.50"]]);
    expect((await answer("transfer:1", { type: "transfer", yes: false })).status).toBe(200);
    expect(await undo(1)).toEqual(none);
    expect((await filed()).slice(0, 2)).toEqual([after, after]);
  });

  /** A Corner Cafe payment that was taken for a transfer, and said by hand not to be one. */
  async function unlinked(id: number, other: number, amount: string): Promise<void> {
    await upload(id, [["2026-12-20", "CORNER CAFE", `-${amount}`]]);
    await upload(other, [["2026-12-20", "IN", amount]]);
    const [row] = await query(`SELECT id FROM transactions WHERE amount_minor = -${Number(amount) * 100} AND transfer_id IS NOT NULL`);
    expect(await correct(row!.id as number, { unlink: true })).toEqual(none);
  }
  const cafeRows = async () => (await rows()).filter((r) => String(r.description).startsWith("CORNER CAFE"))
    .map((r) => [r.kind, r.category, r.source]);

  it("files rows again under the rule it puts back", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, [["2026-12-20", "CORNER CAFE", "-7.00"]]);
    await upload(other, [["2026-12-20", "IN", "7.00"]]);
    await importCafe("Health");
    expect(await correct(1, { unlink: true })).toEqual(none);
    await answer(CAFE, { ...eatingOut, category: "Groceries" });
    await upload(id, moreCafe);
    expect(await cafeRows()).toEqual([["spend", "Groceries", "answer"], ["spend", "Groceries", "rule"]]);
    expect(await undo(1)).toEqual(none);
    expect(await cafeRows()).toEqual([["unsorted", null, "hand"], ["spend", "Health", "rule"]]);
  });

  it("files rows again under the rule a later answer made", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, [cafe[0]!]);
    await answer(CAFE, { ...eatingOut, category: "Health" });
    await upload(id, moreCafe);
    await unlinked(id, other, "9.00");
    await answer(CAFE, { ...eatingOut, category: "Groceries" });
    expect((await cafeRows()).map((r) => r[1])).toEqual(["Health", "Health", "Groceries"]);
    expect(await undo(1)).toEqual(none);
    expect(await cafeRows()).toEqual([
      ["spend", "Groceries", "rule"], ["spend", "Groceries", "rule"], ["spend", "Groceries", "answer"],
    ]);
  });

  it("lists answers with who, when, what and whether they can be undone", async () => {
    await upload(await account("Everyday"), [...cafe, ["2026-12-02", "KIOSK", "-1.00"]]);
    await answer(CAFE, eatingOut);
    await answer("payee:out:KIOSK", { ...eatingOut, name: "Kiosk", oneOff: true }, nina);
    await undo(1);
    expect(await call("GET", "/api/answers?limit=20")).toEqual([
      { id: 2, itemId: "payee:out:KIOSK", by: "nina", byEmail: "nina@example.test", at: expect.any(String),
        summary: "Kiosk, Eating out, one-off (1)", canUndo: true },
      { id: 1, itemId: CAFE, by: "sam", byEmail: "sam@example.test", at: expect.any(String),
        summary: "Corner Cafe, Eating out (2)", canUndo: false },
    ]);
    expect(await call("GET", "/api/answers?limit=1")).toHaveLength(1);
  });
});

describe("deleting a rule", () => {
  it("returns its transactions to the inbox except hand-corrected ones", async () => {
    const id = await account("Everyday");
    await upload(id, cafe);
    await answer(CAFE, eatingOut);
    await upload(id, moreCafe);
    await correct(1, { category: "Health" });
    expect(await call("DELETE", "/api/rules/1")).toEqual({ returned: 2 });
    expect(await filed()).toEqual([["spend", "Health", "hand"], BLANK, BLANK]);
    expect((await inbox())[0]).toMatchObject({ id: CAFE, count: 2 });
    // There is nothing left of the answer to undo.
    expect((await call("GET", "/api/answers"))[0].canUndo).toBe(false);
    expect((await undo(1)).status).toBe(409);
    expect((await send("DELETE", "/api/rules/1")).status).toBe(404);
  });

  it("gives a row its hand mark back", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, [["2026-12-03", "OUT", "-50.00"]]);
    await upload(other, [["2026-12-03", "IN", "50.00"]]);
    await correct(1, { unlink: true });
    await answer("payee:out:OUT", { ...eatingOut, name: "Out" });
    expect(await call("DELETE", "/api/rules/1")).toEqual({ returned: 1 });
    expect(await filed()).toEqual([["unsorted", null, "hand"], BLANK]);
  });
});

describe("hand corrections", () => {
  it("survives a rule change and a later transfer match", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, cafe);
    expect(await correct(1, { category: "Health", oneOff: true })).toEqual(none);
    await answer(CAFE, eatingOut);
    await call("POST", "/api/import", { rules: [
      { payeeKey: "CORNER CAFE", direction: "out", name: "Cafe", kind: "category", category: "Other" },
    ] });
    await upload(other, [["2026-12-01", "IN", "4.50"]]);
    expect((await rows())[0]).toMatchObject({ kind: "spend", category: "Health", one_off: 1, source: "hand", transfer_id: null });
  });

  it("unlinking a transfer returns both sides to spending decisions and it is never relinked", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, [["2026-12-03", "OUT", "-50.00"]]);
    await upload(other, [["2026-12-03", "IN", "50.00"]]);
    expect(await inbox()).toEqual([]);
    expect(await correct(1, { unlink: true })).toEqual(none);
    expect(await filed()).toEqual([["unsorted", null, "hand"], BLANK]);
    expect((await inbox()).map((i: any) => i.id).sort()).toEqual(["payee:in:IN", "payee:out:OUT"]);
    await upload(other, [["2026-12-20", "LATER", "1.00"]]);
    expect(await query("SELECT status, decided_by FROM transfers")).toEqual([{ status: "rejected", decided_by: "sam@example.test" }]);
  });

  it("breaks a link when a linked row is given a category", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, [["2026-12-03", "OUT", "-50.00"]]);
    await upload(other, [["2026-12-03", "IN", "50.00"]]);
    await correct(1, { category: "Other" });
    expect(await filed()).toEqual([["spend", "Other", "hand"], BLANK]);
    expect((await rows()).map((r) => r.transfer_id)).toEqual([null, null]);
  });

  it("keeps a link whose row is marked as the transfer it is", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, [["2026-12-03", "OUT", "-50.00"]]);
    await upload(other, [["2026-12-03", "IN", "50.00"]]);
    await correct(1, { kind: "transfer" });
    expect(await filed()).toEqual([["transfer", null, "hand"], ["transfer", null, "auto"]]);
    expect((await rows()).map((r) => r.transfer_id)).toEqual([1, 1]);
  });

  it("releases the other side of a reversal", async () => {
    await upload(await account("Everyday"), [["2026-12-03", "ACME", "-25.00"], ["2026-12-04", "ACME", "25.00"]]);
    await correct(1, { category: "Other" });
    expect(await filed()).toEqual([["spend", "Other", "hand"], BLANK]);
  });

  it("refuses what cannot be corrected, saying why", async () => {
    await upload(await account("Everyday"), [...cafe, ["2026-12-06", "CORNER CAFE", "-2.00", "Pending"]]);
    for (const [id, change, reason] of [
      [3, { category: "Other" }, /pending/], [1, {}, /change/], [1, { unlink: true }, /not linked/],
      [1, { oneOff: true }, /category/], [1, { kind: "spend" }, /category/], [1, { kind: "income" }, /going out/],
      [1, { category: "Sweets" }, /category/i], [1, { kind: "transfer", category: "Other" }, /category/],
      [1, { kind: "gift" }, /kind/], [1, { oneOff: false }, /one-off/], [99, { category: "Other" }, /no such/],
    ] as const) {
      const res = await correct(id, change);
      expect(res.status, JSON.stringify(change)).toBe(id === 99 ? 404 : 400);
      expect(res.body.reason).toMatch(reason);
    }
    expect(await filed()).toEqual([BLANK, BLANK, BLANK]);
  });
});

describe("uncertain transfers", () => {
  /** Two payments that could each be the one that arrived. */
  async function question() {
    const id = await account("Everyday"), third = await account("Third"), savings = await account("Rainy day");
    await upload(id, [["2026-12-03", "OUT", "-50.00"]]);
    await upload(third, [["2026-12-03", "OUT", "-50.00"]]);
    await upload(savings, [["2026-12-03", "IN", "50.00"]]);
    return (await inbox()).filter((i: any) => i.type === "transfer");
  }
  const transfers = () => query("SELECT id, out_tx, status, decided_by FROM transfers ORDER BY id");

  it("shows both sides with their accounts", async () => {
    const [first] = await question();
    expect(first).toMatchObject({
      id: "transfer:1", transferId: 1, rate: null,
      out: { id: 1, accountName: "Everyday", currency: "EUR" }, in: { id: 3, accountName: "Rainy day" },
    });
  });

  it("is not also asked about as a payee until it is answered", async () => {
    await question();
    const ids = async () => (await inbox()).map((i: any) => i.id);
    expect(await ids()).toEqual(["transfer:1", "transfer:2"]);
    expect((await answer("payee:out:OUT", eatingOut)).status).toBe(400);
    // A rule may still file one of them meanwhile.
    await call("POST", "/api/import", { rules: [{ payeeKey: "IN", direction: "in", name: "In", kind: "income" }] });
    expect((await filed())[2]).toEqual(["income", null, "rule"]);
    expect(await ids()).toEqual(["transfer:1", "transfer:2"]);
    await answer("transfer:1", { type: "transfer", yes: false });
    // The other payment is still asked about, so it is not counted here.
    expect((await inbox()).slice(1)).toEqual([expect.objectContaining(
      { id: "payee:out:OUT", count: 1, totalMinor: -5000, txIds: [1] })]);
  });

  it("does not give the id of a dropped question or link to another", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, [["2026-12-03", "ACME", "-25.00"]]);
    await upload(other, [["2026-12-03", "IN", "25.00"]]);
    // The payment came back, so it was no transfer.
    await upload(id, [["2026-12-04", "ACME", "25.00"]]);
    expect(await transfers()).toEqual([]);
    await upload(id, [["2026-12-20", "OUT", "-30.00"]]);
    await upload(other, [["2026-12-20", "IN AGAIN", "30.00"]]);
    expect((await transfers()).map((t) => t.id)).toEqual([2]);
    expect((await answer("transfer:1", { type: "transfer", yes: false })).status).toBe(400);
  });

  it("yes links the pair, drops the other question, and can be undone", async () => {
    await question();
    expect((await answer("transfer:1", { type: "transfer", yes: true })).body).toEqual({ ok: true, answerId: 1, filed: 2, ruleId: null });
    expect(await transfers()).toEqual([{ id: 1, out_tx: 1, status: "linked", decided_by: "sam@example.test" }]);
    expect((await rows()).map((r) => [r.kind, r.source, r.transfer_id])).toEqual(
      [["transfer", "answer", 1], ["unsorted", "none", null], ["transfer", "answer", 1]]);
    expect((await answer("transfer:1", { type: "transfer", yes: false }, nina)).body).toEqual(
      { ok: false, reason: "already answered", by: "sam", summary: "EUR 50.00 is a transfer" });
    expect(await undo(1, nina)).toEqual(none);
    expect((await transfers()).map((t) => t.status)).toEqual(["uncertain", "uncertain"]);
    expect(await filed()).toEqual([BLANK, BLANK, BLANK]);
  });

  it("no rejects the pair and returns both sides to unsorted, and can be undone", async () => {
    await question();
    await answer("transfer:1", { type: "transfer", yes: false });
    expect((await transfers())[0]).toMatchObject({ id: 1, status: "rejected", decided_by: "sam@example.test" });
    expect(await filed()).toEqual([BLANK, BLANK, BLANK]);
    await undo(1);
    expect((await transfers()).map((t) => [t.id, t.status])).toEqual([[1, "uncertain"], [2, "uncertain"]]);
  });

  it("cannot undo a yes that a hand correction has overruled", async () => {
    await question();
    await answer("transfer:1", { type: "transfer", yes: true });
    await correct(1, { unlink: true });
    expect((await call("GET", "/api/answers"))[0].canUndo).toBe(false);
    expect((await undo(1)).status).toBe(409);
    expect((await transfers())[0]).toMatchObject({ status: "rejected" });
  });
});

describe("refiling", () => {
  it("files rows already here once their rules are imported, and changes nothing when run again", async () => {
    const id = await account("Everyday"), other = await account("Rainy day");
    await upload(id, [...cafe, ["2026-12-03", "ACME", "-25.00"], ["2026-12-04", "ACME", "25.00"]]);
    await upload(other, [["2026-12-20", "OLD SAVINGS", "7.00"]]);
    await call("POST", "/api/import", { rules: [
      { payeeKey: "corner cafe", direction: "out", name: "Corner Cafe", kind: "category", category: "Eating out" },
      { payeeKey: "Old  Savings", direction: "in", name: "Old savings", kind: "own money" },
      // The reversal outranks this.
      { payeeKey: "acme", direction: "out", name: "Acme", kind: "own money" },
    ] });
    const before = await rows();
    expect(before.map((r) => [r.kind, r.source])).toEqual([
      ["spend", "rule"], ["spend", "rule"], ["reversed", "auto"], ["reversed", "auto"], ["transfer", "rule"],
    ]);
    for (let i = 0; i < 2; i++) {
      await runInDurableObject(household(), (_instance, state) =>
        state.storage.transactionSync(() => refile(state.storage.sql)));
    }
    expect(await rows()).toEqual(before);
  });

  it("reverses a payment that an own money rule had filed before it came back", async () => {
    const id = await account("Everyday");
    await call("POST", "/api/import", { rules: [{ payeeKey: "ACME", direction: "out", name: "Acme", kind: "own money" }] });
    await upload(id, [["2026-12-03", "ACME", "-25.00"]]);
    await upload(id, [["2026-12-04", "ACME", "25.00"]]);
    expect((await filed()).map((f) => f[0])).toEqual(["reversed", "reversed"]);
  });
});

describe("a rule changed by an import", () => {
  const importRule = (kind: string, category: string | null, name = "Corner Cafe") => call("POST", "/api/import", { rules: [
    { payeeKey: "CORNER CAFE", direction: "out", name, kind, category },
  ] });

  it("files again the rows it had filed, but not one corrected by hand or filed as a one-off", async () => {
    const id = await account("Everyday");
    await upload(id, [["2026-12-01", "CORNER CAFE", "-1.00"]]);
    await answer(CAFE, { ...eatingOut, oneOff: true });
    await upload(id, [["2026-12-02", "CORNER CAFE", "-2.00"], ["2026-12-03", "CORNER CAFE", "-3.00"]]);
    await answer(CAFE, eatingOut);
    await upload(id, [["2026-12-04", "CORNER CAFE", "-4.00"]]);
    await correct(3, { category: "Shopping" });
    const [oneOff, , byHand] = await filed();

    await importRule("category", "Health");
    expect(await filed()).toEqual([oneOff, ["spend", "Health", "rule"], byHand, ["spend", "Health", "rule"]]);
    await importRule("own money", null);
    expect((await filed()).map(([kind]) => kind)).toEqual(["spend", "transfer", "spend", "transfer"]);
    expect(await ruleList()).toHaveLength(1);
  });

  it("leaves the rows as they are when only its name changed", async () => {
    await upload(await account("Everyday"), cafe);
    await answer(CAFE, eatingOut);
    const before = await rows();
    await importRule("category", "Eating out", "The cafe");
    expect(await rows()).toEqual(before);
    expect(await ruleList()).toEqual([expect.objectContaining({ name: "The cafe" })]);
  });
});

describe("a changed payee pattern", () => {
  const shops: Rows = [["2026-12-01", "SHOP ACME TOWN", "-1.00"], ["2026-12-02", "SHOP ACME TOWN", "-2.00"],
    ["2026-12-03", "SHOP BOOKS TOWN", "-3.00"], ["2026-12-03", "SHOP BOOKS TOWN", "8.00"], ["2026-12-04", "SHOP NEW TOWN", "-4.00", "Pending"]];
  const SHOP = "^SHOP (\\w+)";
  const save = (payeePattern?: string) => send("PUT", "/api/definitions/plain", { ...plain, payeePattern });
  const keys = async () => (await query("SELECT payee_key FROM transactions ORDER BY id")).map((r) => r.payee_key);
  const groceries = { type: "category", name: "Acme", category: "Groceries", oneOff: false };
  const ruleKeys = async () => (await ruleList()).map((rule: any) => [rule.payeeKey, rule.direction, rule.category]);

  it("names stored rows afresh, pending ones too, and moves the rules with them", async () => {
    const id = await account("Everyday");
    await upload(id, shops);
    await answer("payee:out:SHOP ACME TOWN", groceries);
    const before = await filed();

    expect((await save(SHOP)).status).toBe(200);
    expect(await keys()).toEqual(["ACME", "ACME", "BOOKS", "BOOKS", "NEW"]);
    expect(await filed()).toEqual(before);
    expect(await ruleKeys()).toEqual([["ACME", "out", "Groceries"]]);
    expect((await inbox()).map((item: any) => item.id)).toEqual(["payee:in:BOOKS", "payee:out:BOOKS"]);

    // The rule files what comes next under the new name.
    await upload(id, [["2026-12-08", "SHOP ACME ELSEWHERE", "-5.00"]]);
    expect((await filed()).at(-1)).toEqual(["spend", "Groceries", "rule"]);
    // The answer still stands for its item, and can still be taken back.
    expect((await answer("payee:out:ACME", groceries)).body).toMatchObject({ reason: "already answered", by: "sam" });
    expect((await undo(1)).status).toBe(200);
    expect(await ruleList()).toEqual([]);
    expect((await inbox()).map((item: any) => item.id)).toContain("payee:out:ACME");
  });

  it("does it through an import, and changes nothing when the pattern is the same", async () => {
    await upload(await account("Everyday"), shops);
    await answer("payee:out:SHOP ACME TOWN", groceries);
    await call("POST", "/api/import", { definitions: [{ ...plain, payeePattern: SHOP }] });
    expect(await ruleKeys()).toEqual([["ACME", "out", "Groceries"]]);
    const before = await rows();
    expect((await save(SHOP)).status).toBe(200);
    expect(await rows()).toEqual(before);
    expect((await save()).status).toBe(200);
    expect(await keys()).toContain("SHOP ACME TOWN");
    expect(await ruleKeys()).toEqual([["SHOP ACME TOWN", "out", "Groceries"]]);
  });

  describe("with a settings file", () => {
    const both = [["ACME", "out", "Groceries"], ["BOOKS", "out", "Shopping"]];
    const old = [["SHOP ACME TOWN", "out", "Groceries"], ["SHOP BOOKS TOWN", "out", "Shopping"]];
    /** Two shops filed by a rule each, and the file as it was then. */
    const exported = async (): Promise<any> => {
      await upload(await account("Everyday"), shops);
      await answer("payee:out:SHOP ACME TOWN", groceries);
      await answer("payee:out:SHOP BOOKS TOWN", { ...groceries, name: "Books", category: "Shopping" });
      return call("GET", "/api/export");
    };
    const sorted = async () => (await filed()).filter(([kind]) => kind === "spend").map(([, category]) => category);
    const FILED = ["Groceries", "Groceries", "Shopping"];

    it("ends with the file's rules when the pattern was changed in the file", async () => {
      const file = await exported();
      expect(await sorted()).toEqual(FILED);
      await call("POST", "/api/import", { ...file, definitions: [{ ...plain, payeePattern: SHOP }] });
      expect(await ruleKeys()).toEqual(both);
      expect(await sorted()).toEqual(FILED);
    });

    it("ends with the file's rules when the pattern was changed in the app since, and a rule with it", async () => {
      const file = await exported();
      expect((await save(SHOP)).status).toBe(200);
      const [acme] = file.rules;
      await call("POST", "/api/import", { rules: [{ ...acme, payeeKey: "ACME", category: "Health" }] });
      await call("POST", "/api/import", file);
      expect(await ruleKeys()).toEqual(old);
      expect(await sorted()).toEqual(FILED);
    });

    it("ends with the file's rules when they already have their new names", async () => {
      const file = await exported();
      const rules = file.rules.map((rule: any, i: number) => ({ ...rule, payeeKey: both[i]![0] }));
      rules[0].category = "Health";
      await call("POST", "/api/import", { ...file, rules, definitions: [{ ...plain, payeePattern: SHOP }] });
      expect(await ruleKeys()).toEqual([["ACME", "out", "Health"], both[1]]);
      expect(await sorted()).toEqual(["Health", "Health", "Shopping"]);
    });
  });

  it("is refused when it would give two rules that differ one payee, and changes nothing", async () => {
    await upload(await account("Everyday"), shops);
    await answer("payee:out:SHOP ACME TOWN", groceries);
    await answer("payee:out:SHOP BOOKS TOWN", { ...groceries, name: "Books", category: "Shopping" });
    const before = [await rows(), await keys(), await ruleList()];
    const res = await save("^(SHOP)");
    expect(res.status).toBe(409);
    expect(res.body.reason).toBe('With this payeePattern "Acme" and "Books" would become one payee, "SHOP", but their rules differ. '
      + "Delete one of the two rules first, or change the pattern. Nothing was changed.");
    expect([await rows(), await keys(), await ruleList()]).toEqual(before);
    expect((await call("GET", "/api/export")).definitions[0]).not.toHaveProperty("payeePattern");
  });

  it("joins two rules that say the same", async () => {
    await upload(await account("Everyday"), shops);
    await answer("payee:out:SHOP ACME TOWN", groceries);
    await answer("payee:out:SHOP BOOKS TOWN", { ...groceries, name: "Books" });
    expect((await save("^(SHOP)")).status).toBe(200);
    expect(await ruleKeys()).toEqual([["SHOP", "out", "Groceries"]]);
    const [rule] = await ruleList();
    expect((await rows()).filter((r) => r.kind === "spend").map((r) => r.rule_id)).toEqual(Array(4).fill(rule.id));
    await call("DELETE", `/api/rules/${rule.id}`);
    expect((await filed()).filter(([kind]) => kind === "spend")).toEqual([]);
  });

  it("keeps a rule another account still needs, and what was sorted stays sorted", async () => {
    const id = await account("Everyday");
    await call("POST", "/api/definitions", { ...plain, id: "other" });
    const other = (await call("POST", "/api/accounts", {
      name: "Other", ownerEmail: "sam@example.test", currency: "EUR", kind: "current", definitionId: "other",
    })).id;
    await upload(id, shops.slice(0, 1));
    await upload(other, shops.slice(0, 1));
    await answer("payee:out:SHOP ACME TOWN", groceries);
    expect((await save(SHOP)).status).toBe(200);
    expect(await keys()).toEqual(["ACME", "SHOP ACME TOWN"]);
    expect(await ruleKeys()).toEqual([["SHOP ACME TOWN", "out", "Groceries"]]);
    expect((await filed()).map(([kind]) => kind)).toEqual(["spend", "spend"]);
  });

  it("files a row by the rule its new name already has", async () => {
    await upload(await account("Everyday"), shops.slice(0, 1));
    await answer("payee:out:SHOP ACME TOWN", { ...groceries, oneOff: true });
    await upload((await call("GET", "/api/export")).accounts[0].id, shops.slice(2, 3));
    await call("POST", "/api/import", { rules: [{ payeeKey: "BOOKS", direction: "out", name: "Books", kind: "category", category: "Shopping" }] });
    expect((await filed())[1]).toEqual(BLANK);
    expect((await save(SHOP)).status).toBe(200);
    expect(await filed()).toEqual([["spend", "Groceries", "answer"], ["spend", "Shopping", "rule"]]);
  });
});
