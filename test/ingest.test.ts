import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { identityKeys } from "../src/ingest/identity";
import { ingestRows } from "../src/ingest/ingest";
import type { Definition } from "../src/parse/definition";
import type { ParsedRow } from "../src/types";
import { shape1, shape5 } from "./fixtures/definitions";

const r = (date: string, amountMinor: number, description: string, more: Partial<ParsedRow> = {}): ParsedRow =>
  ({ date, amountMinor, description, pending: false, ...more });
const pending = (date: string, amountMinor: number, description: string, more: Partial<ParsedRow> = {}) =>
  r(date, amountMinor, description, { ...more, pending: true });

describe("identityKeys", () => {
  it("counts repeats within a file", () => {
    const rows = [r("2026-01-05", -1800, "APP STORE"), r("2026-01-05", -1800, "APP STORE"), r("2026-01-05", -900, "APP STORE")];
    expect(identityKeys(rows, "count").map((k) => k.occurrence)).toEqual([0, 1, 0]);
  });

  it("builds each kind of key", () => {
    const row = r("2026-01-05", -900, "SHOP", { id: "TX-1", reference: "REF9", balanceMinor: 5000 });
    expect((["id", "reference", "balance", "count"] as const).map((kind) => identityKeys([row], kind)[0]!.key)).toEqual([
      "id:TX-1|-900", "ref:REF9|2026-01-05|-900", "bal:2026-01-05|-900|5000", "cnt:2026-01-05|-900|SHOP",
    ]);
  });

  it("keeps a fee apart from the payment whose ID it shares, whichever file it comes in", async () => {
    const payment = r("2026-01-05", -10000, "SENT", { id: "TX-1" }), fee = r("2026-01-05", -150, "FEE", { id: "TX-1" });
    const { counts, stored } = await ingest(shape5, [payment], [fee], [payment, fee]);
    expect(counts).toEqual([counted(1, 0), counted(1, 0), counted(0, 2)]);
    expect(stored).toHaveLength(2);
  });

  it("refuses a posted row without the field the identity names", () => {
    for (const kind of ["id", "reference", "balance"] as const) {
      expect(() => identityKeys([r("2026-01-05", -900, "SHOP")], kind), kind).toThrow(/Nothing was imported/);
    }
  });

  it("keys pending rows apart from posted ones, by date, amount and description alone", () => {
    const rows = [r("2026-01-05", -900, "SHOP"), pending("2026-01-05", -900, "SHOP"), pending("2026-01-05", -900, "SHOP")];
    expect(identityKeys(rows, "count").map((k) => [k.key, k.occurrence])).toEqual([
      ["cnt:2026-01-05|-900|SHOP", 0], ["pending:2026-01-05|-900|SHOP", 0], ["pending:2026-01-05|-900|SHOP", 1],
    ]);
    for (const kind of ["id", "reference", "balance"] as const) {
      expect(identityKeys([pending("2026-01-05", -900, "SHOP")], kind)[0]!.key, kind).toBe("pending:2026-01-05|-900|SHOP");
    }
  });
});

/** Ingest each file in turn into one account, noting each as an accepted upload. */
function ingest(def: Definition, ...files: ParsedRow[][]) {
  return runInDurableObject(env.HOUSEHOLD.getByName("household"), (_instance, state) => {
    const { sql } = state.storage;
    const counts = files.map((rows, i) => state.storage.transactionSync(() => {
      const result = ingestRows(sql, 1, i + 1, def, "EUR", rows);
      sql.exec(
        `INSERT INTO uploads (id, account_id, filename, sha256, by_email, at, imported, to_date)
         VALUES (?, 1, 'f', 'x', 'sam@example.test', 'now', 1, ?)`,
        i + 1, rows.map((row) => row.date).sort().at(-1) ?? null,
      );
      return result;
    }));
    const stored = sql.exec("SELECT date, amount_minor AS amount, description, pending FROM transactions ORDER BY date, id").toArray()
      .map((t) => `${t.date} ${t.amount} ${t.description}${t.pending ? " (pending)" : ""}`);
    return { counts, stored };
  });
}

const counted = (added: number, existing: number, held = 0, pendingSkipped = 0) =>
  ({ added, existing, pending: held, pendingSkipped });

