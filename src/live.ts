// The live layer: the WebSocket on which each member sees the one inbox, who else
// is here and on which item, and every change. Sockets hibernate, so nothing is
// held in memory: each carries its member and focus in its attachment.
import { answerItem, takeBack } from "./api/inbox";
import { recentAnswers, type Answer } from "./rules/answer";
import { inboxItems } from "./rules/inbox";

export type Changed = "uploads" | "dashboard" | "transactions" | "settings";
/** What a write can have altered. `answered` if it was an answer, so the inbox says who gave it. */
export type Write = { what: Changed[]; inbox: boolean; answered?: boolean };
type Last = { by: string; summary: string; itemId: string };
type Member = { email: string; name: string };
/**
 * `at` orders the focus changes of one member's sockets: the highest is the
 * newest. `exp` is when the sign-in it was opened with runs out, in seconds.
 */
type Attachment = { email: string; itemId: string | null; at: number; exp: number };

/** The page takes a socket closed with this code as a call to sign in again. */
export const SIGN_IN_AGAIN = 4401;

/** Far more than any frame the page sends. */
const MAX_FRAME = 64 * 1024;
/** Keeps an attachment well inside the platform's limit for one. */
const MAX_ITEM_ID = 1000;

const ALL: Write = { what: ["uploads", "dashboard", "transactions", "settings"], inbox: true };
/** An answer makes or removes a rule, which the settings screen lists. */
const SORTED: Write = { what: ["dashboard", "transactions", "settings"], inbox: true };
const SETTINGS_ONLY: Write = { what: ["settings"], inbox: false };

/** By the part of the path after /api/. */
const WRITES: Record<string, Write> = {
  uploads: { what: ["uploads", "dashboard", "transactions"], inbox: true },
  inbox: SORTED,
  answers: SORTED,
  rules: SORTED,
  transactions: { what: ["dashboard", "transactions"], inbox: true },
  accounts: ALL,
  import: ALL,
  restore: ALL,
  members: SETTINGS_ONLY,
  definitions: SETTINGS_ONLY,
  settings: { what: ["settings", "dashboard"], inbox: false },
};

/** Asked with a body, though they write nothing. */
const READS = new Set(["/api/definitions/test", "/api/transactions/search"]);

/** What a request that writes can alter, or null if it writes nothing. */
export function writeOf(method: string, pathname: string): Write | null {
  if (method === "GET" || method === "HEAD" || READS.has(pathname)) return null;
  const [, , resource = "", segment] = pathname.split("/");
  // Matching guesses by these two, so they re-file rows. Several settings together may include them.
  if (resource === "settings" && (segment === undefined || segment === "currencies" || segment === "fallbackRate")) {
    return { what: ["settings", "dashboard", "transactions"], inbox: true };
  }
  // A changed payee pattern names stored rows afresh.
  if (resource === "definitions" && method === "PUT") return SORTED;
  return WRITES[resource] ?? null;
}

/** A socket that fails is its own loss: the write and the other sockets go on. */
function send(ws: WebSocket, frame: string): void {
  try {
    ws.send(frame);
  } catch {
    // It is closing or gone. Its close removes it.
  }
}

const attachment = (ws: WebSocket): Attachment => ws.deserializeAttachment() as Attachment;

/** Closes a socket whose sign-in has run out, and says whether it had. */
function lapsed(ws: WebSocket): boolean {
  if (attachment(ws).exp > Date.now() / 1000) return false;
  try {
    ws.close(SIGN_IN_AGAIN, "Sign in again");
  } catch {
    // Already closing.
  }
  return true;
}

export class Live {
  constructor(private readonly ctx: DurableObjectState) {}

