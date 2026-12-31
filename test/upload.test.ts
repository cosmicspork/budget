import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import type { Definition } from "../src/parse/definition";
import { shape1, shape2, shape3, shape5 } from "./fixtures/definitions";
import csv1 from "./fixtures/shape-1.csv?raw";
import csv2 from "./fixtures/shape-2.csv?raw";
import csv3 from "./fixtures/shape-3.csv?raw";
import zip5 from "./fixtures/shape-5.zip?inline";
import { asMember } from "./helpers";

const NOT_RECOGNISED = "Format not recognised. Nothing was imported.";
const ROWS_IN_SHAPE_2 = 4; // one of the five moves no money

const zip5Bytes = Uint8Array.from(atob(zip5.slice(zip5.indexOf(",") + 1)), (c) => c.charCodeAt(0));

type Files = Record<string, string | Uint8Array>;

async function uploadAs(email: string, files: Files, accounts: Record<string, number> = {}): Promise<any> {
  const form = new FormData();
  for (const [name, content] of Object.entries(files)) form.append("file", new File([content], name));
  for (const [name, id] of Object.entries(accounts)) form.set(`account:${name}`, String(id));
  const res = await asMember(email)("/api/uploads", { method: "POST", body: form });
  expect(res.status).toBe(200);
  return res.json();
}
const upload = async (files: Files, accounts?: Record<string, number>) =>
  (await uploadAs("sam@example.test", files, accounts)).results;

