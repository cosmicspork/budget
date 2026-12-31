import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Definition } from "../src/parse/definition";
import { shape1, shape2, shape5 } from "./fixtures/definitions";
import csv1 from "./fixtures/shape-1.csv?raw";
import zip5 from "./fixtures/shape-5.zip?inline";
import { asMember } from "./helpers";

const sam = asMember("sam@example.test");

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await sam(path, {
    method,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json() };
}

const settings = async () => (await call("GET", "/api/settings")).body;
const exported = async () => (await call("GET", "/api/export")).body;

const account = {
  name: "Everyday", ownerEmail: "sam@example.test", currency: "EUR", kind: "current", definitionId: "shape-1",
};
/** The same format, declaring which way its balance moves. */
const owed: Definition = { ...shape2, checkBalance: { direction: "owed", order: "oldest-first" } };
const rule = { payeeKey: "CORNER PANTRY", direction: "out", name: "Corner Pantry", kind: "category", category: "Groceries" };

async function addDefinition(definition: Definition): Promise<void> {
  expect((await call("POST", "/api/definitions", definition)).status).toBe(201);
}

async function addAccount(overrides: Partial<Record<keyof typeof account, unknown>> = {}): Promise<number> {
  const made = await call("POST", "/api/accounts", { ...account, ...overrides });
  expect(made.status).toBe(201);
  return made.body.id;
}

function inStorage(run: (sql: SqlStorage) => void): Promise<void> {
  return runInDurableObject(env.HOUSEHOLD.getByName("household"), (_instance, state) => run(state.storage.sql));
}

/** One transaction on an account; nothing inserts them over the API yet. */
function addTransaction(accountId: number): Promise<void> {
  return inStorage((sql) => sql.exec(
    `INSERT INTO transactions (account_id, date, amount_minor, currency, description, payee_key, upload_id, identity_key, occurrence)
     VALUES (?, '2026-12-01', -100, 'EUR', 'SHOP', 'shop', 1, 'k', 1)`, accountId,
  ));
}

