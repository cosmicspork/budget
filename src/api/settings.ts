// The settings API: people, settings, accounts, bank format definitions, rules,
// and their export and import. Handlers run inside the Household object. A write
// that is refused throws from inside its transaction, so nothing of it is kept.
import { validateDefinition, type Definition } from "../parse/definition";
import { currencyDecimals, matchDefinition, parseFile } from "../parse/index";
import { unzip } from "../parse/unzip";
import { normaliseKey } from "../rules/payee";
import { filedByRule, unfile } from "../rules/answer";
import { refile } from "../rules/refile";
import { rekey } from "../rules/rekey";
import { setting } from "../setting";
import { check, Refused, tooLarge } from "./refused";
import { ACCOUNT_KINDS, CATEGORIES, RULE_KINDS, type Account, type ParseResult, type Rule } from "../types";

/** The response to a settings request, or null if the path is not one of these. */
export async function handleSettings(storage: DurableObjectStorage, email: string, request: Request): Promise<Response | null> {
  const route = /^\/api\/(settings|members|accounts|definitions|export|import)(?:\/([^/]+))?$/
    .exec(new URL(request.url).pathname);
  if (!route) return null;
  const [, resource, segment] = route;
  const action = `${request.method} ${resource}${segment === undefined ? "" : "/:id"}`;
  const { sql } = storage;
  const write = <T>(change: () => T): T => storage.transactionSync(change);

  try {
    const id = segment === undefined ? "" : decode(segment);
    if (action === "POST definitions/:id" && id === "test") return await testDefinition(request);

    switch (action) {
      case "GET settings":
        return Response.json({ members: members(sql), ...everything(sql), accounts: listedAccounts(sql) });
      case "GET export":
        return Response.json({ version: EXPORT_VERSION, ...everything(sql) });
      // Several together, and so all or none. `ratePair` is the pair that a rate
      // sent without one was meant for.
      case "PUT settings": {
        const { ratePair, ...values } = record(await body(request), "The settings");
        const entries = Object.entries(values);
        check(entries.length > 0, "Send at least one setting.");
        write(() => {
          if (ratePair !== undefined) checkRatePair(sql, ratePair);
          saveSettings(sql, entries);
          if ("currencies" in values || "fallbackRate" in values) refile(sql);
        });
        return Response.json({ ok: true });
      }
      case "PUT settings/:id": {
        const value = await body(request);
        write(() => {
          saveSettings(sql, [[id, value]]);
          // Guesses by rate rest on these two.
          if (id === "currencies" || id === "fallbackRate") refile(sql);
        });
        return Response.json(value);
      }
      // The address of a person is in the body, as those of requests are logged.
      case "PUT members": {
        const sent = record(await body(request), "The member");
        const name = text(sent.name, "name").trim();
        const member = emailAddress(sent.email, "The member");
        sql.exec("INSERT INTO members (email, name) VALUES (?, ?) ON CONFLICT (email) DO UPDATE SET name = excluded.name", member, name);
        return Response.json({ email: member, name });
      }
      case "POST accounts": {
        const fields = accountFields(await body(request));
        const account = write(() => {
          const made = insertAccount(sql, fields);
          checkAccounts(sql);
          return made;
        });
        return Response.json(account, { status: 201 });
      }
      case "PUT accounts/:id": {
        const account = { id: Number(id), ...accountFields(await body(request)) };
        write(() => {
          requireAccount(sql, account.id);
          saveAccount(sql, account);
          checkAccounts(sql);
        });
        return Response.json(account);
      }
      case "DELETE accounts/:id":
        write(() => deleteAccount(sql, Number(id)));
        return Response.json({ ok: true });
      case "POST definitions": {
        const definition = definitionFrom(await body(request));
        write(() => {
          check(!hasDefinition(sql, definition.id), `There is already a format with the id "${definition.id}".`, 409);
          saveDefinition(sql, definition);
          checkAccounts(sql);
        });
        return Response.json(definition, { status: 201 });
      }
      case "PUT definitions/:id": {
        const definition = definitionFrom(await body(request));
        check(definition.id === id, "The id of a format cannot be changed.");
        write(() => {
          check(hasDefinition(sql, id), "There is no such format.", 404);
          saveDefinition(sql, definition);
          checkAccounts(sql);
          refile(sql);
        });
        return Response.json(definition);
      }
      case "DELETE definitions/:id":
        write(() => deleteDefinition(sql, id));
        return Response.json({ ok: true });
      case "POST import": {
        const file = await body(request);
        write(() => {
          importAll(sql, email, file);
          refile(sql);
        });
        return Response.json({ ok: true });
      }
      default:
        return null;
    }
  } catch (error) {
    if (error instanceof Refused) return Response.json({ reason: error.message }, { status: error.status });
    throw error;
  }
}

