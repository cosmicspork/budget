const formats = new Map<string, Intl.NumberFormat>();

/** An amount in the minor unit of its currency, with the currency's symbol and grouped as the reader's locale does. */
export function money(minor: number, currency: string, locale?: string): string {
  return formatFor(currency, locale).format(minor / scale(currency));
}

/** How many minor units make one of the currency. */
export const scale = (currency: string): number => 10 ** formatFor(currency).resolvedOptions().maximumFractionDigits!;

/** The sign `money` writes the currency with, which is its code where it has no sign. */
export const symbol = (currency: string): string =>
  formatFor(currency).formatToParts(0).find((part) => part.type === 'currency')!.value;

function formatFor(currency: string, locale?: string): Intl.NumberFormat {
  const key = `${locale ?? ''} ${currency}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' });
    formats.set(key, format);
  }
  return format;
}

/** With a plus on money coming in, so that direction does not rest on colour. */
export const signed = (minor: number, currency: string): string => `${minor > 0 ? '+' : ''}${money(minor, currency)}`;

export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

export const list = (names: string[], last: 'and' | 'or' = 'and'): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${last} ${names.at(-1)}`;

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/** The date where the person is, as `YYYY-MM-DD`. */
export function today(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** A `YYYY-MM-DD` date as "Dec 5", with the year when it is not this one. One that cannot be read says so. */
export function day(date: string, now = today()): string {
  const [year, month, date_] = date.split('-');
  const name = MONTHS[Number(month) - 1];
  if (!name || !Number(date_)) return 'Unknown date';
  const text = `${name.slice(0, 3)} ${Number(date_)}`;
  return year === now.slice(0, 4) ? text : `${text}, ${year}`;
}
