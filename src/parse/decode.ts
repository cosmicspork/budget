// A file's bytes as text. Exports are UTF-8 or, from older systems, a single-byte
// encoding, in which a currency sign or an accent is not valid UTF-8.

function decode(bytes: Uint8Array, cut: boolean): string {
  try {
    // `stream` lets the end be the middle of a character, which is then left out.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cut });
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export const decodeText = (bytes: Uint8Array): string => decode(bytes, false);

/** The start of a file, at most `length` bytes of it. */
export const decodeHead = (bytes: Uint8Array, length: number): string =>
  decode(bytes.subarray(0, length), bytes.length > length);
