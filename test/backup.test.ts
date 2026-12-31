import { createScheduledController, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dumpTables, restore, runBackup } from "../src/backup";
import worker from "../src/index";
import { SCHEMA_STATEMENTS } from "../src/schema";
import { plain, several, type Rows } from "./fixtures/transfers";
import { accessToken, asMember, ORIGIN, send } from "./helpers";

const SAM = "sam@example.test";
const NINA = "nina@example.test";
const sam = asMember(SAM);

type Table = Record<string, unknown>[];
type Doc = { schemaVersion: number; takenAt: string; tables: Record<string, Table> };

const household = () => env.HOUSEHOLD.getByName("household");
const inObject = <T>(work: (storage: DurableObjectStorage) => T | Promise<T>): Promise<T> =>
  runInDurableObject(household(), (_instance, state) => work(state.storage)) as Promise<T>;
const sql = (statement: string, ...params: (string | number)[]) =>
  inObject((storage) => storage.sql.exec(statement, ...params).toArray() as Table);

const put = async (key: string, body = "{}") => void (await env.BUCKET.put(key, body));
const keys = async (prefix = "") => (await env.BUCKET.list({ prefix })).objects.map((object) => object.key);
const read = async (key: string): Promise<Doc> => (await env.BUCKET.get(key))!.json<Doc>();

/** Every table the database has, row for row, without the app's own bookkeeping of its version. */
const everything = () => inObject((storage) => Object.fromEntries(
  storage.sql.exec<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name <> 'meta'",
  ).toArray().map(({ name }) => [name, storage.sql.exec(`SELECT * FROM "${name}"`).toArray() as Table]),
));

// ---- a household, seeded as people would ------------------------------------

