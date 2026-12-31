const TOKENS = /(YYYY|YY|MM|DD|HH|mm|ss)/;

/** A date written as `format` says, returned as YYYY-MM-DD. Any time is checked and dropped. */
export function parseDate(text: string, format: string): string | null {
  const tokens: string[] = [];
  const source = format.split(TOKENS).map((part, i) => {
    // Splitting on a captured group puts the tokens at the odd places.
    if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    tokens.push(part);
    return part === "YYYY" ? "(\\d{4})" : "(\\d{2})";
  }).join("");
  const match = new RegExp(`^${source}$`).exec(text.trim());
  if (!match) return null;

  const at = (token: string): number => Number(match[tokens.indexOf(token) + 1] ?? 0);
  const year = tokens.includes("YYYY") ? at("YYYY") : 2000 + at("YY");
  const month = at("MM");
  const day = at("DD");
  if (at("HH") > 23 || at("mm") > 59 || at("ss") > 59) return null;
  // Date rolls 31 February over into March; reading it back catches that.
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}
