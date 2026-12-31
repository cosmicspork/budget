import { evictAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plain, type Rows } from "./fixtures/transfers";
import { accessToken, asMember, ORIGIN, send } from "./helpers";

const SAM = "sam@example.test";
const NINA = "nina@example.test";
const sam = asMember(SAM);

// ---- a browser's end of the socket -----------------------------------------

type Frame = { t: string; [key: string]: any };

const upgrade = async (email: string | null, headers: Record<string, string> = {}, claims: Record<string, unknown> = {}) =>
  exports.default.fetch(`${ORIGIN}/ws`, { headers: {
    Upgrade: "websocket", Origin: ORIGIN,
    ...(email === null ? {} : { "Cf-Access-Jwt-Assertion": await accessToken({ claims: { email, ...claims } }) }),
    ...headers,
  } });

const sockets: WebSocket[] = [];
// Closed, and the object done with it, before the next test empties storage.
afterEach(async () => {
  await Promise.all(sockets.splice(0).map((ws) => new Promise<void>((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) return resolve();
    ws.addEventListener("close", () => resolve());
    ws.close(1000);
  })));
  await new Promise((resolve) => setTimeout(resolve, 50));
});

async function open(email: string, headers?: Record<string, string>, claims?: Record<string, unknown>) {
  const res = await upgrade(email, headers, claims);
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const unread: Frame[] = [];
  let arrived = () => {};
  ws.addEventListener("message", (event) => {
    unread.push(JSON.parse(event.data as string) as Frame);
    arrived();
  });
  ws.accept();
  sockets.push(ws);

  /** The oldest unread frame of this type, waiting for one if need be. */
  const next = async (t: string): Promise<Frame> => {
    const until = Date.now() + 5000;
    for (;;) {
      const at = unread.findIndex((frame) => frame.t === t);
      if (at >= 0) return unread.splice(at, 1)[0]!;
      if (Date.now() > until) throw new Error(`no "${t}" frame; unread: ${JSON.stringify(unread)}`);
      await new Promise<void>((resolve) => {
        arrived = resolve;
        setTimeout(resolve, 100);
      });
    }
  };
  const send = (frame: unknown) => ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  /**
   * Waits until everything sent so far, and whatever it caused, has arrived, and
   * returns the frames not yet read, forgetting them. Frames arrive in order, so
   * the answer to an undo of nothing comes after all of them.
   */
  let probes = 0;
  const drain = async (): Promise<Frame[]> => {
    const n = 1_000_000 + probes++;
    send({ t: "undo", n, answerId: 999_999 });
    for (;;) {
      const at = unread.findIndex((frame) => frame.t === "result" && frame.n === n);
      if (at >= 0) return unread.splice(0, at + 1).slice(0, -1);
      await new Promise<void>((resolve) => {
        arrived = resolve;
        setTimeout(resolve, 100);
      });
    }
  };
  return { ws, next, send, drain };
}
type Client = Awaited<ReturnType<typeof open>>;

/** A connection with its three opening frames read. */
async function connected(email: string): Promise<Client> {
  const client = await open(email);
  await client.next("hello");
  await client.next("presence");
  await client.next("inbox");
  return client;
}

// ---- data --------------------------------------------------------------------

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const res = await sam(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = await res.json();
  expect(res.status, `${method} ${path} ${JSON.stringify(json)}`).toBeLessThan(300);
  return json;
}

async function account(): Promise<number> {
  await call("POST", "/api/definitions", plain);
  return (await call("POST", "/api/accounts", {
    name: "Everyday", ownerEmail: SAM, currency: "EUR", kind: "current", definitionId: plain.id,
  })).id;
}

async function upload(accountId: number, rows: Rows): Promise<void> {
  const csv = ["Date,Description,Amount,Status,Other amount,Other currency",
    ...rows.map(([date, what, amount]) => [date, what, amount, "Posted", "", ""].join(","))].join("\n");
  const form = new FormData();
  form.append("file", new File([csv], "a.csv"));
  form.set("account:a.csv", String(accountId));
  const res = await sam("/api/uploads", { method: "POST", body: form });
  expect(((await res.json()) as any).results[0].imported).toBe(true);
}

