// What the settings screen holds while the page is open, so that changing tabs
// loses nothing that was typed. It is kept in memory only.
import * as api from './api';
import { afterSave, copy, equal, type Held, type Same } from './drafts';
import { latest } from './latest';
import { noDrafts, takeHousehold, type AccountForm } from './settings';
import type { Settings } from './types';

export const page = $state({
  household: null as Settings | null,
  drafts: noDrafts(),
  /** An account and a format being made, not yet on the server. */
  newAccount: null as AccountForm | null,
  newFormat: null as Held<string> | null,
  failed: '',
});

const take = latest<Settings>((value) => {
  page.household = value;
  page.drafts = takeHousehold(page.drafts, value);
}, (reason) => (page.failed = reason));

/** Fetches what the server holds now. False if it could not. */
export async function load(): Promise<boolean> {
  await take(api.settings());
  return page.failed === '';
}

/**
 * Sends what a form holds, then brings the form up to date. `form` reads it from
 * the page each time, since a refetch replaces it.
 */
export async function store<T>(
  form: () => Held<T> | undefined, set: (next: Held<T>) => void, write: (sent: T) => Promise<unknown>,
  same: Same<T> = equal,
): Promise<void> {
  const sent = copy(form()!.value);
  await write(sent);
  const loaded = await load();
  const now = form();
  if (now) set(afterSave(now, sent, loaded, same));
}