async function post(path: string, body: unknown): Promise<any> {
  const res = await asMember("sam@example.test")(path, { method: "POST", body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return res.json();
}

/** An account read by the definition, which is added if it is new. */
async function account(definition: Definition, name = definition.id, currency = "EUR"): Promise<number> {
  const res = await asMember("sam@example.test")("/api/definitions", { method: "POST", body: JSON.stringify(definition) });
  expect([201, 409]).toContain(res.status);
  await res.json();
  return (await post("/api/accounts", {
    name, ownerEmail: "sam@example.test", currency, kind: "current", definitionId: definition.id,
  })).id;
}

function query(statement: string, ...params: (string | number)[]): Promise<Record<string, unknown>[]> {
  return runInDurableObject(env.HOUSEHOLD.getByName("household"), (_instance, state) =>
    state.storage.sql.exec(statement, ...params).toArray());
}
const txCount = async () => (await query("SELECT COUNT(*) AS n FROM transactions"))[0]!.n;
const stored = async () => (await env.BUCKET.list()).objects.map((object) => object.key);

describe("uploading", () => {
  it("reports what was imported, and records it", async () => {
    const id = await account(shape1, "Everyday");
    expect(await upload({ "a.csv": csv1 })).toEqual([{
      filename: "a.csv", accountId: id, accountName: "Everyday", imported: true,
      added: 4, existing: 0, pending: 1, pendingSkipped: 0, from: "2026-12-18", to: "2026-12-29",
    }]);
    expect(await query("SELECT amount_minor, currency, description, pending, payee_key, kind FROM transactions ORDER BY id LIMIT 1")).toEqual([
      { amount_minor: -4215, currency: "EUR", description: "CORNER PANTRY 0412", pending: 1, payee_key: "CORNER PANTRY", kind: "unsorted" },
    ]);
    expect(await query("SELECT account_id, imported, new_count, existing_count, by_email FROM uploads")).toEqual([
      { account_id: id, imported: 1, new_count: 4, existing_count: 0, by_email: "sam@example.test" },
    ]);
  });

  it("uploading the same file twice adds nothing the second time", async () => {
    await account(shape1);
    await upload({ "a.csv": csv1 });
    expect((await upload({ "a.csv": csv1 }))[0]).toMatchObject({ imported: true, added: 0, existing: 4, pending: 0, pendingSkipped: 1 });
    expect(await txCount()).toBe(5);
  });

  it("overlapping date ranges add only the new rows", async () => {
    await account(shape1);
    const head = "Date,Description,Amount,Status";
    await upload({ "a.csv": [head, "2026-12-01,A,1.00,Posted", "2026-12-02,B,2.00,Posted"].join("\n") });
    const second = await upload({ "b.csv": [head, "2026-12-02,B,2.00,Posted", "2026-12-03,C,3.00,Posted"].join("\n") });
    expect(second[0]).toMatchObject({ added: 1, existing: 1 });
    expect(await txCount()).toBe(3);
  });

  it("keeps seven identical charges on one day as seven, and still seven after a re-upload", async () => {
    await account(shape1);
    const file = ["Date,Description,Amount,Status", ...Array(7).fill("2026-12-05,APP STORE,18.00,Posted")].join("\n");
    expect((await upload({ "a.csv": file }))[0]).toMatchObject({ added: 7, existing: 0 });
    expect((await upload({ "a.csv": file }))[0]).toMatchObject({ added: 0, existing: 7 });
    expect(await txCount()).toBe(7);
  });

  it("swaps a pending row for the posted one of a newer export", async () => {
    await account(shape1);
    const head = "Date,Description,Amount,Status\n2026-12-01,BAKERY,1.00,Posted";
    await upload({ "a.csv": `${head}\n2026-12-05,CARD HOLD,5.00,Pending` });
    expect((await upload({ "b.csv": `${head}\n2026-12-07,CORNER PANTRY,5.75,Posted` }))[0])
      .toMatchObject({ added: 1, existing: 1, pending: 0, pendingSkipped: 0 });
    // The older export, sent again, does not bring the pending row back.
    expect((await upload({ "a.csv": `${head}\n2026-12-05,CARD HOLD,5.00,Pending` }))[0])
      .toMatchObject({ added: 0, existing: 1, pending: 0, pendingSkipped: 1 });
    expect(await query("SELECT description, pending FROM transactions ORDER BY id")).toEqual([
      { description: "BAKERY", pending: 0 }, { description: "CORNER PANTRY", pending: 0 },
    ]);
  });

  it("reports pending rows older than the newest export reaches", async () => {
    await account(shape1);
    const head = "Date,Description,Amount,Status";
    await upload({ "a.csv": `${head}\n2026-12-30,CAFE,5.00,Pending` });
    expect((await upload({ "b.csv": `${head}\n2027-01-02,CAFE,5.00,Posted` }))[0])
      .toMatchObject({ added: 1, pendingBefore: { count: 1, earliest: "2026-12-30" } });
    expect(await txCount()).toBe(2);
  });

  it("imports a pending row that has no balance yet, though the format goes by balance", async () => {
    await account({ ...shape2, id: "held", pending: { pendingValue: "Pending" }, columns: { ...shape2.columns, status: "Status" } });
    const file = [
      "Date,Description,Money out,Money in,Balance,Status",
      "12/01/2026,A,$1.00,,$9.00,Posted",
      "12/02/2026,B,$2.00,,,Pending",
    ].join("\n");
    expect((await upload({ "a.csv": file }))[0]).toMatchObject({ imported: true, added: 1, pending: 1 });
  });

  it("tries the named account's format first when two recognise a file", async () => {
    await account(shape1);
    const second = await account({ ...shape1, id: "shape-1b" }, "Second");
    expect((await upload({ "a.csv": csv1 }, { "a.csv": second }))[0]).toMatchObject({ imported: true, accountId: second });
  });

  it("refuses a request holding two files of one name", async () => {
    await account(shape1);
    const form = new FormData();
    for (const content of [csv1, csv2]) form.append("file", new File([content], "export.csv"));
    const res = await asMember("sam@example.test")("/api/uploads", { method: "POST", body: form });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).reason).toMatch(/"export\.csv"/);
    expect(await txCount()).toBe(0);
    expect(await query("SELECT * FROM uploads")).toEqual([]);
    expect(await stored()).toEqual([]);
  });

  it("rejects an unrecognised file and stores no transactions", async () => {
    await account(shape1);
    expect(await upload({ "x.csv": "a,b\n1,2\n", "y.pdf": "%PDF\0" })).toEqual([
      { filename: "x.csv", imported: false, reason: NOT_RECOGNISED },
      { filename: "y.pdf", imported: false, reason: NOT_RECOGNISED },
    ]);
    expect(await txCount()).toBe(0);
    expect(await stored()).toEqual([]);
    expect(await query("SELECT imported, reason, r2_key FROM uploads")).toEqual(
      Array(2).fill({ imported: 0, reason: NOT_RECOGNISED, r2_key: null }));
  });

  it("says when no account reads the format", async () => {
    await post("/api/definitions", shape1);
    expect((await upload({ "a.csv": csv1 }))[0]).toMatchObject({ imported: false, reason: expect.stringMatching(/No account/) });
    expect(await stored()).toEqual([]);
  });

  it("rejects a second format for an account that already has one", async () => {
    const id = await account(shape1);
    await account(shape2);
    expect((await upload({ "b.csv": csv2 }, { "b.csv": id }))[0]).toEqual({
      filename: "b.csv", imported: false, reason: "This account already uses a different format.",
    });
    expect((await upload({ "b.csv": csv2 }, { "b.csv": 999 }))[0]).toMatchObject({ imported: false, reason: "There is no such account." });
    expect(await txCount()).toBe(0);
  });

  it("asks which account when two formats read the same kind of file", async () => {
    // One bank's exports can share a header and still differ in which way spending is signed.
    const unflipped: Definition = { ...shape1, id: "shape-0-unflipped", name: "Account with pending rows", amount: { style: "signed" } };
    const bank = await account(unflipped, "Bank");
    const card = await account(shape1, "Card");
    expect(await upload({ "a.csv": csv1 })).toEqual([{
      filename: "a.csv", imported: false, needsAccount: [{ id: bank, name: "Bank" }, { id: card, name: "Card" }],
    }]);
    expect(await txCount()).toBe(0);
    expect((await upload({ "a.csv": csv1 }, { "a.csv": card }))[0]).toMatchObject({ imported: true, accountId: card, added: 4 });
    expect((await upload({ "a.csv": csv1 }, { "a.csv": bank }))[0]).toMatchObject({ imported: true, accountId: bank, added: 4 });
    expect(await query("SELECT account_id, amount_minor FROM transactions WHERE description = 'PAYMENT RECEIVED THANK YOU' ORDER BY account_id")).toEqual([
      { account_id: bank, amount_minor: -25000 }, { account_id: card, amount_minor: 25000 },
    ]);
  });

  it("reads a file with the format that an account uses, when another format recognises it too", async () => {
    const unflipped: Definition = { ...shape1, id: "shape-0-unflipped", name: "Account with pending rows", amount: { style: "signed" } };
    await post("/api/definitions", unflipped);
    const card = await account(shape1, "Card");
    expect((await upload({ "a.csv": csv1 }))[0]).toMatchObject({ imported: true, accountId: card, added: 4 });
    expect(await query("SELECT amount_minor FROM transactions WHERE description = 'PAYMENT RECEIVED THANK YOU'")).toEqual([{ amount_minor: 25000 }]);
  });

  it("asks which account when a definition is shared by two accounts", async () => {
    const mine = await account(shape1, "Mine");
    const theirs = await account(shape1, "Theirs");
    expect(await upload({ "a.csv": csv1 })).toEqual([{
      filename: "a.csv", imported: false, needsAccount: [{ id: mine, name: "Mine" }, { id: theirs, name: "Theirs" }],
    }]);
    expect(await txCount()).toBe(0);
    expect(await query("SELECT * FROM uploads")).toEqual([]);
    expect(await stored()).toEqual([]);
    expect((await upload({ "a.csv": csv1 }, { "a.csv": theirs }))[0]).toMatchObject({ imported: true, accountId: theirs, added: 4, pending: 1 });
  });

  it("stores the original once in R2 for two identical uploads", async () => {
    await account(shape1);
    await upload({ "a.csv": csv1 });
    await upload({ "again.csv": csv1 });
    const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(csv1)))]
      .map((byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(await stored()).toEqual([`uploads/${sha}`]);
    expect(await (await env.BUCKET.get(`uploads/${sha}`))!.text()).toBe(csv1);
  });

  // Review Focus 3
  it("imports nothing when one row in the middle has an unparseable date", async () => {
    await account(shape1);
    const [result] = await upload({ "shape-1-bad-date.csv": csv1.replace("2026-12-20", "2026-12-40") });
    expect(result).toMatchObject({ imported: false, reason: expect.stringMatching(/^Row 4: /) });
    expect(await txCount()).toBe(0);
    expect(await query("SELECT * FROM uploads WHERE imported = 1")).toEqual([]);
    expect(await stored()).toEqual([]);
  });

  it("refuses a file in which a row lacks what identifies it", async () => {
    await account(shape3);
    const [result] = await upload({ "c.csv": csv3.replace('"REF000102"', '""') });
    expect(result).toMatchObject({ imported: false, reason: expect.stringMatching(/reference.*Nothing was imported/) });
    expect(await txCount()).toBe(0);
  });

  // Review Focus 4
  it("two members uploading the same file at once produce one set of transactions", async () => {
    await account(shape2);
    const [a, b] = await Promise.all([
      uploadAs("sam@example.test", { "shape-2.csv": csv2 }),
      uploadAs("nina@example.test", { "shape-2.csv": csv2 }),
    ]);
    expect(a.results[0].added + b.results[0].added).toBe(ROWS_IN_SHAPE_2);
    expect(a.results[0].existing + b.results[0].existing).toBe(ROWS_IN_SHAPE_2);
    expect(await txCount()).toBe(ROWS_IN_SHAPE_2);
    expect(await query("SELECT * FROM uploads")).toHaveLength(2);
  });

  it("rejects a request without a file", async () => {
    for (const body of ["{}", new FormData()]) {
      const res = await asMember("sam@example.test")("/api/uploads", { method: "POST", body });
      expect(res.status).toBe(400);
      await res.json();
    }
  });
});

