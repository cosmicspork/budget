// The household's database. Each entry is one version, applied once and in
// order, so add to the end and never edit an entry that has been deployed.
// Money is in the minor unit of its own currency; dates are YYYY-MM-DD.
export const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE members (
    email TEXT PRIMARY KEY,
    name TEXT NOT NULL
  )`,
  `CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE definitions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    json TEXT NOT NULL
  )`,
  `CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    owner_email TEXT NOT NULL,
    currency TEXT NOT NULL,
    kind TEXT NOT NULL,
    definition_id TEXT
  )`,
  `CREATE TABLE uploads (
    id INTEGER PRIMARY KEY,
    account_id INTEGER,
    filename TEXT NOT NULL,
    r2_key TEXT, -- null for a refused file, which is not kept
    sha256 TEXT NOT NULL,
    by_email TEXT NOT NULL,
    at TEXT NOT NULL,
    imported INTEGER NOT NULL DEFAULT 0,
    new_count INTEGER NOT NULL DEFAULT 0,
    existing_count INTEGER NOT NULL DEFAULT 0,
    from_date TEXT,
    to_date TEXT,
    reason TEXT
  )`,
  // AUTOINCREMENT here and below: an id on a screen, or in an answer, must never
  // come to mean another row, and pending rows are deleted all the time.
  `CREATE TABLE transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    amount_minor INTEGER NOT NULL,
    currency TEXT NOT NULL,
    description TEXT NOT NULL,
    pending INTEGER NOT NULL DEFAULT 0,
    payee_key TEXT NOT NULL,
    upload_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'unsorted',
    category TEXT,
    one_off INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'none',
    rule_id INTEGER,
    transfer_id INTEGER,
    reversal_of INTEGER,
    other_amount_minor INTEGER,
    other_currency TEXT,
    rate REAL,
    identity_key TEXT NOT NULL,
    occurrence INTEGER NOT NULL,
    UNIQUE (account_id, identity_key, occurrence)
  )`,
  `CREATE TABLE rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payee_key TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    category TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (payee_key, direction)
  )`,
  `CREATE TABLE transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    out_tx INTEGER NOT NULL,
    in_tx INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('linked', 'uncertain', 'rejected')),
    rate REAL,
    decided_by TEXT
  )`,
  `CREATE TABLE answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    by_email TEXT NOT NULL,
    at TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0,
    rule_id INTEGER,
    tx_ids TEXT NOT NULL
  )`,
];
