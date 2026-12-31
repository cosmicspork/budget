// The inbox API: what needs sorting, answers and their undo, deleting a rule and
// correcting a transaction. Handlers run inside the Household object, and each
// write is one transaction, so of two answers to one item only the first counts.
// The WebSocket answers and undoes through the same two functions.
import { applyAnswer, correctTransaction, deleteRule, recentAnswers, undoAnswer, type Answer, type Correction } from "../rules/answer";
import { inboxItems } from "../rules/inbox";
import { check, Refused } from "./refused";

export const answerItem = (storage: DurableObjectStorage, itemId: string, answer: Answer, email: string) =>
  storage.transactionSync(() => applyAnswer(storage.sql, itemId, answer, email));

export const takeBack = (storage: DurableObjectStorage, answerId: number, email: string) =>
  storage.transactionSync(() => undoAnswer(storage.sql, answerId, email));

/** The response to one of these requests, or null if the path is not one of them. */
export async function handleInbox(storage: DurableObjectStorage, email: string, request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const { sql } = storage;
  const write = <T>(change: () => T): T => storage.transactionSync(change);
  const route = `${request.method} ${url.pathname.replace(/^(\/api\/(?:answers|rules|transactions)\/)[^/]+/, "$1:id")}`;
  const segment = url.pathname.split("/")[3] ?? "";

  try {
    switch (route) {
      case "GET /api/inbox":
        return Response.json(inboxItems(sql));
      // The item is named in the body, as its id holds a payee and addresses are logged.
      case "POST /api/inbox/answer": {
        const { itemId, answer } = Object(await body(request)) as { itemId: unknown; answer: Answer };
        check(typeof itemId === "string", "itemId must be given.");
        const result = answerItem(storage, itemId, answer, email);
        return Response.json(result, { status: result.ok ? 200 : result.reason === "already answered" ? 409 : 400 });
      }
      case "POST /api/answers/:id/undo": {
        const result = takeBack(storage, Number(segment), email);
        return Response.json(result, { status: result.ok ? 200 : 409 });
      }
      case "GET /api/answers": {
        const limit = Number(url.searchParams.get("limit") ?? 20);
        check(Number.isInteger(limit) && limit >= 1 && limit <= 100, "limit must be a whole number from 1 to 100.");
        return Response.json(recentAnswers(sql, limit));
      }
      case "DELETE /api/rules/:id":
        return Response.json(write(() => {
          check(sql.exec("SELECT 1 FROM rules WHERE id = ?", Number(segment)).toArray().length > 0, "There is no such rule.", 404);
          return deleteRule(sql, Number(segment));
        }));
      case "PATCH /api/transactions/:id": {
        const change = await body(request) as Correction;
        const id = Number(segment);
        const result = write(() => {
          check(sql.exec("SELECT 1 FROM transactions WHERE id = ?", id).toArray().length > 0, "There is no such transaction.", 404);
          return correctTransaction(sql, id, change, email);
        });
        return Response.json(result, { status: result.ok ? 200 : 400 });
      }
      default:
        return null;
    }
  } catch (error) {
    if (error instanceof Refused) return Response.json({ reason: error.message }, { status: error.status });
    throw error;
  }
}

async function body(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new Refused("The request body is not valid JSON.");
  }
}