describe("a file over the size limit", () => {
  const large = new Uint8Array(10 * 1024 * 1024 + 1);

  it("is refused with the reason, beside others that are imported", async () => {
    await account(shape1, "Everyday");
    const [refused, imported] = await upload({ "large.csv": large, "a.csv": csv1 });
    expect(refused).toEqual({ filename: "large.csv", imported: false, reason: "The file is larger than 10 MB. Nothing was imported." });
    expect(imported).toMatchObject({ filename: "a.csv", imported: true });
    expect(await stored()).toHaveLength(1);
    expect((await upload({ "large.zip": large }))[0].reason).toContain("larger than 10 MB");
  });
});

describe("a format that names the currency of each row", () => {
  const named: Definition = { ...shape1, id: "named", columns: { ...shape1.columns, currency: "Currency" } };
  const file = (...currencies: string[]) => ["Date,Description,Amount,Status,Currency",
    ...currencies.map((currency, i) => `2026-12-0${i + 1},SHOP,1.00,Posted,${currency}`)].join("\n");

  it("refuses a file whole when a row is in another currency than the account", async () => {
    const eur = await account(named, "Everyday"), gbp = await account(named, "Abroad", "GBP");
    const reason = 'The file has amounts in GBP, but the account "Everyday" is in EUR. Nothing was imported.';
    expect(await upload({ "a.csv": file("EUR", "GBP") }, { "a.csv": eur })).toEqual([{ filename: "a.csv", imported: false, reason }]);
    expect(await txCount()).toBe(0);
    expect(await stored()).toEqual([]);
    expect((await upload({ "b.csv": file("GBP", "gbp", "") }, { "b.csv": gbp }))[0]).toMatchObject({ imported: true, added: 3 });
  });

  it("refuses it too when only one account uses the format, so nobody was asked", async () => {
    await account(named, "Everyday");
    expect((await upload({ "a.csv": file("GBP") }))[0]).toMatchObject({ imported: false, reason: expect.stringMatching(/GBP.*EUR/) });
    expect((await upload({ "b.csv": file("EUR") }))[0]).toMatchObject({ imported: true, added: 1 });
  });
});

