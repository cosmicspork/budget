// Grouped in threes (2,003,400), or in twos after the first three digits
// (20,03,400), or not at all.
const WHOLE = /^(\d+|\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})?$/;

/**
 * An amount as an integer in minor units. Null for blank, and also for text
 * that cannot be read exactly, so a caller that must tell them apart checks
 * for blank first. A comma used as a decimal point is refused, not guessed at.
 */
export function parseNumber(text: string, minorUnits: number): number | null {
  const bare = text.replace(/[\p{Sc}\s]/gu, "");
  const [, sign, whole, fraction = ""] = /^([+-]?)([\d,]*)(?:\.(\d*))?$/.exec(bare) ?? [];
  if (whole === undefined || !WHOLE.test(whole) || (whole === "" && fraction === "")) return null;
  // Extra decimals are fine only when they are zeros.
  if (/[1-9]/.test(fraction.slice(minorUnits))) return null;
  const value = Number(whole.replaceAll(",", "") + fraction.slice(0, minorUnits).padEnd(minorUnits, "0"));
  if (!Number.isSafeInteger(value)) return null;
  return sign === "-" && value !== 0 ? -value : value;
}
