// Reading one setting. On its own so that modules below the API can use it.

/** What is set under this key, or null. */
export function setting<T>(sql: SqlStorage, key: string): T | null {
  const row = sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = ?", key).toArray()[0];
  return row ? JSON.parse(row.value) as T : null;
}
