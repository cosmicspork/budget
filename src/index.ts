import { verifyAccess } from "./access";
import { runBackup } from "./backup";
import type { Env } from "./env";

export { Household } from "./household";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response;
    try {
      response = await respond(request, env);
    } catch {
      // Nothing of the error or the request, which may name a payee or a person.
      console.error("A request failed with an error that nothing caught.");
      response = Response.json(
        { reason: "Something went wrong. Check whether your change was saved before you try again." }, { status: 500 });
    }
    return guarded(response, new URL(request.url));
  },

  /** The daily cron. A failed backup throws, so the run shows as failed. */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    await runBackup(env, new Date(controller.scheduledTime).toISOString().slice(0, 10));
  },
} satisfies ExportedHandler<Env>;

async function respond(request: Request, env: Env): Promise<Response> {
  const identity = await verifyAccess(request, env);
  if (!identity) return new Response("Forbidden\n", { status: 403 });

  const url = new URL(request.url);
  if (isCrossSiteWrite(request, url)) return new Response("Forbidden\n", { status: 403 });

  if (!url.pathname.startsWith("/api/") && url.pathname !== "/ws") return env.ASSETS.fetch(request);
  const refused = tooLarge(request);
  if (refused) return refused;
  const headers = new Headers(request.headers);
  // Replaces anything the caller sent under these names.
  headers.set("x-budget-email", identity.email);
  headers.set("x-budget-expires", String(identity.exp));
  return env.HOUSEHOLD.getByName("household").fetch(new Request(request, { headers }));
}

/**
 * The response with the headers that keep the page to its own code and other
 * sites from framing it. A socket is returned as it is: a copy would lose it.
 */
function guarded(response: Response, url: URL): Response {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
    // Not every browser counts wss: as part of 'self'.
    `connect-src 'self' wss://${url.host}`,
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; "));
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  if (url.pathname.startsWith("/api/") || url.pathname === "/ws" || response.status === 403 || response.status === 500) {
    headers.set("Cache-Control", "no-store");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** The most one request may hold. The object that reads it has 128 MB for everything. */
const MAX_REQUEST = 20 * 1024 * 1024;

/** The refusal of a body that is too large or does not say how large it is, or null. */
function tooLarge(request: Request): Response | null {
  if (request.method === "GET" || request.method === "HEAD") return null;
  const length = request.headers.get("Content-Length");
  if (length === null ? request.body === null : /^\d+$/.test(length) && Number(length) <= MAX_REQUEST) return null;
  return length !== null && /^\d+$/.test(length)
    ? Response.json({ reason: "That is more than 20 MB in one go. Send fewer or smaller files. Nothing was saved." }, { status: 413 })
    : Response.json({ reason: "The request did not say how large it is. Nothing was saved." }, { status: 411 });
}

/**
 * Access proves who is signed in, not who wrote the request: a page on a
 * sibling domain is same-site and its requests carry the Access cookie. So a
 * write, or a WebSocket, has to come from this app's own origin.
 */
function isCrossSiteWrite(request: Request, url: URL): boolean {
  const reads = request.method === "GET" || request.method === "HEAD";
  if (reads && !request.headers.has("Upgrade")) return false;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "same-origin" && site !== "none") return true;
  const origin = request.headers.get("Origin");
  return origin !== null && origin !== url.origin;
}
