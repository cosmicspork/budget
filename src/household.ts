// The household's one Durable Object. It owns all the data, and every write
// happens in here. It trusts x-budget-email and x-budget-expires: only the Worker
// can reach it, and the Worker sets those headers from the verified Access token.
import { DurableObject } from "cloudflare:workers";
import { handleBackups } from "./api/backups";
import { handleInbox } from "./api/inbox";
import { handleReports } from "./api/reports";
import { handleSettings } from "./api/settings";
import { handleTransfers } from "./api/transfers";
import { handleUploads } from "./api/uploads";
import { dump, type Dump } from "./backup";
import type { Env } from "./env";
import { Live, writeOf } from "./live";
import { SCHEMA_STATEMENTS } from "./schema";

export class Household extends DurableObject<Env> {
  private readonly live: Live;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.live = new Live(ctx);
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  private migrate(): void {
    const { sql } = this.ctx.storage;
    sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)");
    const row = sql.exec<{ value: number }>("SELECT value FROM meta WHERE key = 'schema'").toArray()[0];
    this.ctx.storage.transactionSync(() => {
      for (let version = row?.value ?? 0; version < SCHEMA_STATEMENTS.length; version++) {
        sql.exec(SCHEMA_STATEMENTS[version]!);
        sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)", version + 1);
      }
    });
  }

  /** Every table, all rows, for the daily backup. Only the Worker can call this: no HTTP route reaches it. */
  async exportAll(): Promise<Dump> {
    return dump(this.ctx.storage.sql);
  }

  override async fetch(request: Request): Promise<Response> {
    // Lower case, as the settings API stores addresses, so no one is a member twice.
    const email = request.headers.get("x-budget-email")?.trim().toLowerCase();
    if (!email) return new Response("Forbidden\n", { status: 403 });

    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/ws") {
      return this.live.connect(request, this.member(email), Number(request.headers.get("x-budget-expires")));
    }

    const write = writeOf(request.method, pathname);
    if (!write) return this.route(email, request);
    // Every write over HTTP is announced here, once it has committed.
    let response: Response | undefined;
    try {
      return response = await this.route(email, request);
    } finally {
      // One that threw may still have stored something, such as the first files of an upload.
      if (!response || response.ok) {
        const answered = response !== undefined && pathname === "/api/inbox/answer";
        this.live.changed(answered ? { ...write, answered } : write);
      }
    }
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    this.live.message(ws, message);
  }

  override webSocketClose(ws: WebSocket): void {
    this.live.leave(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.live.leave(ws);
  }

  private async route(email: string, request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/api/me") return Response.json(this.member(email));
    // The settings screen lists the members, so whoever opens it has to be one.
    if (request.method === "GET" && pathname === "/api/settings") this.member(email);
    // Whoever uploads or sorts is recorded by email, so has to be a member too.
    if (writeOf(request.method, pathname) && /^\/api\/(uploads|inbox|answers|rules|transactions)\b/.test(pathname)) this.member(email);
    return (await handleSettings(this.ctx.storage, email, request))
      ?? (await handleUploads(this.ctx.storage, this.env.BUCKET, email, request))
      ?? (await handleInbox(this.ctx.storage, email, request))
      ?? (await handleBackups(this.ctx.storage, this.env.BUCKET, request))
      ?? handleTransfers(this.ctx.storage, request)
      ?? (await handleReports(this.ctx.storage, request))
      ?? new Response("Not found\n", { status: 404 });
  }

  /** The member with this email, added under a default name on first sight and announced. */
  private member(email: string): { email: string; name: string } {
    const { sql } = this.ctx.storage;
    const added = sql.exec(
      "INSERT OR IGNORE INTO members (email, name) VALUES (?, ?) RETURNING email", email, email.split("@")[0]!,
    ).toArray().length > 0;
    // Someone connecting has no socket yet, so only the others hear of it.
    if (added) this.live.changed({ what: ["settings"], inbox: false });
    return sql.exec<{ email: string; name: string }>("SELECT email, name FROM members WHERE email = ?", email).one();
  }
}