async function call(method: string, path: string, body?: unknown, who = sam): Promise<any> {
  const res = await who(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = await res.json();
  expect(res.status, `${method} ${path} ${JSON.stringify(json)}`).toBeLessThan(300);
  return json;
}

async function upload(accountId: number, rows: Rows, name = "a.csv"): Promise<void> {
  const csv = ["Date,Description,Amount,Status,Other amount,Other currency",
    ...rows.map(([date, what, amount]) => [date, what, amount, "Posted", "", ""].join(","))].join("\n");
  const form = new FormData();
  form.append("file", new File([csv], name));
  form.set(`account:${name}`, String(accountId));
  const res = await sam("/api/uploads", { method: "POST", body: form });
  expect(((await res.json()) as any).results[0].imported).toBe(true);
}

const account = async (name: string): Promise<number> => (await call("POST", "/api/accounts", {
  name, ownerEmail: SAM, currency: "EUR", kind: name === "Card" ? "credit card" : "current", definitionId: plain.id,
})).id;

const groceries = { type: "category", name: "Acme", category: "Groceries", oneOff: false };

/** Rows in every table: accounts, uploads, transactions, transfers, settings, a rule and an answer. */
async function seed(): Promise<{ current: number }> {
  await call("POST", "/api/definitions", plain);
  const current = await account("Everyday"), third = await account("Third"), card = await account("Card");
  await upload(current, several.current);
  await upload(third, several.third);
  await upload(card, several.card);
  await upload(current, [["2026-12-15", "CORNER CAFE 111111", "-4.50"]], "b.csv");
  await call("PUT", "/api/settings/budget", { amountMinor: 250000, currency: "EUR" });
  await call("PUT", "/api/members", { email: "sam@example.test", name: "Sam" });
  await call("POST", "/api/inbox/answer", { itemId: "payee:out:CORNER CAFE", answer: groceries });
  return { current };
}

const restoreFrom = (key: unknown, who = sam) => who("/api/restore", { method: "POST", body: JSON.stringify({ key }) });

afterEach(() => vi.useRealTimers());

// ---- backing up --------------------------------------------------------------

describe("the daily backup", () => {
  it("writes one object per day containing every table", async () => {
    await seed();
    expect(await runBackup(env, "2026-12-30")).toEqual({ key: "backups/2026-12-30.json", deleted: [] });
    await runBackup(env, "2026-12-30");
    expect(await keys("backups/")).toEqual(["backups/2026-12-30.json"]);

    const doc = await read("backups/2026-12-30.json");
    expect(Object.keys(doc).sort()).toEqual(["schemaVersion", "tables", "takenAt"]);
    expect(doc.schemaVersion).toBe(SCHEMA_STATEMENTS.length);
    expect(new Date(doc.takenAt).toISOString()).toBe(doc.takenAt);
    const declared = SCHEMA_STATEMENTS.flatMap((statement) => /CREATE TABLE (\w+)/.exec(statement)?.[1] ?? []);
    expect(declared.length).toBeGreaterThan(0);
    for (const table of declared) {
      expect(doc.tables, table).toHaveProperty(table);
      expect(doc.tables[table]!.length, `${table} has rows`).toBeGreaterThan(0);
    }
    expect(doc.tables).toEqual(await everything());
  });

  it("is stamped with the version of the database, not of the code", async () => {
    await seed();
    await sql("UPDATE meta SET value = 99 WHERE key = 'schema'");
    await runBackup(env, "2026-12-30");
    expect((await read("backups/2026-12-30.json")).schemaVersion).toBe(99);
  });

  it("includes a table added later", async () => {
    await sql("CREATE TABLE extra (id INTEGER PRIMARY KEY, note TEXT)");
    await sql("INSERT INTO extra (note) VALUES ('hello')");
    await runBackup(env, "2026-12-30");
    expect((await read("backups/2026-12-30.json")).tables.extra).toEqual([{ id: 1, note: "hello" }]);
  });

  it("leaves out the tables a runtime keeps for itself, which begin with an underscore", async () => {
    await sql("CREATE TABLE __runtime_name (name TEXT)");
    await runBackup(env, "2026-12-30");
    expect((await read("backups/2026-12-30.json")).tables).not.toHaveProperty("__runtime_name");
  });

  it("refuses to export a value that JSON would lose", async () => {
    await sql("CREATE TABLE extra (data BLOB)");
    await sql("INSERT INTO extra (data) VALUES (x'00ff')");
    const failed = await inObject((storage) => {
      try {
        return String(dumpTables(storage.sql));
      } catch (error) {
        return (error as Error).message;
      }
    });
    expect(failed).toBe("Column data of table extra holds a value that cannot be backed up.");
  });

  it("writes and deletes nothing when the export fails", async () => {
    await put("backups/2025-01-01.json");
    const HOUSEHOLD = { getByName: () => ({ exportAll: () => Promise.reject(new Error("no export")) }) };
    await expect(runBackup({ ...env, HOUSEHOLD: HOUSEHOLD as unknown as typeof env.HOUSEHOLD }, "2026-02-10"))
      .rejects.toThrow("no export");
    expect(await keys("backups/")).toEqual(["backups/2025-01-01.json"]);
  });

  it("deletes backups older than thirty days and keeps the rest", async () => {
    await put("backups/2026-01-01.json");
    await put("backups/2026-02-05.json");
    expect((await runBackup(env, "2026-02-10")).deleted).toEqual(["backups/2026-01-01.json"]);
    expect(await keys("backups/")).toEqual(["backups/2026-02-05.json", "backups/2026-02-10.json"]);
  });

  it("keeps the one from thirty days ago and deletes the one from thirty-one", async () => {
    await put("backups/2026-01-10.json");
    await put("backups/2026-01-11.json");
    expect((await runBackup(env, "2026-02-10")).deleted).toEqual(["backups/2026-01-10.json"]);
  });

  it("does not delete uploads/ objects", async () => {
    await put("uploads/2020-01-01.json");
    await put("uploads/abc");
    await runBackup(env, "2026-02-10");
    expect(await keys("uploads/")).toEqual(["uploads/2020-01-01.json", "uploads/abc"]);
  });

  it("leaves every other key under backups/ alone", async () => {
    const others = [
      "backups/2020-01-01.json.bak", "backups/2020-01-01", "backups/old/2020-01-01.json", "backups/2020-00-00.json",
      "backups/2020-02-31.json", "backups/before-restore-20200101T000000000Z.json", "backups/notes.txt",
    ];
    for (const key of others) await put(key);
    expect((await runBackup(env, "2026-02-10")).deleted).toEqual([]);
    expect(await keys("backups/")).toEqual([...others, "backups/2026-02-10.json"].sort());
  });

  it("follows the cursor through a long listing", async () => {
    const old = ["01", "02", "03", "04", "05"].map((day) => `backups/2025-01-${day}.json`);
    for (const key of old) await put(key);
    const list = vi.fn((options?: R2ListOptions) => env.BUCKET.list({ ...options, limit: 2 }));
    const bucket = { list, put: env.BUCKET.put.bind(env.BUCKET), delete: env.BUCKET.delete.bind(env.BUCKET) };
    expect((await runBackup({ ...env, BUCKET: bucket as unknown as R2Bucket }, "2026-02-10")).deleted).toEqual(old);
    expect(list.mock.calls.length).toBeGreaterThan(2);
  });

  it("deletes nothing when the new backup cannot be written", async () => {
    await put("backups/2025-01-01.json");
    const remove = vi.fn();
    const bucket = { put: () => Promise.reject(new Error("no")), list: env.BUCKET.list.bind(env.BUCKET), delete: remove };
    await expect(runBackup({ ...env, BUCKET: bucket as unknown as R2Bucket }, "2026-02-10")).rejects.toThrow("no");
    expect(remove).not.toHaveBeenCalled();
    expect(await keys("backups/")).toEqual(["backups/2025-01-01.json"]);
  });

  it("is run by the cron for the UTC date of the scheduled time, and logs no row contents", async () => {
    await seed();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const controller = createScheduledController({ scheduledTime: new Date("2026-03-04T23:59:00Z"), cron: "23 2 * * *" });
    await worker.scheduled(controller, env);
    expect(await keys("backups/")).toEqual(["backups/2026-03-04.json"]);
    const logged = log.mock.calls.flat().join("\n");
    expect(logged).toContain("backups/2026-03-04.json");
    expect(logged).not.toMatch(/ACME|CAFE|Acme|Everyday|example\.test|250000/);
  });
});

// ---- listing -----------------------------------------------------------------

describe("listing backups", () => {
  it("lists the dated and before-restore backups, newest first, and nothing else", async () => {
    await put("backups/2026-12-28.json", "1234567");
    await put("backups/before-restore-20261229T101500123Z.json", "123");
    await put("backups/before-restore-20261227T101500123Z-0a1b2c3d.json", "1234");
    await put("backups/before-restore-20261227T101500123Z-0a1b.json");
    await put("backups/2026-12-30.json", "12");
    await put("backups/notes.txt");
    await put("uploads/abc");
    const { backups } = await call("GET", "/api/backups");
    // When each was stored, which is when it was taken.
    const stored = new Map((await env.BUCKET.list()).objects.map((object) => [object.key, object.uploaded.toISOString()]));
    for (const backup of backups) expect(backup.takenAt).toBe(stored.get(backup.key));
    expect(backups.map(({ takenAt: _, ...rest }: { takenAt: string }) => rest)).toEqual([
      { key: "backups/2026-12-30.json", date: "2026-12-30", size: 2 },
      { key: "backups/before-restore-20261229T101500123Z.json", date: "2026-12-29", size: 3 },
      { key: "backups/2026-12-28.json", date: "2026-12-28", size: 7 },
      { key: "backups/before-restore-20261227T101500123Z-0a1b2c3d.json", date: "2026-12-27", size: 4 },
    ]);
  });

  it("is for members only, and no route gives out what a backup holds", async () => {
    await runBackup(env, "2026-12-30");
    for (const path of ["/api/backups", "/api/restore"]) {
      const method = path.endsWith("restore") ? "POST" : "GET";
      expect((await send(path, { method })).status).toBe(403);
      expect((await send(path, { method, headers: { "x-budget-email": SAM } })).status).toBe(403);
    }
    const cross = await sam("/api/restore", { method: "POST", headers: { Origin: "https://elsewhere.test" },
      body: JSON.stringify({ key: "backups/2026-12-30.json" }) });
    expect(cross.status).toBe(403);
    for (const path of ["/api/backups/backups%2F2026-12-30.json", "/api/backups/2026-12-30.json", "/backups/2026-12-30.json"]) {
      const res = await sam(path);
      expect(await res.text()).not.toContain("schemaVersion");
    }
  });
});

// ---- restoring ---------------------------------------------------------------

/** Changes and deletes things through the real endpoints, after a backup. */
async function meddle(current: number): Promise<void> {
  await upload(current, [["2026-12-18", "BOOKSHOP", "-12.00"]], "c.csv");
  await call("PUT", "/api/settings/budget", { amountMinor: 1, currency: "EUR" });
  await call("PUT", "/api/members", { email: "sam@example.test", name: "Changed" });
  await call("GET", "/api/me", undefined, asMember(NINA));
  const { rules } = await call("GET", "/api/settings");
  await call("DELETE", `/api/rules/${rules[0].id}`);
  await call("POST", "/api/accounts", { name: "New", ownerEmail: SAM, currency: "EUR", kind: "savings", definitionId: null });
  const question = (await call("GET", "/api/inbox")).find((item: any) => item.type === "transfer");
  await call("POST", "/api/inbox/answer", { itemId: question.id, answer: { type: "transfer", yes: true } });
}

describe("restoring", () => {
  it("puts every table back as it was, and saves what was there first", async () => {
    const { current } = await seed();
    const then = await everything();
    await runBackup(env, "2026-12-30");
    await put("uploads/kept");
    const uploaded = await keys("uploads/");
    await meddle(current);
    const changed = await everything();
    expect(changed).not.toEqual(then);

    const res = await restoreFrom("backups/2026-12-30.json");
    expect([res.status, await res.json()]).toEqual([200, { ok: true }]);

    const now = await everything();
    // Counters only ever go up, so that no id is given out twice.
    const { sqlite_sequence: counters, ...rows } = now;
    const { sqlite_sequence: _, ...rowsThen } = then;
    expect(rows).toEqual(rowsThen);
    expect(counters).toEqual(changed.sqlite_sequence);
    expect((await keys("uploads/")).filter((key) => uploaded.includes(key))).toEqual(uploaded);

    const snapshots = await keys("backups/before-restore-");
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatch(/^backups\/before-restore-\d{8}T\d{9}Z-[0-9a-f]{8}\.json$/);
    expect((await read(snapshots[0]!)).tables).toEqual(changed);
  });

  it("can restore a snapshot whose name has no suffix, as they once were", async () => {
    await seed();
    await runBackup(env, "2026-12-30");
    await put("backups/before-restore-20261229T101500123Z.json", JSON.stringify(await read("backups/2026-12-30.json")));
    expect((await restoreFrom("backups/before-restore-20261229T101500123Z.json")).status).toBe(200);
  });

  it("leaves the snapshot another restore made in the same millisecond", async () => {
    await seed();
    await runBackup(env, "2026-12-30");
    vi.useFakeTimers({ now: new Date("2026-12-31T10:00:00.000Z"), toFake: ["Date"] });
    expect((await restoreFrom("backups/2026-12-30.json")).status).toBe(200);
    const kept = await keys("backups/before-restore-");
    expect(await restoreMeanwhile((key) => env.BUCKET.delete(key))).toMatch(/changed while/);
    expect(await keys("backups/before-restore-")).toEqual(kept);
  });

  it("can restore the snapshot, which undoes a restore", async () => {
    const { current } = await seed();
    await runBackup(env, "2026-12-30");
    await meddle(current);
    const changed = await everything();
    expect((await restoreFrom("backups/2026-12-30.json")).status).toBe(200);
    const [snapshot] = await keys("backups/before-restore-");
    expect((await restoreFrom(snapshot)).status).toBe(200);
    const { sqlite_sequence: _, ...rows } = await everything();
    const { sqlite_sequence: __, ...rowsChanged } = changed;
    expect(rows).toEqual(rowsChanged);
  });

  it("never gives an id of a transfer, answer, transaction or rule out again", async () => {
    const { current } = await seed();
    await runBackup(env, "2026-12-30");
    await meddle(current);
    const highest = async (table: string) => (await sql(`SELECT MAX(id) AS n FROM ${table}`))[0]!.n as number;
    const transfers = await highest("transfers"), answers = await highest("answers");
    // The highest rule was deleted before the restore, and its id is not to come back either.
    const transactions = await highest("transactions"), rules = 1;
    expect((await restoreFrom("backups/2026-12-30.json")).status).toBe(200);

    await sql("INSERT INTO transfers (out_tx, in_tx, status) VALUES (1, 2, 'rejected')");
    expect(await highest("transfers")).toBeGreaterThan(transfers);
    await upload(current, [["2026-12-19", "FLORIST", "-3.00"]], "d.csv");
    const { answerId } = await call("POST", "/api/inbox/answer", { itemId: "payee:out:FLORIST", answer: groceries });
    expect(answerId).toBeGreaterThan(answers);
    expect(await highest("transactions")).toBeGreaterThan(transactions);
    expect(await highest("rules")).toBeGreaterThan(rules);
  });

  it("refuses to change a counter of a transaction or rule downwards", async () => {
    await seed();
    await sql("UPDATE sqlite_sequence SET seq = 700 WHERE name IN ('transactions', 'rules')");
    await runBackup(env, "2026-12-30");
    await sql("UPDATE sqlite_sequence SET seq = 900 WHERE name = 'transactions'");
    await sql("DELETE FROM sqlite_sequence WHERE name = 'rules'");
    expect((await restoreFrom("backups/2026-12-30.json")).status).toBe(200);
    expect(await sql("SELECT name, seq FROM sqlite_sequence WHERE name IN ('transactions', 'rules') ORDER BY name"))
      .toEqual([{ name: "rules", seq: 700 }, { name: "transactions", seq: 900 }]);
  });

  it("carries the counters into a household that has lost them", async () => {
    await seed();
    await sql("UPDATE sqlite_sequence SET seq = 500 WHERE name = 'transfers'");
    await runBackup(env, "2026-12-30");
    await sql("DELETE FROM sqlite_sequence");
    expect((await restoreFrom("backups/2026-12-30.json")).status).toBe(200);
    await sql("INSERT INTO transfers (out_tx, in_tx, status) VALUES (1, 2, 'rejected')");
    expect((await sql("SELECT MAX(id) AS n FROM transfers"))[0]!.n).toBe(501);
  });

  type Change = (doc: any) => unknown;
  const refusals: [string, Change, RegExp][] = [
    ["is not JSON", () => "{ not json", /cannot be read/],
    ["is not an object", () => [], /cannot be read/],
    ["has no tables", (doc) => ({ ...doc, tables: undefined }), /cannot be read/],
    ["has no time", (doc) => ({ ...doc, takenAt: 5 }), /cannot be read/],
    ["has a table that is not a list", (doc) => ({ ...doc, tables: { ...doc.tables, rules: {} } }), /cannot be read/],
    ["has a row that is not an object", (doc) => ({ ...doc, tables: { ...doc.tables, rules: [1] } }), /cannot be read/],
    ["has a value that is not one", (doc) => (doc.tables.members[0].name = { a: 1 }, doc), /cannot be read/],
    ["is of another version", (doc) => ({ ...doc, schemaVersion: doc.schemaVersion + 1 }), /different version/],
    ["has a table there is not", (doc) => ({ ...doc, tables: { ...doc.tables, other: [] } }), /table/],
    ["lacks a table", (doc) => (delete doc.tables.rules, doc), /cannot be read/],
    ["has a column there is not", (doc) => (doc.tables.members[0].extra = 1, doc), /column/],
    ["lacks a column", (doc) => (delete doc.tables.members[0].name, doc), /cannot be read/],
    ["has rows the database refuses", (doc) => (doc.tables.members.push(doc.tables.members[0]), doc), /do not fit/],
  ];
  it.each(refusals)("refuses a document that %s, and changes nothing", async (_what, change, reason) => {
    await seed();
    await runBackup(env, "2026-12-30");
    const changed = change(await read("backups/2026-12-30.json"));
    await put("backups/2026-12-29.json", typeof changed === "string" ? changed : JSON.stringify(changed));
    // What is here now differs from the backup in a table replaced early, so that a half-done restore would show.
    await sql("UPDATE accounts SET name = 'Renamed'");
    const before = await everything();
    const res = await restoreFrom("backups/2026-12-29.json");
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).reason).toMatch(reason);
    expect(await everything()).toEqual(before);
    expect((await sql("SELECT DISTINCT name FROM accounts"))).toEqual([{ name: "Renamed" }]);
    expect(await keys("backups/before-restore-")).toEqual([]);
  });

  const counters: [string, unknown][] = [
    ["a null count", { name: "transfers", seq: null }],
    ["a negative count", { name: "transfers", seq: -1 }],
    ["a count that is not whole", { name: "transfers", seq: 1.5 }],
    ["a count that is text", { name: "transfers", seq: "900" }],
    ["a name that is not text", { name: 3, seq: 900 }],
    ["a table there is not", { name: "other", seq: 900 }],
    ["the counters themselves", { name: "sqlite_sequence", seq: 900 }],
  ];
  it.each(counters)("refuses a counter with %s, and keeps its own", async (_what, row) => {
    await seed();
    await runBackup(env, "2026-12-30");
    const doc = await read("backups/2026-12-30.json");
    doc.tables.sqlite_sequence!.push(row as Record<string, unknown>);
    await put("backups/2026-12-29.json", JSON.stringify(doc));
    const before = await everything();
    const res = await restoreFrom("backups/2026-12-29.json");
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).reason).toMatch(/cannot be read/);
    expect(await everything()).toEqual(before);
  });

  it("logs that the database refused the rows, and nothing of them", async () => {
    await seed();
    await runBackup(env, "2026-12-30");
    const doc = await read("backups/2026-12-30.json");
    doc.tables.members!.push(doc.tables.members![0]!);
    await put("backups/2026-12-29.json", JSON.stringify(doc));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await inObject((storage) => restore(storage, env.BUCKET, "backups/2026-12-29.json")
      .then(() => "restored", (reason: Error) => reason.message));
    expect(failed).toMatch(/do not fit/);
    expect(error.mock.calls).toEqual([["Restoring backups/2026-12-29.json failed in the database. Nothing was changed."]]);
  });

  it("refuses a key that is not a backup, whatever it holds", async () => {
    await seed();
    await runBackup(env, "2026-12-30");
    const document = JSON.stringify(await read("backups/2026-12-30.json"));
    const others = ["uploads/2026-12-30.json", "backups/../uploads/x", "backups/2026-12-30.json.bak",
      "backups/notes.json", "backups/before-restore-x.json", "", 7, null];
    for (const key of others) if (typeof key === "string" && key) await put(key, document);
    const before = await everything();
    for (const key of others) {
      const res = await restoreFrom(key);
      expect([key, res.status, await res.json()]).toEqual([key, 400, { reason: "That is not a backup." }]);
    }
    const bad = await sam("/api/restore", { method: "POST", body: "nonsense" });
    expect(bad.status).toBe(400);
    expect(await everything()).toEqual(before);
    expect(await keys("backups/before-restore-2026")).toEqual([]);
  });

  it("refuses a backup that is not there", async () => {
    const res = await restoreFrom("backups/2026-01-01.json");
    expect([res.status, await res.json()]).toEqual([404, { reason: "There is no such backup." }]);
    expect(await keys("backups/")).toEqual([]);
  });

  it("replaces nothing if the current state cannot be saved first", async () => {
    await seed();
    await runBackup(env, "2026-12-30");
    await call("PUT", "/api/members", { email: "sam@example.test", name: "Changed" });
    const before = await everything();
    const bucket = { get: env.BUCKET.get.bind(env.BUCKET), put: () => Promise.reject(new Error("no")) };
    const failed = await inObject((storage) => restore(storage, bucket as unknown as R2Bucket, "backups/2026-12-30.json")
      .then(() => "restored", (error: Error) => error.message));
    expect(failed).toBe("What is here now could not be saved first, so nothing was restored.");
    expect(await everything()).toEqual(before);
  });

  /** Restores while something else is written during the saving of the snapshot. */
  const restoreMeanwhile = (remove: R2Bucket["delete"]) => inObject((storage) => {
    const bucket = {
      get: env.BUCKET.get.bind(env.BUCKET),
      put: async (key: string, body: string) => {
        await env.BUCKET.put(key, body);
        storage.sql.exec("UPDATE members SET name = 'Meanwhile'");
      },
      delete: remove,
    };
    return restore(storage, bucket as unknown as R2Bucket, "backups/2026-12-30.json")
      .then(() => "restored", (error: Error) => error.message);
  });

  it("replaces nothing if something is written while the current state is being saved", async () => {
    await seed();
    await runBackup(env, "2026-12-30");
    expect(await restoreMeanwhile((key) => env.BUCKET.delete(key))).toMatch(/changed while/);
    expect(await sql("SELECT name FROM members")).toEqual([{ name: "Meanwhile" }]);
    // Nothing was restored, so there is nothing to go back to.
    expect(await keys("backups/")).toEqual(["backups/2026-12-30.json"]);
  });

  it("still gives the reason if the unneeded snapshot cannot be deleted", async () => {
    await seed();
    await runBackup(env, "2026-12-30");
    expect(await restoreMeanwhile(() => Promise.reject(new Error("no")))).toMatch(/changed while/);
  });

  it("tells every connected page that everything changed, with a fresh inbox", async () => {
    await seed();
    await runBackup(env, "2026-12-30");
    await call("PUT", "/api/settings/budget", { amountMinor: 1, currency: "EUR" });
    await upload((await sql("SELECT id FROM accounts"))[0]!.id as number, [["2026-12-19", "FLORIST", "-3.00"]], "d.csv");

    const res = await exports.default.fetch(`${ORIGIN}/ws`, { headers: {
      Upgrade: "websocket", Origin: ORIGIN, "Cf-Access-Jwt-Assertion": await accessToken({ claims: { email: NINA } }),
    } });
    const ws = res.webSocket!;
    const frames: any[] = [];
    ws.addEventListener("message", (event) => {
      frames.push(JSON.parse(event.data as string));
    });
    ws.accept();
    await vi.waitFor(() => expect(frames.some((frame) => frame.t === "inbox")).toBe(true));
    const ids = (frame: any) => frame.items.map((item: any) => item.id);
    expect(ids(frames.find((frame) => frame.t === "inbox"))).toContain("payee:out:FLORIST");
    frames.length = 0;

    expect((await restoreFrom("backups/2026-12-30.json")).status).toBe(200);
    await vi.waitFor(() => expect(frames.map((frame) => frame.t)).toEqual(expect.arrayContaining(["changed", "inbox"])));
    expect(frames.find((frame) => frame.t === "changed").what).toEqual(["uploads", "dashboard", "transactions", "settings"]);
    expect(ids(frames.find((frame) => frame.t === "inbox"))).not.toContain("payee:out:FLORIST");

    await new Promise<void>((resolve) => {
      ws.addEventListener("close", () => resolve());
      ws.close(1000);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
});
