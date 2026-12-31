import { evictAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { SCHEMA_STATEMENTS } from "../src/schema";
import wranglerConfig from "../wrangler.jsonc?raw";
import { asMember, send } from "./helpers";

describe("household", () => {
  it("creates a member on first sight with a default name", async () => {
    expect(await (await asMember("sam@example.test")("/api/me")).json())
      .toEqual({ email: "sam@example.test", name: "sam" });
  });

  it("keeps a member's name, and applies the schema only once", async () => {
    const sam = asMember("sam@example.test");
    // Read the body: eviction waits for a request that is still open.
    await (await sam("/api/me")).json();
    const household = env.HOUSEHOLD.getByName("household");
    await runInDurableObject(household, (_instance, state) => {
      state.storage.sql.exec("UPDATE members SET name = 'Sam'");
    });
    await evictAllDurableObjects();

    expect(await (await sam("/api/me")).json()).toMatchObject({ name: "Sam" });
    await runInDurableObject(env.HOUSEHOLD.getByName("household"), (_instance, state) => {
      const version = state.storage.sql.exec("SELECT value FROM meta WHERE key = 'schema'").one();
      expect(version.value).toBe(SCHEMA_STATEMENTS.length);
    });
  });

  it("serves the app shell to a signed-in member and 403 to anyone else", async () => {
    const res = await asMember("sam@example.test")("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<div id="app">');
    expect((await send("/")).status).toBe(403);
    expect((await send("/index.html")).status).toBe(403);
  });
});

// Without this the platform serves the page's files itself, ahead of the Worker
// and so without the Access check. Tests call the Worker directly and would not notice.
it("keeps the Worker in front of every asset", () => {
  const config = JSON.parse(wranglerConfig.replace(/^\s*\/\/.*$/gm, ""));
  expect(config.assets.run_worker_first).toBe(true);
});
