/**
 * A file's text as rows of cells. Blank lines in the middle stay, so that a
 * row's position is its row number; blank lines at the end are dropped.
 */
export function splitRows(text: string, split: "csv" | "padded-csv"): string[][] {
  const rows = split === "csv"
    ? splitCsv(normalise(text))
    : paddedCells(text).map((row) => row.map((cell) => cell.trim()));
  while (rows.length > 0 && rows.at(-1)!.every((cell) => cell.trim() === "")) rows.pop();
  return rows;
}

const normalise = (text: string): string => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

/**
 * Padded text split at every comma with the padding kept, one row per line, so
 * that text containing a comma can be put back together as it was.
 */
export function paddedCells(text: string): string[][] {
  return normalise(text).split("\n").map((line) => line.split(","));
}

const AFTER_QUOTE = /^[^\S\n]*(,|\n|$)/;

function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else {
        // Anything else here means a stray quote, which may have swallowed rows.
        if (!AFTER_QUOTE.test(text.slice(i + 1))) throw new Error("A quoted field has text after its closing quote.");
        quoted = false;
      }
    } else if (c === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else {
      cell += c;
    }
  }
  // Otherwise everything after the stray quote would vanish into one cell.
  if (quoted) throw new Error("A quote is opened and never closed.");
  if (cell !== "" || row.length > 0) rows.push([...row, cell]);
  return rows;
}