describe("settings", () => {
  it("changes only the setting that is sent", async () => {
    await call("PUT", "/api/settings/budget", { amountMinor: 1000, currency: "EUR" });
    await call("PUT", "/api/settings/oneOffAllowance", { amountMinor: 200, currency: "EUR" });
    await call("PUT", "/api/settings/budget", { amountMinor: 3000, currency: "EUR" });
    expect((await settings()).settings).toMatchObject({
      budget: { amountMinor: 3000, currency: "EUR" }, oneOffAllowance: { amountMinor: 200, currency: "EUR" },
    });
  });

  it("starts empty, with the caller as a member and every setting unset", async () => {
    expect(await settings()).toEqual({
      members: [{ email: "sam@example.test", name: "sam" }],
      settings: { budget: null, oneOffAllowance: null, currencies: null, fallbackRate: null },
      accounts: [], definitions: [], rules: [],
    });
  });

  it("keeps each of the four settings", async () => {
    const values = {
      budget: { amountMinor: 250000, currency: "EUR" },
      oneOffAllowance: { amountMinor: 30000, currency: "GBP" },
      currencies: { primary: "EUR", secondary: "GBP" },
      fallbackRate: 0.85,
    };
    for (const [key, value] of Object.entries(values)) {
      expect(await call("PUT", `/api/settings/${key}`, value)).toEqual({ status: 200, body: value });
    }
    expect((await settings()).settings).toEqual(values);
    expect((await call("PUT", "/api/settings/fallbackRate", "null")).status).toBe(200);
    expect((await settings()).settings.fallbackRate).toBeNull();
  });

  it("saves several in one request, all of them or none", async () => {
    await call("PUT", "/api/settings", { currencies: { primary: "EUR", secondary: "GBP" }, fallbackRate: 0.85 });
    // The rate sent with a new pair is that pair's, so it is not cleared.
    const both = { currencies: { primary: "EUR", secondary: "CHF" }, fallbackRate: 0.95 };
    expect(await call("PUT", "/api/settings", both)).toEqual({ status: 200, body: { ok: true } });
    expect((await settings()).settings).toMatchObject(both);

    const refused = await call("PUT", "/api/settings", { currencies: { primary: "GBP", secondary: "EUR" }, fallbackRate: -1 });
    expect(refused).toMatchObject({ status: 400, body: { reason: expect.stringContaining("fallbackRate") } });
    for (const bad of [{ colour: "blue" }, {}, [], "null"]) expect((await call("PUT", "/api/settings", bad)).status).toBe(400);
    expect((await settings()).settings).toMatchObject(both);
  });

  it("refuses a rate meant for a pair that has changed since, and keeps nothing of it", async () => {
    await call("PUT", "/api/settings", { currencies: { primary: "EUR", secondary: "CHF" } });
    const stale = { fallbackRate: 0.85, ratePair: { primary: "EUR", secondary: "GBP" } };
    expect(await call("PUT", "/api/settings", stale)).toEqual({ status: 409, body: {
      reason: "The currencies are now EUR and CHF, so this rate was not saved. Load the latest, then make your change again.",
    } });
    expect((await settings()).settings.fallbackRate).toBeNull();
    expect((await call("PUT", "/api/settings", { ...stale, ratePair: { primary: "EUR", secondary: "CHF" } })).status).toBe(200);
  });

  it("rejects an unknown key, a bad value and a body that is not JSON", async () => {
    const bad: [string, unknown][] = [
      ["colour", "blue"],
      ["constructor", 1],
      ["budget", { amountMinor: 1.5, currency: "EUR" }],
      ["budget", { amountMinor: -1, currency: "EUR" }],
      ["budget", { amountMinor: 100, currency: "euros" }],
      ["budget", "null"],
      ["currencies", { primary: "EUR", secondary: "EUR" }],
      ["fallbackRate", 0],
      ["fallbackRate", "{"],
    ];
    for (const [key, value] of bad) {
      const res = await call("PUT", `/api/settings/${key}`, value);
      expect(res.status, `${key} ${JSON.stringify(value)}`).toBe(400);
      expect(res.body.reason).toEqual(expect.any(String));
    }
  });

  it("names a member, including one who has not signed in yet", async () => {
    await settings();
    expect((await call("PUT", "/api/members", { email: "sam@example.test", name: " Sam " })).status).toBe(200);
    expect((await call("PUT", "/api/members", { email: "alex@example.test", name: "Alex" })).status).toBe(200);
    expect((await settings()).members).toEqual([
      { email: "alex@example.test", name: "Alex" },
      { email: "sam@example.test", name: "Sam" },
    ]);
    expect((await call("PUT", "/api/members", { email: "alex@example.test", name: " " })).status).toBe(400);
    expect((await call("PUT", "/api/members", { email: "nobody", name: "Nobody" })).status).toBe(400);
    expect((await call("PUT", "/api/members", { name: "Nobody" })).status).toBe(400);
  });
});

