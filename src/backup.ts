// The daily backup to R2, and restoring from one. A backup is one JSON document
// holding every table. It never leaves the app's own bucket: nothing serves its
// contents, and nothing of a row is ever logged.
import { check, Refused } from "./api/refused";
import type { Env } from "./env";
import { SCHEMA_STATEMENTS } from "./schema";

type Value = string | number | null;
export type Tables = Record<string, Record<string, Value>[]>;
/** `schemaVersion` is that of the database the rows are from, which newer or older code may not share. */
export type Dump = { schemaVersion: number; tables: Tables };
/** `takenAt` is when the object was stored, so that listing need not read every document. */
export type Backup = { key: string; date: string; size: number; takenAt: string };

const PREFIX = "backups/";
const DAILY = /^backups\/(\d{4}-\d{2}-\d{2})\.json$/;
/** The state saved before a restore, with a random suffix in all but the oldest. Retention never deletes these. */
const BEFORE_RESTORE = /^backups\/before-restore-(\d{4})(\d{2})(\d{2})T\d{9}Z(?:-[0-9a-f]{8})?\.json$/;
const KEEP_DAYS = 30;
/** Where SQLite keeps the highest id each AUTOINCREMENT table has given out. */
const COUNTERS = "sqlite_sequence";

const realDate = (date: string): string | null => {
  const time = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date) ? date : null;
};

const dailyDate = (key: string): string | null => {
  const match = DAILY.exec(key);
  return match && realDate(match[1]!);
};

/** The date of a backup of either kind, or null if the key is not one. */
function backupDate(key: string): string | null {
  const match = BEFORE_RESTORE.exec(key);
  return match ? realDate(`${match[1]}-${match[2]}-${match[3]}`) : dailyDate(key);
}

// ---- the database ------------------------------------------------------------

/** Every table there is, so that one added later is not left out. `meta` is the schema's version. */
function tableNames(sql: SqlStorage): string[] {
  return sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .toArray().map(({ name }) => name)
    // A leading underscore marks what a runtime keeps for itself, such as _cf_KV. None of the app's tables has one.
    .filter((name) => name === COUNTERS || (name !== "meta" && !/^(sqlite_|_)/.test(name)));
}

/** Whether this names a table of the app's, which may have a counter. */
const isCounted = (sql: SqlStorage, name: unknown): boolean =>
  typeof name === "string" && name !== COUNTERS && tableNames(sql).includes(name);

/** All rows of all tables, as JSON can hold them without loss. */
export function dumpTables(sql: SqlStorage): Tables {
  return Object.fromEntries(tableNames(sql).map((table) => {
    const rows = sql.exec(`SELECT * FROM "${table}" ORDER BY rowid`).toArray();
    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        // A blob would be written as {}: better no backup than one that looks complete.
        if (value instanceof ArrayBuffer || (typeof value === "number" && !Number.isFinite(value))) {
          throw new Error(`Column ${column} of table ${table} holds a value that cannot be backed up.`);
        }
      }
    }
    // Only the app's own counters, so that a platform's cannot make a backup that restore refuses.
    const kept = table === COUNTERS ? rows.filter(({ name }) => isCounted(sql, name)) : rows;
    return [table, kept as Record<string, Value>[]];
  }));
}

export const dump = (sql: SqlStorage): Dump => ({
  schemaVersion: sql.exec<{ value: number }>("SELECT value FROM meta WHERE key = 'schema'").one().value,
  tables: dumpTables(sql),
});

const documentOf = ({ schemaVersion, tables }: Dump, at: Date): string =>
  JSON.stringify({ schemaVersion, takenAt: at.toISOString(), tables });

// ---- backing up and listing --------------------------------------------------

async function objects(bucket: R2Bucket): Promise<R2Object[]> {
  const found: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: PREFIX, cursor });
    found.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return found;
}

/**
 * Writes the backup for `today` and then deletes the daily ones more than thirty
 * days older. A failure throws, so the cron run shows as failed, and the single
 * put means there is never a partial object.
 */
export async function runBackup(env: Env, today: string): Promise<{ key: string; deleted: string[] }> {
  const dumped: Dump = await env.HOUSEHOLD.getByName("household").exportAll();
  const key = `${PREFIX}${today}.json`;
  await env.BUCKET.put(key, documentOf(dumped, new Date()));

  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  const deleted = (await objects(env.BUCKET)).map((object) => object.key).filter((key) => {
    const date = dailyDate(key);
    return date !== null && date < cutoff;
  });
  // R2 takes at most 1000 keys at a time.
  for (let i = 0; i < deleted.length; i += 1000) await env.BUCKET.delete(deleted.slice(i, i + 1000));

  const counts = Object.entries(dumped.tables).map(([table, rows]) => `${table} ${rows.length}`).join(", ");
  console.log(`Wrote ${key} (${counts}); deleted ${deleted.length} old.`);
  return { key, deleted };
}

