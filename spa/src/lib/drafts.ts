// What is being typed into a form, kept apart from what the server holds, so
// that a refetch never overwrites it.

export type Held<T> = {
  /** The server's value that the typing started from. */
  base: T;
  /** What the form shows. */
  value: T;
  /** A newer value from the server, not taken because there are unsaved edits. */
  latest: T | null;
  /** Deleted on the server while there were unsaved edits. */
  gone: boolean;
};

export type Same<T> = (a: T, b: T) => boolean;

export const equal = <T>(a: T, b: T): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Forms hold only what JSON can, so this copies one, a reactive one too. */
export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** What is typed into the value must not move the base, so they are two copies. */
export const held = <T>(value: T): Held<T> => ({ base: value, value: copy(value), latest: null, gone: false });

export const dirty = <T>(form: Held<T>, same: Same<T> = equal): boolean => !same(form.value, form.base);

export function receive<T>(form: Held<T>, incoming: T, same: Same<T> = equal): Held<T> {
  if (same(incoming, form.value)) return { ...held(incoming), value: form.value };
  if (!dirty(form, same)) return held(incoming);
  return { base: form.base, value: form.value, latest: same(incoming, form.base) ? null : incoming, gone: false };
}

/**
 * `receive` for a form whose parts are saved one by one: a part that was not
 * typed in takes what the server has, whatever was typed in the others.
 */
export function receiveParts<T extends Record<string, string>>(
  form: Held<T>, incoming: T, parts: (keyof T)[][],
): Held<T> {
  const base = { ...form.base }, value = { ...form.value };
  let stale = false;
  for (const keys of parts) {
    const pick = (from: T) => Object.fromEntries(keys.map((key) => [key, from[key]])) as unknown as T;
    const part = receive({ base: pick(form.base), value: pick(form.value), latest: null, gone: false }, pick(incoming));
    Object.assign(base, part.base);
    Object.assign(value, part.value);
    stale ||= part.latest !== null;
  }
  return { base, value, latest: stale ? incoming : null, gone: false };
}

/**
 * The form once `sent` has been saved. `loaded` says the server has been asked
 * again since, so that what the form holds of the server is current.
 */
export function afterSave<T>(form: Held<T>, sent: T, loaded: boolean, same: Same<T> = equal): Held<T> {
  const stored = loaded ? form.latest ?? form.base : sent;
  if (!same(form.value, sent)) return { ...held(stored), value: form.value };
  return { ...held(stored), value: same(stored, form.value) ? form.value : stored };
}

export function reconcile<T>(
  forms: Record<string, Held<T>>, incoming: [string, T][], same: Same<T> = equal,
): Record<string, Held<T>> {
  const next: Record<string, Held<T>> = {};
  for (const [key, value] of incoming) {
    const form = forms[key];
    next[key] = form ? receive(form, value, same) : held(value);
  }
  for (const [key, form] of Object.entries(forms)) {
    if (!(key in next) && dirty(form, same)) next[key] = { ...form, latest: null, gone: true };
  }
  return next;
}
