// Entry point for `just dev` only. It wraps the real Worker with a stand-in
// for Cloudflare Access, so the app works on localhost: the stand-in signs a
// token per request and answers the Worker's request for the
// signing keys, so the real verification code runs unchanged. wrangler.jsonc
// does not reference this file; the deployed Worker has no way around Access.
import type { Env } from "../src/env";
import worker from "../src/index";

export { Household } from "../src/index";

const DEV_TEAM = "dev.invalid";
/** A socket is closed when the sign-in it was opened with runs out. */
const SIGNED_IN_SECONDS = 24 * 60 * 60;
const DEV_EMAIL = "dev@example.test";
const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };

let keys: Promise<CryptoKeyPair> | undefined;
const keyPair = () => (keys ??= crypto.subtle.generateKey(RSA, true, ["sign", "verify"]) as Promise<CryptoKeyPair>);

const b64url = (data: string | ArrayBuffer): string => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function accessToken(env: Env): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: `https://${DEV_TEAM}`, aud: [env.ACCESS_AUD], iat: now, exp: now + SIGNED_IN_SECONDS, email: DEV_EMAIL };
  const input = `${b64url(JSON.stringify({ alg: "RS256", kid: "dev", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", (await keyPair()).privateKey, new TextEncoder().encode(input));
  return `${input}.${b64url(sig)}`;
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url === `https://${DEV_TEAM}/cdn-cgi/access/certs`) {
    const jwk = (await crypto.subtle.exportKey("jwk", (await keyPair()).publicKey)) as JsonWebKey;
    return Response.json({ keys: [{ ...jwk, kid: "dev", alg: "RS256" }] });
  }
  return realFetch(input, init);
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (env.ACCESS_TEAM_DOMAIN !== DEV_TEAM) {
      return new Response("dev entry: start it with `just dev`\n", { status: 500 });
    }
    const headers = new Headers(request.headers);
    headers.set("Cf-Access-Jwt-Assertion", await accessToken(env));
    // The browser may be on the Vite server; the Worker expects its own origin.
    if (headers.has("Origin")) headers.set("Origin", new URL(request.url).origin);
    return worker.fetch(new Request(request, { headers }), env);
  },
} satisfies ExportedHandler<Env>;