// ---- reading what was sent ---------------------------------------------------

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new Refused("The address is not valid.");
  }
}

async function body(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new Refused("The request body is not valid JSON.");
  }
}

function record(value: unknown, what: string): Record<string, unknown> {
  check(typeof value === "object" && value !== null && !Array.isArray(value), `${what} must be an object.`);
  return value as Record<string, unknown>;
}

function list(value: unknown, what: string): unknown[] {
  if (value === undefined) return [];
  check(Array.isArray(value), `${what} must be a list.`);
  return value;
}

function text(value: unknown, what: string): string {
  check(typeof value === "string" && value.trim() !== "", `${what} must be filled in.`);
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  check(allowed.includes(value as T), `${what} must be one of: ${allowed.join(", ")}.`);
  return value as T;
}

function currencyCode(value: unknown, what: string): string {
  check(typeof value === "string" && /^[A-Z]{3}$/.test(value), `${what} must be a three-letter currency code in capitals.`);
  return value;
}

/** Lower case and trimmed, so that one person is never stored as two. */
function emailAddress(value: unknown, what: string): string {
  const email = text(value, what).trim().toLowerCase();
  check(email.includes("@"), `${what} must be an email address.`);
  return email;
}

// ---- settings and members ----------------------------------------------------

function money(value: unknown): void {
  const { amountMinor, currency } = record(value, "The amount");
  check(Number.isSafeInteger(amountMinor) && (amountMinor as number) >= 0, "amountMinor must be a whole number, zero or more.");
  currencyCode(currency, "currency");
}

/** Each setting there is, with what it may hold. */
const SETTINGS: Record<string, (value: unknown) => void> = {
  budget: money,
  oneOffAllowance: money,
  currencies: (value) => {
    const { primary, secondary } = record(value, "currencies");
    check(currencyCode(primary, "primary") !== currencyCode(secondary, "secondary"), "The two currencies must differ.");
  },
  // Secondary units per one primary.
  fallbackRate: (value) => {
    check(value === null || (typeof value === "number" && Number.isFinite(value) && value > 0),
      "fallbackRate must be a number above zero, or null.");
  },
};

function checkSettingKey(key: string): void {
  check(Object.hasOwn(SETTINGS, key), `There is no setting called "${key}".`);
}

function saveSetting(sql: SqlStorage, key: string, value: unknown): void {
  checkSettingKey(key);
  SETTINGS[key]!(value);
  sql.exec("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", key, JSON.stringify(value));
}

/**
 * Saves what one request holds. The fallback rate is secondary units per primary,
 * so it is cleared when either currency changes, unless the request has a new one.
 */
function saveSettings(sql: SqlStorage, entries: [string, unknown][]): void {
  type Two = { primary: string; secondary: string };
  const before = setting<Two>(sql, "currencies");
  for (const [key, value] of entries) saveSetting(sql, key, value);
  const after = setting<Two>(sql, "currencies");
  const changed = before !== null && (before.primary !== after!.primary || before.secondary !== after!.secondary);
  if (changed && !entries.some(([key]) => key === "fallbackRate")) saveSetting(sql, "fallbackRate", null);
}

/** A rate typed for one pair must not become another's, changed by someone else since. */
function checkRatePair(sql: SqlStorage, sent: unknown): void {
  const { primary, secondary } = record(sent, "ratePair");
  const now = setting<{ primary: string; secondary: string }>(sql, "currencies");
  check(now !== null && now.primary === primary && now.secondary === secondary,
    `${now ? `The currencies are now ${now.primary} and ${now.secondary}` : "No currencies are set"}, so this rate was not saved. `
    + "Load the latest, then make your change again.", 409);
}

/** All four settings, with null for one that has not been set. */
function allSettings(sql: SqlStorage): Record<string, unknown> {
  const stored = new Map(sql.exec<{ key: string; value: string }>("SELECT key, value FROM settings").toArray()
    .map((row) => [row.key, JSON.parse(row.value) as unknown]));
  return Object.fromEntries(Object.keys(SETTINGS).map((key) => [key, stored.get(key) ?? null]));
}

function members(sql: SqlStorage): { email: string; name: string }[] {
  return sql.exec<{ email: string; name: string }>("SELECT email, name FROM members ORDER BY email").toArray();
}

