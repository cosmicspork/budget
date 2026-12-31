// Uploading files and listing what was uploaded. Handlers run inside the
// Household object. Each file, and each file in a zip, is imported whole in one
// transaction or not at all. Nothing of a file is ever logged.
import { identityKeys } from "../ingest/identity";
import { ingestRows, type Ingested } from "../ingest/ingest";
import type { Definition } from "../parse/definition";
import { matchDefinitions, parseFile } from "../parse/index";
import { unzip, ZipTooLarge } from "../parse/unzip";
import type { Account, ParsedRow } from "../types";
import { refile } from "../rules/refile";
import { check, Refused, tooLarge } from "./refused";
import { accounts, definitions } from "./settings";

export type UploadResult = {
  /** For a file in a zip, "<zip>/<file>". `account:<filename>` names its account. */
  filename: string;
  imported: boolean;
  accountId?: number; accountName?: string;
  added?: number; existing?: number; from?: string; to?: string;
  pending?: number; pendingSkipped?: number; pendingBefore?: Ingested["pendingBefore"];
  reason?: string;
  needsAccount?: { id: number; name: string }[];
};

/** One file to read, or why what was sent holds none. */
type Item = { filename: string; chosen: string | null } & ({ bytes: Uint8Array } | { reason: string });

type Decision =
  | { account: Account; definition: Definition; rows: ParsedRow[] }
  | { reason: string }
  | { needsAccount: { id: number; name: string }[] };

/** The response to an uploads request, or null if the path is not this one. */
export async function handleUploads(
  storage: DurableObjectStorage, bucket: R2Bucket, email: string, request: Request,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/uploads") return null;
  try {
    if (request.method === "POST") return Response.json({ results: await upload(storage, bucket, email, request) });
    if (request.method === "GET") return Response.json(month(storage.sql, url.searchParams.get("month") ?? ""));
    return null;
  } catch (error) {
    if (error instanceof Refused) return Response.json({ reason: error.message }, { status: error.status });
    throw error;
  }
}

async function upload(
  storage: DurableObjectStorage, bucket: R2Bucket, email: string, request: Request,
): Promise<UploadResult[]> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new Refused("Send the files as a form.");
  }
  const files = form.getAll("file") as unknown as (string | File)[];
  check(files.length > 0 && files.every((file) => typeof file !== "string"), "Send at least one file.");
  const names = (files as File[]).map((file) => file.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  // Otherwise one choice of account would answer for both.
  check(twice === undefined,
    `Two files are named "${twice}". Rename one, or send them one at a time. Nothing was imported.`);
  const chosen = (filename: string) => form.get(`account:${filename}`) as string | null;

  const results: UploadResult[] = [];
  for (const file of files as File[]) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = hex(await crypto.subtle.digest("SHA-256", bytes));
    const key = `uploads/${sha256}`;
    const items = itemsIn(file.name, bytes).map((item): Item => ({ ...item, chosen: chosen(item.filename) }));
    // Kept before anything is imported, so that nothing is ever imported without its original.
    if (items.some((item) => "rows" in decide(storage.sql, item))) await bucket.put(key, bytes);
    for (const item of items) {
      // Decided again: other requests may have run while the original was being stored.
      results.push(storage.transactionSync(() => record(storage.sql, item, { email, sha256, key })));
    }
  }
  return results;
}

const hex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** The file itself, or each text file in it if it is a zip. */
function itemsIn(filename: string, bytes: Uint8Array): ({ filename: string } & ({ bytes: Uint8Array } | { reason: string }))[] {
  const refused = (reason: string) => [{ filename, reason: `${reason} Nothing was imported.` }];
  const large = tooLarge(bytes);
  if (large) return refused(large);
  if (!/\.zip$/i.test(filename)) return [{ filename, bytes }];
  let inner: ReturnType<typeof unzip>;
  try {
    inner = unzip(bytes);
  } catch (error) {
    return refused(error instanceof ZipTooLarge ? "The zip file is too large when unpacked." : "The zip file could not be opened.");
  }
  if (inner.length === 0) return refused("The zip holds no .csv or .txt file.");
  return inner.map((file) => ({ filename: `${filename}/${file.name}`, bytes: file.bytes }));
}

