import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { accessToken, asMember, installAccess, ORIGIN, otherKey, send } from "./helpers";

const email = "a@example.test";

const withToken = (token: string, bindings = env) =>
  send("/api/me", { headers: { "Cf-Access-Jwt-Assertion": token } }, bindings);

describe("Access", () => {
  it("accepts a valid token", async () => {
    expect((await withToken(await accessToken({ claims: { email } }))).status).toBe(200);
  });

  it("rejects a request with no Access token", async () => {
    expect((await exports.default.fetch(`${ORIGIN}/api/me`)).status).toBe(403);
  });

  it("rejects when ACCESS_AUD or ACCESS_TEAM_DOMAIN is empty even with a valid token", async () => {
    const token = await accessToken({ claims: { email } });
    for (const override of [{ ACCESS_AUD: "" }, { ACCESS_TEAM_DOMAIN: "" }]) {
      expect((await withToken(token, { ...env, ...override })).status).toBe(403);
    }
  });

  it("rejects a token that is not signed by Access for this application", async () => {
    const now = Math.floor(Date.now() / 1000);
    const bad = [
      "nope",
      await accessToken({ claims: { email }, key: await otherKey() }),
      await accessToken({ claims: { email }, header: { alg: "HS256" } }),
      await accessToken({ claims: { email }, header: { kid: "unknown" } }),
      await accessToken({ claims: { email, aud: ["another-app"] } }),
      await accessToken({ claims: { email, iss: "https://other.access.example" } }),
      await accessToken({ claims: { email, exp: now - 1 } }),
      await accessToken({ claims: { email, nbf: now + 3600 } }),
    ];
    for (const token of bad) expect((await withToken(token)).status, token).toBe(403);
  });

  it("rejects a token that names no person", async () => {
    expect((await withToken(await accessToken())).status).toBe(403);
    expect((await withToken(await accessToken({ claims: { email: "" } }))).status).toBe(403);
  });

  it("fails closed when the signing keys cannot be fetched", async () => {
    const spy = await installAccess();
    spy.mockImplementation(async () => new Response("down", { status: 503 }));
    expect((await withToken(await accessToken({ claims: { email } }))).status).toBe(403);
  });

  it("ignores a caller-supplied x-budget-email header", async () => {
    const res = await asMember(email)("/api/me", { headers: { "x-budget-email": "b@example.test" } });
    expect(await res.json()).toMatchObject({ email });
  });
});

describe("cross-site requests", () => {
  const write = async (headers: Record<string, string>) =>
    (await asMember(email)("/api/nothing", { method: "POST", headers })).status;

  it("lets the app's own writes through", async () => {
    // 404: past every check, and there is no such endpoint.
    expect(await write({})).toBe(404);
    expect(await write({ Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" })).toBe(404);
  });

  it("refuses a write or a socket from another origin", async () => {
    expect(await write({ "Sec-Fetch-Site": "same-site" })).toBe(403);
    expect(await write({ Origin: "https://other.x.test" })).toBe(403);
    const socket = await asMember(email)("/ws", {
      headers: { Upgrade: "websocket", Origin: "https://other.x.test" },
    });
    expect(socket.status).toBe(403);
  });
});

describe("the headers of a response", () => {
  const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    + "connect-src 'self' wss://x.test; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
  const expectGuarded = (res: Response) => {
    expect(Object.fromEntries(res.headers)).toMatchObject({
      "content-security-policy": POLICY, "x-content-type-options": "nosniff", "x-frame-options": "DENY",
      "referrer-policy": "no-referrer", "cross-origin-opener-policy": "same-origin",
    });
  };
  const call = asMember(email);

  it("guard the page", async () => {
    const res = await call("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>");
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expectGuarded(res);
  });

  it("guard an API response and keep it out of every cache", async () => {
    for (const res of [await call("/api/me"), await call("/api/nothing"), await call("/ws")]) {
      expectGuarded(res);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
    expect((await call("/api/me")).headers.get("Content-Type")).toContain("application/json");
  });

  it("guard a refusal", async () => {
    for (const res of [await send("/"), await call("/api/nothing", { method: "POST", headers: { Origin: "https://other.x.test" } })]) {
      expect(res.status).toBe(403);
      expectGuarded(res);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
  });
});

describe("the size of a request", () => {
  const post = (length: string | null) => asMember(email)("/api/nothing", {
    method: "POST", body: "{}", headers: length === null ? {} : { "Content-Length": length },
  });

  it("is refused over 20 MiB, before anything is read", async () => {
    expect((await post(String(20 * 1024 * 1024))).status).toBe(404);
    const res = await post(String(20 * 1024 * 1024 + 1));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ reason: "That is more than 20 MB in one go. Send fewer or smaller files. Nothing was saved." });
  });

  it("has to be given with a body, and need not be without one", async () => {
    const token = await accessToken({ claims: { email } });
    const res = await worker.fetch(new Request(`${ORIGIN}/api/nothing`, {
      method: "POST", body: "{}", headers: { "Cf-Access-Jwt-Assertion": token },
    }), env);
    expect(res.status).toBe(411);
    expect(await res.json()).toEqual({ reason: "The request did not say how large it is. Nothing was saved." });
    expect((await post("many")).status).toBe(411);
    expect((await asMember(email)("/api/nothing", { method: "DELETE" })).status).toBe(404);
  });
});

describe("an error that nothing caught", () => {
  it("answers in JSON with the headers of any other response, and logs nothing of the request", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = () => { throw new Error("private detail"); };
    const bindings = {
      ...env, HOUSEHOLD: { getByName: () => ({ fetch: failing }) }, ASSETS: { fetch: async () => failing() },
    } as unknown as typeof env;
    const headers = { "Cf-Access-Jwt-Assertion": await accessToken({ claims: { email } }) };
    for (const path of ["/api/me?q=secret", "/ws", "/"]) {
      const res = await send(path, { headers }, bindings);
      expect(res.status, path).toBe(500);
      expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
      expect(res.headers.get("X-Frame-Options")).toBe("DENY");
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(await res.json()).toEqual(
        { reason: "Something went wrong. Check whether your change was saved before you try again." });
    }
    expect(log.mock.calls).toEqual(Array(3).fill(["A request failed with an error that nothing caught."]));
    log.mockRestore();
  });
});