describe("accounts", () => {
  it("says which accounts have transactions, and leaves that out of the export", async () => {
    await addDefinition(shape1);
    const used = await addAccount();
    await addAccount({ name: "Spare" });
    await addTransaction(used);
    expect((await settings()).accounts.map((each: { hasTransactions: boolean }) => each.hasTransactions)).toEqual([true, false]);
    for (const each of (await exported()).accounts) expect(each).not.toHaveProperty("hasTransactions");
  });

  it("creates, updates and deletes an account", async () => {
    await addDefinition(shape1);
    const id = await addAccount();
    expect((await settings()).accounts).toEqual([{ id, ...account, hasTransactions: false }]);

    const changed = { ...account, name: "Joint", definitionId: null };
    expect(await call("PUT", `/api/accounts/${id}`, changed)).toEqual({ status: 200, body: { id, ...changed } });
    expect((await settings()).accounts).toEqual([{ id, ...changed, hasTransactions: false }]);

    expect((await call("DELETE", `/api/accounts/${id}`)).status).toBe(200);
    expect((await settings()).accounts).toEqual([]);
    expect((await call("PUT", `/api/accounts/${id}`, changed)).status).toBe(404);
    expect((await call("DELETE", `/api/accounts/${id}`)).status).toBe(404);
  });

  it("rejects an account with a bad or missing field", async () => {
    for (const bad of [
      { name: "" }, { ownerEmail: "sam" }, { currency: "eur" }, { kind: "wallet" },
      { definitionId: "nope" }, { definitionId: undefined },
    ]) {
      const res = await call("POST", "/api/accounts", { ...account, definitionId: null, ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.body.reason).toEqual(expect.any(String));
    }
    expect((await settings()).accounts).toEqual([]);
  });

  it("refuses to delete an account with transactions", async () => {
    await addDefinition(shape1);
    const id = await addAccount();
    await addTransaction(id);
    expect((await call("DELETE", `/api/accounts/${id}`)).status).toBe(409);
    expect((await settings()).accounts).toHaveLength(1);
  });

  it("requires the format's balance direction to suit the kind of account", async () => {
    await addDefinition(shape2); // held
    await addDefinition({ ...owed, id: "card" });
    const refused = async (kind: string, definitionId: string) => {
      const res = await call("POST", "/api/accounts", { ...account, kind, definitionId });
      expect(res.status, `${kind} ${definitionId}`).toBe(400);
      return res.body.reason as string;
    };
    expect(await refused("credit card", "shape-2")).toMatch(/credit card.*"owed"/);
    for (const kind of ["current", "savings", "transfer service"]) {
      expect(await refused(kind, "card")).toMatch(/"held"/);
    }

    const id = await addAccount({ kind: "credit card", definitionId: "card" });
    await addAccount({ kind: "savings", definitionId: "shape-2" });
    expect((await call("PUT", `/api/accounts/${id}`, { ...account, kind: "current", definitionId: "card" })).status).toBe(400);
    expect((await settings()).accounts[0].kind).toBe("credit card");
  });
});

describe("the decimal places of a format and its account's currency", () => {
  const yen = { ...account, name: "Travel", currency: "JPY" };

  it("must agree when an account is linked, and when either is changed", async () => {
    await addDefinition(shape1);
    const refused = await call("POST", "/api/accounts", yen);
    expect(refused.status).toBe(400);
    expect(refused.body.reason).toBe(
      'The account "Travel" is in JPY, which has 0 decimal places, but its format "Card with pending rows" reads amounts with 2. '
      + "Set minorUnits to 0 in the format, or choose another currency or format for the account.");
    expect((await settings()).accounts).toEqual([]);

    const id = await addAccount();
    expect((await call("PUT", `/api/accounts/${id}`, { ...account, currency: "KWD" })).body.reason).toMatch(/KWD, which has 3/);
    expect((await call("PUT", "/api/definitions/shape-1", { ...shape1, minorUnits: 0 })).body.reason).toMatch(/EUR, which has 2/);
    expect((await settings()).accounts[0].currency).toBe("EUR");
    expect((await settings()).definitions).toEqual([shape1]);

    await addDefinition({ ...shape1, id: "whole", minorUnits: 0 });
    expect((await call("POST", "/api/accounts", { ...yen, definitionId: "whole" })).status).toBe(201);
  });

  it("must agree on import, which otherwise changes nothing", async () => {
    const file = { definitions: [shape1], accounts: [{ id: 4, ...yen }], rules: [rule] };
    const res = await call("POST", "/api/import", file);
    expect(res.status).toBe(400);
    expect(res.body.reason).toMatch(/JPY, which has 0 decimal places/);
    expect(await exported()).toMatchObject({ definitions: [], accounts: [], rules: [] });
  });
});

describe("an account with transactions", () => {
  /** The account "Everyday" read by shape-1, with one transaction. */
  async function used(): Promise<number> {
    await addDefinition(shape1);
    await addDefinition({ ...shape1, id: "other" });
    const id = await addAccount();
    await addTransaction(id);
    return id;
  }

  const changes: [Record<string, unknown>, RegExp][] = [
    [{ currency: "GBP" }, /currency cannot be changed/],
    [{ definitionId: "other" }, /format cannot be changed/],
    [{ definitionId: null }, /format cannot be changed/],
  ];

  it("keeps its currency and format through PUT", async () => {
    const id = await used();
    for (const [change, reason] of changes) {
      const res = await call("PUT", `/api/accounts/${id}`, { ...account, ...change });
      expect(res.status, JSON.stringify(change)).toBe(409);
      expect(res.body.reason).toMatch(reason);
    }
    expect((await call("PUT", `/api/accounts/${id}`, { ...account, name: "Joint" })).status).toBe(200);
    expect((await settings()).accounts).toEqual([{ id, ...account, name: "Joint", hasTransactions: true }]);
  });

  it("keeps its currency and format through import", async () => {
    const id = await used();
    for (const [change, reason] of changes) {
      const res = await call("POST", "/api/import", { rules: [rule], accounts: [{ id, ...account, ...change }] });
      expect(res.status, JSON.stringify(change)).toBe(409);
      expect(res.body.reason).toMatch(reason);
    }
    expect(await exported()).toMatchObject({ accounts: [{ id, ...account }], rules: [] });
  });

  it("fixes how its format identifies rows and counts money, and nothing else", async () => {
    await used();
    for (const change of [{ identity: "reference" }, { minorUnits: 0 }]) {
      const columns = { ...shape1.columns, reference: "Description" };
      const definition = { ...shape1, columns, ...change };
      for (const res of [
        await call("PUT", "/api/definitions/shape-1", definition),
        await call("POST", "/api/import", { definitions: [definition] }),
      ]) {
        expect(res.status, JSON.stringify(change)).toBe(409);
        expect(res.body.reason).toMatch(/identity and minorUnits/);
      }
    }
    expect((await call("DELETE", "/api/definitions/shape-1")).status).toBe(409);
    expect((await exported()).definitions).toContainEqual(shape1);

    const renamed = { ...shape1, name: "Renamed", date: "YYYY-DD-MM" };
    expect((await call("PUT", "/api/definitions/shape-1", renamed)).status).toBe(200);
    expect((await call("POST", "/api/import", { definitions: [shape1] })).status).toBe(200);
    // A format no transaction depends on is free to change.
    expect((await call("PUT", "/api/definitions/other", { ...shape1, id: "other", minorUnits: 0 })).status).toBe(200);
  });
});

describe("email addresses", () => {
  it("are one person however they are typed", async () => {
    const shouting = asMember("Sam@Example.test");
    await (await shouting("/api/me")).json();
    expect((await call("PUT", "/api/members", { email: " SAM@EXAMPLE.TEST ", name: "Sam" })).body)
      .toEqual({ email: "sam@example.test", name: "Sam" });
    await addDefinition(shape1);
    await addAccount({ ownerEmail: " Sam@Example.TEST " });
    await call("POST", "/api/import", {
      accounts: [{ id: 9, ...account, ownerEmail: "ALEX@example.test" }],
      rules: [{ ...rule, createdBy: "Alex@Example.test " }],
    });

    const after = await settings();
    expect(after.members).toEqual([{ email: "sam@example.test", name: "Sam" }]);
    expect(after.accounts.map((a: { ownerEmail: string }) => a.ownerEmail)).toEqual(["sam@example.test", "alex@example.test"]);
    expect(after.rules[0].createdBy).toBe("alex@example.test");
  });
});

describe("definitions", () => {
  it("creates, updates and deletes a definition", async () => {
    await addDefinition(shape1);
    expect((await settings()).definitions).toEqual([shape1]);
    expect((await call("POST", "/api/definitions", shape1)).status).toBe(409);

    const renamed = { ...shape1, name: "Renamed" };
    expect(await call("PUT", "/api/definitions/shape-1", renamed)).toEqual({ status: 200, body: renamed });
    expect((await settings()).definitions).toEqual([renamed]);
    expect((await call("PUT", "/api/definitions/shape-1", { ...shape1, id: "other" })).status).toBe(400);
    expect((await call("PUT", "/api/definitions/other", { ...shape1, id: "other" })).status).toBe(404);

    expect((await call("DELETE", "/api/definitions/shape-1")).status).toBe(200);
    expect((await settings()).definitions).toEqual([]);
    expect((await call("DELETE", "/api/definitions/shape-1")).status).toBe(404);
  });

  it("refuses an invalid definition with the reason", async () => {
    const res = await call("POST", "/api/definitions", { ...shape1, minorUnits: 9 });
    expect(res).toEqual({ status: 400, body: { reason: "minorUnits must be a whole number from 0 to 4." } });
    await addDefinition(shape1);
    expect((await call("PUT", "/api/definitions/shape-1", { ...shape1, date: "DD" })).status).toBe(400);
    expect((await settings()).definitions).toEqual([shape1]);
  });

  it("refuses to delete a definition an account uses", async () => {
    await addDefinition(shape1);
    await addAccount();
    expect((await call("DELETE", "/api/definitions/shape-1")).status).toBe(409);
    expect((await settings()).definitions).toEqual([shape1]);
  });

  it("refuses an update whose balance direction no longer suits an account using it", async () => {
    await addDefinition(shape2);
    await addAccount({ definitionId: "shape-2" });
    const res = await call("PUT", "/api/definitions/shape-2", owed);
    expect(res.status).toBe(400);
    expect(res.body.reason).toMatch(/Everyday.*"held"/);
    expect((await settings()).definitions).toEqual([shape2]);
  });
});

describe("testing a definition", () => {
  const zipBytes = () => Uint8Array.from(atob(zip5.slice(zip5.indexOf(",") + 1)), (c) => c.charCodeAt(0));

  async function test(definition: unknown, content: string | Uint8Array, filename = "export.csv") {
    const form = new FormData();
    form.set("definition", typeof definition === "string" ? definition : JSON.stringify(definition));
    form.set("file", new File([content], filename));
    const res = await sam("/api/definitions/test", { method: "POST", body: form });
    return { status: res.status, body: (await res.json()) as any };
  }

  it("returns the rows and writes nothing", async () => {
    const res = await test(shape1, csv1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, count: 5 });
    expect(res.body.rows).toHaveLength(5);
    expect(res.body.rows[0]).toMatchObject({ date: "2026-12-29", amountMinor: -4215 });
    await inStorage((sql) => {
      for (const table of ["transactions", "uploads", "definitions", "accounts"]) {
        expect(sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n, table).toBe(0);
      }
    });
  });

  it("returns at most 50 rows and the full count", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `2026-12-01,SHOP ${i},1.00,Posted`);
    const res = await test(shape1, ["Date,Description,Amount,Status", ...lines].join("\n"));
    expect(res.body.count).toBe(60);
    expect(res.body.rows).toHaveLength(50);
  });

  it("tests the first file in a zip that the definition recognises", async () => {
    const res = await test(shape5, zipBytes(), "both.zip");
    expect(res.body).toMatchObject({ ok: true, count: 3 });
  });

  it("gives a reason, not an error, for a file or definition it cannot use", async () => {
    for (const [definition, content, filename, reason] of [
      [shape1, "a,b\n1,2\n", "x.csv", /does not recognise/],
      [shape1, "PK\u0003\u0004rubbish", "x.zip", /zip/],
      [shape1, zipBytes(), "both.zip", /No file in the zip/],
      [shape1, csv1.replace("2026-12-20", "2026-12-40"), "x.csv", /^Row 4: /],
      [{ ...shape1, minorUnits: 9 }, csv1, "x.csv", /minorUnits/],
      ["{", csv1, "x.csv", /JSON/],
    ] as const) {
      const res = await test(definition, content, filename);
      expect(res.status, String(reason)).toBe(200);
      expect(res.body.ok, String(reason)).toBe(false);
      expect(res.body.reason).toMatch(reason);
    }
  });

  it("refuses a file over the size limit with the reason", async () => {
    expect((await test(shape1, new Uint8Array(10 * 1024 * 1024 + 1))).body)
      .toEqual({ ok: false, reason: "The file is larger than 10 MB." });
  });

  it("rejects a request without a file", async () => {
    const form = new FormData();
    form.set("definition", JSON.stringify(shape1));
    const res = await sam("/api/definitions/test", { method: "POST", body: form });
    expect(res.status).toBe(400);
    await res.json();
    expect((await call("POST", "/api/definitions/test", shape1)).status).toBe(400);
  });
});