describe("uploading a zip", () => {
  async function balances() {
    return { eur: await account(shape5, "EUR balance"), gbp: await account(shape5, "GBP balance", "GBP") };
  }

  it("gives one result per inner file, asking for each account", async () => {
    const { eur, gbp } = await balances();
    const asked = await upload({ "both.zip": zip5Bytes });
    expect(asked.map((r: any) => [r.filename, r.imported, r.needsAccount.length])).toEqual([
      ["both.zip/balance-eur.csv", false, 2], ["both.zip/balance-gbp.csv", false, 2],
    ]);
    const done = await upload({ "both.zip": zip5Bytes }, { "both.zip/balance-eur.csv": eur, "both.zip/balance-gbp.csv": gbp });
    expect(done.map((r: any) => [r.accountId, r.added])).toEqual([[eur, 3], [gbp, 2]]);
    expect(await query("SELECT account_id, currency, other_amount_minor, other_currency, rate FROM transactions WHERE rate IS NOT NULL")).toEqual([
      { account_id: eur, currency: "EUR", other_amount_minor: 17000, other_currency: "GBP", rate: 0.85 },
      { account_id: gbp, currency: "GBP", other_amount_minor: 17000, other_currency: "GBP", rate: 0.85 },
    ]);
    // The zip itself is the original.
    expect(await stored()).toHaveLength(1);
  });

  it("ignores files that are not text exports, and imports the others on their own", async () => {
    await account(shape1);
    const text = (value: string) => new TextEncoder().encode(value);
    const zip = zipSync({ "in/a.csv": text(csv1), "bad.txt": text("a,b\n"), "photo.jpg": text("x"), ".hidden.csv": text("x") });
    expect((await upload({ "z.zip": zip })).map((r: any) => [r.filename, r.imported])).toEqual([
      ["z.zip/in/a.csv", true], ["z.zip/bad.txt", false],
    ]);
  });

  /** A zip of one file whose headers are then given a wrong size or checksum. */
  function damaged(field: "size" | "checksum", level: 0 | 6): Uint8Array {
    const zip = zipSync({ "a.csv": new TextEncoder().encode(csv1) }, { level });
    const view = new DataView(zip.buffer, zip.byteOffset);
    let central = 0;
    while (view.getUint32(central, true) !== 0x02014b50) central++;
    // The central directory and the local header each state both.
    const offsets = field === "size" ? [central + 24, 22] : [central + 16, 14];
    for (const at of offsets) view.setUint32(at, view.getUint32(at, true) - 40, true);
    return zip;
  }

  it("refuses a zip entry that is not what its header says", async () => {
    await account(shape1);
    for (const field of ["size", "checksum"] as const) {
      for (const level of [0, 6] as const) {
        expect(await upload({ "z.zip": damaged(field, level) }), `${field} ${level}`)
          .toEqual([{ filename: "z.zip", imported: false, reason: expect.stringMatching(/could not be opened/) }]);
      }
    }
    expect(await txCount()).toBe(0);
  });

  it("refuses a zip it cannot use, whole", async () => {
    await account(shape1);
    for (const [content, reason] of [
      ["PK\u0003\u0004rubbish", /could not be opened/],
      [zipSync({ "photo.jpg": new Uint8Array(1) }), /no \.csv or \.txt/],
      [zipSync({ "a.csv": new TextEncoder().encode(csv1), "big.csv": new Uint8Array(32 * 1024 * 1024) }), /too large/],
    ] as const) {
      const results = await upload({ "z.zip": content });
      expect(results, String(reason)).toEqual([{ filename: "z.zip", imported: false, reason: expect.stringMatching(reason) }]);
    }
    expect(await txCount()).toBe(0);
    expect(await stored()).toEqual([]);
  });
});