describe("ingestRows", () => {
  const before = r("2026-01-01", -100, "BAKERY");
  const hold = pending("2026-01-05", -500, "CARD HOLD");

  it("drops a pending row once a newer export covering its date lists it as posted, whatever it posted as", async () => {
    for (const [date, amount] of [["2026-01-07", -575], ["2026-01-11", -500], ["2026-01-06", -500]] as const) {
      const { counts, stored } = await ingest(shape1, [before, hold], [before, r(date, amount, "CORNER PANTRY")]);
      expect(counts, date).toEqual([counted(1, 0, 1), counted(1, 1)]);
      expect(stored, date).toEqual(["2026-01-01 -100 BAKERY", `${date} ${amount} CORNER PANTRY`]);
      await empty();
    }
  });

  it("goes by the latest date in a file, so one posted before the hold's date waits for a later export", async () => {
    const posted = r("2026-01-04", -500, "CORNER PANTRY");
    const first = await ingest(shape1, [before, hold], [before, posted]);
    expect(first.stored).toEqual(["2026-01-01 -100 BAKERY", "2026-01-04 -500 CORNER PANTRY", "2026-01-05 -500 CARD HOLD (pending)"]);
    await empty();
    const later = await ingest(shape1, [before, hold], [before, posted, r("2026-01-06", -200, "KIOSK")]);
    expect(later.stored).toEqual(["2026-01-01 -100 BAKERY", "2026-01-04 -500 CORNER PANTRY", "2026-01-06 -200 KIOSK"]);
  });

  it("drops a cancelled hold with the next newer export covering its date", async () => {
    const { stored } = await ingest(shape1, [before, hold], [before, r("2026-01-08", -200, "KIOSK")]);
    expect(stored).toEqual(["2026-01-01 -100 BAKERY", "2026-01-08 -200 KIOSK"]);
  });

  it("never lets a posted row take a pending one, and reports what the file does not reach back to", async () => {
    const cafe = pending("2026-12-30", -500, "CAFE");
    const january = r("2027-01-02", -500, "CAFE");
    const december = r("2026-12-30", -500, "CAFE");
    const two = await ingest(shape1, [cafe], [january]);
    expect(two.counts[1]).toEqual({ ...counted(1, 0), pendingBefore: { count: 1, earliest: "2026-12-30" } });
    expect(two.stored).toEqual(["2026-12-30 -500 CAFE (pending)", "2027-01-02 -500 CAFE"]);
    await empty();

    // The December export is older than the January one, so it leaves pending rows alone.
    const three = await ingest(shape1, [cafe], [january], [december]);
    expect(three.stored).toEqual(["2026-12-30 -500 CAFE (pending)", "2026-12-30 -500 CAFE", "2027-01-02 -500 CAFE"]);
    await empty();

    const later = r("2027-01-03", -200, "KIOSK");
    const four = await ingest(shape1, [cafe], [january], [december], [december, january, later]);
    expect(four.counts[3]).toEqual(counted(1, 2));
    expect(four.stored).toEqual(["2026-12-30 -500 CAFE", "2027-01-02 -500 CAFE", "2027-01-03 -200 KIOSK"]);
  });

  it("ignores the pending rows of an older export, and says how many", async () => {
    const { counts, stored } = await ingest(
      shape1, [hold, r("2026-01-06", -200, "KIOSK")], [before, pending("2026-01-03", -900, "OLD HOLD")],
    );
    expect(counts[1]).toEqual(counted(1, 0, 0, 1));
    expect(stored).toEqual(["2026-01-01 -100 BAKERY", "2026-01-05 -500 CARD HOLD (pending)", "2026-01-06 -200 KIOSK"]);
  });

  it("keeps the same pending rows when the newest file comes again, skipping them the second time", async () => {
    const file = [before, hold, hold];
    const { counts, stored } = await ingest(shape1, file, file);
    expect(counts).toEqual([counted(1, 0, 2), counted(0, 1, 0, 2)]);
    expect(stored).toEqual(["2026-01-01 -100 BAKERY", "2026-01-05 -500 CARD HOLD (pending)", "2026-01-05 -500 CARD HOLD (pending)"]);
  });

  it("leaves the snapshot alone for a file ending on the same date, so uploading again changes nothing", async () => {
    const a = [before, hold];
    const b = [before, r("2026-01-05", -500, "SHOP")];
    const afterB = await ingest(shape1, a, b);
    expect(afterB.counts[1]).toEqual(counted(1, 1));
    expect(afterB.stored).toEqual(["2026-01-01 -100 BAKERY", "2026-01-05 -500 CARD HOLD (pending)", "2026-01-05 -500 SHOP"]);
    await empty();
    const again = await ingest(shape1, a, b, a);
    expect(again.stored).toEqual(afterB.stored);
    expect(again.counts[2]).toEqual(counted(0, 1, 0, 1));
    await empty();
    expect((await ingest(shape1, a, b, a, b)).stored).toEqual(afterB.stored);
  });

  it("replaces the snapshot with a strictly newer file", async () => {
    const { counts, stored } = await ingest(shape1, [before, hold], [before, pending("2026-01-06", -700, "NEW HOLD")]);
    expect(counts[1]).toEqual(counted(0, 1, 1));
    expect(stored).toEqual(["2026-01-01 -100 BAKERY", "2026-01-06 -700 NEW HOLD (pending)"]);
  });

  it("adds one when a file has three identical posted rows after one with two", async () => {
    const same = r("2026-01-05", -500, "APP STORE");
    const { counts } = await ingest(shape1, [same, same], [same, same, same]);
    expect(counts[1]).toEqual(counted(1, 2));
  });

  it("gives the same posted rows from overlapping ranges in either order", async () => {
    const [a, b, c] = [before, r("2026-01-02", -200, "B"), r("2026-01-03", -300, "C")];
    const forwards = await ingest(shape1, [a, b], [b, c]);
    await empty();
    expect((await ingest(shape1, [b, c], [a, b])).stored).toEqual(forwards.stored);
  });
});

function empty(): Promise<void> {
  return runInDurableObject(env.HOUSEHOLD.getByName("household"), (_instance, state) => {
    state.storage.sql.exec("DELETE FROM transactions");
    state.storage.sql.exec("DELETE FROM uploads");
  });
}