/** What should happen to a file. Writes nothing. */
function decide(sql: SqlStorage, item: Item): Decision {
  if ("reason" in item) return { reason: item.reason };
  const all = accounts(sql);
  const named = item.chosen === null ? undefined : all.find(({ id }) => String(id) === item.chosen);
  const recognising = matchDefinitions(definitions(sql), item.filename, item.bytes);
  const reads = (account: Account) => recognising.some(({ id }) => id === account.definitionId);
  const readers = all.filter(reads);
  const inUse = new Set(readers.map(({ definitionId }) => definitionId));
  // Formats that read one kind of file differently: only the account says which is meant.
  if (item.chosen === null && inUse.size > 1) return { needsAccount: readers.map(({ id, name }) => ({ id, name })) };
  // The named account's own format first, then one that an account uses, in case another recognises the file too.
  const definition = recognising.find(({ id }) => id === named?.definitionId)
    ?? recognising.find(({ id }) => inUse.has(id))
    ?? recognising[0];
  if (!definition) return { reason: "Format not recognised. Nothing was imported." };
  const parsed = parseFile(definition, item.bytes);
  if (!parsed.ok) return { reason: parsed.reason };
  try {
    identityKeys(parsed.rows, definition.identity);
  } catch (error) {
    return { reason: (error as Error).message };
  }

  if (item.chosen !== null) {
    if (!named) return { reason: "There is no such account." };
    if (named.definitionId === null) return { reason: "This account has no format yet. Choose one in settings." };
    if (named.definitionId !== definition.id) return { reason: "This account already uses a different format." };
    return into(named, definition, parsed.rows);
  }
  const using = all.filter((account) => account.definitionId === definition.id);
  if (using.length === 0) return { reason: `No account uses the format "${definition.name}". Choose it for an account in settings.` };
  if (using.length > 1) return { needsAccount: using.map(({ id, name }) => ({ id, name })) };
  return into(using[0]!, definition, parsed.rows);
}

/** Puts the rows in the account, unless the file says that they are of another currency. */
function into(account: Account, definition: Definition, rows: ParsedRow[]): Decision {
  const other = rows.find(({ currency }) => currency !== undefined && currency !== account.currency)?.currency;
  if (other !== undefined) {
    return { reason: `The file has amounts in ${other}, but the account "${account.name}" is in ${account.currency}. Nothing was imported.` };
  }
  return { account, definition, rows };
}

/** Import or refuse one file, and note that it was sent. Runs in a transaction. */
function record(sql: SqlStorage, item: Item, sent: { email: string; sha256: string; key: string }): UploadResult {
  const { filename } = item;
  const decision = decide(sql, item);
  // A question, not an upload: the file comes again with the answer.
  if ("needsAccount" in decision) return { filename, imported: false, needsAccount: decision.needsAccount };

  const note = (accountId: number | null, key: string | null, reason: string | null): number =>
    sql.exec<{ id: number }>(
      `INSERT INTO uploads (account_id, filename, r2_key, sha256, by_email, at, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      accountId, filename, key, sent.sha256, sent.email, new Date().toISOString(), reason,
    ).one().id;
  if ("reason" in decision) {
    note(null, null, decision.reason);
    return { filename, imported: false, reason: decision.reason };
  }

  const { account, definition, rows } = decision;
  const uploadId = note(account.id, sent.key, null);
  const counts = ingestRows(sql, account.id, uploadId, definition, account.currency, rows);
  const dates = rows.map((row) => row.date).sort();
  const [from, to] = [dates[0], dates.at(-1)];
  sql.exec(
    "UPDATE uploads SET imported = 1, new_count = ?, existing_count = ?, from_date = ?, to_date = ? WHERE id = ?",
    counts.added, counts.existing, from ?? null, to ?? null, uploadId,
  );
  // In this transaction, so a failed match leaves nothing of the file behind.
  refile(sql);
  return {
    filename, accountId: account.id, accountName: account.name, imported: true,
    ...counts, ...(from === undefined ? {} : { from, to: to! }),
  };
}

/**
 * The uploads whose rows reach into the month, and the accounts with none. A
 * file without rows, such as a refused one, counts in the month it was sent.
 */
function month(sql: SqlStorage, of: string) {
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(of), "month must be given as YYYY-MM.");
  const uploads = sql.exec<{ imported: number } & Record<string, SqlStorageValue>>(
    `SELECT u.id, u.filename, u.account_id AS accountId, a.name AS accountName, u.by_email AS byEmail, u.at,
       u.imported, u.new_count AS added, u.existing_count AS existing, u.from_date AS "from", u.to_date AS "to", u.reason
     FROM uploads u LEFT JOIN accounts a ON a.id = u.account_id
     WHERE CASE WHEN u.from_date IS NULL THEN substr(u.at, 1, 7) = ?1
       ELSE ?1 BETWEEN substr(u.from_date, 1, 7) AND substr(u.to_date, 1, 7) END
     ORDER BY u.id`, of,
  ).toArray().map((row) => ({ ...row, imported: row.imported === 1 }));
  return { uploads, missingAccounts: missingAccounts(sql, of) };
}

/** The accounts with no imported file whose rows reach into the month. */
export function missingAccounts(sql: SqlStorage, month: string): { id: number; name: string }[] {
  return sql.exec<{ id: number; name: string }>(
    `SELECT id, name FROM accounts WHERE NOT EXISTS (
       SELECT 1 FROM uploads WHERE account_id = accounts.id AND imported = 1
         AND ? BETWEEN substr(from_date, 1, 7) AND substr(to_date, 1, 7))
     ORDER BY id`, month,
  ).toArray();
}