describe("listing uploads", () => {
  async function list(month: string): Promise<{ status: number; body: any }> {
    const res = await asMember("sam@example.test")(`/api/uploads?month=${month}`);
    return { status: res.status, body: await res.json() };
  }

  it("gives the month's uploads and the accounts with no file for it", async () => {
    const first = await account(shape1, "Everyday");
    const second = await account(shape2, "Savings");
    await upload({ "a.csv": csv1 });
    await upload({ "x.csv": "a,b\n" });

    const december = (await list("2026-12")).body;
    expect(december.uploads).toContainEqual({
      id: 1, filename: "a.csv", accountId: first, accountName: "Everyday", byEmail: "sam@example.test",
      at: expect.any(String), imported: true, added: 4, existing: 0, from: "2026-12-18", to: "2026-12-29", reason: null,
    });
    expect(december.missingAccounts).toEqual([{ id: second, name: "Savings" }]);

    // A rejected file has no dates of its own, so it belongs to the month it was sent in.
    const sent = (await list(new Date().toISOString().slice(0, 7))).body;
    expect(sent.uploads.map((u: any) => u.filename)).toContain("x.csv");

    const earlier = (await list("2020-01")).body;
    expect(earlier.uploads).toEqual([]);
    expect(earlier.missingAccounts).toHaveLength(2);
  });

  it("rejects a month that is not one", async () => {
    for (const month of ["", "2026-13", "2026-1"]) expect((await list(month)).status, month).toBe(400);
  });
});
