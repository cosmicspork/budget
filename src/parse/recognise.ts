import type { Definition } from "./definition";
import { splitRows } from "./rows";
import { findTable } from "./table";

/** The most of a file name that a pattern is run against. */
const MAX_FILENAME = 255;
/** The most of a line that a pattern is run against. */
const MAX_LINE = 500;

/** Whether every condition the definition states holds for the start of a file. */
export function recognises(def: Definition, filename: string, head: string): boolean {
  const { headerIncludes, textPattern, filenamePattern } = def.recognise;
  if (!headerIncludes && !textPattern && !filenamePattern) return false;
  // A file inside a zip carries its folder in its name. The end is what tells its kind.
  const basename = filename.slice(filename.lastIndexOf("/") + 1).slice(-MAX_FILENAME);
  if (filenamePattern && !new RegExp(filenamePattern, "i").test(basename)) return false;
  const lines = head.split(/\r?\n/);
  const wanted = textPattern === undefined ? undefined : new RegExp(textPattern);
  if (wanted && !lines.some((line) => wanted.test(line.slice(0, MAX_LINE)))) return false;
  // Line by line, because the head may stop in the middle of a quoted field.
  return !headerIncludes || lines.some((line) => {
    try {
      return findTable(splitRows(line, def.table.split), headerIncludes) !== null;
    } catch {
      return false; // this line alone has an unclosed quote
    }
  });
}
