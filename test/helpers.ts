import { env } from "cloudflare:workers";
import { vi } from "vitest";
import worker from "../src/index";

export const ORIGIN = "https://x.test";
const ISSUER = `https://${env.ACCESS_TEAM_DOMAIN}`;
const KID = "test-key";

/** Send a request straight into the Worker's fetch handler. */
export async function send(path: string, init?: RequestInit, bindings: typeof env = env): Promise<Response> {
  let request = new Request(ORIGIN + path, { redirect: "manual", ...init });
  // As a browser does with a body it has whole.
  if (request.body && !request.headers.has("Content-Length")) {
    const body = await request.arrayBuffer();
    const headers = new Headers(request.headers);
    headers.set("Content-Length", String(body.byteLength));
    request = new Request(request.url, { method: request.method, redirect: "manual", headers, body });
  }
  return worker.fetch(request, bindings);
}

// ---- a stand-in for Cloudflare Access --------------------------------------

let keys: CryptoKeyPair | undefined;
const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };

async function keyPair(): Promise<CryptoKeyPair> {
  keys ??= (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
  return keys;
}

/** Serve the test key from the team's JWKS URL. Returns the fetch spy. */
export async function installAccess() {
  const jwk = (await crypto.subtle.exportKey("jwk", (await keyPair()).publicKey)) as JsonWebKey;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${ISSUER}/cdn-cgi/access/certs`) {
      return Response.json({ keys: [{ ...jwk, kid: KID, alg: "RS256", use: "sig" }] });
    }
    throw new Error(`unexpected outbound fetch: ${url}`);
  });
}

const b64url = (data: ArrayBuffer | string): string => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export interface TokenOptions {
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
  /** Sign with this key instead of the one Access publishes. */
  key?: CryptoKey;
}

export async function accessToken(opts: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", kid: KID, typ: "JWT", ...opts.header };
  const claims = { iss: ISSUER, aud: [env.ACCESS_AUD], iat: now, nbf: now, exp: now + 300, ...opts.claims };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const key = opts.key ?? (await keyPair()).privateKey;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(sig)}`;
}

export async function otherKey(): Promise<CryptoKey> {
  return ((await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair).privateKey;
}

// ---- signed-in calls ---------------------------------------------------------

/** Requests as this person: each carries a valid Access token for the email. */
export function asMember(email: string): (path: string, init?: RequestInit) => Promise<Response> {
  return async (path, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Cf-Access-Jwt-Assertion", await accessToken({ claims: { email } }));
    return send(path, { ...init, headers });
  };
}