const CAFE = "payee:out:CORNER CAFE";
const cafe: Rows = [["2026-12-01", "CORNER CAFE 111111", "-4.50"], ["2026-12-05", "CORNER CAFE 222222", "-6.00"]];

async function withCafe(): Promise<number> {
  const id = await account();
  await upload(id, cafe);
  return id;
}

const groceries = { type: "category", name: "Corner Cafe", category: "Groceries", oneOff: false };
const shopping = { ...groceries, category: "Shopping" };
const answer = (n: number, itemId: string, given: unknown) => ({ t: "answer", n, itemId, answer: given });
const focus = (itemId: unknown) => ({ t: "focus", itemId });

const household = () => env.HOUSEHOLD.getByName("household");
const ruleCount = () => runInDurableObject(household(), (_instance, state) =>
  state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM rules").one().n);

const ids = (frame: Frame) => frame.items.map((item: any) => item.id);

/** Makes building the inbox frame throw, as a fault after a write would. */
const breakInboxFrame = () => runInDurableObject(household(), (instance) => {
  (instance as any).live.inboxFrame = () => {
    throw new Error("broken");
  };
});

// ---- the protocol ------------------------------------------------------------

describe("connecting", () => {
  it("sends hello, presence and the inbox on connect", async () => {
    await withCafe();
    const a = await open(SAM);
    expect(await a.next("hello")).toEqual({ t: "hello", you: { email: SAM, name: "sam" } });
    expect(await a.next("presence")).toEqual({ t: "presence", people: [] });
    const inbox = await a.next("inbox");
    expect(ids(inbox)).toEqual([CAFE]);
    expect(inbox).not.toHaveProperty("last");
    expect(await a.drain()).toEqual([]);
  });

  it("registers the person as a member", async () => {
    await (await open(NINA)).next("hello");
    expect((await call("GET", "/api/settings")).members.map((m: any) => m.email)).toEqual([NINA, SAM]);
  });

  it("rejects a WebSocket upgrade without an Access token", async () => {
    for (const res of [await upgrade(null), await upgrade(null, { "Cf-Access-Jwt-Assertion": "nope" }),
      await upgrade(null, { "x-budget-email": SAM })]) {
      expect(res.status).toBe(403);
      expect(res.webSocket).toBeNull();
    }
    // The same refusal with no object to reach: asking for one would throw.
    const unreachable = { ...env, HOUSEHOLD: { getByName: () => { throw new Error("reached"); } } } as unknown as typeof env;
    expect((await send("/ws", { headers: { Upgrade: "websocket", Origin: ORIGIN } }, unreachable)).status).toBe(403);
  });

  it("rejects an upgrade from another origin, and a plain request to /ws", async () => {
    expect((await upgrade(SAM, { Origin: "https://other.test" })).status).toBe(403);
    expect((await sam("/ws")).status).toBe(426);
  });

  it("takes who someone is from the token, not from anything the client sends", async () => {
    const a = await open(SAM, { "x-budget-email": NINA });
    expect((await a.next("hello")).you.email).toBe(SAM);
    const b = await connected(NINA);
    a.send({ t: "focus", itemId: CAFE, email: NINA });
    expect((await b.next("presence")).people).toEqual([{ email: SAM, name: "sam", itemId: CAFE }]);
  });
});

describe("presence", () => {
  it("shows the other member's focused item and clears it when they disconnect", async () => {
    await withCafe();
    const a = await connected(SAM);
    const b = await connected(NINA);
    expect((await a.next("presence")).people).toEqual([{ email: NINA, name: "nina", itemId: null }]);
    // Nina is new, so the list of members has changed too.
    await a.next("changed");

    b.send(focus(CAFE));
    expect(await a.next("presence")).toEqual({ t: "presence", people: [{ email: NINA, name: "nina", itemId: CAFE }] });
    // A change of focus sends nothing else, and nothing to the one who moved.
    expect(await a.drain()).toEqual([]);
    expect(await b.drain()).toEqual([]);

    b.ws.close(1000);
    expect((await a.next("presence")).people).toEqual([]);
  });

  it("lists a member with two sockets once, on the item last opened", async () => {
    const a = await connected(SAM);
    const b = await connected(NINA);
    const c = await connected(NINA);
    await a.drain();
    // Their own other socket is not "someone else".
    expect(await b.drain()).toEqual([]);

    b.send(focus("payee:out:ONE"));
    expect((await a.next("presence")).people).toEqual([{ email: NINA, name: "nina", itemId: "payee:out:ONE" }]);
    c.send(focus("payee:out:TWO"));
    expect((await a.next("presence")).people).toEqual([{ email: NINA, name: "nina", itemId: "payee:out:TWO" }]);
    c.send(focus(null));
    expect((await a.next("presence")).people).toEqual([{ email: NINA, name: "nina", itemId: "payee:out:ONE" }]);
    b.ws.close(1000);
    expect((await a.next("presence")).people).toEqual([{ email: NINA, name: "nina", itemId: null }]);
  });

  it("keeps who each socket is and what it has open while the object is evicted", async () => {
    await withCafe();
    const a = await connected(SAM);
    const b = await connected(NINA);
    b.send(focus(CAFE));
    await b.drain();
    await a.drain();

    await runInDurableObject(household(), (instance) => { (instance as any).marker = true; });
    await evictAllDurableObjects();
    // A new instance: nothing it held in memory is left.
    expect(await runInDurableObject(household(), (instance) => (instance as any).marker)).toBeUndefined();

    // Sam moves, so the object wakes and tells Nina; Nina's focus is read back.
    a.send(focus("payee:out:OTHER"));
    expect((await b.next("presence")).people).toEqual([{ email: SAM, name: "sam", itemId: "payee:out:OTHER" }]);
    const c = await open("lee@example.test");
    expect((await c.next("presence")).people).toEqual(expect.arrayContaining([
      { email: SAM, name: "sam", itemId: "payee:out:OTHER" }, { email: NINA, name: "nina", itemId: CAFE },
    ]));
    a.send(answer(1, CAFE, groceries));
    expect((await a.next("result")).result.ok).toBe(true);
    expect((await b.next("inbox")).last).toMatchObject({ by: "sam" });
  });

  it("a socket opened after the object has been idle receives the current inbox and no stale presence", async () => {
    const id = await withCafe();
    const b = await connected(NINA);
    b.send(focus(CAFE));
    await b.drain();
    b.ws.close(1000);
    await upload(id, [["2026-12-09", "KIOSK", "-1.00"]]);
    await evictAllDurableObjects();

    const a = await open(SAM);
    expect((await a.next("presence")).people).toEqual([]);
    expect(ids(await a.next("inbox"))).toEqual(["payee:out:KIOSK", CAFE]);
  });
});

describe("answering over the socket", () => {
  it("an answer from one member reaches both as a new inbox with who answered", async () => {
    await withCafe();
    const a = await connected(SAM);
    const b = await connected(NINA);
    await a.drain();

    b.send(answer(7, CAFE, groceries));
    expect(await b.next("result")).toEqual({ t: "result", n: 7, result: { ok: true, answerId: 1, filed: 2, ruleId: 1 } });
    for (const client of [a, b]) {
      expect(await client.next("inbox")).toEqual(
        { t: "inbox", items: [], last: { by: "nina", summary: "Corner Cafe, Groceries (2)", itemId: CAFE } });
      expect(await client.next("changed")).toEqual({ t: "changed", what: ["dashboard", "transactions", "settings"] });
    }
    // The result is the sender's alone.
    expect(await a.drain()).toEqual([]);
  });

  it("two members answering the same item at once: one ok, one already answered, one rule", async () => {
    await withCafe();
    const a = await connected(SAM);
    const b = await connected(NINA);
    a.send(answer(1, CAFE, groceries));
    b.send(answer(1, CAFE, shopping));
    const results = [(await a.next("result")).result, (await b.next("result")).result];
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(results.find((r) => !r.ok)).toMatchObject({ reason: "already answered", by: expect.any(String) });
    expect(await ruleCount()).toBe(1);
  });

  it("undoes an answer for either member", async () => {
    await withCafe();
    const a = await connected(SAM);
    const b = await connected(NINA);
    a.send(answer(1, CAFE, groceries));
    const { answerId } = (await a.next("result")).result;
    await a.next("inbox");
    await b.next("inbox");

    b.send({ t: "undo", n: 2, answerId });
    expect(await b.next("result")).toEqual({ t: "result", n: 2, result: { ok: true } });
    const inbox = await a.next("inbox");
    expect(ids(inbox)).toEqual([CAFE]);
    expect(inbox).not.toHaveProperty("last");
    expect(await ruleCount()).toBe(0);
  });

  it("tells only the sender of a refused answer", async () => {
    await withCafe();
    const a = await connected(SAM);
    const b = await connected(NINA);
    await a.drain();
    a.send(answer(1, CAFE, { type: "income", name: "Corner Cafe" }));
    expect((await a.next("result")).result).toEqual({ ok: false, reason: expect.any(String) });
    expect(await a.drain()).toEqual([]);
    expect(await b.drain()).toEqual([]);
  });

  it("says why it will not act on an answer or undo that has a number", async () => {
    await withCafe();
    const a = await connected(SAM);
    const b = await connected(NINA);
    await a.drain();
    const unfit: [unknown, RegExp][] = [
      [{ ...answer(1, CAFE, groceries), itemId: 7 }, /item/],
      [answer(2, "x".repeat(1001), groceries), /item/],
      [{ t: "answer", n: 3, answer: groceries }, /item/],
      [{ t: "answer", n: 4, itemId: CAFE }, /answer/],
      [answer(5, CAFE, null), /answer/],
      [answer(6, CAFE, "Groceries"), /answer/],
      [{ t: "undo", n: 7, answerId: "1" }, /no such answer/],
      [{ t: "undo", n: 8 }, /no such answer/],
      [{ t: "undo", n: 9, answerId: 1.5 }, /no such answer/],
    ];
    for (const [index, [frame, reason]] of unfit.entries()) {
      a.send(frame);
      expect(await a.next("result")).toEqual(
        { t: "result", n: index + 1, result: { ok: false, reason: expect.stringMatching(reason) } });
    }
    expect(await a.drain()).toEqual([]);
    expect(await b.drain()).toEqual([]);
    expect(await ruleCount()).toBe(0);
  });

  it("answers a payee with a very long name over the socket and over HTTP, and files it from then on", async () => {
    const id = await account();
    const out = "A".repeat(5000), over = "B".repeat(5000);
    await upload(id, [["2026-12-01", out, "-1.00"], ["2026-12-02", over, "-2.00"]]);
    const a = await connected(SAM);
    const first = `payee:out:${"A".repeat(200)}`, second = `payee:out:${"B".repeat(200)}`;
    const items = await call("GET", "/api/inbox");
    expect(items.map((item: any) => item.id)).toEqual([second, first]);

    a.send(focus(first));
    a.send(answer(1, first, { ...groceries, name: items[1].name }));
    expect((await a.next("result")).result).toMatchObject({ ok: true, filed: 1 });
    await call("POST", "/api/inbox/answer", { itemId: second, answer: { ...shopping, name: items[0].name } });

    await upload(id, [["2026-12-09", out, "-3.00"], ["2026-12-10", over, "-4.00"]]);
    expect(await call("GET", "/api/inbox")).toEqual([]);
    expect(await runInDurableObject(household(), (_instance, state) =>
      state.storage.sql.exec("SELECT category, source FROM transactions WHERE date >= '2026-12-09' ORDER BY date").toArray()))
      .toEqual([{ category: "Groceries", source: "rule" }, { category: "Shopping", source: "rule" }]);
  });

  it("ignores frames that are not of a known shape or are too large", async () => {
    await withCafe();
    const a = await connected(SAM);
    const b = await connected(NINA);
    await a.drain();
    const bad: unknown[] = [
      "not json", "null", "7", "[]", {}, { t: "nothing", n: 1 }, focus(7), focus("x".repeat(1001)), { t: "focus", n: 1 },
      { ...answer(1, CAFE, groceries), n: "1" }, { t: "undo", answerId: 1 }, { t: "answer", itemId: CAFE, answer: groceries },
      { ...answer(1, CAFE, groceries), padding: "x".repeat(70_000) },
      { t: "undo", n: 1, answerId: 1, padding: "x".repeat(70_000) },
    ];
    for (const frame of bad) a.send(frame);
    a.ws.send(new TextEncoder().encode(JSON.stringify(answer(1, CAFE, groceries))));
    expect(await a.drain()).toEqual([]);
    expect(await b.drain()).toEqual([]);
    expect(await ruleCount()).toBe(0);
  });
});

describe("writes over HTTP", () => {
  it("an upload over HTTP sends changed and a fresh inbox to connected sockets", async () => {
    const id = await account();
    const a = await connected(SAM);
    const b = await connected(NINA);
    await a.drain();
    await b.drain();
    await upload(id, cafe);
    for (const client of [a, b]) {
      expect(await client.next("changed")).toEqual({ t: "changed", what: ["uploads", "dashboard", "transactions"] });
      expect(ids(await client.next("inbox"))).toEqual([CAFE]);
      expect(await client.drain()).toEqual([]);
    }
  });

  it("sends one broadcast for each kind of write, with the inbox only where it can have changed", async () => {
    const id = await withCafe();
    const a = await connected(SAM);
    const everything = ["uploads", "dashboard", "transactions", "settings"];
    const sorted = ["dashboard", "transactions", "settings"];
    const expectAfter = async (method: string, path: string, body: unknown, what: string[], inbox: boolean) => {
      await call(method, path, body);
      const frames = await a.drain();
      expect(frames.map((f) => f.t).sort(), `${method} ${path}`).toEqual(inbox ? ["changed", "inbox"] : ["changed"]);
      expect(frames.find((f) => f.t === "changed")!.what, `${method} ${path}`).toEqual(what);
      return frames.find((f) => f.t === "inbox");
    };

    await expectAfter("PUT", "/api/settings/budget", { amountMinor: 100, currency: "EUR" }, ["settings", "dashboard"], false);
    await expectAfter("PUT", "/api/settings", { fallbackRate: 1.1 }, ["settings", "dashboard", "transactions"], true);
    await expectAfter("PUT", "/api/settings/fallbackRate", 1.2, ["settings", "dashboard", "transactions"], true);
    await expectAfter("PUT", "/api/members", { email: NINA, name: "Nina" }, ["settings"], false);
    await expectAfter("PUT", `/api/accounts/${id}`, {
      name: "Daily", ownerEmail: SAM, currency: "EUR", kind: "current", definitionId: plain.id,
    }, everything, true);
    // A new payee pattern names stored rows afresh.
    await expectAfter("PUT", `/api/definitions/${plain.id}`, plain, sorted, true);
    await expectAfter("POST", "/api/definitions", { ...plain, id: "spare" }, ["settings"], false);
    await expectAfter("POST", "/api/import", {}, everything, true);
    const answered = await expectAfter(
      "POST", "/api/inbox/answer", { itemId: CAFE, answer: groceries }, sorted, true);
    expect(answered!.last).toEqual({ by: "sam", summary: "Corner Cafe, Groceries (2)", itemId: CAFE });
    expect(await expectAfter("POST", "/api/answers/1/undo", undefined, sorted, true)).not.toHaveProperty("last");
    await call("POST", "/api/inbox/answer", { itemId: CAFE, answer: groceries });
    await a.drain();
    await expectAfter("DELETE", "/api/rules/2", undefined, sorted, true);
    await expectAfter("PATCH", "/api/transactions/1", { category: "Health" }, ["dashboard", "transactions"], true);
  });

  it("says nothing after a read or a refused write", async () => {
    await withCafe();
    const a = await connected(SAM);
    await call("GET", "/api/inbox");
    await call("POST", "/api/transactions/search", { q: "cafe" });
    for (const [method, path] of [["POST", "/api/answers/9/undo"], ["DELETE", "/api/rules/9"],
      ["PUT", "/api/settings/nothing"], ["POST", "/api/nothing"]] as const) {
      const res = await sam(path, { method, body: "1" });
      expect(res.status).toBeGreaterThanOrEqual(400);
      await res.text();
    }
    expect(await a.drain()).toEqual([]);
  });

  it("tells the others when someone is seen for the first time, and only then", async () => {
    const a = await connected(SAM);
    const settings = { t: "changed", what: ["settings"] };
    await (await asMember("lee@example.test")("/api/me")).json();
    expect(await a.drain()).toEqual([settings]);

    const b = await open(NINA);
    expect((await a.drain()).filter((frame) => frame.t === "changed")).toEqual([settings]);
    // Not to the newcomer, whose page is only now loading.
    expect((await b.drain()).filter((frame) => frame.t === "changed")).toEqual([]);

    await (await asMember("lee@example.test")("/api/me")).json();
    await open(NINA);
    expect((await a.drain()).filter((frame) => frame.t === "changed")).toEqual([]);
  });

  it("keeps a committed write a success when the frames after it cannot be built", async () => {
    await withCafe();
    const a = await connected(SAM);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await breakInboxFrame();

    await call("POST", "/api/inbox/answer", { itemId: CAFE, answer: groceries });
    expect((await a.next("changed")).what).toEqual(["dashboard", "transactions", "settings"]);
    a.send({ t: "undo", n: 1, answerId: 1 });
    expect((await a.next("result")).result).toEqual({ ok: true });
    expect((await a.next("changed")).what).toEqual(["dashboard", "transactions", "settings"]);
    expect(await ruleCount()).toBe(0);
    expect(logged).toHaveBeenCalledTimes(2);
  });

  it("announces a write that threw, and keeps its error when the frames cannot be built", async () => {
    const a = await connected(SAM);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await breakInboxFrame();
    const thrown = await runInDurableObject(household(), async (instance) => {
      (instance as any).route = async () => {
        throw new Error("the original");
      };
      const request = new Request(`${ORIGIN}/api/uploads`, { method: "POST", headers: { "x-budget-email": SAM } });
      return instance.fetch(request).then(() => "no error", (error: Error) => error.message);
    });
    expect(thrown).toBe("the original");
    expect((await a.next("changed")).what).toEqual(["uploads", "dashboard", "transactions"]);
  });

  it("carries on when a send to one socket fails", async () => {
    const id = await account();
    const a = await connected(SAM);
    const b = await connected(NINA);
    await b.drain();
    let tries = 0;
    await runInDurableObject(household(), (_instance, state) => {
      const broken = state.getWebSockets().find((ws) => ws.deserializeAttachment().email === SAM)!;
      broken.send = () => {
        tries++;
        throw new Error("gone");
      };
    });
    await upload(id, cafe);
    expect(ids(await b.next("inbox"))).toEqual([CAFE]);
    // Both frames were tried, and neither reached the one that failed.
    expect(tries).toBe(2);
  });
});

describe("a sign-in that runs out", () => {
  /** Connected with a token that has since expired, as far as the object knows. */
  async function lapsed(email: string) {
    const client = await open(email, {}, { exp: Math.floor(Date.now() / 1000) + 300 });
    await client.next("inbox");
    const closed = new Promise<number>((resolve) => client.ws.addEventListener("close", (event) => resolve(event.code)));
    await runInDurableObject(household(), (_instance, state) => {
      for (const ws of state.getWebSockets()) {
        const attached = ws.deserializeAttachment();
        if (attached.email === email) ws.serializeAttachment({ ...attached, exp: Math.floor(Date.now() / 1000) - 1 });
      }
    });
    return { ...client, closed };
  }

  it("is kept from the token", async () => {
    const exp = Math.floor(Date.now() / 1000) + 300;
    const client = await open(SAM, {}, { exp });
    client.send(focus(CAFE));
    await client.drain();
    await runInDurableObject(household(), (_instance, state) => {
      expect(state.getWebSockets().map((ws) => ws.deserializeAttachment())).toMatchObject([{ email: SAM, itemId: CAFE, exp }]);
    });
  });

  it("closes the socket at its next frame, which does nothing", async () => {
    await withCafe();
    const nina = await lapsed(NINA);
    nina.send(answer(1, CAFE, groceries));
    expect(await nina.closed).toBe(4401);
    expect(await call("GET", "/api/answers")).toEqual([]);
  });

  it("closes the socket at the next broadcast, which it does not get, and not the others", async () => {
    const id = await account();
    const nina = await lapsed(NINA);
    const a = await connected(SAM);
    await upload(id, cafe);
    expect(await nina.closed).toBe(4401);
    expect(ids(await a.next("inbox"))).toEqual([CAFE]);
    await expect(nina.next("changed")).rejects.toThrow("no \"changed\" frame");
  }, 10_000);
});
