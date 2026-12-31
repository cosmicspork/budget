/** The most of a row that the footer pattern is run against. */
const MAX_FOOTER = 500;

/**
 * The header is the first row holding every name in `headerIncludes`. The body
 * runs to the first row matching `footerPattern`, or to the end.
 */
export function findTable(
  rows: string[][], headerIncludes: string[], footerPattern?: string,
): { header: string[]; body: string[][] } | null {
  const start = rows.findIndex((row) => {
    const cells = row.map((cell) => cell.trim());
    return headerIncludes.every((name) => cells.includes(name));
  });
  if (start < 0) return null;
  const rest = rows.slice(start + 1);
  const footer = footerPattern === undefined ? undefined : new RegExp(footerPattern);
  const end = footer ? rest.findIndex((row) => footer.test(row.join(",").trim().slice(0, MAX_FOOTER))) : -1;
  return { header: rows[start]!, body: end < 0 ? rest : rest.slice(0, end) };
}