/** The backups that can be restored, newest first. */
export async function listBackups(bucket: R2Bucket): Promise<Backup[]> {
  return (await objects(bucket))
    .flatMap(({ key, size, uploaded }) => {
      const date = backupDate(key);
      return date === null ? [] : [{ key, date, size, takenAt: uploaded.toISOString() }];
    })
    // Of two on one date, the one stored later is the newer.
    .sort((a, b) => b.date.localeCompare(a.date) || b.takenAt.localeCompare(a.takenAt));
}

// ---- restoring ---------------------------------------------------------------

const UNREADABLE = "This backup cannot be read, so nothing was changed.";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The tables in a backup, if it is one of exactly this schema. */
function readDocument(text: string, sql: SqlStorage): Tables {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Without the parser's message, which quotes the file.
    throw new Refused(UNREADABLE);
  }
  check(isObject(value) && typeof value.schemaVersion === "number" && typeof value.takenAt === "string"
    && isObject(value.tables), UNREADABLE);
  check(value.schemaVersion === SCHEMA_STATEMENTS.length,
    "This backup was made by a different version of the app, so it cannot be restored. Nothing was changed.");

  const { tables } = value;
  const present = tableNames(sql);
  for (const table of Object.keys(tables)) {
    check(present.includes(table), `This backup has a table that the app does not have, "${table}". Nothing was changed.`);
  }
  for (const table of present) {
    const rows = tables[table];
    check(Array.isArray(rows), UNREADABLE);
    const columns = sql.exec(`SELECT * FROM "${table}" LIMIT 0`).columnNames;
    for (const row of rows) {
      check(isObject(row), UNREADABLE);
      for (const column of Object.keys(row)) {
        check(columns.includes(column),
          `This backup has a column that the app does not have, "${column}" in "${table}". Nothing was changed.`);
      }
      check(columns.every((column) => Object.hasOwn(row, column)
        && (row[column] === null || ["string", "number"].includes(typeof row[column]))), UNREADABLE);
    }
  }
  // A null or lesser count would let an id be given out again.
  for (const { name, seq } of (tables as Tables)[COUNTERS] ?? []) {
    check(isCounted(sql, name) && Number.isSafeInteger(seq) && (seq as number) >= 0, UNREADABLE);
  }
  return tables as Tables;
}

/** Every table's rows become the backup's. Runs in a transaction. */
function replaceAll(sql: SqlStorage, tables: Tables): void {
  // Emptying and filling one table at a time, in name order, relies on the schema
  // having no foreign keys or triggers. A migration that adds either must revisit this.
  for (const table of tableNames(sql)) {
    if (table === COUNTERS) continue;
    sql.exec(`DELETE FROM "${table}"`);
    for (const row of tables[table]!) {
      const columns = Object.keys(row);
      sql.exec(
        `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")})
         VALUES (${columns.map(() => "?").join(", ")})`,
        ...Object.values(row),
      );
    }
  }
  // A counter only goes up: an id given out before must never come to mean something else.
  for (const { name, seq } of tables[COUNTERS] ?? []) {
    sql.exec(`UPDATE ${COUNTERS} SET seq = MAX(seq, ?) WHERE name = ?`, seq!, name!);
    sql.exec(
      `INSERT INTO ${COUNTERS} (name, seq) SELECT ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM ${COUNTERS} WHERE name = ?1)`,
      name!, seq!,
    );
  }
}

/**
 * Replaces the whole database with a backup, having first saved what is there.
 * Runs inside the Household object. Uploaded files are not touched.
 */
export async function restore(storage: DurableObjectStorage, bucket: R2Bucket, key: unknown): Promise<void> {
  // Checked first, so that this can never be pointed at anything else in the bucket.
  check(typeof key === "string" && backupDate(key) !== null, "That is not a backup.");
  const object = await bucket.get(key);
  check(object, "There is no such backup.", 404);
  const text = await object.text();
  const tables = readDocument(text, storage.sql);

  const now = new Date();
  const current = dump(storage.sql);
  // The suffix keeps two restores apart, so that one that fails deletes only its own.
  const suffix = crypto.randomUUID().slice(0, 8);
  const snapshot = `${PREFIX}before-restore-${now.toISOString().replace(/[-:.]/g, "")}-${suffix}.json`;
  try {
    await bucket.put(snapshot, documentOf(current, now));
  } catch {
    throw new Refused("What is here now could not be saved first, so nothing was restored.", 502);
  }

  try {
    storage.transactionSync(() => {
      // Other requests run while R2 is waited for, and what they wrote would be in neither place.
      check(JSON.stringify(dump(storage.sql)) === JSON.stringify(current),
        "Something was changed while the restore was being prepared, so nothing was restored. Try again.", 409);
      replaceAll(storage.sql, tables);
    });
  } catch (error) {
    // Nothing was replaced, so the snapshot is of no use. Failing to remove it must not hide why.
    await bucket.delete(snapshot).catch(() => {});
    if (error instanceof Refused) throw error;
    // The database's message is left out, as it may not be logged or shown safely.
    console.error(`Restoring ${key} failed in the database. Nothing was changed.`);
    throw new Refused("The rows in this backup do not fit the database, so nothing was changed.");
  }
}
