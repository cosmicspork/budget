// Listing the backups and restoring one. Handlers run inside the Household
// object. What a backup holds is never sent back.
import { listBackups, restore } from "../backup";
import { Refused } from "./refused";

/** The response to one of these requests, or null if the path is not one of them. */
export async function handleBackups(storage: DurableObjectStorage, bucket: R2Bucket, request: Request): Promise<Response | null> {
  const route = `${request.method} ${new URL(request.url).pathname}`;
  if (route === "GET /api/backups") return Response.json({ backups: await listBackups(bucket) });
  if (route !== "POST /api/restore") return null;
  try {
    const sent: unknown = await request.json().catch(() => {
      throw new Refused("The request body is not valid JSON.");
    });
    await restore(storage, bucket, (sent as { key?: unknown } | null)?.key);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof Refused) return Response.json({ reason: error.message }, { status: error.status });
    throw error;
  }
}