describe("export and import", () => {
  it("imports rules without ids, and upserts them by payee and direction", async () => {
    const inflow = { ...rule, direction: "in", kind: "refund" };
    expect((await call("POST", "/api/import", { rules: [rule, inflow] })).status).toBe(200);
    const first = (await exported()).rules;
    expect(first).toEqual([
      { id: expect.any(Number), ...rule, createdBy: "sam@example.test", createdAt: expect.any(String) },
      { id: expect.any(Number), ...inflow, createdBy: "sam@example.test", createdAt: expect.any(String) },
    ]);

    await call("POST", "/api/import", { rules: [{ ...rule, category: "Shopping", createdBy: "alex@example.test" }] });
    const second = (await exported()).rules;
    expect(second).toEqual([{ ...first[0], category: "Shopping", createdBy: "alex@example.test" }, first[1]]);
    expect((await settings()).rules).toEqual(second);
  });

  it("keeps the time a rule was made, written one way", async () => {
    await call("POST", "/api/import", { rules: [{ ...rule, createdAt: "2025-03-04T06:06:07+01:00" }] });
    expect((await exported()).rules[0].createdAt).toBe("2025-03-04T05:06:07.000Z");
  });

  it("dates a rule to its import where the file gives no time", async () => {
    await call("POST", "/api/import", { rules: [rule] });
    expect(Date.now() - Date.parse((await exported()).rules[0].createdAt)).toBeLessThan(60_000);
  });

  it("refuses a time that cannot be read", async () => {
    for (const createdAt of ["last week", "", 5, null]) {
      const res = await call("POST", "/api/import", { rules: [{ ...rule, createdAt }] });
      expect(res.status, JSON.stringify(createdAt)).toBe(400);
      expect(res.body.reason).toMatch(/createdAt/);
    }
    expect((await exported()).rules).toEqual([]);
  });

  it("changes nothing when an export is imported back", async () => {
    await addDefinition(shape1);
    await addAccount();
    await addAccount({ name: "Spare", definitionId: null });
    await call("PUT", "/api/settings/budget", { amountMinor: 1000, currency: "EUR" });
    await call("POST", "/api/import", { rules: [rule] });
    const before = await exported();
    expect(Object.keys(before).sort()).toEqual(["accounts", "definitions", "rules", "settings", "version"]);
    expect(before.version).toBe(1);

    expect((await call("POST", "/api/import", before)).status).toBe(200);
    expect(await exported()).toEqual(before);
  });

  it("restores an export into an empty household", async () => {
    const file = {
      definitions: [shape1],
      accounts: [{ id: 7, ...account }],
      rules: [{ id: 3, ...rule, createdBy: "alex@example.test", createdAt: "2025-03-04T05:06:07.000Z" }],
      settings: { budget: null, oneOffAllowance: null, currencies: null, fallbackRate: 2 },
    };
    expect((await call("POST", "/api/import", file)).status).toBe(200);
    // The file has no version, as one written by hand may not.
    expect(await exported()).toEqual({ version: 1, ...file, rules: [{ ...file.rules[0], id: expect.any(Number) }] });
  });

  it("refuses a file of a version it does not know", async () => {
    for (const version of [2, 0, "1", null]) {
      const res = await call("POST", "/api/import", { version, rules: [rule] });
      expect(res, String(version)).toEqual(
        { status: 400, body: { reason: "This settings file has a version that this app cannot read. Nothing was imported." } });
    }
    expect((await exported()).rules).toEqual([]);
    expect((await call("POST", "/api/import", { version: 1, rules: [rule] })).status).toBe(200);
  });

  it("imports nothing when any part is wrong", async () => {
    const good = { definitions: [shape2], rules: [rule] };
    for (const [file, reason] of [
      [{ ...good, definitions: [shape2, { ...shape1, minorUnits: 9 }] }, /minorUnits/],
      [{ ...good, accounts: [{ id: 1, ...account, kind: "credit card", definitionId: "shape-2" }] }, /"owed"/],
      [{ ...good, accounts: [{ ...account, definitionId: null }] }, /id/],
      [{ ...good, accounts: [{ id: 1, ...account, definitionId: "missing" }] }, /missing/],
      [{ ...good, rules: [rule, { ...rule, direction: "sideways" }] }, /direction/],
      [{ ...good, rules: [{ ...rule, category: null }] }, /category/],
      [{ ...good, rules: [{ ...rule, category: "Pets" }] }, /category/],
      [{ ...good, rules: [{ ...rule, kind: "income" }] }, /income/],
      [{ ...good, settings: { colour: "blue" } }, /colour/],
      [{ ...good, rule: [] }, /rule/],
      [{ ...good, rules: {} }, /rules/],
    ] as const) {
      const res = await call("POST", "/api/import", file);
      expect(res.status, String(reason)).toBe(400);
      expect(res.body.reason).toMatch(reason);
    }
    expect(await exported()).toMatchObject({ definitions: [], accounts: [], rules: [] });
  });
});