// ---- accounts ----------------------------------------------------------------

export function accounts(sql: SqlStorage): Account[] {
  return sql.exec<Account>(
    `SELECT id, name, owner_email AS ownerEmail, currency, kind, definition_id AS definitionId
     FROM accounts ORDER BY id`,
  ).toArray();
}

function accountFields(value: unknown): Omit<Account, "id"> {
  const account = record(value, "The account");
  return {
    name: text(account.name, "name").trim(),
    ownerEmail: emailAddress(account.ownerEmail, "ownerEmail"),
    currency: currencyCode(account.currency, "currency"),
    kind: oneOf(account.kind, ACCOUNT_KINDS, "kind"),
    definitionId: account.definitionId === null ? null : text(account.definitionId, "definitionId"),
  };
}

function insertAccount(sql: SqlStorage, fields: Omit<Account, "id">): Account {
  const { id } = sql.exec<{ id: number }>(
    "INSERT INTO accounts (name, owner_email, currency, kind, definition_id) VALUES (?, ?, ?, ?, ?) RETURNING id",
    fields.name, fields.ownerEmail, fields.currency, fields.kind, fields.definitionId,
  ).one();
  return { id, ...fields };
}

function hasTransactions(sql: SqlStorage, accountId: number): boolean {
  return sql.exec("SELECT 1 FROM transactions WHERE account_id = ? LIMIT 1", accountId).toArray().length > 0;
}

/** The accounts as the settings screen lists them. The export holds only what they are. */
function listedAccounts(sql: SqlStorage): (Account & { hasTransactions: boolean })[] {
  return accounts(sql).map((account) => ({ ...account, hasTransactions: hasTransactions(sql, account.id) }));
}

/** Stored transactions keep the currency and identity they were read with. */
function checkAccountChange(sql: SqlStorage, account: Account): void {
  const stored = accounts(sql).find(({ id }) => id === account.id);
  if (!stored || !hasTransactions(sql, account.id)) return;
  check(account.currency === stored.currency,
    "This account already has transactions, so its currency cannot be changed.", 409);
  check(account.definitionId === stored.definitionId,
    "This account already has transactions, so its format cannot be changed.", 409);
}

function saveAccount(sql: SqlStorage, account: Account): void {
  checkAccountChange(sql, account);
  sql.exec(
    `INSERT INTO accounts (id, name, owner_email, currency, kind, definition_id) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, owner_email = excluded.owner_email,
       currency = excluded.currency, kind = excluded.kind, definition_id = excluded.definition_id`,
    account.id, account.name, account.ownerEmail, account.currency, account.kind, account.definitionId,
  );
}

function requireAccount(sql: SqlStorage, id: number): void {
  check(sql.exec("SELECT 1 FROM accounts WHERE id = ?", id).toArray().length > 0, "There is no such account.", 404);
}

function deleteAccount(sql: SqlStorage, id: number): void {
  requireAccount(sql, id);
  check(!hasTransactions(sql, id),
    "This account has transactions, so it cannot be deleted.", 409);
  sql.exec("DELETE FROM accounts WHERE id = ?", id);
}

/**
 * Every account's format exists, reads the balance the way that kind of account
 * moves, and counts money as its currency does. Run after a write, inside its
 * transaction.
 */
function checkAccounts(sql: SqlStorage): void {
  const byId = new Map(definitions(sql).map((definition) => [definition.id, definition]));
  for (const account of accounts(sql)) {
    if (account.definitionId === null) continue;
    const definition = byId.get(account.definitionId);
    check(definition, `There is no format with the id "${account.definitionId}".`);
    const declared = definition.checkBalance?.direction;
    const needed = account.kind === "credit card" ? "owed" : "held";
    check(declared === undefined || declared === needed,
      `The account "${account.name}" is of the kind "${account.kind}", so the balance direction of its format `
      + `"${definition.name}" must be "${needed}", not "${declared}". `
      + "Change the direction in the format, or choose another kind or format for the account.");
    // Read with other decimals, every amount would be out by a power of ten.
    const places = currencyDecimals(account.currency);
    check(definition.minorUnits === places,
      `The account "${account.name}" is in ${account.currency}, which has ${places} decimal places, but its format `
      + `"${definition.name}" reads amounts with ${definition.minorUnits}. `
      + `Set minorUnits to ${places} in the format, or choose another currency or format for the account.`);
  }
}

// ---- definitions -------------------------------------------------------------

