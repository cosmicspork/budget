import { reset } from "cloudflare:test";
import { afterEach, beforeEach, vi } from "vitest";
import { resetJwksCache } from "../src/access";
import { installAccess } from "./helpers";

// Every test starts from empty storage.
beforeEach(async () => {
  await reset();
  resetJwksCache();
  await installAccess();
});

afterEach(() => {
  vi.restoreAllMocks();
});