  /** Opens a socket for a member the Worker has verified. */
  connect(request: Request, member: Member, exp: number): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket\n", { status: 426 });
    }
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ email: member.email, itemId: null, at: 0, exp } satisfies Attachment);
    send(server, JSON.stringify({ t: "hello", you: member }));
    this.sendPresence(server);
    send(server, this.inboxFrame());
    this.tellOthers(member.email);
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * A frame from a client. An answer or undo that has a number but cannot be
   * acted on is told why; anything else that is not a known shape is ignored.
   */
  message(ws: WebSocket, data: string | ArrayBuffer): void {
    if (lapsed(ws)) return;
    if (typeof data !== "string" || data.length > MAX_FRAME) return;
    let frame: Record<string, unknown>;
    try {
      frame = Object(JSON.parse(data)) as Record<string, unknown>;
    } catch {
      return;
    }
    const { t, n, itemId, answer, answerId } = frame;
    const { email, exp } = attachment(ws);
    const isItemId = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_ITEM_ID;

    if (t === "focus" && (itemId === null || isItemId(itemId))) {
      const at = 1 + Math.max(0, ...this.open().map((other) => attachment(other).at));
      ws.serializeAttachment({ email, itemId, at, exp } satisfies Attachment);
      this.tellOthers(email);
    } else if ((t === "answer" || t === "undo") && Number.isFinite(n)) {
      const reply = (result: object) => send(ws, JSON.stringify({ t: "result", n, result }));
      const refuse = (reason: string) => reply({ ok: false, reason });
      if (t === "answer") {
        if (!isItemId(itemId)) return refuse("That is not an item that can be answered.");
        if (typeof answer !== "object" || answer === null) return refuse("Send an answer.");
        const result = answerItem(this.ctx.storage, itemId, answer as Answer, email);
        reply(result);
        if (result.ok) this.changed({ ...SORTED, answered: true });
      } else {
        if (!Number.isSafeInteger(answerId)) return refuse("There is no such answer.");
        const result = takeBack(this.ctx.storage, answerId as number, email);
        reply(result);
        if (result.ok) this.changed(SORTED);
      }
    }
  }

  /** A socket has closed or failed. */
  leave(ws: WebSocket): void {
    // Answers the close. The documentation says the runtime does at this
    // compatibility date, but in the tests the client hears nothing without this.
    try {
      ws.close(1000);
    } catch {
      // Already closed.
    }
    this.tellOthers(attachment(ws).email, ws);
  }

  /**
   * Tells everyone connected what a write altered. Call it once, after the write
   * has committed. It does not throw: the write stands whatever happens here.
   */
  changed({ what, inbox, answered }: Write): void {
    const sockets = this.open();
    if (sockets.length === 0) return;
    const frames = [JSON.stringify({ t: "changed", what })];
    try {
      if (inbox) frames.push(this.inboxFrame(answered ? this.lastAnswer() : undefined));
    } catch {
      // Nothing of the error is logged, as it could hold what is in a file.
      console.error("Could not build the inbox to send after a write.");
    }
    for (const ws of sockets) for (const frame of frames) send(ws, frame);
  }

  /** The newest answer, for saying who gave it. */
  private lastAnswer(): Last | undefined {
    const [entry] = recentAnswers(this.ctx.storage.sql, 1);
    return entry && { by: entry.by, summary: entry.summary, itemId: entry.itemId };
  }

  private inboxFrame(last?: Last): string {
    return JSON.stringify({ t: "inbox", items: inboxItems(this.ctx.storage.sql), last });
  }

  /** The sockets that can be sent to, closing any whose sign-in has run out. One that is leaving may still be listed. */
  private open(leaving?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws !== leaving && ws.readyState === WebSocket.OPEN && !lapsed(ws));
  }

  /** New presence for everyone but the member whose sockets changed: their own list is the same. */
  private tellOthers(email: string, leaving?: WebSocket): void {
    for (const ws of this.open(leaving)) {
      if (attachment(ws).email !== email) this.sendPresence(ws, leaving);
    }
  }

  /** The other members who are connected, each once, on the item they opened last. */
  private sendPresence(to: WebSocket, leaving?: WebSocket): void {
    const me = attachment(to).email;
    const others = this.open(leaving).map(attachment).filter(({ email }) => email !== me)
      // Oldest focus first, so that the newest one that names an item is kept.
      .sort((a, b) => a.at - b.at);
    const focused = new Map<string, string | null>();
    for (const { email, itemId } of others) focused.set(email, itemId ?? focused.get(email) ?? null);
    const names = new Map(this.ctx.storage.sql.exec<Member>("SELECT email, name FROM members").toArray()
      .map(({ email, name }) => [email, name]));
    const people = [...focused].map(([email, itemId]) => ({ email, name: names.get(email) ?? email, itemId }))
      .sort((a, b) => a.email.localeCompare(b.email));
    send(to, JSON.stringify({ t: "presence", people }));
  }
}