export function definitions(sql: SqlStorage): Definition[] {
  return sql.exec<{ json: string }>("SELECT json FROM definitions ORDER BY id").toArray()
    .map((row) => JSON.parse(row.json) as Definition);
}

function definitionFrom(value: unknown): Definition {
  const result = validateDefinition(value);
  if (!result.ok) throw new Refused(result.reason);
  return result.definition;
}

function hasDefinition(sql: SqlStorage, id: string): boolean {
  return sql.exec("SELECT 1 FROM definitions WHERE id = ?", id).toArray().length > 0;
}

/** Changing either would make a file already imported look new, or count its money differently. */
function checkDefinitionChange(sql: SqlStorage, definition: Definition): void {
  const stored = definitions(sql).find(({ id }) => id === definition.id);
  if (!stored || (stored.identity === definition.identity && stored.minorUnits === definition.minorUnits)) return;
  const used = accounts(sql).some((account) => account.definitionId === definition.id && hasTransactions(sql, account.id));
  check(!used, `Transactions have been read with the format "${stored.name}", `
    + "so its identity and minorUnits settings cannot be changed.", 409);
}

/** Refile after it, as a changed payee pattern gives stored rows other payees. */
function saveDefinition(sql: SqlStorage, definition: Definition): void {
  checkDefinitionChange(sql, definition);
  const stored = definitions(sql).find(({ id }) => id === definition.id);
  sql.exec("INSERT OR REPLACE INTO definitions (id, name, json) VALUES (?, ?, ?)",
    definition.id, definition.name, JSON.stringify(definition));
  if (stored && stored.payeePattern !== definition.payeePattern) rekey(sql, definition);
}

function deleteDefinition(sql: SqlStorage, id: string): void {
  check(hasDefinition(sql, id), "There is no such format.", 404);
  check(sql.exec("SELECT 1 FROM accounts WHERE definition_id = ? LIMIT 1", id).toArray().length === 0,
    "An account uses this format, so it cannot be deleted.", 409);
  sql.exec("DELETE FROM definitions WHERE id = ?", id);
}

/** Read a file with a definition that need not be saved. Stores nothing. */
async function testDefinition(request: Request): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new Refused("Send the definition and the file as a form.");
  }
  const sent = form.get("definition") as string | File | null;
  const file = form.get("file") as string | File | null;
  check(sent !== null && file !== null && typeof file !== "string", "Send both a definition and a file.");
  const source = typeof sent === "string" ? sent : await sent.text();
  const result = readWith(source, file.name, new Uint8Array(await file.arrayBuffer()));
  if (!result.ok) return Response.json(result);
  return Response.json({ ok: true, rows: result.rows.slice(0, 50), count: result.rows.length });
}

function readWith(source: string, filename: string, bytes: Uint8Array): ParseResult {
  const large = tooLarge(bytes);
  if (large) return { ok: false, reason: large };
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return { ok: false, reason: "The definition is not valid JSON." };
  }
  const valid = validateDefinition(value);
  if (!valid.ok) return valid;
  const { definition } = valid;
  const recognised = (name: string, content: Uint8Array) => matchDefinition([definition], name, content) !== null;

  if (!/\.zip$/i.test(filename)) {
    if (!recognised(filename, bytes)) return { ok: false, reason: "This format does not recognise the file." };
    return parseFile(definition, bytes);
  }
  let files: ReturnType<typeof unzip>;
  try {
    files = unzip(bytes);
  } catch {
    return { ok: false, reason: "The zip file could not be opened." };
  }
  const inner = files.find((entry) => recognised(entry.name, entry.bytes));
  if (!inner) return { ok: false, reason: "No file in the zip is recognised by this format." };
  return parseFile(definition, inner.bytes);
}

// ---- rules, export and import ------------------------------------------------

function rules(sql: SqlStorage): (Rule & { createdAt: string })[] {
  return sql.exec<Rule & { createdAt: string }>(
    `SELECT id, payee_key AS payeeKey, direction, name, kind, category, created_by AS createdBy, created_at AS createdAt
     FROM rules ORDER BY id`,
  ).toArray();
}

/**
 * An imported rule. Its id, if it has one, is ignored: payee and direction
 * identify it. Where it changes one that is here, what that one filed is unfiled,
 * so refile after it.
 */
