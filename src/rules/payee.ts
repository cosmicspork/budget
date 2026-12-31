// What a description is filed under: rules match transactions by the key.

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)";
const DATES = [
  /\b\d{1,4}[/.-]\d{1,2}(?:[/.-]\d{1,4})?\b/g,
  new RegExp(`\\b\\d{1,2}[ -]?${MONTH}(?:[ -]?(?:\\d{4}|\\d{2}))?\\b`, "gi"),
];

/**
 * Keeps an item id, which holds the key, small enough to send back over the
 * socket. Counted in code points, so no character is cut in two.
 */
const MAX_KEY = 200;

/** The most of a description that a payee pattern is run against. */
const MAX_DESCRIPTION = 500;

/** The form every key is stored in: upper case, single spaces, at most MAX_KEY characters. */
export function normaliseKey(text: string): string {
  const spaced = text.toUpperCase().replace(/\s+/g, " ").trim();
  return [...spaced].slice(0, MAX_KEY).join("").trimEnd();
}

/** The description without what differs from one payment to the next. */
function strip(description: string): string {
  return DATES.reduce((text, date) => text.replace(date, " "), description)
    .replace(/\d{4,}/g, " ")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, " ");
}

/**
 * The payee pattern's first group if it matches, and otherwise the description
 * without long numbers, dates and punctuation. A description made of nothing
 * else is kept whole, so that unlike ones are not filed together.
 */
export function payeeKey(description: string, payeePattern?: string): string {
  const captured = payeePattern === undefined ? undefined : new RegExp(payeePattern).exec(description.slice(0, MAX_DESCRIPTION))?.[1];
  return normaliseKey(captured ?? "") || normaliseKey(strip(description)) || normaliseKey(description);
}

/** The name first offered for a payee: its key in title case. */
export function cleanName(key: string): string {
  return key.toLowerCase().replace(/(^|[^\p{L}\p{M}\p{N}])(\p{L})/gu, (_, before, first) => before + first.toUpperCase());
}