function saveRule(sql: SqlStorage, importer: string, value: unknown): void {
  const rule = record(value, "Each rule");
  // In the form payee keys are made, so that a file written by hand matches.
  const payeeKey = normaliseKey(text(rule.payeeKey, "A rule's payeeKey"));
  const direction = oneOf(rule.direction, ["out", "in"], "A rule's direction");
  const kind = oneOf(rule.kind, RULE_KINDS, "A rule's kind");
  const filed = kind === "category" || kind === "refund";
  const category = filed ? oneOf(rule.category, CATEGORIES, "A rule's category") : null;
  check(filed || (rule.category ?? null) === null, `A rule of the kind "${kind}" has no category.`);
  const only = kind === "category" ? "out" : kind === "own money" ? null : "in";
  check(only === null || direction === only, `A rule of the kind "${kind}" must have the direction "${only}".`);

  const createdBy = rule.createdBy === undefined ? importer : emailAddress(rule.createdBy, "A rule's createdBy");

  // Kept from an export, so that a restored rule still says when it was made. A rule already here keeps its own.
  const at = rule.createdAt === undefined ? Date.now() : typeof rule.createdAt === "string" ? Date.parse(rule.createdAt) : NaN;
  check(!Number.isNaN(at), "A rule's createdAt must be a date and time.");
  const made = new Date(at).toISOString();

  const [stored] = sql.exec<{ id: number; kind: string; category: string | null }>(
    "SELECT id, kind, category FROM rules WHERE payee_key = ? AND direction = ?", payeeKey, direction,
  ).toArray();
  if (stored && (stored.kind !== kind || stored.category !== category)) {
    for (const id of filedByRule(sql, stored.id)) unfile(sql, id);
  }
  sql.exec(
    `INSERT INTO rules (payee_key, direction, name, kind, category, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (payee_key, direction) DO UPDATE SET name = excluded.name, kind = excluded.kind,
       category = excluded.category, created_by = excluded.created_by`,
    payeeKey, direction, text(rule.name, "A rule's name"), kind, category,
    createdBy, made,
  );
}

/** Marks an export, so that a later version of the app can tell what it is reading. */
const EXPORT_VERSION = 1;

/** What export returns beside its version, and what import accepts. */
function everything(sql: SqlStorage) {
  return { definitions: definitions(sql), rules: rules(sql), accounts: accounts(sql), settings: allSettings(sql) };
}

/** Whether anything here, a rule or a transaction, is under the payee that a rule of the file names. */
function namesPayeeHere(sql: SqlStorage, value: unknown): boolean {
  const { payeeKey, direction } = record(value, "Each rule");
  return sql.exec(
    `SELECT 1 FROM rules WHERE payee_key = ?1 AND direction = ?2
     UNION ALL SELECT 1 FROM transactions WHERE payee_key = ?1 AND CASE WHEN amount_minor < 0 THEN 'out' ELSE 'in' END = ?2 LIMIT 1`,
    normaliseKey(String(payeeKey)), String(direction),
  ).toArray().length > 0;
}

/** Add or update what the file holds; any part may be left out, and nothing is deleted. */
function importAll(sql: SqlStorage, importer: string, value: unknown): void {
  const file = record(value, "The import");
  for (const key of Object.keys(file)) {
    check(["version", "definitions", "rules", "accounts", "settings"].includes(key), `The import has an unknown part "${key}".`);
  }
  check(file.version === undefined || file.version === EXPORT_VERSION,
    "This settings file has a version that this app cannot read. Nothing was imported.");
  // A format with another payee pattern renames payees here, and rules go along. So a rule under a name used
  // here now is saved first, to be renamed too, and any other after, as it may be under the name to come.
  const fileRules = list(file.rules, "rules").map((rule) => ({ rule, now: namesPayeeHere(sql, rule) }));
  for (const { rule, now } of fileRules) if (now) saveRule(sql, importer, rule);
  for (const definition of list(file.definitions, "definitions")) saveDefinition(sql, definitionFrom(definition));
  for (const account of list(file.accounts, "accounts")) {
    // Kept, because transactions refer to accounts by id.
    const { id } = record(account, "Each account");
    check(Number.isSafeInteger(id) && (id as number) > 0, "Each account needs its id, a whole number above zero.");
    saveAccount(sql, { id: id as number, ...accountFields(account) });
  }
  for (const { rule, now } of fileRules) if (!now) saveRule(sql, importer, rule);
  const settings = Object.entries(record(file.settings ?? {}, "settings"));
  for (const [key] of settings) checkSettingKey(key);
  // An export holds null for a setting never set; that must not overwrite one that is.
  saveSettings(sql, settings.filter(([, value]) => value !== null));
  checkAccounts(sql);
}
